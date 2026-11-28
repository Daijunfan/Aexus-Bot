import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  ChatAttachmentDescriptor,
  ChatCharacter,
  ChatChromeConversation,
  ChatProviderId,
  ChatProviderModelOption,
  ChatProviderView,
  ChatRound,
  ChatStatusSnapshot,
  ChatToolState,
  ChatsStreamEvent,
} from '../../shared/chats'
import {
  FixtureRelayDriver,
  buildClickStopExpression,
  buildDebugTabExpression,
  buildPageInspectExpression,
  buildResponseSnapshotExpression,
  cleanExtractedText,
  computeDelta,
  getProviderAdapters,
  getProviderById,
  isChallengePage,
  validateProviderUrl,
} from './adapters/index'
import { resolveStagedAttachment } from './attachments'
import { CDPClient } from './cdp-client'
import { HeadlessChromeLauncher, readLiveDevToolsEndpoint } from './chrome-launcher'
import { discoverChromeProfile } from './profile-sync'
import type { ChatCharacterStore } from './store'
import type {
  CDPClientLike,
  ChatsConfig,
  ChatsEmitFn,
  ChatsFollowSnapshot,
  ChatsLogger,
  ChatsSendResponse,
  ChatsSendRunResult,
  ExtensionBridgeLike,
  ProviderAdapter,
  ProviderMetaSnapshot,
  WarmTab,
} from './types'
import {
  buildClickConversationByTitleExpression,
  buildClickOpenMenuOptionExpression,
  buildDiffMenuOptionsExpression,
  buildExtractHistoryMessagesExpression,
  buildExtractMetaExpression,
  buildFindTriggerExpression,
  buildReadOpenMenuOptionsExpression,
  buildSnapshotVisibleLabelsExpression,
  guessMimeType,
  uploadAttachmentsToTab,
} from './web-features'
import {
  buildDispatchEnterExpression,
  buildFocusInputExpression,
  buildInjectContentEditableExpression,
  buildReadInputValueExpression,
  buildSetInputValueExpression,
  buildClickSendExpression,
} from './adapters/base'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type RunBuffer = {
  runId: string
  characterIds: string[]
  status: 'running' | 'completed' | 'aborted'
  events: ChatsStreamEvent[]
  createdAt: number
}

export class RelayEngine {
  public readonly config: ChatsConfig
  public readonly store: ChatCharacterStore
  public readonly extBridge: ExtensionBridgeLike | null
  private readonly logger: ChatsLogger
  private readonly emitEvent: ChatsEmitFn
  private readonly adapters: ProviderAdapter[]
  private readonly launcher: HeadlessChromeLauncher
  private readonly fixtureDriver = new FixtureRelayDriver()

  private cdp: CDPClientLike | null = null
  public relayMode = 'initializing'
  private useHiddenTargets = false
  public profileDir = 'Default'
  public matchedEmail: string

  // Strict 1-Character-Per-Session: warm tabs & mutexes keyed by characterId!
  private readonly characterTabs = new Map<string, WarmTab>()
  private readonly characterLocks = new Map<string, Promise<void>>()
  // Separate provider check tabs for health/meta checks when no characterId is active
  private readonly providerCheckTabs = new Map<string, WarmTab>()
  private readonly providerCheckLocks = new Map<string, Promise<void>>()

  private readonly providerStates = new Map<ChatProviderId, ChatProviderView>()
  private readonly providerModelsCache = new Map<string, ChatProviderModelOption[]>()
  private readonly providerMetaCache = new Map<string, Record<string, any>>()
  private focusLock: Promise<void> = Promise.resolve()
  private initialized = false
  private refreshPromise: Promise<ReturnType<RelayEngine['getProvidersSnapshot']>> | null = null

  private readonly activeRuns = new Map<string, Map<string, AbortController>>()
  private readonly runBuffers = new Map<string, RunBuffer>()

