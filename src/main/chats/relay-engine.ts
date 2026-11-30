import { watchRelayResponse } from './response-watch'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { cachedComposerChoices, discardComposerChoices, saveComposerChoices } from './composer-cache'
import { MacAxRelay } from './mac-ax'
import { atomicJson, readJson } from '../atomic-file'
import type {
  ChatAttachmentDescriptor,
  ChatCharacter,
  ChatChromeConversation,
  ChatComposerChoice,
  ChatComposerTrigger,
  ChatProviderId,
  ChatProviderModelOption,
  ChatProviderView,
  ChatRound,
  ChatTransportMode,
  ChatTransportTrace,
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
  ResponseSnapshotResult,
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

type ChromeConversationTarget = { providerId: ChatProviderId; url?: string; title?: string; characterId?: string }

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
  private readonly macAx = new MacAxRelay()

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
  private readonly submittedSignals = new WeakSet<AbortSignal>()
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
      this.extBridge.on('extension-update', () => this.emitEvent('chats:changed', { kind: 'providers' }))
      this.extBridge.on('tab-closed', (tabId: number) => {
        for (const tabs of [this.characterTabs, this.providerCheckTabs]) {
          for (const [id, tab] of tabs) if (tab.tabId === tabId) tabs.delete(id)
        }
      })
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
    for (const adapter of this.adapters) {
      if (this._isFixtureProvider(adapter.id)) continue
      this.providerStates.set(adapter.id, this._makeProviderView(adapter, {
        authenticated: false,
        status: 'unchecked',
        statusDetail: 'Chrome 已连接，使用该服务时检查登录状态',
      }))
    }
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
      macAxAvailable: this.macAx.available,
      extensionConnected: Boolean(this.extBridge?.connected),
      transportConnected: this._isTransportConnected(),
      ...(this.extBridge?.extension ? {
        extensionProtocol: this.extBridge.extension,
        extensionNeedsUpdate: !this.extBridge.connected,
      } : {}),
      ...(this.extBridge?.listenError ? { extensionListenError: this.extBridge.listenError } : {}),
      extensionDir: this.config.extensionDir,
      extensionPort: extPort,
      extensionHost: this.config.host,
      accountEmail: this.matchedEmail || this.config.accountEmail,
      profileDir: this.profileDir,
      providers: this.adapters.map((a) => this.providerStates.get(a.id)!),
    }
  }

  private get transportSamplesFile() { return path.join(this.config.chatsRootDir, 'transport-timings.json') }

  async getMacAxStatus(prompt = false) {
    return { ...await this.macAx.status(prompt), samples: readJson<ChatTransportTrace[]>(this.transportSamplesFile, () => []) }
  }

  private saveTransportTrace(trace: ChatTransportTrace) {
    const samples = readJson<ChatTransportTrace[]>(this.transportSamplesFile, () => [])
      .filter(sample => sample.mode !== trace.mode || sample.providerId !== trace.providerId || sample.continuing !== trace.continuing)
    atomicJson(this.transportSamplesFile, [...samples, trace], false, 'background')
  }

  private transportTrace(mode: ChatTransportMode, providerId: ChatProviderId, continuing: boolean): ChatTransportTrace {
    return { mode, providerId, continuing, recordedAt: new Date().toISOString(), steps: [], updates: 0 }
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
    this.macAx.close()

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
          this.providerMetaCache.delete(providerId)
          this.providerModelsCache.delete(providerId)
          const adapter = getProviderById(providerId, this.adapters)
          if (adapter) await this.checkProvider(adapter)
        } else {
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

  async checkAllProviders({ concurrency = 1, providerId }: { concurrency?: number; providerId?: ChatProviderId } = {}): Promise<ReturnType<RelayEngine['getProvidersSnapshot']>> {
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
    await this._withProviderCheckLock(adapter.id, async () => {
      try {
        await this.inspectProvider(adapter)
      } finally {
        await this._closeProviderCheckTab(adapter.id)
      }
    })
  }

  private async inspectProvider(adapter: ProviderAdapter): Promise<void> {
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
    } catch (err) {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'error',
          statusDetail: `连接失败: ${(err as Error).message}`,
        }),
      )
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

  private async _ensureCharacterTab(character: ChatCharacter, adapter: ProviderAdapter, extensionSettleMs = 900): Promise<WarmTab> {
    let tab = this.characterTabs.get(character.id)
    if (tab) return tab
    const initialUrl =
      character.sessionUrl && /^https?:\/\//i.test(character.sessionUrl)
        ? character.sessionUrl
        : adapter.url
    if (this._isExt()) {
      tab = await this.openManagedTab(initialUrl, extensionSettleMs)
      this.characterTabs.set(character.id, tab)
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
      tab = await this.openManagedTab(adapter.url, 0)
      this.providerCheckTabs.set(adapter.id, tab)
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

  private async openManagedTab(url: string, waitMs: number): Promise<WarmTab> {
    const bridge = this.extBridge!
    const tab = await bridge.createTab()
    try {
      await bridge.navigateTab(tab.tabId, url, { waitMs })
      return tab
    } catch (error) {
      await bridge.closeTab(tab.tabId)
      throw error
    }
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

    const updated = await this._withCharacterLock(characterId, async () => {
      const tab = this.characterTabs.get(characterId)
      if (tab && char.transport !== 'mac_ax' && !this._isFixtureProvider(adapter.id) && this._isTransportConnected()) {
        if (this._isExt()) {
          await this.extBridge!.navigateTab(tab.tabId!, adapter.newChatUrl || adapter.url, { waitMs: 900 })
        } else {
          await this.cdp!.navigate(tab.sessionId!, adapter.newChatUrl || adapter.url, { waitMs: 900 })
          if (this.useHiddenTargets) {
            await this.cdp!.ensureHiddenActive(tab.sessionId!)
          }
        }
      }
      const result = await this.store.newChat(characterId, keepHistory)
      discardComposerChoices(this.composerScope(characterId))
      return result
    })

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
    discardComposerChoices(this.composerScope(characterId))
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

  async getChromeSessions(providerId: ChatProviderId, refresh = false, query = '', limit?: number, offset = 0) {
    const meta = await this.getModelsAndMeta({ providerId, fetchModels: false, fresh: refresh })
    const term = query.trim().toLowerCase()
    const visible = term ? meta.conversations.filter(item => item.title.toLowerCase().includes(term)) : meta.conversations
    const sessions = visible.slice(offset, limit === undefined ? undefined : offset + limit)
    return {
      ok: true as const, providerId, currentModel: meta.currentModel, sessions, conversations: sessions,
      visibleCount: visible.length, nextOffset: offset + sessions.length < visible.length ? offset + sessions.length : null,
    }
  }

  async readChromeConversation(opts: ChromeConversationTarget) {
    const adapter = getProviderById(opts.providerId, this.adapters)
    if (!adapter) throw new Error(`Unknown Web AI provider: ${opts.providerId}`)
    const character = opts.characterId ? this.store.get(opts.characterId) : undefined
    if (character && character.providerId !== adapter.id) throw Error('The character belongs to a different provider')
    const rawUrl = opts.url?.trim() || (!opts.title ? character?.sessionUrl : undefined)
    const validatedUrl = rawUrl ? validateProviderUrl(adapter, rawUrl) : undefined
    const title = opts.title?.trim()
    if (!validatedUrl && !title) throw Error('Provide a Chrome session URL, an exact title, or a linked character ID')
    if (this._isFixtureProvider(adapter.id)) {
      return this.fixtureDriver.openConversation(adapter.id, { url: validatedUrl, title })
    }
    if (!this._isTransportConnected()) throw new Error('Chrome relay is disconnected')

    return this._withProviderCheckLock(adapter.id, async () => {
      const tab = await this._ensureProviderCheckTab(adapter)
      const extension = this._isExt()
      const inspect = () => extension
        ? this.extBridge!.tabOp(tab.tabId!, 'inspectPage', { adapter })
        : this.cdp!.evaluate(tab.sessionId!, buildPageInspectExpression(adapter))
      if (validatedUrl) {
        if (extension) await this.extBridge!.navigateTab(tab.tabId!, validatedUrl, { waitMs: 0 })
        else await this.cdp!.navigate(tab.sessionId!, validatedUrl, { waitMs: 0 })
      } else {
        if (extension) await this.extBridge!.navigateTab(tab.tabId!, adapter.url, { waitMs: 0 })
        else await this.cdp!.navigate(tab.sessionId!, adapter.url, { waitMs: 0 })
        const clicked = extension
          ? await this.extBridge!.tabOp(tab.tabId!, 'clickConversation', { adapter, title, exact: true })
          : await this.cdp!.evaluate(tab.sessionId!, buildClickConversationByTitleExpression(adapter, title!))
        if (!clicked?.clicked) throw Error(`The Chrome sidebar has no unique session titled “${title}”`)
      }

      const startPage = validateProviderUrl(adapter, adapter.newChatUrl || adapter.url)
      const conversationKey = (value: string) => value.replace(/\/$/, '')
      const deadline = Date.now() + 5500
      let raw: { role?: string; text?: string }[] = []
      let url = ''
      while (Date.now() < deadline) {
        const page = await inspect()
        if (isChallengePage(page || {})) throw Error(`${adapter.name} requires verification in Chrome`)
        if (page?.hasLoginPrompt) throw Error(`Sign in to ${adapter.name} in Chrome`)
        if (page?.url) {
          url = validateProviderUrl(adapter, page.url)
          const matches = validatedUrl
            ? conversationKey(url) === conversationKey(validatedUrl)
            : conversationKey(url) !== conversationKey(startPage)
          if (matches) {
            raw = extension
              ? await this.extBridge!.tabOp(tab.tabId!, 'extractHistory', { adapter })
              : await this.cdp!.evaluate(tab.sessionId!, buildExtractHistoryMessagesExpression(adapter))
            if (raw?.length) break
          }
        }
        await sleep(250)
      }
      if (!url || validatedUrl && conversationKey(url) !== conversationKey(validatedUrl) ||
        !validatedUrl && conversationKey(url) === conversationKey(startPage)) {
        throw Error('Chrome did not open the selected provider conversation')
      }
      if (!raw?.length) throw Error('Chrome did not expose any messages in the selected conversation')
      const meta = extension
        ? await this.extBridge!.tabOp(tab.tabId!, 'extractMeta', { adapter })
        : await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter))
      if (meta?.currentUrl && conversationKey(validateProviderUrl(adapter, meta.currentUrl)) !== conversationKey(url)) {
        throw Error('Chrome switched conversations before history could be read')
      }
      const messages = raw.map(message => ({
        role: (message.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
        text: message.role === 'user'
          ? (message.text || '').replace(/^(?:你说[：:\s]*|You said[：:\s]*|You\n+)/i, '').trim()
          : cleanExtractedText(message.text || ''),
      })).filter(message => message.text.length > 0)
      if (!messages.length) throw Error('Chrome did not expose any readable messages')
      return { ok: true as const, providerId: adapter.id, url, title: title || adapter.name,
        currentModel: String(meta?.currentModel || ''), messages }
    })
  }

  async openChromeConversation(opts: ChromeConversationTarget & {
    name?: string; avatar?: string; character?: string; avatarStyle?: string
  }): Promise<{ ok: true; character: ChatCharacter; importedMessages: number; url: string }> {
    if (opts.characterId) return this._withCharacterLock(opts.characterId, () => this.importChromeConversation(opts))
    return this.importChromeConversation(opts)
  }

  private async importChromeConversation(opts: ChromeConversationTarget & {
    name?: string; avatar?: string; character?: string; avatarStyle?: string
  }) {
    const scrapeResult = await this.readChromeConversation(opts)
    let targetChar = opts.characterId ? this.store.get(opts.characterId) : null
    if (!scrapeResult.messages.length && targetChar?.rounds.length) throw Error('No Chrome messages were available to import')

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
      if (targetChar.sessionUrl !== scrapeResult.url) discardComposerChoices(this.composerScope(targetChar.id))
      targetChar = await this.store.replaceImportedRounds(
        targetChar.id,
        importedRounds,
        scrapeResult.url,
        scrapeResult.currentModel || undefined,
      )
      await this.closeCharacterTab(targetChar.id)
    } else {
      targetChar = await this.store.create({
        name: opts.name?.trim() || scrapeResult.title,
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
      ok: true as const,
      character: targetChar,
      importedMessages: scrapeResult.messages.length,
      url: scrapeResult.url,
    }
  }

  private _recordStreamEvent(runId: string, event: ChatsStreamEvent): void {
    const buf = this.runBuffers.get(runId)
    if (buf) {
      if (event.event === 'chunk' || event.event === 'done') {
        const previousChunk = buf.events.findIndex(item => item.event === 'chunk' && item.roundId === event.roundId)
        if (previousChunk !== -1) buf.events.splice(previousChunk, 1)
      }
      buf.events.push(event.event === 'chunk' ? { ...event, delta: event.fullText } : event)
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
          if (this.submittedSignals.has(ctrl.signal)) this._triggerRemoteStop(charId).catch(() => {})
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

  private composerScope(characterId: string) {
    return JSON.stringify(['chats', characterId, this.config.chromeProfile])
  }

  async getComposerOptions(characterId: string, trigger: ChatComposerTrigger, query = '', refresh = false): Promise<ChatComposerChoice[]> {
    if (this.store.getAccess(characterId) === null) throw Error('Unknown Web AI conversation.')
    const scope = this.composerScope(characterId)
    if (!refresh) return cachedComposerChoices(scope, trigger, query)
    if (this.store.get(characterId).transport === 'mac_ax') throw Error('Switch this conversation to Chrome extension mode to refresh native tools.')
    if (!this._isExt()) throw Error('Connect the Chrome relay to browse native apps and skills.')
    if ([...this.activeRuns.values()].some(run => run.has(characterId))) throw Error('Wait for the current reply before refreshing browser tools.')
    return this._withCharacterLock(characterId, async () => {
      const character = this.store.get(characterId)
      const adapter = getProviderById(character.providerId, this.adapters)
      if (!adapter || this._isFixtureProvider(character.providerId)) return []
      const tab = await this._ensureCharacterTab(character, adapter, 0)
      const inspect = () => this.extBridge!.tabOp<{ url: string; hasInput: boolean }>(tab.tabId!, 'inspectPage', { adapter })
      const norm = (value: string) => value.replace(/[#?].*$/, '').replace(/\/$/, '')
      const targetUrl = validateProviderUrl(adapter, character.sessionUrl || adapter.url)
      let info = await inspect()
      if (info?.url && !info.hasInput && norm(info.url) !== norm(targetUrl)) {
        await this.extBridge!.navigateTab(tab.tabId!, targetUrl, { waitMs: 0 })
        info = await inspect()
      }
      for (let attempt = 0; !info?.hasInput && attempt < 5; attempt++) {
        await sleep(140)
        info = await inspect()
      }
      if (!info?.hasInput) throw Error('The signed-in provider composer is not available.')
      if (character.sessionUrl && norm(info.url) !== norm(character.sessionUrl)) throw Error('The provider opened a different conversation.')
      validateProviderUrl(adapter, info.url)
      try {
        const items = await this.extBridge!.tabOp<ChatComposerChoice[]>(tab.tabId!, 'composerOptions', { adapter, trigger, query, expectedPageUrl: info.url })
        return saveComposerChoices(scope, trigger, query, items)
      } catch (error) {
        if ((error as Error).message.includes('changed conversations')) {
          await this.extBridge!.navigateTab(tab.tabId!, info.url, { waitMs: 0 })
        }
        throw error
      }
    })
  }

  async inspectComposer(characterId: string, match?: string) {
    const character = this.store.get(characterId)
    const adapter = getProviderById(character.providerId, this.adapters)
    const tab = this.characterTabs.get(characterId)
    if (!adapter || !tab?.tabId || !this._isExt()) return { hasWarmTab: false }
    return this.extBridge!.tabOp(tab.tabId, 'composerStatus', { adapter, match })
  }

  async sendToCharacters(opts: {
    characterIds: string[]
    groupId?: string
    prompt: string
    attachments?: string[]
    newChat?: boolean
    model?: string
    tools?: string[]
    composerSelections?: ChatComposerChoice[]
    async?: boolean
    request?: Omit<NonNullable<ChatRound['request']>, 'runId'>
    assertRequestAccess?: () => void
  }): Promise<ChatsSendResponse> {
    const uniqueIds = [...new Set(opts.characterIds)]
    if (uniqueIds.length === 0) throw new Error('characterIds must be non-empty')

    if (opts.request && uniqueIds.length !== 1) throw new Error('A delegated request needs one conversation')
    opts.assertRequestAccess?.()
    const characters = uniqueIds.map((id) => this.store.get(id))
    if (characters.some(character => character.groupId !== opts.groupId)) throw Error('Send to group conversations through their Chats group.')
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
    const selections = opts.composerSelections?.length ? opts.composerSelections : undefined
    const axTargets = characters.filter(character => character.transport === 'mac_ax' && !this._isFixtureProvider(character.providerId))
    if (axTargets.length) {
      if (axTargets.length > 1 || this.macAx.busy) throw Error('Mac Accessibility uses one selected Chrome conversation at a time.')
      if (opts.request || opts.assertRequestAccess || selections || resolvedAttachments.length) {
        throw Error('Mac Accessibility currently sends text in an explicitly selected ChatGPT conversation.')
      }
      const ax = await this.macAx.status()
      if (!ax.trusted) throw Error('Allow Aexus in macOS System Settings under Privacy & Security → Accessibility.')
      if (!ax.chromeRunning) throw Error('Open the matching ChatGPT conversation in Google Chrome.')
    }
    if (selections && (characters.length !== 1 || !this._isExt() || this._isFixtureProvider(characters[0].providerId))) {
      throw Error('Send native apps and skills to one conversation through the Chrome relay.')
    }
    if (!promptText.trim() && resolvedAttachments.length === 0) {
      throw new Error('prompt or attachments is required')
    }
    if (!this._isTransportConnected() && characters.some((character) => !this._isFixtureProvider(character.providerId) && character.transport !== 'mac_ax')) {
      throw Object.assign(new Error('Chrome relay is disconnected'), { code: 'CHATS_RELAY_OFFLINE' })
    }

    if (opts.request && characters.some(char => !this._isFixtureProvider(char.providerId)) && !this._isExt()) {
      throw Object.assign(Error('The Chrome relay is unavailable'), { code: 'CHATS_RELAY_OFFLINE' })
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
        ...(char.transport !== 'mac_ax' ? { model: opts.model || char.model, tools: opts.tools ?? char.tools } : {}),
        ...(selections ? { composerSelections: selections } : {}),
        ...(opts.groupId ? { groupTurnId: runId } : {}),
        ...(opts.request ? { request: { ...opts.request, runId } } : {}),
        createdAt: now,
        updatedAt: now,
      }
      await this.store.appendRound(char.id, round)
      if (opts.newChat) {
        await this.store.update(char.id, { sessionUrl: null, resetAccess: true })
        discardComposerChoices(this.composerScope(char.id))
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
          let submittedThreadUrl: string | undefined
          try {
            const result = await this._withCharacterLock(char.id, async () => {
              if (ctrl.signal.aborted) throw Error('Stopped by user')
              opts.assertRequestAccess?.()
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
                newChat: Boolean(opts.newChat || (opts.request && !latestChar.sessionUrl)),
                attachments: resolvedAttachments,
                selections,
                onNativeSelections: async (nativeSelections) => {
                  await this.store.updateRound(char.id, roundId, { nativeSelections })
                  this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
                },
                rememberSubmittedThread: (url) => { submittedThreadUrl = url },
                expectedUrl: opts.newChat ? '' : (latestChar.sessionUrl || ''),
                signal: ctrl.signal,
                assertRequestAccess: opts.assertRequestAccess,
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
                ...(submittedThreadUrl ? { sessionUrl: submittedThreadUrl } : {}),
              }, submittedThreadUrl)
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
      assertRequestAccess?: () => void
      selections?: ChatComposerChoice[]
      onNativeSelections?: (labels: string[]) => Promise<void>
      rememberSubmittedThread?: (url: string) => void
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
    const continuing = !opts.newChat && Boolean(opts.expectedUrl)
    if (character.transport === 'mac_ax') {
      const trace = this.transportTrace('mac_ax', adapter.id, continuing)
      const result = await this.macAx.run({
        expectedUrl: continuing ? opts.expectedUrl : undefined, startUrl: adapter.newChatUrl || adapter.url,
        text: prompt.trim(), signal: opts.signal, onStatus: opts.onStatus, onChunk: opts.onChunk,
        remember: opts.rememberSubmittedThread, trace,
      })
      try { this.saveTransportTrace(trace) } catch { /* Timings do not affect message delivery. */ }
      return result
    }
    if (!this._isTransportConnected()) {
      throw new Error('Chrome 中继未连接，请先加载 Aexus Bot Chrome 扩展')
    }

    const useExt = this._isExt()
    const trace = useExt ? this.transportTrace('chrome_extension', adapter.id, continuing) : undefined
    const tracedAt = performance.now()
    const mark = (phase: ChatTransportTrace['steps'][number]['phase']) => {
      trace?.steps.push({ phase, ms: Math.round(performance.now() - tracedAt) })
    }
    if ((opts.assertRequestAccess || opts.selections) && !useExt) throw Error('The Chrome relay is unavailable')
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

    let responseWatch: ReturnType<typeof watchRelayResponse> | undefined
    try {
      const tab = await raceActive(this._ensureCharacterTab(character, adapter, 0))
      const { sessionId, tabId } = tab

      const inspectNow = async () =>
        useExt
          ? await raceActive(this.extBridge!.tabOp(tabId!, 'inspectPage', { adapter }))
          : await this.cdp!.evaluate(sessionId!, buildPageInspectExpression(adapter))

      const snapNow = async (): Promise<ResponseSnapshotResult> =>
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

      const waitForComposer = async (deadline: number) => {
        let info = await inspectNow()
        while (!info?.hasInput && !info?.hasLoginPrompt && !isChallengePage(info || {}) && Date.now() < deadline) {
          await sleepActive(150)
          info = await inspectNow()
        }
        return info
      }

      const expectedUrl = !opts.newChat && /^https?:\/\//i.test(opts.expectedUrl ?? '') ? opts.expectedUrl : undefined
      checkActive()
      let pageInfo = await waitForComposer(Date.now() + 6000)
      let beforeSnap
      if (opts.newChat) {
        const targetUrl = adapter.newChatUrl || adapter.url
        if (pageInfo?.hasInput && normUrl(pageInfo.url) === normUrl(targetUrl)) {
          beforeSnap = await snapNow()
        }
        if (!beforeSnap || beforeSnap.count > 0) {
          await navNow(targetUrl, useExt ? 0 : 750)
          pageInfo = await waitForComposer(Date.now() + 6000)
          beforeSnap = undefined
        }
      } else if (expectedUrl && normUrl(pageInfo?.url) !== normUrl(expectedUrl)) {
        opts.onStatus('正在切回对应会话…')
        await navNow(expectedUrl, useExt ? 0 : 900)
        pageInfo = await waitForComposer(Date.now() + 5000)
      }

      checkActive()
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

      if (expectedUrl && normUrl(pageInfo.url) !== normUrl(expectedUrl)) {
        throw new Error(`${adapter.name} 未能打开对应会话，请恢复草稿后重试`)
      }
      beforeSnap ??= await snapNow()
      if (opts.assertRequestAccess && opts.newChat) {
        const startUrl = adapter.newChatUrl || adapter.url
        if (normUrl(pageInfo.url) !== normUrl(startUrl) || beforeSnap?.count !== 0) {
          throw Error('The browser did not open a fresh conversation')
        }
      }
      if (beforeSnap?.isGenerating) {
        throw new Error(`${adapter.name} 上一条回复仍在生成，请稍后重试`)
      }
      const beforeCount = beforeSnap?.count ?? 0
      const beforeLastText = beforeSnap?.lastText ?? ''
      mark('target-ready')

      const effectivePrompt =
        (prompt && prompt.trim()) ||
        (opts.attachments.length > 0 ? '请查看并分析我发送的附件内容。' : '')

      checkActive()
      if (useExt) {
        const files = await Promise.all(opts.attachments.map(async (item) => {
          const data = await fs.readFile(item.path)
          if (data.length > 20 * 1024 * 1024) throw new Error(`附件超过 20 MB：${item.name}`)
          return { name: item.name, mimeType: guessMimeType(item.path, item.mimeType), base64: data.toString('base64') }
        }))
        if (files.length) opts.onStatus('正在上传附件…')
        if (this.extBridge!.supports?.('responsePush')) {
          const watch = watchRelayResponse(this.extBridge!, tabId!)
          try {
            await raceActive(watch.start(adapter))
            responseWatch = watch
          } catch {
            watch.close()
            checkActive()
          }
        }
        // These text composers expose Send separately from Stop. Observe the
        // reply after one click even if the outgoing draft clears slowly.
        const singleSubmit = (adapter.id === 'chatgpt' || adapter.id === 'doubao') && files.length === 0
        const submitAdapter = singleSubmit && adapter.id === 'chatgpt' ? { ...adapter, sendSelectors: [
          'button[data-testid="send-button"]',
          'button#composer-submit-button[aria-label^="Send" i]',
          'button#composer-submit-button[aria-label*="发送"]',
        ] } : adapter
        const submitRes = await raceActive(this._withFocusLock(() => {
          checkActive()
          opts.assertRequestAccess?.()
          this.submittedSignals.add(opts.signal)
          return this.extBridge!.tabOp(tabId!, opts.selections?.length ? 'injectAndSubmitNative' : 'injectAndSubmit', {
            adapter: submitAdapter, prompt: effectivePrompt, files, expectedPageUrl: pageInfo.url, singleSubmit, selections: opts.selections,
          }, 30000).catch((error: Error) => {
            if (error.message.includes('Unknown op: injectAndSubmitNative')) {
              throw Error('请重载 Aexus Chrome 中继后再发送带原生 @ 的消息。')
            }
            throw error
          })
        }))
        if (submitRes?.remainingTextLen > 0 && effectivePrompt) {
          throw new Error(`${adapter.name} 未确认发送，请检查后恢复草稿`)
        }
        if (opts.selections?.length) {
          const expected = opts.selections.map(choice => choice.label)
          const reported = submitRes?.nativeSelections
          if (!Array.isArray(reported) || reported.length !== expected.length || expected.some((label, i) => reported[i] !== label)) {
            throw Error('Chrome did not provide a native selection receipt. Check the provider conversation and reload the relay before retrying.')
          }
          await opts.onNativeSelections?.(expected)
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

          this.submittedSignals.add(opts.signal)
          await this._submitPrompt(sessionId!, adapter, effectivePrompt)
          await sleep(150)
        }

        if (this.useHiddenTargets) {
          await runInjectAndSubmit()
        } else {
          await this._withFocusLock(runInjectAndSubmit)
        }
      }

      mark('submitted')
      opts.onStatus('waiting_reply')
      let useResponseWatch = useExt && Boolean(this.extBridge?.supports?.('responseWatch'))
      let responseRevision: string | undefined
      let observedResponse: ResponseSnapshotResult | undefined
      const nextResponse = async (): Promise<ResponseSnapshotResult> => {
        if (useResponseWatch) {
          try {
            const update = await raceActive(this.extBridge!.tabOp<{
              revision: string
              snapshot?: ResponseSnapshotResult
              patch?: Omit<ResponseSnapshotResult, 'lastText'> & { append: string }
            }>(tabId!, 'waitForResponse', { adapter, after: responseRevision, waitMs: 600 }, 2200))
            if (update.snapshot) observedResponse = update.snapshot
            if (update.patch && observedResponse) {
              const { append, ...state } = update.patch
              observedResponse = { ...state, lastText: observedResponse.lastText + append }
            }
            if (observedResponse) {
              responseRevision = update.revision
              return observedResponse
            }
          } catch (cause) {
            checkActive()
            if ((cause as { code?: string }).code !== 'CHROME_RELAY_TIMEOUT') throw cause
          }
          // Chromium can throttle a background document's own timers. Its
          // immediate snapshot remains available without replaying the send.
          useResponseWatch = false
          return await snapNow()
        }
        await sleepActive(90)
        return await snapNow()
      }
      const baseFirstTokenTimeout = adapter.firstTokenTimeoutMs ?? 45000
      const firstTokenTimeoutMs = opts.attachments.length > 0 ? Math.max(baseFirstTokenTimeout, 65000) : baseFirstTokenTimeout
      const totalTimeoutMs = Math.max(adapter.totalTimeoutMs ?? 140000, opts.selections?.length ? 240000 : 0)
      const stableAfterStopMs = 1150
      const stableWithoutStopMs = 2300

      const streamStart = Date.now()
      let lastFullText = ''
      let lastRawText: string | undefined
      let lastPhase = ''
      let lastChangeAt = streamStart
      let sawNewResponse = false
      let lastGeneratingAt = 0
      let wasGenerating = false
      let submittedThreadRemembered = false

      const finishWithUrl = async (text: string, snapshotUrl?: string) => {
        const currentUrl = snapshotUrl || await getUrlNow().catch((err) => {
          checkActive()
          return ''
        })
        if (trace) {
          mark('complete')
          try { this.saveTransportTrace(trace) } catch { /* Timings do not affect message delivery. */ }
        }
        return { fullText: text, currentUrl }
      }

      for (;;) {
        const snap: ResponseSnapshotResult = responseWatch ? await raceActive(responseWatch.next(snapNow, wasGenerating ? 700 : 500)) : await nextResponse()
        checkActive()
        const now = Date.now()
        const elapsed = now - streamStart
        if (snap?.isGenerating || wasGenerating) lastGeneratingAt = now
        wasGenerating = Boolean(snap?.isGenerating)
        if (!submittedThreadRemembered && opts.rememberSubmittedThread && snap?.url && (snap.isGenerating || snap.count > beforeCount)) {
          try {
            const conversationUrl = validateProviderUrl(adapter, snap.url)
            if (normUrl(conversationUrl) !== normUrl(adapter.newChatUrl || adapter.url)) {
              opts.rememberSubmittedThread(conversationUrl)
              submittedThreadRemembered = true
            }
          } catch { /* Only retain provider conversation URLs. */ }
        }

        if (!sawNewResponse && snap?.livePhase && snap.livePhase !== lastPhase) {
          lastPhase = snap.livePhase
          opts.onStatus(lastPhase)
        }

        const hasNewNode = (snap?.count ?? 0) > beforeCount
        const sameNodeChanged =
          (snap?.count ?? 0) === beforeCount &&
          beforeCount > 0 &&
          (snap?.lastText ?? '') !== beforeLastText

        if ((hasNewNode || sameNodeChanged) && snap.lastText !== lastRawText) {
          lastRawText = snap.lastText
          const cleaned = cleanExtractedText(lastRawText || '')
          if (cleaned) {
            sawNewResponse = true
            if (cleaned !== lastFullText) {
              if (!lastFullText) mark('first-reply')
              if (trace) trace.updates += 1
              const delta = computeDelta(lastFullText, cleaned)
              lastFullText = cleaned
              lastChangeAt = now
              opts.onChunk(delta, lastFullText)
            }
          }
        }

        const trimmedTail = lastFullText.trim()
        const looksComplete =
          trimmedTail.length <= 24 ||
          /[。！？.!?"'”’）)\]`\n]$/.test(trimmedTail)
        const requiredStableMs = lastGeneratingAt ? (responseWatch ? 420 : stableAfterStopMs) :
          stableWithoutStopMs + (looksComplete ? 0 : 2200)
        if (
          sawNewResponse &&
          lastFullText.length > 0 &&
          snap && !snap.isGenerating &&
          now - Math.max(lastChangeAt, lastGeneratingAt) >= requiredStableMs
        ) {
          return await finishWithUrl(lastFullText, snap?.url)
        }

        if (!sawNewResponse && elapsed > firstTokenTimeoutMs && !(opts.selections?.length && snap?.isGenerating)) {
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
          if (lastFullText.length > 0 && snap && !snap.isGenerating) {
            return await finishWithUrl(lastFullText, snap.url)
          }
          throw new Error(`${adapter.name} 生成超时`)
        }
      }
    } finally {
      responseWatch?.close()
      this.submittedSignals.delete(opts.signal)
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