  constructor(
    config: ChatsConfig,
    store: ChatCharacterStore,
    {
      providers = null,
      extBridge = null,
      emit = () => {},
      logger = console,
    }: {
      providers?: ProviderAdapter[] | null
      extBridge?: ExtensionBridgeLike | null
      emit?: ChatsEmitFn
      logger?: ChatsLogger
    } = {},
  ) {
    this.config = config
    this.store = store
    this.extBridge = extBridge
    this.emitEvent = emit
    this.logger = logger
    this.adapters = getProviderAdapters(providers)
    this.launcher = new HeadlessChromeLauncher({
      chromeExecutable: config.chromeExecutable,
      relayProfileDir: config.relayProfileDir,
      pidFilePath: config.pidFilePath,
      logger,
    })
    this.matchedEmail = config.accountEmail

    if (this.extBridge) {
      this.extBridge.on('connected', () => {
        this._onExtensionConnected().catch((err) => {
          this.logger.log(`[chats] Extension auto-init error: ${err?.message}`)
        })
      })
      this.extBridge.on('disconnected', () => {
        if (this.relayMode === 'chrome_extension') {
          this.characterTabs.clear()
          this.providerCheckTabs.clear()
          this.relayMode = 'waiting_extension'
          for (const adapter of this.adapters) {
            if (adapter.id === 'fixture' || this.config.fixtureMode) continue
            this.providerStates.set(
              adapter.id,
              this._makeProviderView(adapter, {
                authenticated: false,
                status: 'waiting_extension',
                statusDetail: '等待 Aexus Bot Chrome 扩展重连…',
              }),
            )
          }
          this.emitEvent('chats:changed', { kind: 'providers' })
        }
      })
    }

    for (const adapter of this.adapters) {
      if (adapter.id === 'fixture' || this.config.fixtureMode) {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: 'Fixture 测试模式就绪',
            currentModel: this.fixtureDriver.getCurrentModel(adapter.id),
            tools: this.fixtureDriver.getTools(adapter.id),
          }),
        )
      } else {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: false,
            status: 'checking',
            statusDetail: '等待检测登录状态…',
          }),
        )
      }
    }
  }

  private _isFixtureProvider(providerId: ChatProviderId): boolean {
    return this.config.fixtureMode || providerId === 'fixture'
  }

  private _isExt(): boolean {
    return this.relayMode === 'chrome_extension' && Boolean(this.extBridge?.connected)
  }

  private _isTransportConnected(): boolean {
    if (this.config.fixtureMode) return true
    if (this._isExt()) return true
    return Boolean(
      this.cdp?.connected &&
        (this.relayMode === 'live_devtools' || this.relayMode === 'headless_snapshot' && this.launcher.running),
    )
  }

  private async _onExtensionConnected(): Promise<void> {
    if (this.cdp?.connected) {
      for (const tab of [...this.characterTabs.values(), ...this.providerCheckTabs.values()]) {
        if (tab.targetId) await this.cdp.closeTarget(tab.targetId).catch(() => {})
      }
      await this.cdp.close().catch(() => {})
      this.cdp = null
    }
    this.characterTabs.clear()
    this.providerCheckTabs.clear()
    this.providerMetaCache.clear()
    this.providerModelsCache.clear()
    this.relayMode = 'chrome_extension'
    this.useHiddenTargets = true
    this.initialized = true
    await this.checkAllProviders()
    this.emitEvent('chats:changed', { kind: 'providers' })
  }

  private _makeProviderView(
    adapter: ProviderAdapter,
    opts: {
      authenticated: boolean
      status: ChatProviderView['status']
      statusDetail: string
      currentModel?: string | null
      tools?: ChatToolState[] | null
      supportsUpload?: boolean
      supportsTempChat?: boolean
    },
  ): ChatProviderView {
    const prev = this.providerStates.get(adapter.id)
    return {
      id: adapter.id,
      name: adapter.name,
      url: adapter.url,
      icon: adapter.icon,
      accentHex: adapter.accentHex,
      authenticated: Boolean(opts.authenticated),
      status: opts.status,
      statusDetail: opts.statusDetail,
      enabledByDefault: opts.status === 'ready',
      currentModel: opts.currentModel !== undefined && opts.currentModel !== null ? opts.currentModel : (prev?.currentModel || ''),
      tools: opts.tools !== undefined && opts.tools !== null ? opts.tools : (prev?.tools || []),
      supportsUpload: opts.supportsUpload ?? true,
      supportsTempChat: opts.supportsTempChat ?? false,
    }
  }

  getStatusSnapshot(boundExtPort?: number): ChatStatusSnapshot {
    const extPort =
      typeof boundExtPort === 'number' && boundExtPort > 0
        ? boundExtPort
        : (this.extBridge as { boundPort?: number } | null)?.boundPort || this.config.port
    return {
      mode: this.relayMode,
      relayMode: this.relayMode,
      extensionConnected: Boolean(this.extBridge?.connected),
      extensionDir: this.config.extensionDir,
      extensionPort: extPort,
      extensionHost: this.config.host,
      accountEmail: this.matchedEmail || this.config.accountEmail,
      profileDir: this.profileDir,
      providers: this.adapters.map((a) => this.providerStates.get(a.id)!),
    }
  }

  getProvidersSnapshot(): {
    accountEmail: string
    relayMode: string
    providers: ChatProviderView[]
  } {
    return {
      accountEmail: this.matchedEmail || this.config.accountEmail,
      relayMode: this.relayMode,
      providers: this.adapters.map((a) => this.providerStates.get(a.id)!),
    }
  }

  async inspectTabDebug(providerId: ChatProviderId, characterId?: string): Promise<Record<string, unknown>> {
    const adapter = getProviderById(providerId, this.adapters)
    if (!adapter) return { ok: false, error: `Unknown provider: ${providerId}` }
    const tab = characterId ? this.characterTabs.get(characterId) : this.providerCheckTabs.get(providerId)
    if (!tab || !this._isTransportConnected()) {
      return {
        ok: true,
        providerId,
        characterId: characterId ?? null,
        relayMode: this.relayMode,
        hasWarmTab: false,
        state: this.providerStates.get(providerId),
      }
    }
    const dom = this._isExt()
      ? await this.extBridge!.tabOp(tab.tabId!, 'debugTab', { adapter })
      : await this.cdp!.evaluate(tab.sessionId!, buildDebugTabExpression(adapter))
    return {
      ok: true,
      providerId,
      characterId: characterId ?? null,
      relayMode: this.relayMode,
      hasWarmTab: true,
      state: this.providerStates.get(providerId),
      dom,
    }
  }

  private async _tryAttachLiveDevTools(portOverride?: number): Promise<boolean> {
    if (this.config.disableLiveDevtools) return false
    const wsUrl = portOverride
      ? `ws://127.0.0.1:${portOverride}/devtools/browser`
      : await readLiveDevToolsEndpoint(this.config.chromeUserDataDir)
    if (!wsUrl) return false

    const customTimeout = Number(process.env.AEXUS_BOT_CHATS_DEVTOOLS_TIMEOUT_MS || 0)
    const timeoutMs = customTimeout > 0 ? customTimeout : 20000
    const cdp = new CDPClient(wsUrl)
    try {
      this.logger.log(`[chats] Connecting to live Chrome DevToolsActivePort (timeout ${timeoutMs}ms)...`)
      await cdp.connect(timeoutMs)
      const probe = await cdp.createPageSession('about:blank', { hidden: true })
      await cdp.closeTarget(probe.targetId)
      this.cdp = cdp
      this.relayMode = 'live_devtools'
      this.useHiddenTargets = true
      return true
    } catch (err) {
      await cdp.close().catch(() => {})
      this.logger.log(`[chats] Live DevToolsActivePort unavailable (${(err as Error)?.message})`)
      return false
    }
  }

  async start({ checkProviders = false }: { checkProviders?: boolean } = {}): Promise<void> {
    const discovery = await discoverChromeProfile(
      this.config.chromeUserDataDir,
      this.config.accountEmail,
    )
    this.profileDir = this.config.chromeProfile || discovery.profileDir
    this.matchedEmail = discovery.matchedEmail || this.config.accountEmail

    if (this.config.fixtureMode) {
      this.relayMode = 'fixture'
      this.initialized = true
      await this.checkAllProviders()
      return
    }

    if (this.extBridge?.connected) {
      this.relayMode = 'chrome_extension'
      this.useHiddenTargets = true
      this.initialized = true
      if (checkProviders) {
        await this.checkAllProviders()
      }
      return
    }

    this.relayMode = 'waiting_extension'
    this.initialized = true
    for (const adapter of this.adapters) {
      if (adapter.id === 'fixture') continue
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'waiting_extension',
          statusDetail: '请加载 Aexus Bot Chrome 扩展以启用永久 0 弹窗中转',
        }),
      )
    }
  }

  async connectLegacyDevTools(port?: number): Promise<ReturnType<RelayEngine['getProvidersSnapshot']>> {
    if (this.config.fixtureMode) {
      return this.getProvidersSnapshot()
    }
    const ok = await this._tryAttachLiveDevTools(port)
    if (!ok) {
      throw new Error('未能连接 Chrome DevTools 端口，请确认已在 Chrome 弹窗点击 Allow，或使用 Aexus Bot Chrome 扩展')
    }
    this.initialized = true
    await this.checkAllProviders()
    this.emitEvent('chats:changed', { kind: 'providers' })
    return this.getProvidersSnapshot()
  }

  async stop(): Promise<void> {
    for (const runMap of this.activeRuns.values()) {
      for (const ctrl of runMap.values()) {
        ctrl.abort()
      }
    }
    this.activeRuns.clear()

    if (this._isExt()) {
      await this.extBridge!.cleanupTabs().catch(() => {})
    } else if (this.cdp?.connected) {
      for (const tab of [...this.characterTabs.values(), ...this.providerCheckTabs.values()]) {
        if (tab.targetId) await this.cdp.closeTarget(tab.targetId).catch(() => {})
      }
    }
    this.characterTabs.clear()
    this.providerCheckTabs.clear()
    if (this.cdp) {
      await this.cdp.close().catch(() => {})
      this.cdp = null
    }
    if (this.relayMode === 'headless_snapshot') {
      await this.launcher.stop().catch(() => {})
    }
    this.initialized = false
  }

  async refreshProviders(providerId?: ChatProviderId): Promise<ReturnType<RelayEngine['getProvidersSnapshot']>> {
    if (this.refreshPromise && !providerId) return this.refreshPromise
    const work = (async () => {
      try {
        if (this.config.fixtureMode) {
          await this.checkAllProviders({ providerId })
          this.emitEvent('chats:changed', { kind: 'providers' })
          return this.getProvidersSnapshot()
        }
        if (!this._isTransportConnected()) {
          if (providerId === 'fixture') {
            await this.checkProvider(getProviderById('fixture', this.adapters)!)
          }
          return this.getProvidersSnapshot()
        }

        const targets = providerId
          ? this.adapters.filter((a) => a.id === providerId)
          : this.adapters

        for (const adapter of targets) {
          if (adapter.id === 'fixture') continue
          this.providerStates.set(
            adapter.id,
            this._makeProviderView(adapter, {
              authenticated: false,
              status: 'checking',
              statusDetail: '正在同步 Chrome 登录态…',
            }),
          )
        }

        if (providerId) {
          await this._closeProviderCheckTab(providerId)
          this.providerMetaCache.delete(providerId)
          this.providerModelsCache.delete(providerId)
          const adapter = getProviderById(providerId, this.adapters)
          if (adapter) await this.checkProvider(adapter)
        } else {
          for (const pid of [...this.providerCheckTabs.keys()]) {
            await this._closeProviderCheckTab(pid)
          }
          this.providerMetaCache.clear()
          this.providerModelsCache.clear()
          await this.checkAllProviders()
        }

        this.emitEvent('chats:changed', { kind: 'providers' })
        return this.getProvidersSnapshot()
      } finally {
        if (!providerId) this.refreshPromise = null
      }
    })()

    if (!providerId) this.refreshPromise = work
    return await work
  }

  async checkAllProviders({ concurrency = 6, providerId }: { concurrency?: number; providerId?: ChatProviderId } = {}): Promise<ReturnType<RelayEngine['getProvidersSnapshot']>> {
    const selected = providerId ? this.adapters.filter((a) => a.id === providerId) : this.adapters
    if (this.config.fixtureMode) {
      for (const adapter of selected) {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: 'Fixture 测试模式就绪',
            currentModel: this.fixtureDriver.getCurrentModel(adapter.id),
            tools: this.fixtureDriver.getTools(adapter.id),
          }),
        )
      }
      return this.getProvidersSnapshot()
    }

    const priorityOrder = ['gemini', 'chatgpt', 'grok', 'doubao', 'deepseek', 'qwen', 'aistudio']
    const priorityAdapters: ProviderAdapter[] = []
    const secondaryAdapters: ProviderAdapter[] = []
    for (const adapter of selected) {
      if (adapter.id === 'fixture') {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: 'Deterministic test fixture',
            currentModel: this.fixtureDriver.getCurrentModel(adapter.id),
            tools: this.fixtureDriver.getTools(adapter.id),
          }),
        )
        continue
      }
      if (priorityOrder.includes(adapter.id)) priorityAdapters.push(adapter)
      else secondaryAdapters.push(adapter)
    }

    const runBatch = async (list: ProviderAdapter[], limit: number) => {
      const queue = [...list]
      const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
        while (queue.length > 0) {
          const adapter = queue.shift()
          if (!adapter) break
          await this.checkProvider(adapter)
        }
      })
      await Promise.all(workers)
    }

    await runBatch(priorityAdapters, concurrency)
    await runBatch(secondaryAdapters, Math.min(4, concurrency))
    return this.getProvidersSnapshot()
  }

  async checkProvider(adapter: ProviderAdapter): Promise<void> {
    if (this._isFixtureProvider(adapter.id)) {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: true,
          status: 'ready',
          statusDetail: 'Fixture 测试模式就绪',
          currentModel: this.fixtureDriver.getCurrentModel(adapter.id),
          tools: this.fixtureDriver.getTools(adapter.id),
        }),
      )
      return
    }

    this.providerStates.set(
      adapter.id,
      this._makeProviderView(adapter, {
        authenticated: false,
        status: 'checking',
        statusDetail: '检测中…',
      }),
    )

    let tab = this.providerCheckTabs.get(adapter.id)
    try {
      if (this._isExt()) {
        if (!tab) {
          tab = await this.extBridge!.createTab('about:blank')
          this.providerCheckTabs.set(adapter.id, tab)
        }
        await this.extBridge!.navigateTab(tab.tabId!, adapter.url, {
          waitMs: adapter.settleDelayMs || 700,
        })
      } else {
        if (!tab) {
          tab = await this.cdp!.createPageSession('about:blank', {
            hidden: this.useHiddenTargets,
          })
          this.providerCheckTabs.set(adapter.id, tab)
        }
        await this.cdp!.navigate(tab.sessionId!, adapter.url, {
          waitMs: adapter.settleDelayMs || 700,
        })
        if (this.useHiddenTargets) {
          await this.cdp!.ensureHiddenActive(tab.sessionId!)
        }
      }

      const inspectNow = async () => {
        if (!this._isExt()) {
          return await this.cdp!.evaluate(tab!.sessionId!, buildPageInspectExpression(adapter))
        }
        let lastErr: unknown
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            return await this.extBridge!.tabOp(tab!.tabId!, 'inspectPage', { adapter })
          } catch (e) {
            lastErr = e
            await sleep(700)
          }
        }
        throw lastErr
      }

      let info = await inspectNow()
      const deadline = Date.now() + 7000
      while (!info?.hasInput && !info?.hasLoginPrompt && !isChallengePage(info || {}) && Date.now() < deadline) {
        await sleep(450)
        info = await inspectNow().catch(() => info)
      }

      if (isChallengePage(info || {})) {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: false,
            status: 'challenge_blocked',
            statusDetail: '站点安全验证拦截（已自动跳过）',
          }),
        )
        await this._closeProviderCheckTab(adapter.id)
        return
      }

      let hasLocalStorageAuth = Boolean(info?.hasLocalStorageAuth)
      if (!this._isExt() && adapter.localStorageAuthKey) {
        hasLocalStorageAuth = Boolean(
          await this.cdp!.evaluate(
            tab.sessionId!,
            `Boolean(localStorage.getItem(${JSON.stringify(adapter.localStorageAuthKey)}))`,
          ),
        )
      }

      const isLiveChrome = this.relayMode === 'chrome_extension' || this.relayMode === 'live_devtools'
      const isAuthenticated =
        hasLocalStorageAuth ||
        (info.hasLoggedInMarker && !info.hasLoginPrompt) ||
        (isLiveChrome &&
          !adapter.requireLoggedInMarker &&
          info.hasInput &&
          !info.hasLoginPrompt)

      const extractMetaNow = async () =>
        this._isExt()
          ? await this.extBridge!.tabOp(tab!.tabId!, 'extractMeta', { adapter }).catch(() => null)
          : await this.cdp!.evaluate(tab!.sessionId!, buildExtractMetaExpression(adapter)).catch(() => null)

      if (info.hasInput && isAuthenticated) {
        const meta = await extractMetaNow()
        if (meta) {
          this.providerMetaCache.set(adapter.id, { ...meta, updatedAt: Date.now() })
        }
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: `${this.matchedEmail || this.config.accountEmail || 'Chrome'} 已登录`,
            currentModel: meta?.currentModel || '',
            tools: meta?.tools || [],
            supportsUpload: meta?.supportsUpload ?? true,
            supportsTempChat: meta?.supportsTempChat ?? false,
          }),
        )
        return
      }

      if (info.hasInput && adapter.allowGuestComposer && !info.hasLoginPrompt) {
        const meta = await extractMetaNow()
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: '隐身直连就绪',
            currentModel: meta?.currentModel || '',
            tools: meta?.tools || [],
            supportsUpload: meta?.supportsUpload ?? true,
            supportsTempChat: meta?.supportsTempChat ?? false,
          }),
        )
        return
      }

      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'unauthenticated',
          statusDetail: '未检测到登录会话，请先在 Chrome 中登录',
        }),
      )
      await this._closeProviderCheckTab(adapter.id)
    } catch (err) {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'error',
          statusDetail: `连接失败: ${(err as Error).message}`,
        }),
      )
      await this._closeProviderCheckTab(adapter.id)
    }
  }

  private async _closeProviderCheckTab(providerId: string): Promise<void> {
    const tab = this.providerCheckTabs.get(providerId)
    if (!tab) return
    this.providerCheckTabs.delete(providerId)
    if (tab.tabId && this._isExt()) {
      await this.extBridge!.closeTab(tab.tabId).catch(() => {})
    } else if (tab.targetId) {
      await this.cdp?.closeTarget(tab.targetId).catch(() => {})
    }
  }

  async closeCharacterTab(characterId: string): Promise<void> {
    const tab = this.characterTabs.get(characterId)
    if (!tab) return
    this.characterTabs.delete(characterId)
    if (tab.tabId && this._isExt()) {
      await this.extBridge!.closeTab(tab.tabId).catch(() => {})
    } else if (tab.targetId) {
      await this.cdp?.closeTarget(tab.targetId).catch(() => {})
    }
  }

  private async _ensureCharacterTab(character: ChatCharacter, adapter: ProviderAdapter): Promise<WarmTab> {
    let tab = this.characterTabs.get(character.id)
    if (tab) return tab
    const initialUrl =
      character.sessionUrl && /^https?:\/\//i.test(character.sessionUrl)
        ? character.sessionUrl
        : adapter.url
    if (this._isExt()) {
      tab = await this.extBridge!.createTab('about:blank')
      this.characterTabs.set(character.id, tab)
      await this.extBridge!.navigateTab(tab.tabId!, initialUrl, { waitMs: 900 })
      return tab
    }
    tab = await this.cdp!.createPageSession('about:blank', {
      hidden: this.useHiddenTargets,
    })
    this.characterTabs.set(character.id, tab)
    await this.cdp!.navigate(tab.sessionId!, initialUrl, { waitMs: 900 })
    if (this.useHiddenTargets) {
      await this.cdp!.ensureHiddenActive(tab.sessionId!)
    }
    return tab
  }

  private async _ensureProviderCheckTab(adapter: ProviderAdapter): Promise<WarmTab> {
    let tab = this.providerCheckTabs.get(adapter.id)
    if (tab) return tab
    if (this._isExt()) {
      tab = await this.extBridge!.createTab('about:blank')
      this.providerCheckTabs.set(adapter.id, tab)
      await this.extBridge!.navigateTab(tab.tabId!, adapter.url, { waitMs: 900 })
      return tab
    }
    tab = await this.cdp!.createPageSession('about:blank', {
      hidden: this.useHiddenTargets,
    })
    this.providerCheckTabs.set(adapter.id, tab)
    await this.cdp!.navigate(tab.sessionId!, adapter.url, { waitMs: 900 })
    if (this.useHiddenTargets) {
      await this.cdp!.ensureHiddenActive(tab.sessionId!)
    }
    return tab
  }

  private async _withCharacterLock<T>(characterId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.characterLocks.get(characterId) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(fn)
    const tail = next.then(
      () => {},
      () => {},
    )
    this.characterLocks.set(characterId, tail)
    try {
      return await next
    } finally {
      if (this.characterLocks.get(characterId) === tail) {
        this.characterLocks.delete(characterId)
      }
    }
  }

  private async _withProviderCheckLock<T>(providerId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.providerCheckLocks.get(providerId) ?? Promise.resolve()
    const next = prev.catch(() => {}).then(fn)
    const tail = next.then(
      () => {},
      () => {},
    )
    this.providerCheckLocks.set(providerId, tail)
    try {
      return await next
    } finally {
      if (this.providerCheckLocks.get(providerId) === tail) {
        this.providerCheckLocks.delete(providerId)
      }
    }
  }

  private async _withFocusLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.focusLock
    let release!: () => void
    this.focusLock = new Promise<void>((r) => {
      release = r
    })
    await prev
    try {
      return await fn()
    } finally {
      release()
    }
  }

  async newCharacterChat(characterId: string, keepHistory = false): Promise<ChatCharacter> {
    const char = this.store.get(characterId)
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!adapter) throw new Error(`未知的 AI 提供商: ${char.providerId}`)

    await this._withCharacterLock(characterId, async () => {
      const tab = this.characterTabs.get(characterId)
      if (tab && !this._isFixtureProvider(adapter.id) && this._isTransportConnected()) {
        if (this._isExt()) {
          await this.extBridge!.navigateTab(tab.tabId!, adapter.newChatUrl || adapter.url, { waitMs: 900 })
        } else {
          await this.cdp!.navigate(tab.sessionId!, adapter.newChatUrl || adapter.url, { waitMs: 900 })
          if (this.useHiddenTargets) {
            await this.cdp!.ensureHiddenActive(tab.sessionId!)
          }
        }
      }
    })

    const updated = await this.store.newChat(characterId, keepHistory)
    this.emitEvent('chats:changed', { kind: 'character', characterId })
    return updated
  }

  async deleteCharacter(characterId: string): Promise<{ deleted: true; id: string }> {
    for (const runMap of this.activeRuns.values()) {
      const ctrl = runMap.get(characterId)
      if (ctrl) ctrl.abort()
    }
    await this.closeCharacterTab(characterId)
    const res = await this.store.delete(characterId)
    this.emitEvent('chats:changed', { kind: 'character', characterId, deleted: true })
    return res
  }

  async getModelsAndMeta(opts: {
    providerId?: ChatProviderId
    characterId?: string
    fetchModels?: boolean
    fresh?: boolean
  }): Promise<ProviderMetaSnapshot> {
    const char = opts.characterId ? this.store.get(opts.characterId) : null
    const providerId = (char?.providerId ?? opts.providerId) as ChatProviderId | undefined
    if (!providerId) {
      throw new Error('Provide providerId or characterId')
    }
    const adapter = getProviderById(providerId, this.adapters)
    if (!adapter) throw new Error(`未知的 AI 提供商: ${providerId}`)

    if (this._isFixtureProvider(providerId)) {
      return {
        ok: true,
        providerId,
        currentModel: char?.model || this.fixtureDriver.getCurrentModel(providerId, char?.id),
        models: this.fixtureDriver.getModels(providerId, char?.id),
        tools: this.fixtureDriver.getTools(providerId, char?.id, char?.tools),
        conversations: this.fixtureDriver.getConversations(providerId),
        supportsUpload: true,
        supportsTempChat: true,
        currentUrl: char?.sessionUrl || adapter.url,
        cached: false,
      }
    }

    if (!this._isTransportConnected()) throw new Error('Chrome 中继未连接')

    const fetchModels = opts.fetchModels ?? true
    const fresh = opts.fresh ?? false

    if (!char) {
      const cachedMeta = this.providerMetaCache.get(providerId)
      const cachedModels = this.providerModelsCache.get(providerId) || []
      if (
        !fresh &&
        cachedMeta &&
        Date.now() - cachedMeta.updatedAt < 45000 &&
        (!fetchModels || cachedModels.length > 0)
      ) {
        return {
          ok: true,
          providerId,
          currentModel: cachedMeta.currentModel || this.providerStates.get(providerId)?.currentModel || '',
          models: cachedModels,
          tools: cachedMeta.tools || [],
          conversations: cachedMeta.conversations || [],
          supportsUpload: Boolean(cachedMeta.supportsUpload),
          supportsTempChat: Boolean(cachedMeta.supportsTempChat),
          currentUrl: cachedMeta.currentUrl || adapter.url,
          cached: true,
        }
      }
    }

    const runWithTab = async (): Promise<ProviderMetaSnapshot> => {
      const tab = char
        ? await this._ensureCharacterTab(char, adapter)
        : await this._ensureProviderCheckTab(adapter)

      let meta: Record<string, any> = {}
      let models = this.providerModelsCache.get(providerId) || []

      if (this._isExt()) {
        meta = (await this.extBridge!.tabOp(tab.tabId!, 'extractMeta', { adapter })) || {}
        if (fetchModels && (adapter.modelTriggerSelectors?.length || adapter.modelTriggerTextRegex)) {
          const scraped = await this.extBridge!.tabOp(tab.tabId!, 'readModels', { adapter }).catch(() => [])
          if (Array.isArray(scraped) && scraped.length > 0) {
            models = scraped.map((m: any) => ({
              id: m.id,
              name: m.name,
              description: m.description || '',
              selected: Boolean(
                m.selected || (meta.currentModel && String(m.name).toLowerCase() === String(meta.currentModel).toLowerCase()),
              ),
              disabled: Boolean(m.disabled),
            }))
            this.providerModelsCache.set(providerId, models)
          }
        }
      } else {
        if (this.useHiddenTargets) {
          await this.cdp!.ensureHiddenActive(tab.sessionId!)
        }

        meta = (await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter))) || {}

        if (fetchModels && (adapter.modelTriggerSelectors?.length || adapter.modelTriggerTextRegex)) {
          const trigger = await this.cdp!.evaluate(
            tab.sessionId!,
            buildFindTriggerExpression(adapter.modelTriggerSelectors || [], adapter.modelTriggerTextRegex || ''),
          )
          if (trigger?.found) {
            const beforeLabels =
              (await this.cdp!.evaluate(tab.sessionId!, buildSnapshotVisibleLabelsExpression()).catch(() => [])) || []
            await this.cdp!.clickAt(tab.sessionId!, trigger.cx, trigger.cy).catch(() => {})
            await sleep(450)
            let scraped = await this.cdp!.evaluate(
              tab.sessionId!,
              buildReadOpenMenuOptionsExpression(adapter.modelOptionSelectors || []),
            )
            if (!Array.isArray(scraped) || scraped.length === 0) {
              scraped = await this.cdp!.evaluate(tab.sessionId!, buildDiffMenuOptionsExpression(beforeLabels))
            }
            if ((!Array.isArray(scraped) || scraped.length === 0) && trigger.selector) {
              await this.cdp!
                .evaluate(
                  tab.sessionId!,
                  `(() => {
                    const el = document.querySelector(${JSON.stringify(trigger.selector)});
                    if (!el) return;
                    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse', button: 0 }));
                    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
                    el.click();
                  })()`,
                )
                .catch(() => {})
              await sleep(500)
              scraped = await this.cdp!.evaluate(
                tab.sessionId!,
                buildReadOpenMenuOptionsExpression(adapter.modelOptionSelectors || []),
              )
              if (!Array.isArray(scraped) || scraped.length === 0) {
                scraped = await this.cdp!.evaluate(tab.sessionId!, buildDiffMenuOptionsExpression(beforeLabels))
              }
            }
            await this.cdp!.pressEscape(tab.sessionId!)
            await sleep(150)

            if (Array.isArray(scraped) && scraped.length > 0) {
              models = scraped.map((m: any) => ({
                id: m.id,
                name: m.name,
                description: m.description || '',
                selected: Boolean(
                  m.selected ||
                    (meta.currentModel && String(m.name).toLowerCase() === String(meta.currentModel).toLowerCase()),
                ),
                disabled: Boolean(m.disabled),
              }))
              this.providerModelsCache.set(providerId, models)
            }
          }
        }
      }

      this.providerMetaCache.set(providerId, { ...meta, updatedAt: Date.now() })
      const existing = this.providerStates.get(providerId)
      if (existing) {
        this.providerStates.set(
          providerId,
          this._makeProviderView(adapter, {
            authenticated: existing.authenticated,
            status: existing.status,
            statusDetail: existing.statusDetail,
            currentModel: meta.currentModel || existing.currentModel || '',
            tools: meta.tools || existing.tools || [],
            supportsUpload: meta.supportsUpload ?? existing.supportsUpload,
            supportsTempChat: meta.supportsTempChat ?? existing.supportsTempChat,
          }),
        )
      }

      return {
        ok: true,
        providerId,
        currentModel: meta.currentModel || existing?.currentModel || '',
        models,
        tools: meta.tools || [],
        conversations: meta.conversations || [],
        supportsUpload: Boolean(meta.supportsUpload),
        supportsTempChat: Boolean(meta.supportsTempChat),
        currentUrl: meta.currentUrl || adapter.url,
        cached: false,
      }
    }

    return char
      ? await this._withCharacterLock(char.id, runWithTab)
      : await this._withProviderCheckLock(providerId, runWithTab)
  }

  async switchCharacterModel(characterId: string, modelName: string): Promise<{
    ok: true
    characterId: string
    providerId: ChatProviderId
    currentModel: string
    model: string
    matched: string
  }> {
    const char = this.store.get(characterId)
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!adapter) throw new Error(`未知的 AI 提供商: ${char.providerId}`)
    if (!modelName || !String(modelName).trim()) throw new Error('model is required')

    if (this._isFixtureProvider(adapter.id)) {
      const res = this.fixtureDriver.switchModel(adapter.id, modelName, char.id)
      await this.store.update(characterId, { model: res.currentModel })
      this.emitEvent('chats:changed', { kind: 'character', characterId })
      return { ...res, characterId, model: res.currentModel }
    }

    if (!this._isTransportConnected()) throw new Error('Chrome 中继未连接')

    const result = await this._withCharacterLock(characterId, async () => {
      const tab = await this._ensureCharacterTab(char, adapter)
      let newModel = modelName
      let matched = modelName
      let meta: Record<string, any> = {}

      if (this._isExt()) {
        const res = await this._withFocusLock(() =>
          this.extBridge!.tabOp(tab.tabId!, 'switchModel', { adapter, modelName }),
        )
        newModel = res?.currentModel || res?.matched || modelName
        matched = res?.matched || modelName
        meta = { currentModel: newModel, tools: res?.tools }
      } else {
        if (this.useHiddenTargets) {
          await this.cdp!.ensureHiddenActive(tab.sessionId!)
        }

        const trigger = await this.cdp!.evaluate(
          tab.sessionId!,
          buildFindTriggerExpression(adapter.modelTriggerSelectors || [], adapter.modelTriggerTextRegex || ''),
        )
        if (!trigger?.found) {
          throw new Error(`${adapter.name} 当前页面未检测到模型切换入口`)
        }

        await this.cdp!.clickAt(tab.sessionId!, trigger.cx, trigger.cy).catch(() => {})
        await sleep(450)

        let clicked = await this.cdp!.evaluate(
          tab.sessionId!,
          buildClickOpenMenuOptionExpression(modelName, adapter.modelOptionSelectors || []),
        )
        if (!clicked?.clicked) {
          await this.cdp!
            .evaluate(tab.sessionId!, `(() => { const el = document.querySelector(${JSON.stringify(trigger.selector)}); el?.click(); })()`)
            .catch(() => {})
          await sleep(450)
          clicked = await this.cdp!.evaluate(
            tab.sessionId!,
            buildClickOpenMenuOptionExpression(modelName, adapter.modelOptionSelectors || []),
          )
        }
        if (!clicked?.clicked) {
          await this.cdp!.pressEscape(tab.sessionId!)
          throw new Error(`未在 ${adapter.name} 模型列表中找到「${modelName}」`)
        }

        if (Number.isFinite(clicked.cx) && Number.isFinite(clicked.cy)) {
          await sleep(120)
          await this.cdp!.clickAt(tab.sessionId!, clicked.cx, clicked.cy).catch(() => {})
        }
        await sleep(550)

        meta = (await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter))) || {}
        newModel = meta.currentModel || clicked.matched || modelName
        matched = clicked.matched || modelName
      }

      const cached = this.providerModelsCache.get(adapter.id)
      if (Array.isArray(cached)) {
        this.providerModelsCache.set(
          adapter.id,
          cached.map((m) => ({
            ...m,
            selected: m.name.toLowerCase() === newModel.toLowerCase(),
          })),
        )
      }

      return { currentModel: newModel, matched }
    })

    await this.store.update(characterId, { model: result.currentModel })
    this.emitEvent('chats:changed', { kind: 'character', characterId })
    return {
      ok: true,
      characterId,
      providerId: adapter.id,
      currentModel: result.currentModel,
      model: result.currentModel,
      matched: result.matched,
    }
  }

  async toggleCharacterTool(
    characterId: string,
    toolIdOrName: string,
    enabled?: boolean,
  ): Promise<{
    ok: true
    characterId: string
    providerId: ChatProviderId
    tool: string
    tools: ChatToolState[]
    activeTools: string[]
    currentModel: string
  }> {
    const char = this.store.get(characterId)
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!adapter) throw new Error(`未知的 AI 提供商: ${char.providerId}`)

    if (this._isFixtureProvider(adapter.id)) {
      const res = this.fixtureDriver.toggleTool(adapter.id, toolIdOrName, char.id, enabled, char.tools)
      const activeTools = res.tools.filter((t) => t.active).map((t) => t.id)
      await this.store.update(characterId, { tools: activeTools })
      this.emitEvent('chats:changed', { kind: 'character', characterId })
      return { ...res, characterId, activeTools }
    }

    if (!this._isTransportConnected()) throw new Error('Chrome 中继未连接')

    const result = await this._withCharacterLock(characterId, async () => {
      const tab = await this._ensureCharacterTab(char, adapter)
      let meta: Record<string, any> = {}
      let toolLabel = toolIdOrName

      const readCurrentActive = async (): Promise<boolean | undefined> => {
        const curMeta = this._isExt()
          ? await this.extBridge!.tabOp(tab.tabId!, 'extractMeta', { adapter }).catch(() => null)
          : await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter)).catch(() => null)
        const needle = toolIdOrName.trim().toLowerCase()
        const match = (curMeta?.tools || []).find(
          (t: any) =>
            String(t.id).toLowerCase() === needle || String(t.name).toLowerCase() === needle,
        )
        return match ? Boolean(match.active) : undefined
      }

      if (enabled !== undefined) {
        const current = await readCurrentActive()
        if (current === enabled) {
          const curMeta = this._isExt()
            ? await this.extBridge!.tabOp(tab.tabId!, 'extractMeta', { adapter }).catch(() => ({}))
            : await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter)).catch(() => ({}))
          return {
            toolLabel,
            tools: (curMeta?.tools || []) as ChatToolState[],
            currentModel: String(curMeta?.currentModel || ''),
          }
        }
      }

      if (this._isExt()) {
        const res = await this.extBridge!.tabOp(tab.tabId!, 'toggleTool', { adapter, toolIdOrName })
        toolLabel = res?.tool || toolIdOrName
        meta = { tools: res?.tools || [], currentModel: res?.currentModel || '' }
      } else {
        if (this.useHiddenTargets) {
          await this.cdp!.ensureHiddenActive(tab.sessionId!)
        }

        const needle = String(toolIdOrName || '').trim().toLowerCase()
        const toolCfg = (adapter.toolButtons || []).find(
          (t) =>
            t.id.toLowerCase() === needle ||
            t.name.toLowerCase() === needle ||
            (t.menuLabel && t.menuLabel.toLowerCase() === needle),
        )
        toolLabel = toolCfg?.name || toolIdOrName

        let activated = false
        const directSelectors = toolCfg?.selectors || []
        if (directSelectors.length > 0) {
          const btn = await this.cdp!.evaluate(tab.sessionId!, buildFindTriggerExpression(directSelectors))
          if (btn?.found) {
            await this.cdp!.clickAt(tab.sessionId!, btn.cx, btn.cy).catch(() => {})
            await sleep(350)
            activated = true
          }
        }

        if (!activated && adapter.toolMenuTriggerSelectors?.length) {
          const menuTrigger = await this.cdp!.evaluate(
            tab.sessionId!,
            buildFindTriggerExpression(adapter.toolMenuTriggerSelectors),
          )
          if (menuTrigger?.found) {
            await this.cdp!.clickAt(tab.sessionId!, menuTrigger.cx, menuTrigger.cy).catch(() => {})
            await sleep(450)
            const label = toolCfg?.menuLabel || toolCfg?.name || toolIdOrName
            const clicked = await this.cdp!.evaluate(tab.sessionId!, buildClickOpenMenuOptionExpression(label))
            if (clicked?.clicked) {
              activated = true
              await sleep(350)
            } else {
              await this.cdp!.pressEscape(tab.sessionId!)
            }
          }
        }

        if (!activated) {
          throw new Error(`${adapter.name} 当前未找到功能「${toolIdOrName}」`)
        }

        meta = (await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter))) || {}
      }

      return {
        toolLabel,
        tools: (meta.tools || []) as ChatToolState[],
        currentModel: String(meta.currentModel || char.model || ''),
      }
    })

    const activeTools = result.tools.filter((t) => t.active).map((t) => t.id)
    await this.store.update(characterId, { tools: activeTools })
    this.emitEvent('chats:changed', { kind: 'character', characterId })
    return {
      ok: true,
      characterId,
      providerId: adapter.id,
      tool: result.toolLabel,
      tools: result.tools,
      activeTools,
      currentModel: result.currentModel,
    }
  }

  async getChromeSessions(providerId: ChatProviderId, refresh = false): Promise<{
    ok: true
    providerId: ChatProviderId
    currentModel: string
    sessions: ChatChromeConversation[]
    conversations: ChatChromeConversation[]
  }> {
    const meta = await this.getModelsAndMeta({
      providerId,
      fetchModels: false,
      fresh: refresh,
    })
    return {
      ok: true,
      providerId,
      currentModel: meta.currentModel,
      sessions: meta.conversations,
      conversations: meta.conversations,
    }
  }

  async openChromeConversation(opts: {
    providerId: ChatProviderId
    url?: string
    title?: string
    characterId?: string
    name?: string
    avatar?: string
    character?: string
    avatarStyle?: string
  }): Promise<{
    ok: true
    character: ChatCharacter
    importedMessages: number
    url: string
  }> {
    const adapter = getProviderById(opts.providerId, this.adapters)
    if (!adapter) throw new Error(`未知的 AI 提供商: ${opts.providerId}`)

    const validatedUrl =
      typeof opts.url === 'string' && opts.url.trim().length > 0
        ? validateProviderUrl(adapter, opts.url)
        : undefined

    let targetChar = opts.characterId ? this.store.get(opts.characterId) : null
    if (targetChar && targetChar.providerId !== opts.providerId) {
      throw new Error(`角色 ${targetChar.name} 绑定的是 ${targetChar.providerId}，无法导入 ${opts.providerId} 会话`)
    }

    const scrapeResult = await (async () => {
      if (this._isFixtureProvider(opts.providerId)) {
        return this.fixtureDriver.openConversation(opts.providerId, {
          url: validatedUrl,
          title: opts.title,
        })
      }
      if (!this._isTransportConnected()) throw new Error('Chrome 中继未连接')

      const runScrape = async (tab: WarmTab) => {
        if (this._isExt()) {
          if (validatedUrl) {
            await this.extBridge!.navigateTab(tab.tabId!, validatedUrl, { waitMs: 1100 })
          } else if (opts.title) {
            const clicked = await this.extBridge!.tabOp(tab.tabId!, 'clickConversation', {
              adapter,
              title: opts.title,
            })
            if (!clicked?.clicked) throw new Error(`未在 ${adapter.name} 侧边栏找到会话「${opts.title}」`)
            await sleep(1400)
          } else {
            throw new Error('url or title is required')
          }
        } else {
          if (this.useHiddenTargets) {
            await this.cdp!.ensureHiddenActive(tab.sessionId!)
          }
          if (validatedUrl) {
            await this.cdp!.navigate(tab.sessionId!, validatedUrl, { waitMs: 1100 })
            if (this.useHiddenTargets) {
              await this.cdp!.ensureHiddenActive(tab.sessionId!)
            }
          } else if (opts.title) {
            const clicked = await this.cdp!.evaluate(
              tab.sessionId!,
              buildClickConversationByTitleExpression(adapter, opts.title),
            )
            if (!clicked?.clicked) {
              throw new Error(`未在 ${adapter.name} 侧边栏找到会话「${opts.title}」`)
            }
            await sleep(1500)
          } else {
            throw new Error('url or title is required')
          }
        }

        let rawMessages: Array<{ role?: string; text?: string }> = []
        const deadline = Date.now() + 4500
        while (Date.now() < deadline) {
          rawMessages = this._isExt()
            ? (await this.extBridge!.tabOp(tab.tabId!, 'extractHistory', { adapter }).catch(() => [])) || []
            : (await this.cdp!.evaluate(tab.sessionId!, buildExtractHistoryMessagesExpression(adapter))) || []
          if (rawMessages.length > 0) break
          await sleep(350)
        }

        const messages = rawMessages
          .map((m) => ({
            role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
            text:
              m.role === 'assistant'
                ? cleanExtractedText(m.text || '')
                : (m.text || '').replace(/^(?:你说[：:\s]*|You said[：:\s]*|You\n+)/i, '').trim(),
          }))
          .filter((m) => m.text.length > 0)

        const meta = this._isExt()
          ? (await this.extBridge!.tabOp(tab.tabId!, 'extractMeta', { adapter }).catch(() => ({}))) || {}
          : (await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter))) || {}

        return {
          ok: true as const,
          providerId: opts.providerId,
          url: String(meta.currentUrl || validatedUrl || adapter.url),
          title: opts.title || adapter.name,
          currentModel: String(meta.currentModel || ''),
          messages,
        }
      }

      if (targetChar) {
        return await this._withCharacterLock(targetChar.id, async () => {
          const tab = await this._ensureCharacterTab(targetChar!, adapter)
          return await runScrape(tab)
        })
      }
      return await this._withProviderCheckLock(opts.providerId, async () => {
        const tab = await this._ensureProviderCheckTab(adapter)
        return await runScrape(tab)
      })
    })()

    const now = new Date().toISOString()
    const importedRounds: ChatRound[] = []
    for (const msg of scrapeResult.messages) {
      if (msg.role === 'user') {
        importedRounds.push({
          id: `cr_${randomUUID()}`,
          prompt: msg.text,
          attachments: [],
          assistantText: '',
          status: 'done',
          model: scrapeResult.currentModel || undefined,
          sessionUrl: scrapeResult.url,
          createdAt: now,
          updatedAt: now,
        })
      } else {
        const prev = importedRounds[importedRounds.length - 1]
        if (prev && !prev.assistantText) {
          prev.assistantText = msg.text
        } else {
          importedRounds.push({
            id: `cr_${randomUUID()}`,
            prompt: '',
            attachments: [],
            assistantText: msg.text,
            status: 'done',
            model: scrapeResult.currentModel || undefined,
            sessionUrl: scrapeResult.url,
            createdAt: now,
            updatedAt: now,
          })
        }
      }
    }

    if (targetChar) {
      targetChar = await this.store.replaceImportedRounds(
        targetChar.id,
        importedRounds,
        scrapeResult.url,
        scrapeResult.currentModel || undefined,
      )
    } else {
      targetChar = await this.store.create({
        name: opts.name?.trim() || scrapeResult.title || adapter.name,
        providerId: opts.providerId,
        avatar: opts.avatar,
        character: opts.character,
        avatarStyle: opts.avatarStyle,
        model: scrapeResult.currentModel || undefined,
        sessionUrl: scrapeResult.url,
        rounds: importedRounds,
      })
    }

    this.emitEvent('chats:changed', { kind: 'character', characterId: targetChar.id })
    return {
      ok: true,
      character: targetChar,
      importedMessages: scrapeResult.messages.length,
      url: scrapeResult.url,
    }
  }

  private _recordStreamEvent(runId: string, event: ChatsStreamEvent): void {
    const buf = this.runBuffers.get(runId)
    if (buf) {
      buf.events.push(event)
      if (buf.events.length > 1000) {
        buf.events.splice(0, buf.events.length - 1000)
      }
      if (event.event === 'complete') {
        buf.status = event.aborted ? 'aborted' : 'completed'
      }
    }
    this.emitEvent('chats:stream', event)
  }

  getFollowSnapshot(opts: { runId?: string; characterId?: string }): ChatsFollowSnapshot {
    let targetBuffer: RunBuffer | undefined
    if (opts.runId) {
      targetBuffer = this.runBuffers.get(opts.runId)
    } else if (opts.characterId) {
      const candidates = [...this.runBuffers.values()]
        .filter((b) => b.characterIds.includes(opts.characterId!))
        .sort((a, b) => b.createdAt - a.createdAt)
      targetBuffer = candidates.find((b) => b.status === 'running') ?? candidates[0]
    }

    const character = opts.characterId ? this.store.getOptional(opts.characterId) ?? undefined : undefined
    if (!targetBuffer) {
      return {
        following: { ...(opts.runId ? { runId: opts.runId } : {}), ...(opts.characterId ? { characterId: opts.characterId } : {}) },
        active: false,
        status: 'idle',
        events: [],
        ...(character ? { character } : {}),
      }
    }

    const singleCharacterFollow = Boolean(opts.characterId && !opts.runId)
    const events = opts.characterId
      ? targetBuffer.events.filter((ev) =>
          singleCharacterFollow
            ? ev.characterId === opts.characterId
            : !ev.characterId || ev.characterId === opts.characterId || ev.event === 'complete',
        )
      : [...targetBuffer.events]

    const charFinished =
      singleCharacterFollow &&
      events.some(
        (ev) => ev.characterId === opts.characterId && (ev.event === 'done' || ev.event === 'error'),
      )

    return {
      following: {
        runId: targetBuffer.runId,
        ...(opts.characterId ? { characterId: opts.characterId } : {}),
      },
      active: targetBuffer.status === 'running' && !charFinished,
      status: charFinished && targetBuffer.status === 'running' ? 'completed' : targetBuffer.status,
      events,
      ...(character ? { character } : {}),
    }
  }

  stopRun(opts: { runId?: string; characterId?: string } = {}): {
    ok: true
    stoppedRunIds: string[]
    stoppedCharacterIds: string[]
  } {
    const stoppedRunIds = new Set<string>()
    const stoppedCharacterIds = new Set<string>()

    for (const [runId, charMap] of this.activeRuns.entries()) {
      if (opts.runId && runId !== opts.runId) continue
      for (const [charId, ctrl] of charMap.entries()) {
        if (opts.characterId && charId !== opts.characterId) continue
        if (!ctrl.signal.aborted) {
          ctrl.abort()
          stoppedRunIds.add(runId)
          stoppedCharacterIds.add(charId)
          this._triggerRemoteStop(charId).catch(() => {})
        }
      }
    }

    return {
      ok: true,
      stoppedRunIds: [...stoppedRunIds],
      stoppedCharacterIds: [...stoppedCharacterIds],
    }
  }

  private async _triggerRemoteStop(characterId: string): Promise<void> {
    const char = this.store.getOptional(characterId)
    if (!char || this._isFixtureProvider(char.providerId)) return
    const tab = this.characterTabs.get(characterId)
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!tab || !adapter || !this._isTransportConnected()) return

    if (this._isExt()) {
      await this.extBridge!.tabOp(tab.tabId!, 'stopGenerating', { adapter }).catch(() => {})
    } else if (tab.sessionId) {
      await this.cdp!.evaluate(tab.sessionId, buildClickStopExpression(adapter)).catch(() => {})
    }
  }

  async sendToCharacters(opts: {
    characterIds: string[]
    prompt: string
    attachments?: string[]
    newChat?: boolean
    model?: string
    tools?: string[]
    async?: boolean
  }): Promise<ChatsSendResponse> {
    const uniqueIds = [...new Set(opts.characterIds)]
    if (uniqueIds.length === 0) throw new Error('characterIds must be non-empty')

    const characters = uniqueIds.map((id) => this.store.get(id))
    const resolvedAttachments: ChatAttachmentDescriptor[] = []
    for (const ref of opts.attachments ?? []) {
      const staged = resolveStagedAttachment(ref, this.config.attachmentsDir)
      const stat = await fs.stat(staged.fullPath)
      resolvedAttachments.push({
        id: staged.id,
        name: staged.name,
        storedName: staged.storedName,
        path: staged.fullPath,
        mimeType: staged.mimeType,
        size: stat.size,
        url: `/api/chats-attachments/${encodeURIComponent(staged.storedName)}`,
        isImage: staged.mimeType.startsWith('image/'),
      })
    }

    const promptText = typeof opts.prompt === 'string' ? opts.prompt : ''
    if (!promptText.trim() && resolvedAttachments.length === 0) {
      throw new Error('prompt or attachments is required')
    }

    const runId = `crun_${randomUUID()}`
    const roundIds: Record<string, string> = {}
    const runControllers = new Map<string, AbortController>()
    this.activeRuns.set(runId, runControllers)
    this.runBuffers.set(runId, {
      runId,
      characterIds: uniqueIds,
      status: 'running',
      events: [],
      createdAt: Date.now(),
    })

    // Prune old run buffers (>100)
    if (this.runBuffers.size > 100) {
      const oldest = [...this.runBuffers.entries()]
        .filter(([, b]) => b.status !== 'running')
        .sort((a, b) => a[1].createdAt - b[1].createdAt)
      for (const [oldId] of oldest.slice(0, this.runBuffers.size - 100)) {
        this.runBuffers.delete(oldId)
      }
    }

    const now = new Date().toISOString()
    for (const char of characters) {
      const roundId = `cr_${randomUUID()}`
      roundIds[char.id] = roundId
      runControllers.set(char.id, new AbortController())
      const round: ChatRound = {
        id: roundId,
        prompt: promptText,
        attachments: resolvedAttachments,
        assistantText: '',
        status: 'streaming',
        model: opts.model || char.model,
        tools: opts.tools ?? char.tools,
        createdAt: now,
        updatedAt: now,
      }
      await this.store.appendRound(char.id, round)
      if (opts.newChat) {
        await this.store.update(char.id, { sessionUrl: null })
      }
    }
    this.emitEvent('chats:changed', { kind: 'rounds', characterIds: uniqueIds, runId })

    const executeAll = async (): Promise<ChatsSendRunResult[]> => {
      let completedCount = 0
      let failedCount = 0
      let anyAborted = false

      const settled = await Promise.allSettled(
        characters.map(async (char): Promise<ChatsSendRunResult> => {
          const roundId = roundIds[char.id]
          const ctrl = runControllers.get(char.id)!
          const startedAt = Date.now()
          const adapter = getProviderById(char.providerId, this.adapters)

          this._recordStreamEvent(runId, {
            runId,
            characterId: char.id,
            roundId,
            providerId: char.providerId,
            event: 'start',
            timestamp: startedAt,
          })

          if (!adapter) {
            failedCount++
            const errMsg = `未知的 AI 提供商: ${char.providerId}`
            await this.store.updateRound(char.id, roundId, { status: 'error', error: errMsg }).catch(() => {})
            this._recordStreamEvent(runId, {
              runId,
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              event: 'error',
              error: errMsg,
            })
            return { characterId: char.id, roundId, providerId: char.providerId, ok: false, error: errMsg }
          }

          let latestText = ''
          try {
            const result = await this._withCharacterLock(char.id, async () => {
              const latestChar = this.store.get(char.id)
              if (this._isFixtureProvider(adapter.id)) {
                return await this.fixtureDriver.runPrompt({
                  character: latestChar,
                  prompt: promptText,
                  attachments: resolvedAttachments,
                  newChat: Boolean(opts.newChat),
                  model: opts.model,
                  tools: opts.tools,
                  signal: ctrl.signal,
                  onStatus: (phase) => {
                    this._recordStreamEvent(runId, {
                      runId,
                      characterId: char.id,
                      roundId,
                      providerId: char.providerId,
                      event: 'status',
                      phase,
                    })
                  },
                  onChunk: (delta, fullText) => {
                    latestText = fullText
                    this._recordStreamEvent(runId, {
                      runId,
                      characterId: char.id,
                      roundId,
                      providerId: char.providerId,
                      event: 'chunk',
                      delta,
                      fullText,
                    })
                  },
                })
              }

              return await this._runCharacterPrompt(latestChar, adapter, promptText, {
                newChat: Boolean(opts.newChat),
                attachments: resolvedAttachments,
                expectedUrl: opts.newChat ? '' : (latestChar.sessionUrl || ''),
                signal: ctrl.signal,
                onStatus: (phase) => {
                  this._recordStreamEvent(runId, {
                    runId,
                    characterId: char.id,
                    roundId,
                    providerId: char.providerId,
                    event: 'status',
                    phase,
                  })
                },
                onChunk: (delta, fullText) => {
                  latestText = fullText
                  this._recordStreamEvent(runId, {
                    runId,
                    characterId: char.id,
                    roundId,
                    providerId: char.providerId,
                    event: 'chunk',
                    delta,
                    fullText,
                  })
                },
              })
            })

            const latencyMs = Date.now() - startedAt
            completedCount++
            await this.store.updateRound(
              char.id,
              roundId,
              {
                status: 'done',
                assistantText: result.fullText,
                sessionUrl: result.currentUrl || null,
                latencyMs,
              },
              result.currentUrl || char.sessionUrl || null,
            )
            this._recordStreamEvent(runId, {
              runId,
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              event: 'done',
              fullText: result.fullText,
              currentUrl: result.currentUrl || '',
              latencyMs,
            })
            this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
            return {
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              ok: true,
              fullText: result.fullText,
              sessionUrl: result.currentUrl || null,
              latencyMs,
            }
          } catch (err) {
            const aborted = ctrl.signal.aborted
            if (aborted) anyAborted = true
            failedCount++
            const errMsg = (err as Error)?.message || String(err)
            await this.store
              .updateRound(char.id, roundId, {
                status: aborted ? 'interrupted' : 'error',
                assistantText: latestText,
                error: errMsg,
              })
              .catch(() => {})
            this._recordStreamEvent(runId, {
              runId,
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              event: 'error',
              error: errMsg,
            })
            this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
            return {
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              ok: false,
              error: errMsg,
              aborted,
            }
          }
        }),
      )

      this.activeRuns.delete(runId)
      this._recordStreamEvent(runId, {
        runId,
        event: 'complete',
        completedCount,
        failedCount,
        ...(anyAborted ? { aborted: true } : {}),
      })

      return settled.map((item, idx) =>
        item.status === 'fulfilled'
          ? item.value
          : {
              characterId: characters[idx].id,
              roundId: roundIds[characters[idx].id],
              providerId: characters[idx].providerId,
              ok: false,
              error: item.reason instanceof Error ? item.reason.message : String(item.reason),
            },
      )
    }

    if (opts.async) {
      void executeAll().catch((err) => {
        this.logger.error?.('[chats] Background sendToCharacters failed:', err)
      })
      return { runId, roundIds, results: [] }
    }

    const results = await executeAll()
    return { runId, roundIds, results }
  }

  private async _runCharacterPrompt(
    character: ChatCharacter,
    adapter: ProviderAdapter,
    prompt: string,
    opts: {
      newChat: boolean
      attachments: ChatAttachmentDescriptor[]
      expectedUrl: string
      signal: AbortSignal
      onStatus: (phase: string) => void
      onChunk: (delta: string, fullText: string) => void
    },
  ): Promise<{ fullText: string; currentUrl: string }> {
    const checkAborted = () => {
      if (opts.signal.aborted) {
        throw new Error('Stopped by user')
      }
    }

    checkAborted()
    if (!this._isTransportConnected()) {
      throw new Error('Chrome 中继未连接，请先加载 Aexus Bot Chrome 扩展')
    }

    const useExt = this._isExt()
    let extDisconnected = false
    let rejectDisconnect: ((err: Error) => void) | null = null
    const disconnectPromise = useExt
      ? new Promise<never>((_resolve, reject) => {
          rejectDisconnect = reject
        })
      : null
    disconnectPromise?.catch(() => {})

    const onExtDisconnected = () => {
      if (extDisconnected) return
      extDisconnected = true
      rejectDisconnect?.(new Error('Chrome Extension disconnected'))
    }
    if (useExt && this.extBridge) {
      if (!this.extBridge.connected) {
        onExtDisconnected()
      } else {
        this.extBridge.once('disconnected', onExtDisconnected)
      }
    }

    const checkActive = () => {
      checkAborted()
      if (useExt && (extDisconnected || !this.extBridge?.connected)) {
        throw new Error('Chrome Extension disconnected')
      }
    }

    const raceActive = async <T>(p: Promise<T>): Promise<T> => {
      checkActive()
      return disconnectPromise ? await Promise.race([p, disconnectPromise]) : await p
    }

    const sleepActive = async (ms: number): Promise<void> => {
      checkActive()
      if (!disconnectPromise) {
        await sleep(ms)
        checkActive()
        return
      }
      let timer: ReturnType<typeof setTimeout> | null = null
      const timerPromise = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
      })
      try {
        await Promise.race([timerPromise, disconnectPromise])
      } finally {
        if (timer) clearTimeout(timer)
      }
      checkActive()
    }

    try {
      const tab = await raceActive(this._ensureCharacterTab(character, adapter))
      const { sessionId, tabId } = tab

      const inspectNow = async () =>
        useExt
          ? await raceActive(this.extBridge!.tabOp(tabId!, 'inspectPage', { adapter }))
          : await this.cdp!.evaluate(sessionId!, buildPageInspectExpression(adapter))

      const snapNow = async () =>
        useExt
          ? await raceActive(this.extBridge!.tabOp(tabId!, 'responseSnapshot', { adapter }))
          : await this.cdp!.evaluate(sessionId!, buildResponseSnapshotExpression(adapter))

      const navNow = async (url: string, waitMs = 800) => {
        if (useExt) {
          await raceActive(this.extBridge!.navigateTab(tabId!, url, { waitMs }))
        } else {
          await this.cdp!.navigate(sessionId!, url, { waitMs })
          if (this.useHiddenTargets) await this.cdp!.ensureHiddenActive(sessionId!)
        }
      }

      const getUrlNow = async (): Promise<string> =>
        useExt
          ? (await raceActive(this.extBridge!.tabOp(tabId!, 'getUrl', {})).catch((err) => {
              checkActive()
              throw err
            })) || ''
          : (await this.cdp!.evaluate(sessionId!, 'location.href').catch(() => '')) || ''

      const normUrl = (u: string) => String(u || '').split('?')[0].split('#')[0].replace(/\/+$/, '')

      checkActive()
      if (opts.newChat) {
        const currentInfo = await inspectNow().catch((err) => {
          checkActive()
          return null
        })
        const currentSnap = await snapNow().catch((err) => {
          checkActive()
          return null
        })
        const targetUrl = normUrl(adapter.newChatUrl || adapter.url)
        const currentUrl = normUrl(currentInfo?.url || '')
        const alreadyFresh =
          Boolean(currentInfo?.hasInput) &&
          (currentSnap?.count ?? 0) === 0 &&
          currentUrl === targetUrl

        if (!alreadyFresh) {
          await navNow(adapter.newChatUrl || adapter.url, 750)
          const navDeadline = Date.now() + 6000
          let readyCheck = await inspectNow()
          while (!readyCheck?.hasInput && !readyCheck?.hasLoginPrompt && !isChallengePage(readyCheck || {}) && Date.now() < navDeadline) {
            await sleepActive(300)
            readyCheck = await inspectNow().catch((err) => {
              checkActive()
              return readyCheck
            })
          }
        }
      } else if (opts.expectedUrl && /^https?:\/\//i.test(opts.expectedUrl)) {
        const curHref = await getUrlNow().catch(() => '')
        checkActive()
        if (normUrl(curHref) !== normUrl(opts.expectedUrl)) {
          opts.onStatus('正在切回对应会话…')
          await navNow(opts.expectedUrl, 900)
          const navDeadline = Date.now() + 5000
          let readyCheck = await inspectNow()
          while (!readyCheck?.hasInput && !readyCheck?.hasLoginPrompt && Date.now() < navDeadline) {
            await sleepActive(300)
            readyCheck = await inspectNow().catch((err) => {
              checkActive()
              return readyCheck
            })
          }
        }
      }

      checkActive()
      const pageInfo = await inspectNow()
      if (isChallengePage(pageInfo || {})) {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: false,
            status: 'challenge_blocked',
            statusDetail: '站点安全验证拦截（已自动跳过）',
          }),
        )
        throw new Error('站点安全验证拦截（已自动跳过）')
      }
      if (!pageInfo?.hasInput) {
        throw new Error(
          pageInfo?.hasLoginPrompt
            ? `${adapter.name} 未登录，请先在 Chrome 中登录`
            : `${adapter.name} 输入框未就绪`,
        )
      }

      const beforeSnap = await snapNow()
      const beforeCount = beforeSnap?.count ?? 0
      const beforeLastText = beforeSnap?.lastText ?? ''

      const effectivePrompt =
        (prompt && prompt.trim()) ||
        (opts.attachments.length > 0 ? '请查看并分析我发送的附件内容。' : '')

      checkActive()
      if (useExt) {
        const filesPayload: Array<{ name: string; mimeType: string; base64: string }> = []
        for (const item of opts.attachments) {
          try {
            const data = await fs.readFile(item.path)
            if (data.length <= 20 * 1024 * 1024) {
              filesPayload.push({
                name: item.name,
                mimeType: guessMimeType(item.path, item.mimeType),
                base64: data.toString('base64'),
              })
            }
          } catch {}
        }
        if (filesPayload.length > 0) {
          opts.onStatus('正在上传附件…')
        }
        const submitRes = await raceActive(
          this._withFocusLock(() =>
            this.extBridge!.tabOp(
              tabId!,
              'injectAndSubmit',
              { adapter, prompt: effectivePrompt, files: filesPayload },
              30000,
            ),
          ),
        )
        if (submitRes?.remainingTextLen > 0 && effectivePrompt) {
          await sleepActive(500)
          await raceActive(
            this._withFocusLock(() =>
              this.extBridge!.tabOp(
                tabId!,
                'injectAndSubmit',
                { adapter, prompt: effectivePrompt, files: [] },
                20000,
              ),
            ),
          ).catch((err) => {
            checkActive()
          })
        }
      } else {
        const runInjectAndSubmit = async () => {
          if (this.useHiddenTargets) {
            await this.cdp!.ensureHiddenActive(sessionId!)
          } else {
            await this.cdp!.send('Page.bringToFront', {}, sessionId!).catch(() => {})
          }

          if (opts.attachments.length > 0) {
            opts.onStatus('正在上传附件…')
            await uploadAttachmentsToTab(this.cdp!, sessionId!, adapter, opts.attachments)
          }

          const focusRes = await this.cdp!.evaluate(sessionId!, buildFocusInputExpression(adapter))
          if (!focusRes?.ok) {
            throw new Error(focusRes?.error || '无法聚焦输入框')
          }

          if (Number.isFinite(focusRes.cx) && Number.isFinite(focusRes.cy)) {
            await this.cdp!.clickAt(sessionId!, focusRes.cx, focusRes.cy).catch(() => {})
            await sleep(70)
          }

          if (effectivePrompt) {
            if (focusRes.isContentEditable) {
              await this.cdp!.insertText(sessionId!, effectivePrompt).catch(() => {})
              await sleep(140)
              const readBack = await this.cdp!.evaluate(sessionId!, buildReadInputValueExpression(adapter))
              if (!readBack?.length) {
                await this.cdp!.evaluate(
                  sessionId!,
                  buildInjectContentEditableExpression(adapter, effectivePrompt),
                )
                await sleep(180)
              }
            } else {
              await this.cdp!.evaluate(sessionId!, buildSetInputValueExpression(adapter, effectivePrompt))
              await sleep(140)
              const readBack = await this.cdp!.evaluate(sessionId!, buildReadInputValueExpression(adapter))
              if (!readBack?.length) {
                await this.cdp!.insertText(sessionId!, effectivePrompt).catch(() => {})
                await sleep(180)
              }
            }
          }

          if (opts.attachments.length > 0) {
            const uploadWaitDeadline = Date.now() + 9000
            await sleep(700)
            while (Date.now() < uploadWaitDeadline) {
              checkActive()
              const stillUploading = await this.cdp!
                .evaluate(
                  sessionId!,
                  `(() => {
                    const body = (document.body?.innerText || '').slice(-1200);
                    if (/Uploading…|Uploading\\.\\.\\.|正在上传|上传中/.test(body)) return true;
                    const pendingBtn = document.querySelector('button[aria-label*="when the upload finishes" i], button[aria-label*="上传中"]');
                    return Boolean(pendingBtn);
                  })()`,
                )
                .catch(() => false)
              if (!stillUploading) break
              await sleep(400)
            }
          }

          await this._submitPrompt(sessionId!, adapter, effectivePrompt)
          await sleep(150)
        }

        if (this.useHiddenTargets) {
          await runInjectAndSubmit()
        } else {
          await this._withFocusLock(runInjectAndSubmit)
        }
      }

      const pollIntervalMs = 90
      const baseFirstTokenTimeout = adapter.firstTokenTimeoutMs ?? 45000
      const firstTokenTimeoutMs = opts.attachments.length > 0 ? Math.max(baseFirstTokenTimeout, 65000) : baseFirstTokenTimeout
      const totalTimeoutMs = adapter.totalTimeoutMs ?? 140000
      const stableAfterStopMs = 1150
      const stableWithoutStopMs = 2300
      const maxIdleAfterTextMs = 8000

      const streamStart = Date.now()
      let lastFullText = ''
      let lastPhase = ''
      let lastChangeAt = streamStart
      let sawNewResponse = false
      let sawGenerating = false

      const finishWithUrl = async (text: string) => {
        const currentUrl = await getUrlNow().catch((err) => {
          checkActive()
          return ''
        })
        return { fullText: text, currentUrl }
      }

      while (true) {
        await sleepActive(pollIntervalMs)

        const now = Date.now()
        const elapsed = now - streamStart

        const snap = await snapNow()
        if (snap?.isGenerating) sawGenerating = true

        if (!sawNewResponse && snap?.livePhase && snap.livePhase !== lastPhase) {
          lastPhase = snap.livePhase
          opts.onStatus(lastPhase)
        }

        const hasNewNode = (snap?.count ?? 0) > beforeCount
        const sameNodeChanged =
          (snap?.count ?? 0) === beforeCount &&
          beforeCount > 0 &&
          (snap?.lastText ?? '') !== beforeLastText

        if (hasNewNode || sameNodeChanged) {
          const cleaned = cleanExtractedText(snap.lastText || '')
          if (cleaned) {
            sawNewResponse = true
            if (cleaned !== lastFullText) {
              const delta = computeDelta(lastFullText, cleaned)
              lastFullText = cleaned
              lastChangeAt = now
              if (delta) {
                opts.onChunk(delta, lastFullText)
              }
            }
          }
        }

        const trimmedTail = lastFullText.trim()
        const looksComplete =
          trimmedTail.length <= 24 ||
          /[。！？.!?"'”’）)\]`\n]$/.test(trimmedTail)
        const baseStableMs = sawGenerating ? stableAfterStopMs : stableWithoutStopMs
        const requiredStableMs = looksComplete ? baseStableMs : baseStableMs + 2200
        if (
          sawNewResponse &&
          lastFullText.length > 0 &&
          ((!snap?.isGenerating && now - lastChangeAt >= requiredStableMs) ||
            now - lastChangeAt >= maxIdleAfterTextMs)
        ) {
          return await finishWithUrl(lastFullText)
        }

        if (!sawNewResponse && elapsed > firstTokenTimeoutMs) {
          const check = await inspectNow().catch((err) => {
            checkActive()
            return {}
          })
          if (isChallengePage(check || {})) {
            throw new Error('站点安全验证拦截（已自动跳过）')
          }
          throw new Error(`${adapter.name} 响应超时（未检测到新回复）`)
        }

        if (elapsed > totalTimeoutMs) {
          if (lastFullText.length > 0) {
            return await finishWithUrl(lastFullText)
          }
          throw new Error(`${adapter.name} 生成超时`)
        }
      }
    } finally {
      if (useExt && this.extBridge) {
        this.extBridge.off('disconnected', onExtDisconnected)
      }
    }
  }

  private async _waitForAndClickSend(
    sessionId: string,
    adapter: ProviderAdapter,
    maxWaitMs = 1500,
    expectedPrompt = '',
  ): Promise<boolean> {
    const snippet = (expectedPrompt || '').trim().slice(0, 8)
    const deadline = Date.now() + maxWaitMs
    while (Date.now() < deadline) {
      const res = await this.cdp!.evaluate(sessionId, buildClickSendExpression(adapter))
      if (res?.clicked) {
        await sleep(400)
        const after = await this.cdp!.evaluate(sessionId, buildReadInputValueExpression(adapter))
        const stillHasPrompt =
          (after?.length ?? 0) > 0 && (!snippet || String(after?.text || '').includes(snippet))
        if (stillHasPrompt && Number.isFinite(res.cx) && Number.isFinite(res.cy)) {
          await this.cdp!.clickAt(sessionId, res.cx, res.cy).catch(() => {})
          await sleep(250)
        }
        return true
      }
      await sleep(120)
    }
    return false
  }

  private async _submitPrompt(sessionId: string, adapter: ProviderAdapter, expectedPrompt = ''): Promise<void> {
    const snippet = (expectedPrompt || '').trim().slice(0, 8)
    const stillHasText = async () => {
      const after = await this.cdp!.evaluate(sessionId, buildReadInputValueExpression(adapter))
      return Boolean((after?.length ?? 0) > 0 && (!snippet || String(after?.text || '').includes(snippet)))
    }

    const mode = adapter.submitMode || 'button_or_enter'
    if (mode === 'cmd_enter_or_button') {
      const clicked = await this._waitForAndClickSend(sessionId, adapter, 1200, expectedPrompt)
      if (!clicked) {
        await this.cdp!.pressEnter(sessionId, { modifiers: 4 })
      }
      return
    }

    if (mode === 'enter_or_button') {
      await this.cdp!.pressEnter(sessionId)
      await sleep(300)
      if (await stillHasText()) {
        const clicked = await this._waitForAndClickSend(sessionId, adapter, 1000, expectedPrompt)
        if (!clicked) {
          await this.cdp!.evaluate(sessionId, buildDispatchEnterExpression(adapter))
        }
      }
      return
    }

    const clicked = await this._waitForAndClickSend(sessionId, adapter, 1500, expectedPrompt)
    if (!clicked) {
      await this.cdp!.pressEnter(sessionId)
      await sleep(250)
      if (await stillHasText()) {
        await this.cdp!.evaluate(sessionId, buildDispatchEnterExpression(adapter))
      }
    } else if (await stillHasText()) {
      await this.cdp!.pressEnter(sessionId)
      await sleep(150)
      if (await stillHasText()) {
        await this.cdp!.evaluate(sessionId, buildDispatchEnterExpression(adapter))
      }
    }
  }
}
