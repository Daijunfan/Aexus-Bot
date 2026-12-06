import { isChatGptResearchPlaceholder, isRetiredChatProvider, mayHaveLateReply, replyDocumentsForRound } from '../../shared/chats'
import type { ChatCitation, ChatConnectorItem, ChatImageGenState, ChatInteractiveAction, ChatProtocolMetrics, ChatSkillRef, ChatToolCall } from '../../shared/chats'
import { packPromptWithSkills, unpackPackedSkillsPrompt } from '../../shared/chats-skills'
import { beginVendorSendSlot, canonicalSendVendor, getVendorSendMetrics, waitForProviderSendGap, withProviderSend } from './provider-send'
import type { ChatSkillStore } from './skills'
import { watchRelayResponse } from './response-watch'
import { randomInt, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleepWithSignal } from 'node:timers/promises'
import { cachedComposerChoices, cachedProviderComposerChoices, discardComposerChoices, saveComposerChoices } from './composer-cache'
import { MacAxRelay } from './mac-ax'
import { getNativeWebHost, type NativeAuthStatus } from './native-host'
import { NativeDriverRegistry, isNativeDriverSupported } from './native'
import { dotNativeTransport } from '../bot-bridge/dot-native'
import { grokBotNativeTransport } from '../bot-bridge/grok-bot-native'
import { atomicJson, readJson } from '../atomic-file'
import { DEFAULT_GROK_CONNECTORS, getProviderProfile, matchesModelName, normalizeConnectorKey, projectSelectedModels, resolveProviderMode } from '../../shared/chats-capabilities'

const REASONING_EFFORT_NOISE_RE =
  /^(?:instant|pro|extra\s+high|very\s+high|high|medium|low|light|standard|extended|minimal|max|fast\s+thinking|deep\s+thinking|standard\s+thinking|extended\s+thinking|thinking\s+time|reasoning\s+effort|thinking\s+effort|thinking\s+level|思考强度|思考时间|思考等级|推理强度|标准|轻度|极高|最高|高|中|低|即时|专业)$/i

const GARBAGE_MODEL_RE =
  /^(?:切换到第\s*\d+\s*个|切换.*轮播|上一[页张个]|下一[页张个]|Slide\s+\d+|\d+|思考研究|千问Go!|AI生视频|PPT创作|AI生图|代码|翻译|AI写作|录音纪要|千问高考|音视频速读|Upload a file|Skills|Files)$/i

function isProvisionalChatGPTUrl(url: string): boolean {
  return /^https:\/\/chatgpt\.com\/c\/local-chatgpt(?::|%3a)/i.test(url)
}

const CHATGPT_THREAD_LIMIT_MESSAGE = 'ChatGPT 官网暂时限制载入这条会话，请稍后重试。'

function isTransientDelayFallbackError(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || '').trim()
  if (!msg) return false
  if (/sign\s*in|log\s*in|logged\s*out|登录|auth|cloudflare|challenge|captcha|stopped\s+by\s+user|aborted/i.test(msg)) {
    return false
  }
  return /\b429\b|rate[\s_-]*limit|too many requests|temporarily unavailable|composer.*not ready|send button was not ready|submit.*timeout|still generating|failed to submit/i.test(msg)
}

function isChatGPTThreadLimited(providerId: string, page?: { hasInput?: boolean; bodyText?: string } | null): boolean {
  return providerId === 'chatgpt' && !page?.hasInput &&
    /A temporary limit is preventing this chat from loading\./i.test(page?.bodyText || '')
}

function sanitizeScrapedModels(models: readonly ChatProviderModelOption[] | undefined): ChatProviderModelOption[] {
  if (!Array.isArray(models)) return []
  return models.filter(
    (m) =>
      m &&
      typeof m.name === 'string' &&
      m.name.trim().length > 0 &&
      !REASONING_EFFORT_NOISE_RE.test(m.name.trim()) &&
      !GARBAGE_MODEL_RE.test(m.name.trim()),
  )
}

function sanitizeCurrentModel(value: unknown): string {
  const s = typeof value === 'string' ? value.trim() : ''
  return s && !REASONING_EFFORT_NOISE_RE.test(s) && !GARBAGE_MODEL_RE.test(s) ? s : ''
}

function sanitizeScrapedEfforts(efforts: readonly ChatProviderEffortOption[] | undefined): ChatProviderEffortOption[] {
  if (!Array.isArray(efforts)) return []
  const seen = new Set<string>()
  const out: ChatProviderEffortOption[] = []
  for (const e of efforts) {
    const name = typeof e?.name === 'string' ? e.name.trim() : ''
    if (!name || name.length > 40 || /^\d+$/.test(name)) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id: typeof e.id === 'string' && e.id.trim() && !/^\d+$/.test(e.id.trim()) ? e.id.trim() : name,
      name,
      description: typeof e.description === 'string' ? e.description : '',
      selected: Boolean(e.selected),
      disabled: Boolean(e.disabled),
    })
  }
  return out.length >= 2 ? out : []
}

function sanitizeCurrentEffort(value: unknown): string {
  const s = typeof value === 'string' ? value.trim() : ''
  return s && s.length <= 40 && !/^\d+$/.test(s) ? s : ''
}
import type {
  ChatAttachmentDescriptor,
  ChatCharacter,
  ChatChromeConversation,
  ChatComposerChoice,
  ChatComposerTrigger,
  ChatProviderEffortOption,
  ChatProviderId,
  ChatProviderModelOption,
  ChatProviderView,
  ChatReplyDocument,
  ChatRound,
  ChatsResearchState,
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
import { resolveStagedAttachment, stageAttachment } from './attachments'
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
  bindClaudeAccountExpression,
} from './adapters/base'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const CHROME_COOKIE_SYNC_DOMAINS: Record<string, readonly string[]> = {
  chatgpt: ['chatgpt.com', 'openai.com', 'auth.openai.com'],
  dots: ['chatgpt.com', 'openai.com', 'auth.openai.com'],
  grok: ['grok.com', 'x.ai', 'accounts.x.ai', 'x.com'],
  gemini: ['gemini.google.com', 'google.com', 'accounts.google.com'],
  grokbot: ['cursor.com', 'cursor.sh'],
  doubao: ['doubao.com', 'www.doubao.com', 'passport.doubao.com', 'bytedance.com'],
  qwen: ['qianwen.com', 'www.qianwen.com', 'chat2-api.qianwen.com', 'tongyi.aliyun.com', 'aliyun.com', 'qwen.ai'],
  kimi: ['kimi.com', 'www.kimi.com', 'kimi.ai', 'kimi.moonshot.cn', 'moonshot.cn'],
  claude: ['claude.ai', 'claude.com', 'anthropic.com'],
  deepseek: ['chat.deepseek.com', 'deepseek.com'],
}

const CHROME_SYNC_AUTH_COOKIE_NAMES: Record<string, readonly string[]> = {
  gemini: ['__Secure-1PSID', '__Secure-1PSIDTS', '__Secure-3PSID', 'SID', 'HSID', 'APISID', 'SSID', 'SAPISID'],
  chatgpt: ['__Secure-next-auth.session-token', '__Secure-next-auth.session-token.0', '__Secure-next-auth.session-token.1'],
  grok: ['sso', 'sso-rw', 'x-userid', 'auth_token'],
  grokbot: ['WorkosCursorSessionToken', 'cursor_session', 'cursor_access_token'],
  doubao: ['sessionid', 'sessionid_ss', 'sid_tt', 'uid_tt', 'passport_csrf_token', 'odin_tt'],
  qwen: ['tongyi_sso_ticket', 'login_aliyunid_ticket', 'cookie2', 'unb', 'token', 'session', '_tb_token_'],
  kimi: ['kimi-auth', 'refresh_token', 'access_token', 'kimi_access_token'],
  claude: ['sessionKey'],
  deepseek: ['ds_session_id', 'HWSID', 'intercom-session'],
}

const DEFAULT_CHROME_SYNC_PROVIDERS = [
  'chatgpt',
  'grok',
  'gemini',
  'grokbot',
  'doubao',
  'qwen',
  'kimi',
  'claude',
  'deepseek',
] as const
const CHROME_AUTH_SYNC_AUTO_COOLDOWN_MS = 20_000
const CHROME_AUTH_SYNC_WEBVIEW_STALE_MS = 90_000
const CHROME_AUTH_SYNC_PERIODIC_MS = 8 * 60_000

type ChromeAuthSyncProviderResult = {
  ok: boolean
  providerId: string
  partitionId: string
  imported: number
  skipped: number
  failed: number
  authenticated: boolean
  state: string
  throttled?: boolean
  error?: string
}

type ProviderHistoryMessage = {
  role: 'user' | 'assistant'
  text: string
  error?: string
  accountId?: string
  modelId?: string
  created?: number
  documents?: ChatReplyDocument[]
  researchState?: ChatsResearchState
  thinkingText?: string
  citations?: ChatCitation[]
  toolCalls?: ChatToolCall[]
  interactiveActions?: ChatInteractiveAction[]
}
type ChatGptResearchPanel = {text: string; researchState: ChatsResearchState}
type ProviderHistory = {ok: true; pendingResearchPlan?: boolean; providerId: ChatProviderId; url: string; title: string; currentModel: string; accountId?: string; messages: ProviderHistoryMessage[]}
type CopilotReply = {revision: number; text?: string; append?: string; thinkingText?: string; thinkingAppend?: string; phase?: string; done?: boolean; error?: string; url?: string; documents?: ChatReplyDocument[]}

type ChromeConversationTarget = { providerId: ChatProviderId; url?: string; title?: string; characterId?: string }

type RunBuffer = {
  runId: string
  characterIds: string[]
  status: 'running' | 'completed' | 'aborted'
  events: ChatsStreamEvent[]
  createdAt: number
}

function matchesSubmittedPrompt(renderedText: string, submitted: string, wirePrompt?: string) {
  const normalize = (text: string) => text.replace(/\s+/g,' ').trim()
  const rendered = normalize(renderedText)
  const check = (candidate: string) => {
    const prompt = normalize(candidate)
    if (!prompt) return false
    // Gemini renders the full prompt alongside a repeated or ellipsized preview.
    const preview = rendered.endsWith(' ' + prompt) ? rendered.slice(0,-prompt.length).trimEnd() : ''
    return rendered === prompt || rendered === prompt + prompt || preview === prompt ||
      (/(?:…|\.\.\.)$/.test(preview) && prompt.startsWith(preview.replace(/(?:…|\.\.\.)$/,'').trimEnd()))
  }
  if (check(submitted)) return true
  if (wirePrompt && check(wirePrompt)) return true
  const unpacked = unpackPackedSkillsPrompt(renderedText)
  if (unpacked.hadPackedSkills && check(unpacked.prompt)) return true
  return false
}

function matchesGrokPrompt(rendered: string, submitted: string, selections: readonly string[] = [], wirePrompt?: string) {
  if (matchesSubmittedPrompt(rendered, submitted, wirePrompt)) return true
  const prefix = selections.map(label => `${label} skill`).join(' ')
  return Boolean(prefix && rendered.startsWith(prefix) &&
    matchesSubmittedPrompt(rendered.slice(prefix.length).trimStart(), submitted, wirePrompt))
}

export class RelayEngine {
  public readonly config: ChatsConfig
  public readonly store: ChatCharacterStore
  public readonly extBridge: ExtensionBridgeLike | null
  private readonly skills: ChatSkillStore | null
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
  private readonly warmingCharacters = new Set<string>()
  private pendingWarmTimer: { characterId: string; timer: ReturnType<typeof setTimeout> } | null = null
  // Separate provider check tabs for health/meta checks when no characterId is active
  private readonly providerCheckTabs = new Map<string, WarmTab>()
  private readonly providerCheckLocks = new Map<string, Promise<void>>()

  private readonly providerStates = new Map<ChatProviderId, ChatProviderView>()
  private readonly providerModelsCache = new Map<string, ChatProviderModelOption[]>()
  private readonly providerEffortsCache = new Map<string, ChatProviderEffortOption[]>()
  private readonly providerMetaCache = new Map<string, Record<string, any>>()
  private metaCacheLoaded = false
  private cdpFocusLock: Promise<void> = Promise.resolve()
  private openingGeminiThread?: Promise<void>
  private readonly lateChecks = new Map<string, number>()
  private initialized = false
  private refreshPromise: Promise<ReturnType<RelayEngine['getProvidersSnapshot']>> | null = null

  private readonly activeRuns = new Map<string, Map<string, AbortController>>()
  private readonly submittedSignals = new WeakSet<AbortSignal>()
  private readonly supersededSignals = new WeakSet<AbortSignal>()
  private readonly runBuffers = new Map<string, RunBuffer>()
  private readonly nativeDrivers = new NativeDriverRegistry()
  private readonly nativeAuthCache = new Map<string, NativeAuthStatus>()
  private readonly chromeAuthSyncFlights = new Map<string, Promise<ChromeAuthSyncProviderResult>>()
  private readonly chromeAuthSyncLastAt = new Map<string, number>()
  private chromeAuthSyncTimer: ReturnType<typeof setInterval> | null = null

  private _ensurePeriodicChromeAuthSync(): void {
    if (this.chromeAuthSyncTimer) return
    this.chromeAuthSyncTimer = setInterval(() => {
      if (!this.initialized || !this._isExtConnected() || !getNativeWebHost()?.isAvailable()) return
      void this.syncChromeAuth(undefined, { auto: true }).catch((err) => {
        this.logger.log(`[chats] Periodic Chrome auth sync error: ${(err as Error)?.message}`)
      })
    }, CHROME_AUTH_SYNC_PERIODIC_MS)
    if (typeof this.chromeAuthSyncTimer.unref === 'function') {
      this.chromeAuthSyncTimer.unref()
    }
  }

  async ensureFreshWebViewAuth(providerId?: string): Promise<void> {
    if (!providerId || providerId === 'fixture') return
    const partitionId = providerId === 'dots' ? 'chatgpt' : providerId
    if (!CHROME_COOKIE_SYNC_DOMAINS[partitionId]) return
    if (!this._isExtConnected() || !getNativeWebHost()?.isAvailable()) return
    const lastAt = this.chromeAuthSyncLastAt.get(partitionId) ?? 0
    const cached = this.nativeAuthCache.get(partitionId)
    const stale = Date.now() - lastAt >= CHROME_AUTH_SYNC_WEBVIEW_STALE_MS
    const unauthed = !cached || !cached.authenticated || cached.state === 'login_required'
    if (!stale && !unauthed) return
    await Promise.race([
      this.syncChromeAuth(partitionId, { auto: false }).catch(() => null),
      sleep(3500),
    ])
  }

  private _useNativeDriver(providerId: ChatProviderId, transport?: ChatTransportMode): boolean {
    if (process.env.AEXUS_BOT_CHATS_DISABLE_NATIVE === '1') return false
    if (this._isFixtureProvider(providerId)) return false
    if (transport === 'chrome_extension' || transport === 'mac_ax') return false
    if (!isNativeDriverSupported(providerId)) return false
    return Boolean(getNativeWebHost()?.isAvailable())
  }

  private _isExtConnected(): boolean {
    return Boolean(this.extBridge?.connected)
  }

  private _applyNativeAuthToProviderState(adapter: ProviderAdapter, auth: NativeAuthStatus): void {
    this.nativeAuthCache.set(adapter.id, auth)
    if (auth.state === 'challenge_required') {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'challenge_blocked',
          statusDetail: auth.detail || `${adapter.name} requires a one-time security verification`,
        }),
      )
    } else if (auth.authenticated || auth.state === 'ready') {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: true,
          status: 'ready',
          statusDetail: auth.detail || `${adapter.name} signed in`,
        }),
      )
    } else {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'unauthenticated',
          statusDetail: auth.detail || `Sign in to ${adapter.name} in app`,
        }),
      )
    }
  }

  private _projectProviderView(adapter: ProviderAdapter): ChatProviderView {
    const view = this.providerStates.get(adapter.id)!
    const cached = sanitizeScrapedModels(this.providerModelsCache.get(adapter.id))
    const currentModel = this.providerMetaCache.get(adapter.id)?.currentModel || view.currentModel
    const cachedEfforts = sanitizeScrapedEfforts(this._getCachedEfforts(adapter.id, currentModel))
    const cachedEffort = sanitizeCurrentEffort(this.providerMetaCache.get(adapter.id)?.currentEffort || view.currentEffort)
    let projected: ChatProviderView = {
      ...view,
      ...(cached.length ? { models: cached } : {}),
      ...(cachedEffort ? { currentEffort: cachedEffort } : {}),
      ...(cachedEfforts.length ? { efforts: cachedEfforts } : {}),
    }
    const nativeAvailable = Boolean(getNativeWebHost()?.isAvailable())
    if (nativeAvailable && isNativeDriverSupported(adapter.id) && !this._isFixtureProvider(adapter.id)) {
      const nativeAuth = this.nativeAuthCache.get(adapter.id)
      if (nativeAuth) {
        if (nativeAuth.state === 'challenge_required') {
          projected = {
            ...projected,
            authenticated: false,
            status: 'challenge_blocked',
            statusDetail: nativeAuth.detail || `${adapter.name} requires a one-time security verification`,
          }
        } else if (nativeAuth.authenticated || nativeAuth.state === 'ready') {
          projected = {
            ...projected,
            authenticated: true,
            status: 'ready',
            enabledByDefault: true,
            statusDetail:
              projected.status === 'ready' && projected.statusDetail
                ? projected.statusDetail
                : (nativeAuth.detail || `${adapter.name} signed in`),
          }
        } else {
          projected = {
            ...projected,
            authenticated: false,
            status: 'unauthenticated',
            enabledByDefault: false,
            statusDetail: nativeAuth.detail || `Sign in to ${adapter.name} in app`,
          }
        }
      } else if (projected.authenticated) {
        // Never leak a stale Chrome-cached green dot when native auth has not confirmed login.
        projected = {
          ...projected,
          authenticated: false,
          status: 'unauthenticated',
          enabledByDefault: false,
          statusDetail: `Sign in to ${adapter.name} in app`,
        }
      }
    }
    return projected
  }

  private async _refreshNativeAuthStatuses(
    providerIds: readonly string[] = DEFAULT_CHROME_SYNC_PROVIDERS,
  ): Promise<Record<string, NativeAuthStatus>> {
    const host = getNativeWebHost()
    const out: Record<string, NativeAuthStatus> = {}
    if (!host?.isAvailable()) return out
    for (const rawPid of providerIds) {
      const pid = rawPid === 'dots' ? 'chatgpt' : rawPid
      try {
        const auth = await host.getAuthStatus(pid)
        this.nativeAuthCache.set(pid, auth)
        out[pid] = auth
        const adapter = getProviderById(pid as ChatProviderId, this.adapters)
        if (adapter && isNativeDriverSupported(adapter.id)) {
          this._applyNativeAuthToProviderState(adapter, auth)
        }
      } catch {
        // Non-fatal auth probe failure
      }
    }
    return out
  }

  private _isNativeAuthError(err: unknown): boolean {
    if (!err) return false
    const code = (err as { code?: unknown })?.code
    const status = (err as { status?: unknown })?.status
    if (code === 'NATIVE_AUTH_REQUIRED' || status === 401) return true
    const msg = String((err as Error)?.message || err || '')
    return /未登录|login_required|sign in|需先.*登录|登录会话已过期|NATIVE_AUTH_REQUIRED/i.test(msg)
  }

  private async _withNativeAuthAutoSync<T>(
    providerId: ChatProviderId,
    fn: () => Promise<T>,
    canRetry: () => boolean = () => true,
  ): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      if (!this._isNativeAuthError(err)) throw err
      const adapter = getProviderById(providerId, this.adapters)
      if (adapter) {
        this._applyNativeAuthToProviderState(adapter, {
          providerId,
          authenticated: false,
          state: 'login_required',
          checkedAt: new Date().toISOString(),
          detail: (err as Error)?.message || `Sign in to ${adapter.name} in app`,
        })
        this.emitEvent('chats:changed', { kind: 'providers' })
      }
      if (!canRetry() || !this._isExtConnected() || !getNativeWebHost()?.isAvailable()) {
        throw err
      }
      // Force an immediate non-cooldown cookie import from live Chrome so a real 401/sign-out
      // error never gets blocked by the periodic background sync cooldown.
      const synced = await this.syncChromeAuth(providerId, { auto: false }).catch(() => null)
      const item = synced?.results?.[providerId]
      if (synced?.ok && item && (item.authenticated || item.imported > 0)) {
        this.nativeDrivers.get(providerId)?.clearAuthCache?.()
        return await fn()
      }
      throw err
    }
  }

  async syncChromeAuth(
    providerId?: string,
    opts: { auto?: boolean } = {},
  ): Promise<{
    ok: boolean
    results: Record<string, ChromeAuthSyncProviderResult>
    nativeAuth: Record<string, NativeAuthStatus>
  }> {
    const host = getNativeWebHost()
    const targets: string[] = providerId ? [providerId] : [...DEFAULT_CHROME_SYNC_PROVIDERS]
    const results: Record<string, ChromeAuthSyncProviderResult> = {}

    if (!host?.isAvailable()) {
      return { ok: false, results, nativeAuth: {} }
    }
    if (!this._isExtConnected() || typeof this.extBridge?.getCookies !== 'function') {
      const nativeAuth = await this._refreshNativeAuthStatuses(DEFAULT_CHROME_SYNC_PROVIDERS)
      return { ok: false, results, nativeAuth }
    }

    const syncOne = async (rawPid: string): Promise<ChromeAuthSyncProviderResult> => {
      const partitionId = rawPid === 'dots' ? 'chatgpt' : rawPid
      const existing = this.chromeAuthSyncFlights.get(partitionId)
      if (existing) return existing

      const domains = CHROME_COOKIE_SYNC_DOMAINS[rawPid] ?? CHROME_COOKIE_SYNC_DOMAINS[partitionId]
      if (!domains?.length) {
        return {
          ok: false,
          providerId: rawPid,
          partitionId,
          imported: 0,
          skipped: 0,
          failed: 0,
          authenticated: false,
          state: 'unknown',
          error: `Unsupported Chrome cookie sync provider: ${rawPid}`,
        }
      }

      if (opts.auto) {
        const lastAt = this.chromeAuthSyncLastAt.get(partitionId) ?? 0
        if (Date.now() - lastAt < CHROME_AUTH_SYNC_AUTO_COOLDOWN_MS) {
          const cachedAuth = this.nativeAuthCache.get(partitionId) ?? (await host.getAuthStatus(partitionId).catch(() => null))
          return {
            ok: Boolean(cachedAuth?.authenticated),
            providerId: rawPid,
            partitionId,
            imported: 0,
            skipped: 0,
            failed: 0,
            authenticated: Boolean(cachedAuth?.authenticated),
            state: cachedAuth?.state ?? 'unknown',
            throttled: true,
          }
        }
      }

      const work = (async (): Promise<ChromeAuthSyncProviderResult> => {
        try {
          this.chromeAuthSyncLastAt.set(partitionId, Date.now())
          const prevAuth = this.nativeAuthCache.get(partitionId) ?? (await host.getAuthStatus(partitionId).catch(() => null))
          const exported = await this.extBridge!.getCookies!([...domains])
          const cookies = Array.isArray(exported?.cookies) ? exported.cookies : []
          const authCookieNames = CHROME_SYNC_AUTH_COOKIE_NAMES[partitionId]
          const chromeHasAuth =
            !authCookieNames?.length ||
            cookies.some((c) => Boolean(c?.name && c?.value && authCookieNames.includes(c.name))) ||
            Boolean(partitionId === 'deepseek' && exported?.localStorage?.userToken)

          // Never clobber an active in-app login with anonymous/signed-out Chrome cookies.
          const shouldImportCookies = cookies.length > 0 && (chromeHasAuth || !prevAuth?.authenticated)
          const imp = shouldImportCookies
            ? await host.importCookies(partitionId, cookies)
            : { imported: 0, skipped: cookies.length, failed: 0, changed: 0 }

          const driver = isNativeDriverSupported(partitionId)
            ? (this.nativeDrivers.get(partitionId) as ({ clearAuthCache?: () => void; setSyncedToken?: (token: string) => void } | undefined))
            : undefined
          const cookiesChanged = (imp.changed ?? imp.imported) > 0
          if (cookiesChanged || (partitionId === 'deepseek' && exported?.localStorage?.userToken)) {
            driver?.clearAuthCache?.()
          }
          if (partitionId === 'deepseek' && exported?.localStorage?.userToken) {
            const rawUserToken = String(exported.localStorage.userToken)
            driver?.setSyncedToken?.(rawUserToken)
            try {
              await host.ensureView('deepseek:pool', 'deepseek', 'https://chat.deepseek.com/')
              await host.executeInView(
                'deepseek:pool',
                `(() => { try { localStorage.setItem('userToken', ${JSON.stringify(rawUserToken)}); } catch {} })()`,
              )
            } catch {
              // Best-effort localStorage sync into Electron partition.
            }
          }
          if (partitionId === 'chatgpt' && cookiesChanged) dotNativeTransport.clearAuthCache()
          if (partitionId === 'grokbot' && cookiesChanged) grokBotNativeTransport.clearAuthCache()

          // Reload any warm/attached WebView for this partition when fresh auth cookies arrived
          // so an open signed-out page immediately transitions into the authenticated session.
          if ((cookiesChanged && chromeHasAuth) || (chromeHasAuth && !prevAuth?.authenticated)) {
            await host.reloadProviderViews?.(partitionId).catch(() => 0)
          }

          const auth =
            (partitionId === 'deepseek' || partitionId === 'kimi' || partitionId === 'gemini') && driver && 'checkAuth' in driver
              ? await (driver as any).checkAuth(host, { force: true }).catch(() => host.getAuthStatus(partitionId))
              : await host.getAuthStatus(partitionId)
          this.nativeAuthCache.set(partitionId, auth)
          const adapter = getProviderById(partitionId as ChatProviderId, this.adapters)
          if (adapter && isNativeDriverSupported(adapter.id)) {
            this._applyNativeAuthToProviderState(adapter, auth)
          }

          return {
            ok: true,
            providerId: rawPid,
            partitionId,
            imported: imp.imported,
            skipped: imp.skipped,
            failed: imp.failed,
            authenticated: auth.authenticated,
            state: auth.state,
          }
        } catch (err) {
          const auth = await host.getAuthStatus(partitionId).catch(() => null)
          if (auth) {
            this.nativeAuthCache.set(partitionId, auth)
            const adapter = getProviderById(partitionId as ChatProviderId, this.adapters)
            if (adapter && isNativeDriverSupported(adapter.id)) {
              this._applyNativeAuthToProviderState(adapter, auth)
            }
          }
          return {
            ok: false,
            providerId: rawPid,
            partitionId,
            imported: 0,
            skipped: 0,
            failed: 0,
            authenticated: Boolean(auth?.authenticated),
            state: auth?.state ?? 'unknown',
            error: (err as Error)?.message || 'Chrome cookie sync failed',
          }
        } finally {
          this.chromeAuthSyncFlights.delete(partitionId)
        }
      })()

      this.chromeAuthSyncFlights.set(partitionId, work)
      return await work
    }

    for (const pid of targets) {
      results[pid] = await syncOne(pid)
    }

    const nativeAuth: Record<string, NativeAuthStatus> = {}
    for (const pid of DEFAULT_CHROME_SYNC_PROVIDERS) {
      const cached = this.nativeAuthCache.get(pid)
      if (cached) {
        nativeAuth[pid] = cached
      } else {
        const fresh = await host.getAuthStatus(pid).catch(() => null)
        if (fresh) {
          this.nativeAuthCache.set(pid, fresh)
          nativeAuth[pid] = fresh
          const adapter = getProviderById(pid as ChatProviderId, this.adapters)
          if (adapter && isNativeDriverSupported(adapter.id)) {
            this._applyNativeAuthToProviderState(adapter, fresh)
          }
        }
      }
    }

    this.emitEvent('chats:changed', { kind: 'providers' })
    const anyOk = Object.values(results).some((r) => r.ok)
    return { ok: anyOk, results, nativeAuth }
  }

  private _supersedeCharacterRuns(characterId: string): void {
    for (const charMap of this.activeRuns.values()) {
      const ctrl = charMap.get(characterId)
      if (ctrl && !ctrl.signal.aborted) {
        this.supersededSignals.add(ctrl.signal)
        ctrl.abort()
      }
    }
  }
  private readonly stagedImageUrlCache = new Map<string, string>()

  private _effortCacheKey(providerId: string, model?: string): string {
    const normModel = String(model || '').trim().toLowerCase().replace(/\s+/g, ' ')
    return `${providerId}::${normModel || 'default'}`
  }

  private _getCachedEfforts(providerId: string, model?: string): ChatProviderEffortOption[] {
    const exact = this.providerEffortsCache.get(this._effortCacheKey(providerId, model))
    if (exact && exact.length > 0) return exact
    const fallback = this.providerEffortsCache.get(this._effortCacheKey(providerId, 'default'))
    if (fallback && fallback.length > 0) return fallback
    return this.providerEffortsCache.get(providerId) || []
  }

  private _setCachedEfforts(providerId: string, model: string | undefined, efforts: ChatProviderEffortOption[]): void {
    const key = this._effortCacheKey(providerId, model)
    this.providerEffortsCache.set(key, efforts)
    const defaultKey = this._effortCacheKey(providerId, 'default')
    if (efforts.length > 0 && (key === defaultKey || !this.providerEffortsCache.get(defaultKey)?.length)) {
      this.providerEffortsCache.set(defaultKey, efforts)
    }
  }

  private _deriveResearchState(snap?: ResponseSnapshotResult): ChatsResearchState | undefined {
    if (!snap) return undefined
    if (snap.researchState && snap.researchState.stage) {
      return snap.researchState
    }
    if (snap.awaitingResearchInput) {
      return { stage: 'clarifying' }
    }
    if (snap.researchPlanReady) {
      return { stage: 'plan_ready', canConfirm: true }
    }
    if (snap.researchActive) {
      return { stage: 'researching' }
    }
    return undefined
  }

  private async _stageReturnedImages(
    text: string,
    opts: { tabId?: number; imageUrls?: string[]; finalize?: boolean } = {},
  ): Promise<string> {
    let out = text
    const imageUrls = Array.isArray(opts.imageUrls) ? opts.imageUrls : []
    for (const rawUrl of imageUrls) {
      const url = String(rawUrl || '').trim()
      if (!url || url.startsWith('/api/chats-attachments/') || url.startsWith('data:') || url.startsWith('blob:')) continue
      if (!/^https?:\/\//i.test(url)) continue
      let stagedUrl = this.stagedImageUrlCache.get(url)
      if (!stagedUrl && this._isExt() && this.extBridge?.fetchImageDataUrl) {
        try {
          const fetched = await this.extBridge.fetchImageDataUrl(url, opts.tabId)
          if (fetched?.ok && fetched.dataUrl) {
            const staged = stageAttachment(
              { dataBase64: fetched.dataUrl, mimeType: fetched.mimeType },
              this.config.attachmentsDir,
            )
            stagedUrl = staged.url
            if (this.stagedImageUrlCache.size >= 500) {
              const firstKey = this.stagedImageUrlCache.keys().next().value
              if (firstKey) this.stagedImageUrlCache.delete(firstKey)
            }
            this.stagedImageUrlCache.set(url, stagedUrl)
          }
        } catch {
          // Non-fatal: keep original URL if remote image fetch fails.
        }
      }
      if (stagedUrl && out.includes(url)) {
        out = out.split(url).join(stagedUrl)
      }
    }

    if (opts.finalize && out.includes('data:image/')) {
      const dataImgRe = /(!\[[^\]]*\]\()(data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+)(\))/g
      out = out.replace(dataImgRe, (full, prefix: string, dataUri: string, suffix: string) => {
        if (dataUri.length <= 64 * 1024) return full
        try {
          const staged = stageAttachment({ dataBase64: dataUri }, this.config.attachmentsDir)
          return `${prefix}${staged.url}${suffix}`
        } catch {
          return full
        }
      })
    }

    return out
  }

  constructor(
    config: ChatsConfig,
    store: ChatCharacterStore,
    {
      providers = null,
      extBridge = null,
      emit = () => {},
      logger = console,
      skills = null,
    }: {
      providers?: ProviderAdapter[] | null
      extBridge?: ExtensionBridgeLike | null
      emit?: ChatsEmitFn
      logger?: ChatsLogger
      skills?: ChatSkillStore | null
    } = {},
  ) {
    this.config = config
    this.store = store
    this.extBridge = extBridge
    this.skills = skills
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
          const nativeAvailable = Boolean(getNativeWebHost()?.isAvailable())
          this.relayMode = nativeAvailable ? 'native_webview' : 'waiting_extension'
          for (const adapter of this.adapters) {
            if (adapter.id === 'fixture' || this.config.fixtureMode) continue
            if (nativeAvailable && isNativeDriverSupported(adapter.id)) continue
            this.providerStates.set(
              adapter.id,
              this._makeProviderView(adapter, {
                authenticated: false,
                status: 'waiting_extension',
                statusDetail: 'Waiting for Aexus Bot Chrome extension to reconnect…',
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
            statusDetail: 'Ready',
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
            statusDetail: 'Checking sign-in status…',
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
    this.warmingCharacters.clear()
    if (this.chromeAuthSyncTimer) {
      clearInterval(this.chromeAuthSyncTimer)
      this.chromeAuthSyncTimer = null
    }
    if (this.pendingWarmTimer) {
      clearTimeout(this.pendingWarmTimer.timer)
      this.pendingWarmTimer = null
    }
    this.providerMetaCache.clear()
    this.providerModelsCache.clear()
    this.metaCacheLoaded = false
    await this._ensureMetaCacheLoaded()
    this.relayMode = 'chrome_extension'
    this.useHiddenTargets = true
    this.initialized = true
    const nativeAvailable = Boolean(getNativeWebHost()?.isAvailable())
    for (const adapter of this.adapters) {
      if (this._isFixtureProvider(adapter.id)) continue
      const cachedMeta = this.providerMetaCache.get(adapter.id)
      const cachedModels = this.providerModelsCache.get(adapter.id) || []
      const hasVerifiedCache = Boolean(cachedMeta?.toolsVerified === true)
      const cachedTools = hasVerifiedCache && Array.isArray(cachedMeta?.tools)
        ? (cachedMeta.tools as ChatToolState[]).map((t) => ({ ...t, active: false }))
        : []
      const rawModel = String(cachedMeta?.currentModel || '')
      const resolvedModel =
        (rawModel && cachedModels.length > 0 ? projectSelectedModels(cachedModels, rawModel).resolvedModelName : '') ||
        rawModel
      this.providerStates.set(adapter.id, this._makeProviderView(adapter, {
        authenticated: false,
        status: 'unchecked',
        statusDetail: nativeAvailable && isNativeDriverSupported(adapter.id)
          ? 'Checking sign-in status…'
          : 'Chrome connected; sign-in is checked on first use',
        currentModel: resolvedModel,
        tools: cachedTools,
        toolsVerified: hasVerifiedCache,
        supportsUpload: cachedMeta?.supportsUpload ?? true,
        supportsTempChat: cachedMeta?.supportsTempChat ?? false,
      }))
    }
    if (nativeAvailable) {
      await this._refreshNativeAuthStatuses(DEFAULT_CHROME_SYNC_PROVIDERS)
      // Always pull fresh rotated cookies from Chrome when the extension connects (never skip stale tokens).
      this._ensurePeriodicChromeAuthSync()
      void this.syncChromeAuth(undefined, { auto: true }).catch((err) => {
        this.logger.log(`[chats] Auto Chrome auth sync error: ${(err as Error)?.message}`)
      })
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
      toolsVerified?: boolean
      supportsUpload?: boolean
      supportsTempChat?: boolean
    },
  ): ChatProviderView {
    const prev = this.providerStates.get(adapter.id)
    const toolsVerified = opts.toolsVerified !== undefined ? Boolean(opts.toolsVerified) : Boolean(prev?.toolsVerified)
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
      ...(toolsVerified ? { toolsVerified: true } : {}),
      supportsUpload: opts.supportsUpload ?? true,
      supportsTempChat: opts.supportsTempChat ?? false,
    }
  }

  getStatusSnapshot(boundExtPort?: number): ChatStatusSnapshot {
    const extPort =
      typeof boundExtPort === 'number' && boundExtPort > 0
        ? boundExtPort
        : (this.extBridge as { boundPort?: number } | null)?.boundPort || this.config.port
    const host = getNativeWebHost()
    const nativeAvailable = Boolean(host?.isAvailable())
    const effectiveMode =
      this.config.fixtureMode
        ? this.relayMode
        : nativeAvailable && !this.extBridge?.connected
          ? 'native_webview'
          : this.relayMode
    return {
      mode: effectiveMode,
      relayMode: effectiveMode,
      macAxAvailable: this.macAx.available,
      nativeWebViewAvailable: nativeAvailable,
      activeWebView: host?.getActiveViewState() ?? null,
      extensionConnected: Boolean(this.extBridge?.connected),
      transportConnected: this._isTransportConnected() || nativeAvailable,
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
      providers: this.adapters.map((a) => this._projectProviderView(a)),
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
      providers: this.adapters.map((a) => this._projectProviderView(a)),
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
      if (getNativeWebHost()?.isAvailable()) {
        await this._refreshNativeAuthStatuses(DEFAULT_CHROME_SYNC_PROVIDERS)
        this._ensurePeriodicChromeAuthSync()
        void this.syncChromeAuth(undefined, { auto: true }).catch((err) => {
          this.logger.log(`[chats] Startup auto Chrome auth sync error: ${(err as Error)?.message}`)
        })
      }
      if (checkProviders) {
        await this.checkAllProviders()
      }
      return
    }

    const nativeHost = getNativeWebHost()
    if (nativeHost?.isAvailable()) {
      this.relayMode = 'native_webview'
      this.initialized = true
      for (const adapter of this.adapters) {
        if (adapter.id === 'fixture') continue
        if (isNativeDriverSupported(adapter.id)) {
          this.providerStates.set(
            adapter.id,
            this._makeProviderView(adapter, {
              authenticated: false,
              status: 'unchecked',
              statusDetail: 'Ready; sign-in is checked on first use',
            }),
          )
        } else {
          this.providerStates.set(
            adapter.id,
            this._makeProviderView(adapter, {
              authenticated: false,
              status: 'waiting_extension',
              statusDetail: 'Connect the Aexus Bot Chrome extension to enable this web service',
            }),
          )
        }
      }
      await this._refreshNativeAuthStatuses(DEFAULT_CHROME_SYNC_PROVIDERS)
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
          statusDetail: 'Connect the Aexus Bot Chrome extension to use browser relay',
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
    if (this.chromeAuthSyncTimer) {
      clearInterval(this.chromeAuthSyncTimer)
      this.chromeAuthSyncTimer = null
    }
    if (this.pendingWarmTimer) {
      clearTimeout(this.pendingWarmTimer.timer)
      this.pendingWarmTimer = null
    }
    this.warmingCharacters.clear()
    this.activeRuns.clear()
    this.macAx.close()
    const nativeHost = getNativeWebHost()
    if (nativeHost?.isAvailable()) {
      await nativeHost.detachView().catch(() => {})
    }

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
        const nativeAvailable = Boolean(getNativeWebHost()?.isAvailable())
        if (!this._isTransportConnected() && !nativeAvailable) {
          if (providerId === 'fixture') {
            await this.checkProvider(getProviderById('fixture', this.adapters)!)
          }
          return this.getProvidersSnapshot()
        }

        const targets = this.adapters.filter((adapter) => {
          if (providerId) return adapter.id === providerId
          return this._isTransportConnected() || isNativeDriverSupported(adapter.id)
        })

        for (const adapter of targets) {
          if (adapter.id === 'fixture') continue
          this.providerStates.set(
            adapter.id,
            this._makeProviderView(adapter, {
              authenticated: false,
              status: 'checking',
              statusDetail: isNativeDriverSupported(adapter.id) && nativeAvailable ? 'Checking sign-in status…' : 'Syncing Chrome sign-in status…',
            }),
          )
        }

        if (nativeAvailable && this._isExtConnected()) {
          // Pull fresh cookies from Chrome first so rotated sessions (e.g. Gemini 1PSIDTS, Kimi JWT) refresh on Check all.
          await this.syncChromeAuth(providerId, { auto: false }).catch(() => null)
        }

        if (providerId) {
          this.providerMetaCache.delete(providerId)
          this.providerModelsCache.delete(providerId)
          const adapter = getProviderById(providerId, this.adapters)
          if (adapter) await this.checkProvider(adapter)
        } else if (this._isTransportConnected()) {
          await this.checkAllProviders()
        } else {
          for (const adapter of targets) {
            if (adapter.id !== 'fixture') await this.checkProvider(adapter)
          }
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
    const selected = this.adapters.filter(a => providerId ? a.id === providerId : true)
    if (this.config.fixtureMode) {
      for (const adapter of selected) {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: 'Ready',
            currentModel: this.fixtureDriver.getCurrentModel(adapter.id),
            tools: this.fixtureDriver.getTools(adapter.id),
          }),
        )
      }
      return this.getProvidersSnapshot()
    }

    const priorityOrder = ['chatgpt', 'gemini', 'grok', 'claude', 'claude_code', 'doubao', 'qwen']
    const priorityAdapters: ProviderAdapter[] = []
    const secondaryAdapters: ProviderAdapter[] = []
    for (const adapter of selected) {
      if (adapter.id === 'fixture') {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: 'Ready',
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
          statusDetail: 'Ready',
          currentModel: this.fixtureDriver.getCurrentModel(adapter.id),
          tools: this.fixtureDriver.getTools(adapter.id),
        }),
      )
      return
    }

    if (this._useNativeDriver(adapter.id)) {
      const driver = this.nativeDrivers.get(adapter.id)!
      const host = getNativeWebHost()!
      try {
        const auth = await driver.checkAuth(host)
        this.nativeAuthCache.set(adapter.id, auth)
        if (auth.authenticated) {
          const meta = await driver.getMetaAndModels(host, { fresh: true }).catch(() => null)
          if (meta?.models.length) this.providerModelsCache.set(adapter.id, meta.models)
          if (meta?.efforts?.length) this._setCachedEfforts(adapter.id, meta.currentModel, meta.efforts)
          this.providerStates.set(
            adapter.id,
            this._makeProviderView(adapter, {
              authenticated: true,
              status: 'ready',
              statusDetail: auth.detail || `${adapter.name} signed in`,
              currentModel: meta?.currentModel || undefined,
              tools: meta?.tools,
              toolsVerified: meta?.toolsVerified,
              supportsUpload: meta?.supportsUpload ?? true,
              supportsTempChat: meta?.supportsTempChat ?? true,
            }),
          )
        } else {
          this.providerStates.set(
            adapter.id,
            this._makeProviderView(adapter, {
              authenticated: false,
              status: auth.state === 'challenge_required' ? 'challenge_blocked' : 'unauthenticated',
              statusDetail: auth.detail || `Sign in to ${adapter.name} in app`,
            }),
          )
        }
      } catch (err) {
        this.nativeAuthCache.set(adapter.id, {
          providerId: adapter.id,
          authenticated: false,
          state: 'login_required',
          checkedAt: new Date().toISOString(),
          detail: (err as Error)?.message || `Failed to check ${adapter.name} sign-in status`,
        })
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: false,
            status: 'error',
            statusDetail: (err as Error)?.message || `Failed to check ${adapter.name} sign-in status`,
          }),
        )
      }
      return
    }

    this.providerStates.set(
      adapter.id,
      this._makeProviderView(adapter, {
        authenticated: false,
        status: 'checking',
        statusDetail: 'Checking…',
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
            statusDetail: 'Security verification required',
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
          ? await this.extBridge!.tabOp(tab!.tabId!, 'extractMeta', { adapter, probeToolMenu: true }).catch(() => null)
          : await this.cdp!.evaluate(tab!.sessionId!, buildExtractMetaExpression(adapter)).catch(() => null)

      if (info.hasInput && isAuthenticated) {
        const meta = await extractMetaNow()
        const didVerifyTools = Boolean(meta && (this._isExt() ? meta.toolsVerified !== false : true))
        if (meta) {
          const prevCached = this.providerMetaCache.get(adapter.id)
          const nextTools = didVerifyTools ? (meta.tools || []) : (prevCached?.tools || meta.tools || [])
          this.providerMetaCache.set(adapter.id, {
            ...meta,
            tools: nextTools,
            toolsVerified: didVerifyTools || Boolean(prevCached?.toolsVerified),
            updatedAt: Date.now(),
          })
          this._saveProviderMetaCache()
        }
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: `${this.matchedEmail || this.config.accountEmail || 'Chrome'} signed in`,
            currentModel: meta?.currentModel || '',
            tools: meta?.tools || [],
            toolsVerified: didVerifyTools,
            supportsUpload: meta?.supportsUpload ?? true,
            supportsTempChat: meta?.supportsTempChat ?? false,
          }),
        )
        return
      }

      if (info.hasInput && adapter.allowGuestComposer && !info.hasLoginPrompt) {
        const meta = await extractMetaNow()
        const didVerifyTools = Boolean(meta && (this._isExt() ? meta.toolsVerified !== false : true))
        if (meta) {
          const prevCached = this.providerMetaCache.get(adapter.id)
          const nextTools = didVerifyTools ? (meta.tools || []) : (prevCached?.tools || meta.tools || [])
          this.providerMetaCache.set(adapter.id, {
            ...meta,
            tools: nextTools,
            toolsVerified: didVerifyTools || Boolean(prevCached?.toolsVerified),
            updatedAt: Date.now(),
          })
          this._saveProviderMetaCache()
        }
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: true,
            status: 'ready',
            statusDetail: 'Guest session ready',
            currentModel: meta?.currentModel || '',
            tools: meta?.tools || [],
            toolsVerified: didVerifyTools,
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
          statusDetail: 'Sign in required in Chrome',
        }),
      )
    } catch (err) {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'error',
          statusDetail: `Connection failed: ${(err as Error).message}`,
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

  private async _ensureCharacterTab(character: ChatCharacter, adapter: ProviderAdapter, extensionSettleMs = 0): Promise<WarmTab> {
    let tab = this.characterTabs.get(character.id)
    if (tab) return tab
    const hasCustomSession = Boolean(character.sessionUrl && /^https?:\/\//i.test(character.sessionUrl))
    const initialUrl = hasCustomSession ? character.sessionUrl! : adapter.url
    if (this._isExt()) {
      // Reuse the provider tab only while it still shows its landing page.
      // Reading a saved conversation can navigate it away from the original page.
      if (!hasCustomSession && !this.providerCheckLocks.has(adapter.id)) {
        const pooled = this.providerCheckTabs.get(adapter.id)
        if (pooled?.tabId && pooled.hydratedAt) {
          const reusable = await this._withProviderCheckLock(adapter.id, async () => {
            const url = await this.extBridge!.tabOp<string>(pooled.tabId!, 'getUrl', {}, 800).catch(() => '')
            if (this.providerCheckTabs.get(adapter.id) !== pooled || !url ||
              url.replace(/\/+$/, '') !== initialUrl.replace(/\/+$/, '')) return
            this.providerCheckTabs.delete(adapter.id)
            this.characterTabs.set(character.id, pooled)
            return pooled
          })
          if (reusable) return reusable
        }
      }
      tab = await this.openManagedTab(initialUrl, extensionSettleMs)
      this.characterTabs.set(character.id, tab)
      return tab
    }
    tab = await this.cdp!.createPageSession('about:blank', {
      hidden: this.useHiddenTargets,
    })
    this.characterTabs.set(character.id, tab)
    await this.cdp!.navigate(tab.sessionId!, initialUrl, { waitMs: 450 })
    if (this.useHiddenTargets) {
      await this.cdp!.ensureHiddenActive(tab.sessionId!)
    }
    return tab
  }

  private _markProviderReady(
    adapter: ProviderAdapter,
    patch: {
      currentModel?: string
      tools?: ChatToolState[]
      toolsVerified?: boolean
      supportsUpload?: boolean
      supportsTempChat?: boolean
    } = {},
  ): void {
    const existing = this.providerStates.get(adapter.id)
    const cachedMeta = this.providerMetaCache.get(adapter.id)
    const cachedVerifiedTools =
      cachedMeta?.toolsVerified === true && Array.isArray(cachedMeta.tools)
        ? (cachedMeta.tools as ChatToolState[])
        : undefined
    const rawModel = patch.currentModel || existing?.currentModel || cachedMeta?.currentModel || ''
    const cachedModels = this.providerModelsCache.get(adapter.id) || []
    const nextModel =
      (rawModel && cachedModels.length > 0 ? projectSelectedModels(cachedModels, rawModel).resolvedModelName : '') ||
      rawModel
    const nextTools =
      patch.tools !== undefined
        ? patch.tools
        : existing?.tools?.length
          ? existing.tools
          : (cachedVerifiedTools || [])
    const nextVerified =
      patch.toolsVerified !== undefined
        ? patch.toolsVerified
        : existing?.toolsVerified || Boolean(cachedVerifiedTools)
    const changed =
      !existing ||
      existing.status !== 'ready' ||
      !existing.authenticated ||
      (patch.currentModel !== undefined && nextModel !== existing.currentModel) ||
      (patch.toolsVerified !== undefined && Boolean(patch.toolsVerified) !== Boolean(existing.toolsVerified)) ||
      (patch.tools !== undefined && JSON.stringify(patch.tools) !== JSON.stringify(existing.tools))
    const isNative = this._useNativeDriver(adapter.id)
    if (isNative) {
      this.nativeAuthCache.set(adapter.id, {
        providerId: adapter.id,
        authenticated: true,
        state: 'ready',
        checkedAt: new Date().toISOString(),
        detail: `${adapter.name} signed in`,
      })
    }
    this.providerStates.set(
      adapter.id,
      this._makeProviderView(adapter, {
        authenticated: true,
        status: 'ready',
        statusDetail: isNative
          ? `${adapter.name} signed in`
          : `${this.matchedEmail || this.config.accountEmail || 'Chrome'} signed in`,
        currentModel: nextModel,
        tools: nextTools,
        ...(nextVerified !== undefined ? { toolsVerified: nextVerified } : {}),
        supportsUpload: patch.supportsUpload ?? existing?.supportsUpload ?? true,
        supportsTempChat: patch.supportsTempChat ?? existing?.supportsTempChat ?? false,
      }),
    )
    if (changed) this.emitEvent('chats:changed', { kind: 'providers' })
  }

  private async _waitForTabHydrated(tab: WarmTab, adapter: ProviderAdapter, maxMs = 5500): Promise<void> {
    const inspect = () =>
      this._isExt()
        ? this.extBridge!.tabOp(tab.tabId!, 'inspectPage', { adapter })
        : this.cdp!.evaluate(tab.sessionId!, buildPageInspectExpression(adapter))
    const deadline = Date.now() + maxMs
    let info: any = null
    while (Date.now() < deadline) {
      info = await inspect().catch(() => null)
      if (info?.hasInput || info?.hasLoginPrompt || isChallengePage(info || {})) break
      await sleep(90)
    }
    if (isChallengePage(info || {})) {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'challenge_blocked',
          statusDetail: 'Security verification required in Chrome',
        }),
      )
      this.emitEvent('chats:changed', { kind: 'providers' })
      throw new Error(`${adapter.name} requires security verification in Chrome`)
    }
    if (!info?.hasInput && info?.hasLoginPrompt) {
      this.providerStates.set(
        adapter.id,
        this._makeProviderView(adapter, {
          authenticated: false,
          status: 'unauthenticated',
          statusDetail: 'Sign in required in Chrome',
        }),
      )
      this.emitEvent('chats:changed', { kind: 'providers' })
      throw new Error(`${adapter.name} sign-in required in Chrome`)
    }
    if (info?.hasInput) {
      tab.hydratedUrl = info.url
      tab.hydratedAt = Date.now()
      const cleanModel = sanitizeCurrentModel(info.currentModel)
      this._markProviderReady(adapter, {
        ...(cleanModel ? { currentModel: cleanModel } : {}),
      })
    }
  }

  /**
   * Non-intrusive background pre-warmer: after a short settle window (avoiding tab storms
   * when switching quickly through the sidebar), opens & hydrates a character's minimized
   * Chrome relay tab so first send and first model/tool inspection feel instantaneous
   * (never focuses user windows, never clicks menus, never sends messages).
   */
  warmCharacterTab(characterId: string): void {
    if (!characterId || !this._isExt()) return
    if (this.pendingWarmTimer && this.pendingWarmTimer.characterId !== characterId) {
      clearTimeout(this.pendingWarmTimer.timer)
      this.pendingWarmTimer = null
    }
    if (this.warmingCharacters.has(characterId)) return
    if (this.characterTabs.has(characterId) || this.characterLocks.has(characterId)) return
    if ([...this.activeRuns.values()].some((run) => run.has(characterId))) return
    const char = this.store.getOptional(characterId)
    if (!char || char.transport === 'mac_ax' || this._isFixtureProvider(char.providerId)) return
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!adapter) return
    const prevState = this.providerStates.get(adapter.id)
    if (prevState?.status === 'unauthenticated' || prevState?.status === 'challenge_blocked') return

    if (this.pendingWarmTimer?.characterId === characterId) return
    const timer = setTimeout(() => {
      if (this.pendingWarmTimer?.timer === timer) this.pendingWarmTimer = null
      if (!this._isExt() || this.warmingCharacters.has(characterId)) return
      if (this.characterTabs.has(characterId) || this.characterLocks.has(characterId)) return
      if ([...this.activeRuns.values()].some((run) => run.has(characterId))) return
      this.warmingCharacters.add(characterId)
      void this._withCharacterLock(characterId, async () => {
        if (!this._isExt() || this.characterTabs.has(characterId)) return
        const latest = this.store.getOptional(characterId)
        if (!latest || latest.transport === 'mac_ax') return
        const tab = await this._ensureCharacterTab(latest, adapter, 0)
        const recentlyHydrated = Boolean(tab.hydratedAt && Date.now() - tab.hydratedAt < 25_000)
        if (!recentlyHydrated) {
          await this._waitForTabHydrated(tab, adapter, 5500)
        }

      })
        .catch(() => {
          // Silent background pre-warm: real send/models calls surface actionable errors directly.
        })
        .finally(() => {
          this.warmingCharacters.delete(characterId)
        })
    }, 60)
    timer.unref()
    this.pendingWarmTimer = { characterId, timer }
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

  private async _withCdpFocusLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.cdpFocusLock
    let release!: () => void
    this.cdpFocusLock = new Promise<void>((r) => {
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

    // Abort any active generation/research turn BEFORE waiting on the character lock so New Chat never deadlocks.
    this.stopRun({ characterId })

    const updated = await this._withCharacterLock(characterId, async () => {
      if (this._useNativeDriver(adapter.id, char.transport)) {
        const nativeHost = getNativeWebHost()
        if (nativeHost?.isAvailable()) {
          await nativeHost.destroyView(`${adapter.id}:${characterId}`).catch(() => {})
        }
      }
      const tab = this.characterTabs.get(characterId)
      if (tab && char.transport !== 'mac_ax' && !this._isFixtureProvider(adapter.id) && this._isTransportConnected()) {
        tab.hydratedAt = undefined
        tab.hydratedUrl = undefined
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
      if (result.remoteConversationId) {
        await this.store.update(characterId, { remoteConversationId: null }).catch(() => {})
      }
      discardComposerChoices(this.composerScope(characterId))
      return this.store.get(characterId)
    })

    this.emitEvent('chats:changed', { kind: 'character', characterId })
    return updated
  }

  async deleteCharacter(characterId: string): Promise<{ deleted: true; id: string }> {
    for (const runMap of this.activeRuns.values()) {
      const ctrl = runMap.get(characterId)
      if (ctrl) ctrl.abort()
    }
    const existing = this.store.getOptional(characterId)
    await this.closeCharacterTab(characterId)
    const nativeHost = getNativeWebHost()
    if (nativeHost?.isAvailable() && existing) {
      await nativeHost.detachView(`web:${characterId}`).catch(() => {})
      const destroyFn = (nativeHost as { destroyView?: (key: string) => Promise<void> }).destroyView
      if (typeof destroyFn === 'function') {
        await destroyFn.call(nativeHost, `${existing.providerId}:${characterId}`).catch(() => {})
        await destroyFn.call(nativeHost, `web:${characterId}`).catch(() => {})
      }
    }
    const res = await this.store.delete(characterId)
    discardComposerChoices(this.composerScope(characterId))
    this.emitEvent('chats:changed', { kind: 'character', characterId, deleted: true })
    return res
  }

  private _providerMetaCachePath(): string {
    return path.join(this.config.chatsRootDir, 'provider-meta-cache.json')
  }

  private async _ensureMetaCacheLoaded(): Promise<void> {
    if (this.metaCacheLoaded) return
    this.metaCacheLoaded = true
    try {
      const data = readJson<{
        version?: number
        providers?: Record<
          string,
          {
            currentModel?: string
            models?: ChatProviderModelOption[]
            currentEffort?: string
            efforts?: ChatProviderEffortOption[]
            tools?: ChatToolState[]
            toolsVerified?: boolean
            supportsUpload?: boolean
            supportsTempChat?: boolean
            updatedAt?: number
          }
        >
      }>(this._providerMetaCachePath(), () => ({}))
      // Only load v6 caches created after live-verified tool discovery, clean models & sanitized effort options.
      if (data?.version !== 6) return
      const providers = data?.providers
      if (!providers || typeof providers !== 'object') return
      for (const [pid, entry] of Object.entries(providers)) {
        if (!entry || typeof entry !== 'object') continue
        const cleanModels = sanitizeScrapedModels(entry.models)
        if (cleanModels.length > 0 && !this.providerModelsCache.has(pid)) {
          this.providerModelsCache.set(pid, cleanModels)
        }
        const cleanEfforts = sanitizeScrapedEfforts(entry.efforts)
        const cleanCurrent = sanitizeCurrentModel(entry.currentModel) || (cleanModels.find((m) => m.selected)?.name ?? cleanModels[0]?.name ?? '')
        if (cleanEfforts.length > 0 && !this._getCachedEfforts(pid, cleanCurrent).length) {
          this._setCachedEfforts(pid, cleanCurrent, cleanEfforts)
        }
        const effortsByModel = (entry as Record<string, unknown>).effortsByModel
        if (effortsByModel && typeof effortsByModel === 'object') {
          for (const [mKey, mEffs] of Object.entries(effortsByModel as Record<string, ChatProviderEffortOption[]>)) {
            const cleaned = sanitizeScrapedEfforts(mEffs)
            if (cleaned.length > 0) {
              this._setCachedEfforts(pid, mKey, cleaned)
            }
          }
        }
        if (!this.providerMetaCache.has(pid)) {
          this.providerMetaCache.set(pid, {
            currentModel: cleanCurrent,
            currentEffort: sanitizeCurrentEffort(entry.currentEffort),
            tools: Array.isArray(entry.tools) ? entry.tools : [],
            toolsVerified: Boolean(entry.toolsVerified),
            supportsUpload: entry.supportsUpload,
            supportsTempChat: entry.supportsTempChat,
            updatedAt: Number(entry.updatedAt || 0),
          })
        }
      }
    } catch {
      // Ignore corrupt/missing cache; live sync will repopulate it.
    }
  }

  private _saveProviderMetaCache(): void {
    const providers: Record<string, Record<string, unknown>> = {}
    const providerIds = new Set<string>([
      ...this.providerModelsCache.keys(),
      ...this.providerMetaCache.keys(),
      ...[...this.providerEffortsCache.keys()].map((k) => k.split('::')[0]),
    ])
    for (const pid of providerIds) {
      if (!pid || pid === 'fixture') continue
      const models = this.providerModelsCache.get(pid) || []
      const meta = this.providerMetaCache.get(pid) || {}
      const efforts = this._getCachedEfforts(pid, meta.currentModel)
      const effortsByModel: Record<string, ChatProviderEffortOption[]> = {}
      const prefix = `${pid}::`
      for (const [k, v] of this.providerEffortsCache.entries()) {
        if (k.startsWith(prefix) && v.length > 0) {
          effortsByModel[k.slice(prefix.length)] = v
        }
      }
      providers[pid] = {
        currentModel: meta.currentModel || '',
        models,
        currentEffort: meta.currentEffort || '',
        efforts,
        ...(Object.keys(effortsByModel).length > 0 ? { effortsByModel } : {}),
        tools: Array.isArray(meta.tools) ? meta.tools : [],
        toolsVerified: Boolean(meta.toolsVerified),
        supportsUpload: meta.supportsUpload,
        supportsTempChat: meta.supportsTempChat,
        updatedAt: Number(meta.updatedAt || Date.now()),
      }
    }
    try {
      atomicJson(this._providerMetaCachePath(), { version: 6, providers })
    } catch {
      // Ignore disk persistence errors; in-memory cache stays valid.
    }
  }

  private _projectVerifiedTools(
    liveTools?: ChatToolState[],
    activeToolIds?: string[],
  ): ChatToolState[] {
    const activeSet = activeToolIds ? new Set(activeToolIds) : null
    const projected: ChatToolState[] = []
    const seen = new Set<string>()
    for (const tool of liveTools || []) {
      if (!tool?.id || seen.has(tool.id)) continue
      seen.add(tool.id)
      projected.push({
        ...tool,
        active: activeSet ? activeSet.has(tool.id) : Boolean(tool.active),
      })
    }
    return projected
  }

  private async _pruneDeadTool(providerId: ChatProviderId, toolIdOrName: string, characterId?: string): Promise<void> {
    const needle = String(toolIdOrName || '').trim().toLowerCase()
    if (!needle) return
    const adapter = getProviderById(providerId, this.adapters)
    const toolCfg = (adapter?.toolButtons || []).find(
      (t) =>
        t.id.toLowerCase() === needle ||
        t.name.toLowerCase() === needle ||
        (t.menuLabel && t.menuLabel.toLowerCase() === needle) ||
        (t.menuLabels && t.menuLabels.some((lbl) => lbl.toLowerCase() === needle)),
    )
    const deadKeys = new Set(
      [needle, toolCfg?.id?.toLowerCase(), toolCfg?.name?.toLowerCase()].filter((v): v is string => Boolean(v)),
    )
    const keep = (t: ChatToolState) =>
      !deadKeys.has(t.id.toLowerCase()) && !deadKeys.has(t.name.toLowerCase())
    const cached = this.providerMetaCache.get(providerId)
    if (cached && Array.isArray(cached.tools)) {
      cached.tools = cached.tools.filter(keep)
      this._saveProviderMetaCache()
    }
    const existing = this.providerStates.get(providerId)
    if (existing && adapter && existing.tools.some((t) => !keep(t))) {
      this.providerStates.set(
        providerId,
        this._makeProviderView(adapter, {
          authenticated: existing.authenticated,
          status: existing.status,
          statusDetail: existing.statusDetail,
          currentModel: existing.currentModel,
          tools: existing.tools.filter(keep),
          toolsVerified: existing.toolsVerified,
          supportsUpload: existing.supportsUpload,
          supportsTempChat: existing.supportsTempChat,
        }),
      )
      this.emitEvent('chats:changed', { kind: 'providers' })
    }
    if (characterId) {
      const char = this.store.getOptional(characterId)
      if (char && char.tools.some((id) => deadKeys.has(id.toLowerCase()))) {
        const remaining = char.tools.filter((id) => !deadKeys.has(id.toLowerCase()))
        await this.store.update(characterId, { tools: remaining })
        this.emitEvent('chats:changed', { kind: 'character', characterId })
      }
    }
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
        toolsVerified: true,
        conversations: this.fixtureDriver.getConversations(providerId),
        supportsUpload: true,
        supportsTempChat: true,
        currentUrl: char?.sessionUrl || adapter.url,
        cached: false,
      }
    }

    await this._ensureMetaCacheLoaded()

    const fetchModels = opts.fetchModels ?? true
    const includeConversations = !fetchModels
    const fresh = opts.fresh ?? false
    const hasModelPicker = Boolean(adapter.modelTriggerSelectors?.length || adapter.modelTriggerTextRegex)

    // Fast path: return disk/memory cached models & adapter capabilities immediately (< 2ms)
    // unless caller explicitly asked for a fresh live Chrome scrape.
    const cachedMeta = this.providerMetaCache.get(providerId)
    const cachedModels = this.providerModelsCache.get(providerId) || []
    const cacheMaxAgeMs = char ? 24 * 60 * 60 * 1000 : 45000
    const cacheFreshEnough = Boolean(cachedMeta && Date.now() - Number(cachedMeta.updatedAt || 0) < cacheMaxAgeMs)
    const modelsSatisfied = !fetchModels || !hasModelPicker || cachedModels.length > 0
    const conversationsSatisfied = !includeConversations || Boolean(cachedMeta?.conversations?.length)
    const effectiveModelHint = char?.model || cachedMeta?.currentModel || this.providerStates.get(providerId)?.currentModel || ''
    const cachedEffortsForModel = sanitizeScrapedEfforts(this._getCachedEfforts(providerId, effectiveModelHint))
    const profile = getProviderProfile(providerId)
    const effortsSatisfied =
      !fetchModels ||
      !profile.supportsThinkingEffort ||
      cachedEffortsForModel.length > 0 ||
      !this._isTransportConnected()

    if (!fresh && cacheFreshEnough && modelsSatisfied && conversationsSatisfied && effortsSatisfied && (!fetchModels || cachedMeta?.toolsVerified === true)) {
      const effectiveModel = effectiveModelHint
      const projected = projectSelectedModels(cachedModels, effectiveModel)
      const cachedEfforts = sanitizeScrapedEfforts(this._getCachedEfforts(providerId, projected.resolvedModelName || effectiveModel))
      const effectiveEffort = sanitizeCurrentEffort(char?.effort || cachedMeta?.currentEffort || this.providerStates.get(providerId)?.currentEffort)
      const projectedEfforts = cachedEfforts.map((e) => ({
        ...e,
        selected: effectiveEffort ? e.name.toLowerCase() === effectiveEffort.toLowerCase() : Boolean(e.selected),
      }))
      return {
        ok: true,
        providerId,
        currentModel: projected.resolvedModelName || effectiveModel,
        models: projected.models,
        currentEffort: effectiveEffort,
        efforts: projectedEfforts,
        tools: this._projectVerifiedTools(cachedMeta?.tools, char?.tools),
        toolsVerified: Boolean(cachedMeta?.toolsVerified),
        conversations: cachedMeta?.conversations || [],
        supportsUpload: Boolean(cachedMeta?.supportsUpload ?? adapter.uploadTriggerSelectors?.length),
        supportsTempChat: Boolean(cachedMeta?.supportsTempChat ?? adapter.tempChatSelectors?.length),
        currentUrl: char?.sessionUrl || cachedMeta?.currentUrl || adapter.url,
        cached: true,
      }
    }

    if (this._useNativeDriver(providerId, char?.transport)) {
      const driver = this.nativeDrivers.get(providerId)!
      const host = getNativeWebHost()!
      const live = await this._withNativeAuthAutoSync(providerId, () =>
        driver.getMetaAndModels(host, {
          characterId: char?.id,
          sessionUrl: char?.sessionUrl,
          fresh,
        }),
      )
      const conversations = includeConversations
        ? await driver.listConversations(host, { limit: 50 }).catch(() => [])
        : (cachedMeta?.conversations || [])
      if (live.models.length > 0) this.providerModelsCache.set(providerId, live.models)
      if (live.efforts?.length) this._setCachedEfforts(providerId, live.currentModel, live.efforts)
      this.providerMetaCache.set(providerId, {
        ...cachedMeta,
        currentModel: live.currentModel,
        currentEffort: live.currentEffort || '',
        tools: live.tools.map((t) => ({ ...t, active: false })),
        toolsVerified: live.toolsVerified,
        conversations,
        supportsUpload: live.supportsUpload,
        supportsTempChat: live.supportsTempChat,
        currentUrl: live.currentUrl,
        updatedAt: Date.now(),
      })
      this._saveProviderMetaCache()
      this._markProviderReady(adapter, {
        currentModel: live.currentModel || undefined,
        tools: live.tools,
        toolsVerified: live.toolsVerified,
        supportsUpload: live.supportsUpload,
        supportsTempChat: live.supportsTempChat,
      })
      const effectiveModel = char?.model || live.currentModel
      const projected = projectSelectedModels(live.models, effectiveModel)
      const effectiveEffort = char?.effort || live.currentEffort || ''
      const projectedEfforts = (live.efforts || []).map((e) => ({
        ...e,
        selected: effectiveEffort ? e.name.toLowerCase() === effectiveEffort.toLowerCase() || e.id.toLowerCase() === effectiveEffort.toLowerCase() : Boolean(e.selected),
      }))
      return {
        ok: true,
        providerId,
        currentModel: projected.resolvedModelName || effectiveModel,
        models: projected.models,
        currentEffort: effectiveEffort,
        efforts: projectedEfforts,
        tools: this._projectVerifiedTools(live.tools, char?.tools),
        toolsVerified: live.toolsVerified,
        conversations,
        supportsUpload: live.supportsUpload,
        supportsTempChat: live.supportsTempChat,
        currentUrl: char?.sessionUrl || live.currentUrl,
        cached: false,
      }
    }

    if (!this._isTransportConnected()) throw new Error('Chrome 中继未连接')

    const runWithTab = async (): Promise<ProviderMetaSnapshot> => {
      const tab = char
        ? await this._ensureCharacterTab(char, adapter, 0)
        : await this._ensureProviderCheckTab(adapter)

      const recentlyHydrated = Boolean(tab.hydratedAt && Date.now() - tab.hydratedAt < 15_000)
      if (!recentlyHydrated || fresh) {
        await this._waitForTabHydrated(tab, adapter, 5500)
      }

      let meta: Record<string, any> = {}
      let models = sanitizeScrapedModels(this.providerModelsCache.get(providerId))
      let efforts = sanitizeScrapedEfforts(this._getCachedEfforts(providerId, effectiveModelHint))

      if (this._isExt()) {
        // Chrome manages activation per tab. Character and catalog locks keep
        // operations on that tab ordered while other tabs remain usable.
        meta = (await this.extBridge!.tabOp(tab.tabId!, 'extractMeta', {
          adapter, probeToolMenu: fetchModels, skipConversations: !includeConversations,
        })) || {}
        if (fetchModels && hasModelPicker) {
          const scraped = await this.extBridge!.tabOp(tab.tabId!, 'readModels', { adapter }).catch(() => [])
          if (Array.isArray(scraped) && scraped.length > 0) {
            const rawModels: ChatProviderModelOption[] = sanitizeScrapedModels(
              scraped.map((m: any) => ({
                id: m.id,
                name: m.name,
                description: m.description || '',
                selected: Boolean(m.selected),
                disabled: Boolean(m.disabled),
              })),
            )
            if (rawModels.length > 0) {
              const cleanCurrent = sanitizeCurrentModel(meta.currentModel)
              const normalized = projectSelectedModels(rawModels, cleanCurrent)
              models = normalized.models
              meta.currentModel = normalized.resolvedModelName || cleanCurrent
              this.providerModelsCache.set(providerId, models)
            }
          }
        }
        if (fetchModels && profile.supportsThinkingEffort) {
          const scrapedEff = await this.extBridge!
            .tabOp<{ currentEffort?: string; efforts?: ChatProviderEffortOption[] }>(tab.tabId!, 'readEfforts', { adapter, fresh: fresh || cachedEffortsForModel.length === 0 })
            .catch(() => null)
          if (scrapedEff) {
            const cleanEffs = sanitizeScrapedEfforts(scrapedEff.efforts)
            efforts = cleanEffs
            this._setCachedEfforts(providerId, meta.currentModel || effectiveModelHint, cleanEffs)
            meta.currentEffort = cleanEffs.length > 0 ? sanitizeCurrentEffort(scrapedEff.currentEffort) : ''
          }
        }
      } else {
        if (this.useHiddenTargets) {
          await this.cdp!.ensureHiddenActive(tab.sessionId!)
        }

        meta = (await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter))) || {}

        if (fetchModels && hasModelPicker) {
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
              const rawModels: ChatProviderModelOption[] = scraped.map((m: any) => ({
                id: m.id,
                name: m.name,
                description: m.description || '',
                selected: Boolean(m.selected),
                disabled: Boolean(m.disabled),
              }))
              const normalized = projectSelectedModels(rawModels, meta.currentModel || '')
              models = normalized.models
              if (normalized.resolvedModelName) meta.currentModel = normalized.resolvedModelName
              this.providerModelsCache.set(providerId, models)
            }
          }
        }
      }

    const cleanMetaModel = sanitizeCurrentModel(meta.currentModel)
      meta.currentModel = cleanMetaModel
      const prevMeta = this.providerMetaCache.get(providerId)
      const prevTools = (prevMeta?.tools || this.providerStates.get(providerId)?.tools || []) as ChatToolState[]
      const probedTools = fetchModels
      const didVerifyTools = probedTools && (this._isExt() ? meta.toolsVerified !== false : true)
      const nextToolsVerified = didVerifyTools ? true : Boolean(prevMeta?.toolsVerified)

      let catalogTools: ChatToolState[]
      if (didVerifyTools) {
        catalogTools = this._projectVerifiedTools(meta.tools)
      } else {
        // When we did not probe the tools menu (e.g. getChromeSessions) or the menu failed to open,
        // preserve any previously verified catalog tools rather than wiping them.
        const merged = new Map<string, ChatToolState>()
        for (const prev of prevTools) if (prev?.id) merged.set(prev.id, { ...prev, active: false })
        for (const live of (meta.tools || []) as ChatToolState[]) {
          if (live?.id) merged.set(live.id, { ...live })
        }
        catalogTools = [...merged.values()]
      }

      const verifiedTools = this._projectVerifiedTools(catalogTools, char?.tools)
      const resolvedEffort = typeof meta.currentEffort === 'string'
        ? meta.currentEffort.trim()
        : efforts.find(e => e.selected)?.name || prevMeta?.currentEffort || ''
      this.providerMetaCache.set(providerId, {
        ...prevMeta,
        ...meta,
        currentModel: meta.currentModel || prevMeta?.currentModel || '',
        currentEffort: resolvedEffort,
        tools: catalogTools.map((t) => ({ ...t, active: false })),
        toolsVerified: nextToolsVerified,
        updatedAt: Date.now(),
      })
      this._saveProviderMetaCache()
      this._markProviderReady(adapter, {
        currentModel: meta.currentModel || undefined,
        tools: catalogTools,
        toolsVerified: nextToolsVerified,
        supportsUpload: meta.supportsUpload,
        supportsTempChat: meta.supportsTempChat,
      })

      const existing = this.providerStates.get(providerId)
      const effectiveModel = char?.model || meta.currentModel || existing?.currentModel || ''
      const projected = projectSelectedModels(models, effectiveModel)
      const effectiveEffort = providerId === 'gemini' && !efforts.length ? resolvedEffort : char?.effort || resolvedEffort
      const projectedEfforts = efforts.map((e) => ({
        ...e,
        selected: effectiveEffort ? e.name.toLowerCase() === effectiveEffort.toLowerCase() : Boolean(e.selected),
      }))
      return {
        ok: true,
        providerId,
        currentModel: projected.resolvedModelName || effectiveModel,
        models: projected.models,
        currentEffort: effectiveEffort,
        efforts: projectedEfforts,
        tools: verifiedTools,
        toolsVerified: nextToolsVerified,
        conversations: meta.conversations || [],
        supportsUpload: Boolean(meta.supportsUpload ?? adapter.uploadTriggerSelectors?.length),
        supportsTempChat: Boolean(meta.supportsTempChat ?? adapter.tempChatSelectors?.length),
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
    currentEffort?: string
    efforts?: ChatProviderEffortOption[]
  }> {
    const char = this.store.get(characterId)
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!adapter) throw new Error(`未知的 AI 提供商: ${char.providerId}`)
    if (!modelName || !String(modelName).trim()) throw new Error('model is required')

    if (this._isFixtureProvider(adapter.id)) {
      const res = this.fixtureDriver.switchModel(adapter.id, modelName, char.id)
      await this.store.update(characterId, { model: res.currentModel, preserveUpdatedAt: true })
      this.emitEvent('chats:changed', { kind: 'character', characterId })
      return { ...res, characterId, model: res.currentModel }
    }

    if (this._useNativeDriver(adapter.id, char.transport)) {
      await this._ensureMetaCacheLoaded()
      const cachedModels = this.providerModelsCache.get(adapter.id) || []
      const cached = cachedModels.find(
        (item) =>
          item.id.toLowerCase() === modelName.trim().toLowerCase() ||
          item.name.toLowerCase() === modelName.trim().toLowerCase(),
      )
      const resolvedModel = cached?.name || modelName.trim()
      if (cachedModels.length > 0) {
        const projected = projectSelectedModels(cachedModels, resolvedModel)
        this.providerModelsCache.set(adapter.id, projected.models)
      }
      const prevMeta = this.providerMetaCache.get(adapter.id)
      this.providerMetaCache.set(adapter.id, {
        ...prevMeta,
        currentModel: resolvedModel,
        updatedAt: Date.now(),
      })
      this._saveProviderMetaCache()
      const efforts = sanitizeScrapedEfforts(this._getCachedEfforts(adapter.id, resolvedModel))
      const currentEffort = char.effort || prevMeta?.currentEffort || efforts.find((e) => e.selected)?.name || ''
      await this.store.update(characterId, { model: resolvedModel, preserveUpdatedAt: true })
      this.emitEvent('chats:changed', { kind: 'character', characterId })
      return {
        ok: true,
        characterId,
        providerId: adapter.id,
        currentModel: resolvedModel,
        model: resolvedModel,
        matched: resolvedModel,
        ...(efforts.length ? { currentEffort, efforts } : {}),
      }
    }

    if (!this._isTransportConnected()) throw new Error('Chrome 中继未连接')

    await this._ensureMetaCacheLoaded()
    const cachedModels = this.providerModelsCache.get(adapter.id) || []
    const cached = cachedModels.find(item => item.id === modelName || item.name === modelName)
    const requestedModel = cached?.name || modelName.trim()

    const result = await this._withCharacterLock(characterId, async () => {
      const tab = await this._ensureCharacterTab(char, adapter, 0)
      const recentlyHydrated = Boolean(tab.hydratedAt && Date.now() - tab.hydratedAt < 25_000)
      if (!recentlyHydrated) {
        await this._waitForTabHydrated(tab, adapter, 5500)
      }
      let newModel = requestedModel
      let matched = requestedModel
      let meta: Record<string, any> = {}
      let nextEffort = ''
      let nextEfforts: ChatProviderEffortOption[] | undefined

      if (this._isExt()) {
        const switched = await this.extBridge!.tabOp(tab.tabId!, 'switchModel', { adapter, modelName: requestedModel })
        const efforts = getProviderProfile(adapter.id).supportsThinkingEffort
          ? await this.extBridge!
            .tabOp<{ currentEffort?: string; efforts?: ChatProviderEffortOption[] }>(tab.tabId!, 'readEfforts', { adapter, fresh: true })
            .catch(() => null)
          : null
        newModel = sanitizeCurrentModel(switched?.currentModel) || sanitizeCurrentModel(switched?.matched) || requestedModel
        matched = sanitizeCurrentModel(switched?.matched) || requestedModel
        meta = { currentModel: newModel, tools: switched?.tools }
        if (efforts) {
          const cleanEffs = sanitizeScrapedEfforts(efforts.efforts)
          nextEffort = cleanEffs.length > 0 ? sanitizeCurrentEffort(efforts.currentEffort || switched?.currentEffort) : ''
          nextEfforts = cleanEffs
          this._setCachedEfforts(adapter.id, newModel, cleanEffs)
          const prevMeta = this.providerMetaCache.get(adapter.id)
          this.providerMetaCache.set(adapter.id, {
            ...prevMeta,
            currentModel: newModel,
            currentEffort: nextEffort,
            updatedAt: Date.now(),
          })
        }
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
        const projected = projectSelectedModels(cached, newModel)
        if (projected.resolvedModelName) newModel = projected.resolvedModelName
        this.providerModelsCache.set(adapter.id, projected.models)
        this._saveProviderMetaCache()
      }

      this._markProviderReady(adapter, { currentModel: newModel })
      return {
        currentModel: newModel,
        matched,
        ...(nextEfforts !== undefined ? { currentEffort: nextEffort, efforts: nextEfforts } : {}),
      }
    })

    await this.store.update(characterId, {
      model: result.currentModel,
      ...(result.efforts !== undefined ? { effort: result.currentEffort || null } : {}),
      preserveUpdatedAt: true,
    })
    this.emitEvent('chats:changed', { kind: 'character', characterId })
    return {
      ok: true,
      characterId,
      providerId: adapter.id,
      currentModel: result.currentModel,
      model: result.currentModel,
      matched: result.matched,
      ...(result.efforts !== undefined ? { currentEffort: result.currentEffort || '', efforts: result.efforts } : {}),
    }
  }

  async switchCharacterEffort(characterId: string, effortName: string): Promise<{
    ok: true
    characterId: string
    providerId: ChatProviderId
    currentEffort: string
    effort: string
    efforts: ChatProviderEffortOption[]
  }> {
    const char = this.store.get(characterId)
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!adapter) throw new Error(`未知的 AI 提供商: ${char.providerId}`)
    const requested = String(effortName || '').trim()
    if (!requested) throw new Error('effort is required')

    const binaryThinkProviders = new Set<ChatProviderId>(['deepseek', 'doubao', 'qwen', 'kimi'])
    const isOffRequest = /^(?:off|none|standard|fast|low|disable|disabled|关闭|标准|常规)$/i.test(requested)
    const profile = getProviderProfile(adapter.id)
    const fallbackEfforts: ChatProviderEffortOption[] = (profile.defaultEfforts || []).map((d) => ({
      id: d.id,
      name: d.label,
      selected: d.id.toLowerCase() === requested.toLowerCase() || d.label.toLowerCase() === requested.toLowerCase(),
    }))

    if (this._isFixtureProvider(adapter.id)) {
      await this.store.update(characterId, { effort: requested, preserveUpdatedAt: true })
      this.emitEvent('chats:changed', { kind: 'character', characterId })
      return { ok: true, characterId, providerId: adapter.id, currentEffort: requested, effort: requested, efforts: fallbackEfforts }
    }

    await this._ensureMetaCacheLoaded()
    const modelKey = char.model || this.providerMetaCache.get(adapter.id)?.currentModel || ''

    // Native driver or CDP/disconnected fallback: persist preference cleanly without requiring Chrome extension.
    if (!this._isExt() || this._useNativeDriver(adapter.id, char.transport)) {
      const nextTools = binaryThinkProviders.has(adapter.id)
        ? (isOffRequest ? char.tools.filter((t) => t !== 'think') : [...new Set([...char.tools, 'think'])])
        : undefined
      await this.store.update(characterId, {
        effort: requested,
        ...(nextTools ? { tools: nextTools } : {}),
        preserveUpdatedAt: true,
      })
      this.emitEvent('chats:changed', { kind: 'character', characterId })
      const cached = sanitizeScrapedEfforts(this._getCachedEfforts(adapter.id, modelKey))
      const efforts = (cached.length ? cached : fallbackEfforts).map((e) => ({
        ...e,
        selected: e.id.toLowerCase() === requested.toLowerCase() || e.name.toLowerCase() === requested.toLowerCase(),
      }))
      return { ok: true, characterId, providerId: adapter.id, currentEffort: requested, effort: requested, efforts }
    }

    const result = await this._withCharacterLock(characterId, async () => {
      const tab = await this._ensureCharacterTab(char, adapter, 0)
      const recentlyHydrated = Boolean(tab.hydratedAt && Date.now() - tab.hydratedAt < 25_000)
      if (!recentlyHydrated) {
        await this._waitForTabHydrated(tab, adapter, 5500)
      }

      if (binaryThinkProviders.has(adapter.id)) {
        const enableThink = !isOffRequest
        await this.extBridge!.tabOp(tab.tabId!, 'toggleTool', { adapter, toolIdOrName: 'think', enabled: enableThink }).catch(() => null)
        const liveEffort = enableThink ? 'Deep Think' : 'Standard'
        const liveEfforts: ChatProviderEffortOption[] = fallbackEfforts.map((e) => ({
          ...e,
          selected: enableThink ? e.id !== 'off' : e.id === 'off',
        }))
        this._setCachedEfforts(adapter.id, modelKey, liveEfforts)
        const prevMeta = this.providerMetaCache.get(adapter.id)
        this.providerMetaCache.set(adapter.id, {
          ...prevMeta,
          currentEffort: liveEffort,
          updatedAt: Date.now(),
        })
        this._saveProviderMetaCache()
        this._markProviderReady(adapter)
        const nextTools = enableThink
          ? [...new Set([...char.tools, 'think'])]
          : char.tools.filter((t) => t !== 'think')
        return { currentEffort: liveEffort, efforts: liveEfforts, nextTools }
      }

      const res = await this.extBridge!.tabOp<{
        ok?: boolean
        currentEffort?: string
        matched?: string
        efforts?: ChatProviderEffortOption[]
      }>(tab.tabId!, 'switchEffort', { adapter, effortName: requested })
      const liveEffort = sanitizeCurrentEffort(res?.currentEffort || res?.matched) || requested
      const rawEfforts = sanitizeScrapedEfforts(res?.efforts)
      const cachedEfforts = sanitizeScrapedEfforts(this._getCachedEfforts(adapter.id, modelKey))
      const baseEfforts = rawEfforts.length ? rawEfforts : (cachedEfforts.length ? cachedEfforts : fallbackEfforts)
      const liveEfforts = baseEfforts.map((e) => ({
        ...e,
        selected: e.name.toLowerCase() === liveEffort.toLowerCase() || e.id.toLowerCase() === liveEffort.toLowerCase(),
      }))
      if (liveEfforts.length) this._setCachedEfforts(adapter.id, modelKey, liveEfforts)
      const prevMeta = this.providerMetaCache.get(adapter.id)
      this.providerMetaCache.set(adapter.id, {
        ...prevMeta,
        currentEffort: liveEffort,
        updatedAt: Date.now(),
      })
      this._saveProviderMetaCache()
      this._markProviderReady(adapter)
      return { currentEffort: liveEffort, efforts: liveEfforts, nextTools: undefined as string[] | undefined }
    })

    await this.store.update(characterId, {
      effort: result.currentEffort,
      ...(result.nextTools ? { tools: result.nextTools } : {}),
      preserveUpdatedAt: true,
    })
    this.emitEvent('chats:changed', { kind: 'character', characterId })
    return {
      ok: true,
      characterId,
      providerId: adapter.id,
      currentEffort: result.currentEffort,
      effort: result.currentEffort,
      efforts: result.efforts,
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
      const syncGeminiTaskMode =
        adapter.id === 'gemini' &&
        (String(toolIdOrName || '').trim().toLowerCase() === 'task' ||
          activeTools.includes('task') !== (char.tools || []).includes('task'))
      await this.store.update(characterId, {
        tools: activeTools,
        ...(syncGeminiTaskMode ? { providerMode: activeTools.includes('task') ? 'task' : null } : {}),
        preserveUpdatedAt: true,
      })
      this.emitEvent('chats:changed', { kind: 'character', characterId })
      return { ...res, characterId, activeTools }
    }

    if (this._useNativeDriver(adapter.id, char.transport)) {
      await this._ensureMetaCacheLoaded()
      const needle = String(toolIdOrName || '').trim().toLowerCase()
      const cachedTools = (this.providerMetaCache.get(adapter.id)?.tools || this.providerStates.get(adapter.id)?.tools || []) as ChatToolState[]
      const matchedCfg = (adapter.toolButtons || []).find(
        (t) =>
          t.id.toLowerCase() === needle ||
          t.name.toLowerCase() === needle ||
          (t.menuLabel && t.menuLabel.toLowerCase() === needle) ||
          (t.menuLabels && t.menuLabels.some((lbl) => lbl.toLowerCase() === needle)),
      )
      const matchedCached = cachedTools.find(
        (t) => t.id.toLowerCase() === needle || t.name.toLowerCase() === needle,
      )
      const resolvedId = matchedCfg?.id || matchedCached?.id || String(toolIdOrName || '').trim()
      const toolLabel = matchedCfg?.name || matchedCached?.name || resolvedId
      const currentSet = new Set(char.tools || [])
      const nextEnabled = typeof enabled === 'boolean' ? enabled : !currentSet.has(resolvedId)
      if (nextEnabled) currentSet.add(resolvedId)
      else currentSet.delete(resolvedId)
      const activeTools = [...currentSet]

      const baseCatalog: ChatToolState[] = cachedTools.length
        ? cachedTools
        : (adapter.toolButtons || []).map((b) => ({
            id: b.id,
            name: b.name,
            icon: b.icon || 'sparkles',
            active: false,
            ...(b.inMenu ? { inMenu: true } : {}),
          }))
      const toolsMap = new Map<string, ChatToolState>()
      for (const item of baseCatalog) {
        toolsMap.set(item.id, { ...item, active: currentSet.has(item.id) })
      }
      if (!toolsMap.has(resolvedId)) {
        toolsMap.set(resolvedId, { id: resolvedId, name: toolLabel, icon: 'sparkles', active: nextEnabled })
      }
      const tools = [...toolsMap.values()]
      await this.store.update(characterId, {
        tools: activeTools,
        ...(adapter.id === 'gemini' && resolvedId === 'task'
          ? { providerMode: nextEnabled ? 'task' : null }
          : {}),
        preserveUpdatedAt: true,
      })
      this.emitEvent('chats:changed', { kind: 'character', characterId })
      return {
        ok: true,
        characterId,
        providerId: adapter.id,
        tool: toolLabel,
        tools,
        activeTools,
        currentModel: char.model || this.providerMetaCache.get(adapter.id)?.currentModel || '',
      }
    }

    if (!this._isTransportConnected()) throw new Error('Chrome 中继未连接')

    const result = await this._withCharacterLock(characterId, async () => {
      const tab = await this._ensureCharacterTab(char, adapter, 0)
      const recentlyHydrated = Boolean(tab.hydratedAt && Date.now() - tab.hydratedAt < 25_000)
      if (!recentlyHydrated) {
        await this._waitForTabHydrated(tab, adapter, 5500)
      }
      let meta: Record<string, any> = {}
      let toolLabel = toolIdOrName

      const combineCharacterTools = (liveTools: ChatToolState[]) => {
        // Provider cache supplies the verified tool catalog, but initial active flags belong ONLY to THIS character.
        const prevTools = (this.providerMetaCache.get(adapter.id)?.tools || this.providerStates.get(adapter.id)?.tools || []) as ChatToolState[]
        const charActiveSet = new Set(char.tools)
        const mergedMap = new Map<string, ChatToolState>()
        for (const prev of prevTools) {
          if (prev?.id) mergedMap.set(prev.id, { ...prev, active: charActiveSet.has(prev.id) })
        }
        for (const live of liveTools) {
          if (live?.id) mergedMap.set(live.id, { ...live })
        }
        return [...mergedMap.values()]
      }

      const needleTool = toolIdOrName.trim().toLowerCase()
      const matchedToolCfg = (adapter.toolButtons || []).find(
        (t) =>
          t.id.toLowerCase() === needleTool ||
          t.name.toLowerCase() === needleTool ||
          (t.menuLabel && t.menuLabel.toLowerCase() === needleTool) ||
          (t.menuLabels && t.menuLabels.some((lbl) => lbl.toLowerCase() === needleTool)),
      )

      if (enabled !== undefined) {
        const curMeta = this._isExt()
          ? await this.extBridge!.tabOp(tab.tabId!, 'extractMeta', { adapter, skipConversations: true }).catch(() => null)
          : await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter)).catch(() => null)
        const match = (curMeta?.tools || []).find(
          (t: any) =>
            String(t.id).toLowerCase() === needleTool || String(t.name).toLowerCase() === needleTool,
        )
        const current = match ? Boolean(match.active) : undefined
        // Only short-circuit when DOM state is authoritative: direct (non-menu) toggle or explicit active chip ON.
        // Never silently skip turning OFF an inMenu tool that this character has enabled!
        const canShortCircuit =
          current === enabled &&
          (current === true || !matchedToolCfg?.inMenu || !char.tools.includes(matchedToolCfg.id))
        if (canShortCircuit) {
          const combinedTools = combineCharacterTools((curMeta?.tools || []) as ChatToolState[])
          return {
            toolLabel: match?.name || toolLabel,
            tools: combinedTools,
            currentModel: String(curMeta?.currentModel || char.model || ''),
          }
        }
      }

      try {
        if (this._isExt()) {
          const res = await this.extBridge!.tabOp(tab.tabId!, 'toggleTool', { adapter, toolIdOrName, enabled })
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
              (t.menuLabel && t.menuLabel.toLowerCase() === needle) ||
              (t.menuLabels && t.menuLabels.some((lbl) => lbl.toLowerCase() === needle)),
          )
          toolLabel = toolCfg?.name || toolIdOrName

          let activated = false
          let toggledDirect = false
          const directSelectors = [...(toolCfg?.activeSelectors || []), ...(toolCfg?.selectors || [])]
          if (directSelectors.length > 0) {
            const btn = await this.cdp!.evaluate(tab.sessionId!, buildFindTriggerExpression(directSelectors))
            if (btn?.found) {
              await this.cdp!.clickAt(tab.sessionId!, btn.cx, btn.cy).catch(() => {})
              await sleep(250)
              activated = true
              toggledDirect = true
            }
          }

          if (!activated && adapter.toolMenuTriggerSelectors?.length) {
            const menuTrigger = await this.cdp!.evaluate(
              tab.sessionId!,
              buildFindTriggerExpression(adapter.toolMenuTriggerSelectors),
            )
            if (menuTrigger?.found) {
              await this.cdp!.clickAt(tab.sessionId!, menuTrigger.cx, menuTrigger.cy).catch(() => {})
              await sleep(320)
              const labels = [
                ...(toolCfg?.menuLabels || []),
                ...(toolCfg?.menuLabel ? [toolCfg.menuLabel] : []),
                toolCfg?.name || toolIdOrName,
              ]
              for (const label of labels) {
                const clicked = await this.cdp!.evaluate(tab.sessionId!, buildClickOpenMenuOptionExpression(label))
                if (clicked?.clicked) {
                  activated = true
                  await sleep(250)
                  break
                }
              }
              if (!activated) {
                await this.cdp!.pressEscape(tab.sessionId!)
              }
            }
          }

          if (!activated) {
            throw new Error(`${adapter.name} 当前未找到功能「${toolCfg?.name || toolIdOrName}」`)
          }

          meta = (await this.cdp!.evaluate(tab.sessionId!, buildExtractMetaExpression(adapter))) || {}
          if (toolCfg) {
            const liveTools = [...((meta.tools || []) as ChatToolState[])]
            const foundIdx = liveTools.findIndex((t) => t.id === toolCfg.id)
            if (foundIdx < 0) {
              liveTools.push({
                id: toolCfg.id,
                name: toolCfg.name,
                icon: toolCfg.icon || 'slider.horizontal.3',
                active: toggledDirect ? false : (enabled ?? !char.tools.includes(toolCfg.id)),
                inMenu: Boolean(toolCfg.inMenu),
              })
              meta.tools = liveTools
            }
          }
        }
      } catch (err) {
        if (/当前未找到功能/.test(String((err as Error)?.message || ''))) {
          await this._pruneDeadTool(adapter.id, toolIdOrName, characterId)
        }
        throw err
      }

      const combinedTools = combineCharacterTools((meta.tools || []) as ChatToolState[])
      const existingMeta = this.providerMetaCache.get(adapter.id) || {}
      this.providerMetaCache.set(adapter.id, {
        ...existingMeta,
        currentModel: meta.currentModel || existingMeta.currentModel || '',
        tools: combinedTools.map((t) => ({ ...t, active: false })),
        updatedAt: Date.now(),
      })
      this._saveProviderMetaCache()
      this._markProviderReady(adapter, {
        currentModel: meta.currentModel || undefined,
        tools: combinedTools.map((t) => ({ ...t, active: false })),
      })

      return {
        toolLabel,
        tools: combinedTools,
        currentModel: String(meta.currentModel || char.model || ''),
      }
    })

    const activeTools = result.tools.filter((t) => t.active).map((t) => t.id)
    const syncGeminiTaskMode =
      adapter.id === 'gemini' &&
      (String(toolIdOrName || '').trim().toLowerCase() === 'task' ||
        activeTools.includes('task') !== (char.tools || []).includes('task'))
    await this.store.update(characterId, {
      tools: activeTools,
      ...(syncGeminiTaskMode ? { providerMode: activeTools.includes('task') ? 'task' : null } : {}),
      preserveUpdatedAt: true,
    })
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
    if (this._useNativeDriver(providerId)) {
      const driver = this.nativeDrivers.get(providerId)!
      const host = getNativeWebHost()!
      const all = await this._withNativeAuthAutoSync(providerId, () =>
        driver.listConversations(host, { query, limit: 100, offset: 0 }),
      ).catch(() => [])
      // Seamless dual-channel resilience: if native returned 0 (e.g. DeepSeek before native login/ext reload
      // or transient native proxy drop) while Chrome extension IS connected, fall back to Chrome tab history!
      if (all.length > 0 || !this._isExt()) {
        const sessions = all.slice(offset, limit === undefined ? undefined : offset + limit)
        const currentModel = this.providerMetaCache.get(providerId)?.currentModel || this.providerStates.get(providerId)?.currentModel || ''
        return {
          ok: true as const,
          providerId,
          currentModel,
          sessions,
          conversations: sessions,
          visibleCount: all.length,
          nextOffset: offset + sessions.length < all.length ? offset + sessions.length : null,
        }
      }
      const adapter = getProviderById(providerId, this.adapters)
      if (adapter) {
        try {
          const extSessions = await this._withProviderCheckLock(adapter.id, async () => {
            const tab = await this._ensureProviderCheckTab(adapter)
            await this._waitForTabHydrated(tab, adapter, 4000)
            const meta = (await this.extBridge!.tabOp<{ conversations?: ChatChromeConversation[]; currentModel?: string }>(
              tab.tabId!,
              'extractMeta',
              { adapter, probeToolMenu: false, skipConversations: false },
            )) || {}
            return meta
          })
          const term = query.trim().toLowerCase()
          const rawList = Array.isArray(extSessions.conversations) ? extSessions.conversations : []
          const visible = term ? rawList.filter((item) => item.title.toLowerCase().includes(term)) : rawList
          const sessions = visible.slice(offset, limit === undefined ? undefined : offset + limit)
          return {
            ok: true as const,
            providerId,
            currentModel: extSessions.currentModel || this.providerMetaCache.get(providerId)?.currentModel || '',
            sessions,
            conversations: sessions,
            visibleCount: visible.length,
            nextOffset: offset + sessions.length < visible.length ? offset + sessions.length : null,
          }
        } catch {
          // Fall through and return empty native list cleanly.
        }
      }
      return {
        ok: true as const,
        providerId,
        currentModel: this.providerMetaCache.get(providerId)?.currentModel || '',
        sessions: [],
        conversations: [],
        visibleCount: 0,
        nextOffset: null,
      }
    }
    const meta = await this.getModelsAndMeta({ providerId, fetchModels: false, fresh: refresh })
    const term = query.trim().toLowerCase()
    const visible = term ? meta.conversations.filter(item => item.title.toLowerCase().includes(term)) : meta.conversations
    const sessions = visible.slice(offset, limit === undefined ? undefined : offset + limit)
    return {
      ok: true as const, providerId, currentModel: meta.currentModel, sessions, conversations: sessions,
      visibleCount: visible.length, nextOffset: offset + sessions.length < visible.length ? offset + sessions.length : null,
    }
  }

  private async findNewGeminiResearchThread(before: Set<string>, prompt: string): Promise<string | undefined> {
    const { sessions } = await this.getChromeSessions('gemini', true)
    const urls = new Set(sessions.map(item => item.url).filter(Boolean))
    if (![...before].some(url => urls.has(url))) return
    const added = [...urls].filter(url => !before.has(url))
    if (added.length !== 1) return
    const history = await this.readChromeConversation({providerId: 'gemini', url: added[0]})
    const questions = history.messages.filter(message => message.role === 'user')
    if (questions.length === 1 && matchesSubmittedPrompt(questions[0].text, prompt)) return history.url
  }

  private readChatGptResearchPanel(tabId: number, url: string) {
    return this.extBridge!.tabOp<ChatGptResearchPanel | null>(tabId, 'chatgptResearchPanel', {url}, 4500).catch(() => null)
  }

  async readChromeConversation(opts: ChromeConversationTarget, expectedTurn?: { prompt: string; beforeCount: number; research: boolean; image: boolean; followPlan?: boolean; nativeSelections?: readonly string[] }): Promise<ProviderHistory> {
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
    if (this._useNativeDriver(adapter.id, character?.transport)) {
      const driver = this.nativeDrivers.get(adapter.id)!
      const host = getNativeWebHost()!
      try {
        const nativeHistory = await this._withNativeAuthAutoSync(adapter.id, () =>
          driver.readConversation(host, {
            url: validatedUrl,
            remoteConversationId: character?.remoteConversationId,
            title,
          }),
        )
        if (nativeHistory.messages.length > 0 || !this._isExt()) {
          return {
            ok: true as const,
            providerId: adapter.id,
            title: nativeHistory.title,
            url: nativeHistory.url,
            ...(nativeHistory.remoteConversationId ? { remoteConversationId: nativeHistory.remoteConversationId } : {}),
            currentModel: nativeHistory.currentModel || '',
            messages: nativeHistory.messages.map((m) => ({
              role: m.role,
              text: m.text,
              ...(m.created !== undefined ? { created: m.created } : {}),
              ...(m.modelId ? { modelId: m.modelId } : {}),
              ...(m.thinkingText ? { thinkingText: m.thinkingText } : {}),
              ...(m.researchState ? { researchState: m.researchState } : {}),
              ...(m.interactiveActions?.length ? { interactiveActions: m.interactiveActions } : {}),
              ...(m.citations?.length ? { citations: m.citations } : {}),
              ...(m.toolCalls?.length ? { toolCalls: m.toolCalls } : {}),
              ...(m.documents ? { documents: m.documents } : {}),
              ...(m.error ? { error: m.error } : {}),
            })),
          }
        }
      } catch (err) {
        if (!this._isExt()) throw err
        // Seamless fallback to connected Chrome extension reader below when native is unauthenticated or hit network error!
      }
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
      const conversationKey = (value: string) => {
        if (adapter.id === 'grok') {
          const address = new URL(value)
          if (/^\/c\/[^/]+\/?$/.test(address.pathname)) return `${address.origin}${address.pathname.replace(/\/$/, '')}`
        }
        return value.replace(/\/$/, '')
      }
      const deadline = Date.now() + (expectedTurn ? 12000 : 5500)
      let raw: { role?: string; text?: string }[] = []
      let url = ''
      let pageTitle = ''
      let sawUserOnlyAt = 0
      while (Date.now() < deadline) {
        const page = await inspect()
        if (isChallengePage(page || {})) throw Error(`${adapter.name} requires verification in Chrome`)
        if (page?.hasLoginPrompt) throw Error(`Sign in to ${adapter.name} in Chrome`)
        if (isChatGPTThreadLimited(adapter.id, page)) throw Error(CHATGPT_THREAD_LIMIT_MESSAGE)
        if (page?.url) {
          url = validateProviderUrl(adapter, page.url)
          const matches = validatedUrl
            ? conversationKey(url) === conversationKey(validatedUrl)
            : conversationKey(url) !== conversationKey(startPage)
          if (matches) {
            if (adapter.id === 'claude_code' && extension && this.extBridge!.supports?.('copilotConversation')) {
              const portal = await this.extBridge!.tabOp<{chatId?:string; accountId:string; modelId:string; title:string; messages:ProviderHistoryMessage[]}>(
                tab.tabId!, 'copilotConversation', {action:'history'})
              if (!portal.chatId || new URL(url).searchParams.get('chat') !== portal.chatId) throw Error('Claude 工作台未确认需要读取的会话')
              return {ok:true as const,providerId:adapter.id,url,title:portal.title||adapter.name,currentModel:page.currentModel||portal.modelId,
                accountId:portal.accountId,messages:portal.messages}
            }
            raw = extension
              ? await this.extBridge!.tabOp(tab.tabId!, 'extractHistory', { adapter, expectLatestImage: expectedTurn?.image === true })
              : await this.cdp!.evaluate(tab.sessionId!, buildExtractHistoryMessagesExpression(adapter))
            if (raw?.length) {
              pageTitle = String(page.title || '').replace(/\s+/g, ' ').trim().slice(0, 90)
              if (expectedTurn) {
                if (raw.at(-1)?.role === 'assistant' && raw.filter(m => m.role === 'assistant').length > expectedTurn.beforeCount) break
              } else {
                if (raw.some(m => m.role === 'assistant')) break
                if (!sawUserOnlyAt) sawUserOnlyAt = Date.now()
                if (Date.now() - sawUserOnlyAt >= 750) break
              }
            }
          }
        }
        await sleep(220)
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
      const messages: ProviderHistoryMessage[] = raw.map(message => ({
        role: (message.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
        text: message.role === 'user'
          ? (message.text || '').replace(/^(?:你说[：:\s]*|You said[：:\s]*|You\n+)/i, '').trim()
          : cleanExtractedText(message.text || ''),
      })).filter(message => message.text.length > 0)
      const lastMessage = messages.at(-1)
      let embeddedReport: ChatGptResearchPanel | null = null
      if (extension && adapter.id === 'chatgpt' && lastMessage?.role === 'assistant' && (!expectedTurn || expectedTurn.research)) {
        embeddedReport = await this.readChatGptResearchPanel(tab.tabId!, url)
        if (!embeddedReport && isChatGptResearchPlaceholder(lastMessage.text)) {
          const panelDeadline = Date.now() + 6500
          while (!embeddedReport && Date.now() < panelDeadline) {
            await sleep(300)
            embeddedReport = await this.readChatGptResearchPanel(tab.tabId!, url)
          }
        }
      }
      if (embeddedReport && lastMessage) Object.assign(lastMessage, embeddedReport)
      if (expectedTurn) {
        // Gemini records its own Start research button as a user message after the plan.
        // Keep an explicitly typed follow-up, and collapse only a confirmed control turn for this prompt.
        if (expectedTurn.research && messages.length >= 4) {
          const original = messages.at(-4), plan = messages.at(-3), start = messages.at(-2)
          if (original?.role === 'user' && matchesSubmittedPrompt(original.text, expectedTurn.prompt) &&
              plan?.role === 'assistant' && start?.role === 'user' &&
              ['开始研究', 'Start research'].some(label => matchesSubmittedPrompt(start.text, label))) {
            messages.splice(messages.length - 3, 2)
          }
        }
        const outgoing = messages.at(-2)
        const matches = outgoing?.role === 'user' && (adapter.id === 'grok'
          ? matchesGrokPrompt(outgoing.text, expectedTurn.prompt, expectedTurn.nativeSelections)
          : matchesSubmittedPrompt(outgoing.text, expectedTurn.prompt))
        if (!extension || !matches || messages.at(-1)?.role !== 'assistant') {
          throw Error('The matching reply is not available yet')
        }
        if (!embeddedReport) {
          const snapshot = () => this.extBridge!.tabOp<ResponseSnapshotResult>(tab.tabId!, 'responseSnapshot', {
            adapter, deepResearchEnabled: expectedTurn.research, imageGenerationEnabled: expectedTurn.image, openResearchReport: expectedTurn.research,
          })
          const settled = (s: ResponseSnapshotResult) => Boolean(s.url && conversationKey(s.url) === conversationKey(url)) && s.count > expectedTurn.beforeCount &&
            !s.isGenerating && !s.researchActive && Boolean(cleanExtractedText(s.lastText)) &&
            (adapter.id !== 'chatgpt' || !expectedTurn.image || s.lastText.includes('!['))
          let first = await snapshot()
          while (!first.researchPlanReady && !settled(first) && Date.now() < deadline) {
            await sleep(250)
            first = await snapshot()
          }
          if (expectedTurn.followPlan && first.researchPlanReady && first.url === url && first.count === expectedTurn.beforeCount + 1) {
            return {ok: true, providerId: adapter.id, title: adapter.name, currentModel: '', url, messages, pendingResearchPlan: true}
          }
          if (!settled(first)) throw Error('The provider is still generating')
          await sleep(1200)
          const second = await snapshot()
          if (!settled(second) || first.lastText !== second.lastText) throw Error('The reply is still updating')
          messages[messages.length - 1].text = cleanExtractedText(second.lastText)
        }
      }
      if (!messages.length) throw Error('Chrome did not expose any readable messages')
      await this._ensureMetaCacheLoaded()
      const cachedModels = this.providerModelsCache.get(adapter.id) || []
      const rawCurrentModel = String(meta?.currentModel || '')
      const resolvedCurrentModel =
        (rawCurrentModel && cachedModels.length > 0
          ? projectSelectedModels(cachedModels, rawCurrentModel).resolvedModelName
          : '') || rawCurrentModel
      const metaMatchedTitle = Array.isArray(meta?.conversations)
        ? meta.conversations
            .find((item: { url?: string; title?: string }) => {
              if (!item?.url) return false
              try {
                return conversationKey(validateProviderUrl(adapter, item.url)) === conversationKey(url)
              } catch {
                return false
              }
            })
            ?.title?.trim() || ''
        : ''
      return { ok: true as const, providerId: adapter.id, url, title: title || metaMatchedTitle || pageTitle || adapter.name,
        currentModel: resolvedCurrentModel, messages }
    })
  }

  refreshLateReply(character: ChatCharacter): void {
    const round = character.rounds.at(-1)
    const verifyGrok = character.providerId === 'grok' && /^https:\/\/grok\.com\/c\//i.test(round?.sessionUrl || '') &&
      !round?.providerHistoryVerified
    const verifyChatGptImage = character.providerId === 'chatgpt' && round?.tools?.includes('image') && !round.assistantText.includes('![')
    const verifyChatGptResearch = character.providerId === 'chatgpt' && round && isChatGptResearchPlaceholder(round.assistantText)
    const useNativeRecovery = !this._isExt() && this._useNativeDriver(character.providerId, character.transport)
    const recoverable = verifyGrok || verifyChatGptImage || character.providerId === 'gemini' ||
      verifyChatGptResearch || (character.providerId === 'chatgpt' && round?.tools?.includes('deep_research')) ||
      (character.providerId === 'claude_code' && this.extBridge?.supports?.('copilotConversation')) ||
      (useNativeRecovery && round && (round.status === 'error' || round.status === 'interrupted') && mayHaveLateReply(round.assistantText, round.error))
    if (!recoverable || (!this._isExt() && !useNativeRecovery) || !round?.prompt || !round.sessionUrl ||
      round.sessionUrl !== character.sessionUrl || !['done', 'error', 'interrupted'].includes(round.status) ||
      (!verifyGrok && !verifyChatGptImage && round.status !== 'interrupted' && !mayHaveLateReply(round.assistantText, round.error))) return
    const now = Date.now()
    for (const [id, time] of this.lateChecks) if (now - time >= 180000) this.lateChecks.delete(id)
    if (this.lateChecks.has(round.id)) return
    this.lateChecks.set(round.id, now)
    const url = round.sessionUrl
    const previous = character.rounds.slice(0,-1).filter(item => item.sessionUrl === url)
    if (previous.some(item => item.status !== 'done' || !item.assistantText)) return
    void this._withCharacterLock(character.id, async () => {
      if (useNativeRecovery) {
        const driver = this.nativeDrivers.get(character.providerId)
        const host = getNativeWebHost()
        if (!driver?.readConversation || !host?.isAvailable()) return
        const history = await driver.readConversation(host, {
          url,
          remoteConversationId: character.remoteConversationId,
        })
        const answers = (history?.messages || []).filter((item) => item.role === 'assistant')
        const users = (history?.messages || []).filter((item) => item.role === 'user')
        const assistant = answers.at(-1)
        const reply = assistant?.text?.trim()
        if (
          !assistant ||
          !reply ||
          mayHaveLateReply(reply) ||
          !matchesSubmittedPrompt(users.at(-1)?.text ?? '', round.prompt, round.wirePrompt)
        ) {
          return
        }
        const current = this.store.getOptional(character.id)
        const last = current?.rounds.at(-1)
        if (current?.sessionUrl !== url || last?.id !== round.id || last.updatedAt !== round.updatedAt) return
        const savedText = await this._stageReturnedImages(reply, { finalize: true })
        await this.store.updateRound(character.id, round.id, {
          assistantText: savedText,
          status: 'done',
          error: undefined,
        })
        await this.store.healRecoveredRounds(character.id, round.id).catch(() => {})
        this.emitEvent('chats:changed', { kind: 'character', characterId: character.id, roundId: round.id, recovered: true })
        return
      }
      const saved = await this.readChromeConversation({providerId:character.providerId,url}, {
        prompt:round.prompt, beforeCount:previous.length, nativeSelections: round.nativeSelections,
        research:Boolean(verifyChatGptResearch || round.tools?.includes('deep_research')), image:round.tools?.includes('image') ?? false,
      })
      const answers = saved.messages.filter(item => item.role === 'assistant')
      const users = saved.messages.filter(item => item.role === 'user')
      const previousUsers = previous.filter(item => item.prompt)
      const assistant = answers.at(-1)
      const reply = assistant?.text
      if (character.accountId && (assistant?.accountId !== character.accountId || users.at(-1)?.accountId !== character.accountId)) return
      // Match the whole confirmed prefix as well as the new prompt. A repeated "hi"
      // must never pick up the answer to a prior turn or replace a changed conversation.
      if (!assistant || (!reply && !assistant.error) || !(verifyGrok ? matchesGrokPrompt(users.at(-1)?.text ?? '', round.prompt, round.nativeSelections, round.wirePrompt) : matchesSubmittedPrompt(users.at(-1)?.text ?? '', round.prompt, round.wirePrompt)) || mayHaveLateReply(reply) || answers.length !== previous.length + 1 ||
        users.length !== previousUsers.length + 1 ||
        previousUsers.some((item, i) => !(verifyGrok ? matchesGrokPrompt(users[i].text, item.prompt, item.nativeSelections, item.wirePrompt) : matchesSubmittedPrompt(users[i].text, item.prompt, item.wirePrompt))) ||
        (!verifyGrok && previous.some((item,i) => item.assistantText.trim() !== answers[i].text.trim()))) return
      const current = this.store.getOptional(character.id)
      const last = current?.rounds.at(-1)
      if (current?.sessionUrl !== url || last?.id !== round.id || last.updatedAt !== round.updatedAt) return
      if (verifyChatGptImage && !reply?.includes('![')) return
      const savedText = await this._stageReturnedImages(reply || '', {finalize:true})
      await this.store.updateRound(character.id,round.id,{assistantText:savedText,status:assistant.error ? 'error' : 'done',error:assistant.error || undefined,
        ...(assistant.researchState ? {researchState:assistant.researchState} : {}),
        ...(assistant.thinkingText !== undefined ? {thinkingText:assistant.thinkingText} : {}),
        ...(verifyGrok ? { providerHistoryVerified: true } : {}),
        ...(assistant.documents?.length ? {replyDocuments: assistant.documents.map(file =>
          round.replyDocuments?.find(saved => saved.id === file.id && saved.name === file.name && saved.attachment) || file)} : {}),
        ...(assistant.accountId ? {accountId:assistant.accountId} : {})})
      if (!assistant.error && savedText.trim()) {
        await this.store.healRecoveredRounds(character.id, round.id).catch(() => {})
      }
      this.emitEvent('chats:changed',{kind:'character',characterId:character.id,roundId:round.id,recovered:true})
    }).catch(() => { /* A pending website reply remains eligible on a later visit. */ })
  }

  async fetchReplyDocument(id: string, roundId: string, fileId: string): Promise<ChatAttachmentDescriptor> {
    return this._withCharacterLock(id, async () => {
      const character = this.store.get(id)
      const round = character.rounds.find(item => item.id === roundId)
      const document = round && replyDocumentsForRound(round).find(file => file.id === fileId)
      if (!document || !round?.sessionUrl) throw Error('此回复中没有这个文档。')
      if (document.attachment) return document.attachment
      const adapter = getProviderById(character.providerId, this.adapters)
      if (!adapter || !['grok', 'claude_code'].includes(adapter.id)) throw Error('此网页暂不支持直接保存回复文档。')
      const url = validateProviderUrl(adapter, round.sessionUrl)
      let result: { name: string; dataBase64: string } | null = null
      if (this._useNativeDriver(character.providerId, character.transport)) {
        const driver = this.nativeDrivers.get(character.providerId)
        const host = getNativeWebHost()
        if (driver?.fetchReplyDocument && host) {
          result = await driver.fetchReplyDocument(host, {
            url,
            fileId: document.id,
            name: document.name,
            prompt: round.prompt,
          }).catch(() => null)
        }
      }
      if (!result) {
        if (!this._isExt()) throw Error('连接 Chrome 或使用应用内原生会话后可保存此文档。')
        const tab = await this.openManagedTab(url, 0)
        const bridge = this.extBridge!
        try {
          result = adapter.id === 'grok'
            ? await bridge.tabOp(tab.tabId!, 'grokReplyDocument', {
              url, name: document.name, prompt: round.prompt, selections: round.nativeSelections,
            })
            : await bridge.tabOp(tab.tabId!, 'copilotConversation', {
              action: 'document', chatId: new URL(url).searchParams.get('chat'), prompt: round.prompt,
              fileId: document.id, name: document.name, accountId: round.accountId || character.accountId,
            })
        } finally {
          await bridge.closeTab(tab.tabId!).catch(() => {})
        }
      }
      if (result?.name !== document.name || typeof result.dataBase64 !== 'string') throw Error('网页返回的文档与回复不匹配。')
      const prefix = Buffer.from(result.dataBase64.slice(0, 12), 'base64').toString('latin1')
      if (/\.pdf$/i.test(document.name) ? !prefix.startsWith('%PDF-') : !prefix.startsWith('PK\x03\x04')) {
        throw Error('网页返回的文件与文档格式不匹配。')
      }
      const current = this.store.get(id)
      const currentRound = current.rounds.find(item => item.id === roundId)
      if (!currentRound || currentRound.sessionUrl !== url && currentRound.sessionUrl !== round.sessionUrl ||
          currentRound.prompt !== round.prompt) throw Error('回复已发生变化，请重新选择文档。')
      const documents = replyDocumentsForRound(currentRound)
      if (!documents.some(file => file.id === fileId && file.name === document.name)) throw Error('回复已发生变化，请重新选择文档。')
      const attachment = stageAttachment({ name: document.name, dataBase64: result.dataBase64 }, this.config.attachmentsDir)
      try {
        await this.store.updateRound(id, roundId, {
          replyDocuments: documents.map(file => file.id === fileId ? { ...file, attachment } : file),
        })
      } catch (error) {
        await fs.unlink(attachment.path).catch(() => {})
        throw error
      }
      this.emitEvent('chats:changed', { kind: 'character', characterId: id, roundId })
      return attachment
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
    if (targetChar?.accountId && scrapeResult.accountId && targetChar.accountId !== scrapeResult.accountId) throw Error('这条工作台会话来自另一个账号，请作为独立会话导入。')
    if (!scrapeResult.messages.length && targetChar?.rounds.length) throw Error('No Chrome messages were available to import')

    const now = new Date().toISOString()
    const importedRounds: ChatRound[] = []
    for (const msg of scrapeResult.messages) {
      const timestamp = typeof msg.created === 'number' ? new Date(msg.created * 1000).toISOString() : now
      if (msg.role === 'user') {
        const unpacked = unpackPackedSkillsPrompt(msg.text)
        const restoredSkills = unpacked.hadPackedSkills
          ? (this.skills ? this.skills.enrichRefs(unpacked.skills) : unpacked.skills)
          : undefined
        importedRounds.push({
          id: `cr_${randomUUID()}`,
          prompt: unpacked.hadPackedSkills ? unpacked.prompt : msg.text,
          ...(restoredSkills?.length ? { skills: restoredSkills, wirePrompt: msg.text } : {}),
          attachments: [],
          ...(msg.accountId ? {accountId:msg.accountId} : {}),
          assistantText: '',
          status: 'done',
          model: msg.modelId || scrapeResult.currentModel || undefined,
          sessionUrl: scrapeResult.url,
          createdAt: timestamp,
          updatedAt: timestamp,
        })
      } else {
        const assistantText = await this._stageReturnedImages(msg.text, {finalize:true})
        const prev = importedRounds[importedRounds.length - 1]
        if (prev && !prev.assistantText) {
          prev.assistantText = assistantText
          prev.updatedAt = timestamp
          if (msg.documents?.length) prev.replyDocuments = msg.documents
          if (msg.researchState) prev.researchState = msg.researchState
          if (msg.thinkingText !== undefined) prev.thinkingText = msg.thinkingText
          if (msg.citations?.length) prev.citations = msg.citations
          if (msg.toolCalls?.length) prev.toolCalls = msg.toolCalls
          if (msg.interactiveActions?.length) prev.interactiveActions = msg.interactiveActions
          if (msg.modelId) prev.model = msg.modelId
          if (msg.error) { prev.error = msg.error; prev.status = 'error' }
          if (msg.accountId) prev.accountId = msg.accountId
        } else {
          importedRounds.push({
            id: `cr_${randomUUID()}`,
            prompt: '',
            attachments: [],
            assistantText,
            ...(msg.documents?.length ? {replyDocuments:msg.documents} : {}),
            ...(msg.researchState ? {researchState:msg.researchState} : {}),
            ...(msg.thinkingText !== undefined ? {thinkingText:msg.thinkingText} : {}),
            ...(msg.citations?.length ? {citations:msg.citations} : {}),
            ...(msg.toolCalls?.length ? {toolCalls:msg.toolCalls} : {}),
            ...(msg.interactiveActions?.length ? {interactiveActions:msg.interactiveActions} : {}),
            status: msg.error ? 'error' : 'done',
            ...(msg.error ? {error:msg.error} : {}),
            ...(msg.accountId ? {accountId:msg.accountId} : {}),
            model: msg.modelId || scrapeResult.currentModel || undefined,
            sessionUrl: scrapeResult.url,
            createdAt: timestamp,
            updatedAt: timestamp,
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
        scrapeResult.accountId,
        (scrapeResult as { remoteConversationId?: string }).remoteConversationId,
      )
      await this.closeCharacterTab(targetChar.id)
    } else {
      targetChar = await this.store.create({
        name: opts.name?.trim() || scrapeResult.title,
        providerId: opts.providerId,
        accountId: scrapeResult.accountId,
        avatar: opts.avatar,
        character: opts.character,
        avatarStyle: opts.avatarStyle,
        model: scrapeResult.currentModel || undefined,
        sessionUrl: scrapeResult.url,
        remoteConversationId: (scrapeResult as { remoteConversationId?: string }).remoteConversationId,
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

  async triggerRoundAction(opts: {
    characterId: string
    roundId: string
    actionId: string
    label?: string
  }): Promise<{
    ok: boolean
    triggered?: boolean
    error?: string
    runId?: string
    roundId?: string
    mode?: 'confirm_research' | 'native_click' | 'reply'
  }> {
    const char = this.store.get(opts.characterId)
    const round = char.rounds.find((r) => r.id === opts.roundId)
    if (!round) {
      return { ok: false, triggered: false, error: '未找到对应的消息轮次' }
    }
    const matchedAction: ChatInteractiveAction =
      round.interactiveActions?.find((a) => a.id === opts.actionId) ?? {
        id: opts.actionId,
        label: opts.label || opts.actionId,
        kind: opts.actionId === 'confirm_research' ? 'confirm_research' : 'choice',
        replyText: opts.label || opts.actionId,
      }

    // Mark the chosen button as selected immediately so the UI shows feedback right away.
    if (Array.isArray(round.interactiveActions) && round.interactiveActions.length > 0) {
      const updatedActions = round.interactiveActions.map((a) =>
        a.id === matchedAction.id ? { ...a, selected: true } : a,
      )
      await this.store.updateRound(char.id, round.id, { interactiveActions: updatedActions }).catch(() => {})
      this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId: round.id })
    }

    if (matchedAction.kind === 'confirm_research') {
      const res = await this.confirmCharacterResearch(char.id)
      return {
        ...res,
        triggered: Boolean(res.confirmed),
        mode: 'confirm_research',
      }
    }

    if (matchedAction.kind === 'open_webview') {
      return {
        ok: true,
        triggered: true,
        roundId: round.id,
        mode: 'native_click',
      }
    }

    // Native approval / confirmation / rejection buttons: click the genuine button inside the warm WebView!
    if (
      (matchedAction.kind === 'approve' || matchedAction.kind === 'reject') &&
      this._useNativeDriver(char.providerId, char.transport)
    ) {
      const driver = this.nativeDrivers.get(char.providerId)
      const host = getNativeWebHost()
      if (driver?.triggerInteractiveAction && host) {
        this._supersedeCharacterRuns(char.id)
        const runId = `crun_${randomUUID()}`
        const roundId = round.id
        const ctrl = new AbortController()
        this.activeRuns.set(runId, new Map([[char.id, ctrl]]))
        this.submittedSignals.add(ctrl.signal)
        this.runBuffers.set(runId, {
          runId,
          characterIds: [char.id],
          status: 'running',
          events: [],
          createdAt: Date.now(),
        })
        const startedAt = Date.now()
        await this.store.updateRound(char.id, roundId, { status: 'streaming', error: undefined })
        this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
        this._recordStreamEvent(runId, {
          runId,
          characterId: char.id,
          roundId,
          providerId: char.providerId,
          event: 'start',
          timestamp: startedAt,
        })
        let latestText = round.assistantText || ''
        void this._withCharacterLock(char.id, async () => {
          try {
            const res = await driver.triggerInteractiveAction!(
              host,
              {
                characterId: char.id,
                sessionUrl: char.sessionUrl,
                action: matchedAction,
                signal: ctrl.signal,
              },
              {
                onStatus: (phase, extra) => {
                  this._recordStreamEvent(runId, {
                    runId,
                    characterId: char.id,
                    roundId,
                    providerId: char.providerId,
                    event: 'status',
                    phase,
                    ...(extra?.thinkingText ? { thinkingText: extra.thinkingText } : {}),
                    ...(extra?.researchState ? { researchState: extra.researchState } : {}),
                    ...(extra?.imageGen ? { imageGen: extra.imageGen } : {}),
                  })
                },
                onChunk: (delta, fullText, extra) => {
                  latestText = fullText
                  this._recordStreamEvent(runId, {
                    runId,
                    characterId: char.id,
                    roundId,
                    providerId: char.providerId,
                    event: 'chunk',
                    delta,
                    fullText,
                    ...(extra?.researchState ? { researchState: extra.researchState } : {}),
                    ...(extra?.imageGen ? { imageGen: extra.imageGen } : {}),
                    ...(extra?.interactiveActions?.length ? { interactiveActions: extra.interactiveActions } : {}),
                    ...(extra?.citations?.length ? { citations: extra.citations } : {}),
                  })
                },
              },
            )
            if (!res.triggered) {
              // If the native DOM button disappeared (e.g. session reloaded), fall back cleanly to sending replyText!
              await this.store.updateRound(char.id, roundId, { status: 'done', assistantText: latestText })
              this._recordStreamEvent(runId, {
                runId,
                characterId: char.id,
                roundId,
                providerId: char.providerId,
                event: 'done',
                fullText: latestText,
                currentUrl: char.sessionUrl || '',
                latencyMs: Date.now() - startedAt,
              })
              this._recordStreamEvent(runId, { runId, event: 'complete', completedCount: 1, failedCount: 0 })
              this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
              const fallbackText = (matchedAction.replyText || matchedAction.label || '').trim()
              if (fallbackText) {
                void this.sendToCharacters({ characterIds: [char.id], prompt: fallbackText, async: true }).catch(() => {})
              }
              return
            }
            const finalText = res.result?.fullText || latestText
            const nextActions = res.result?.interactiveActions
            await this.store.updateRound(
              char.id,
              roundId,
              {
                status: 'done',
                assistantText: finalText,
                ...(res.result?.researchState ? { researchState: res.result.researchState } : {}),
                ...(nextActions?.length ? { interactiveActions: nextActions } : {}),
                ...(res.result?.citations?.length ? { citations: res.result.citations } : {}),
                latencyMs: Date.now() - startedAt,
              },
              res.result?.currentUrl || char.sessionUrl || null,
            )
            this._recordStreamEvent(runId, {
              runId,
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              event: 'done',
              fullText: finalText,
              currentUrl: res.result?.currentUrl || char.sessionUrl || '',
              latencyMs: Date.now() - startedAt,
              ...(res.result?.researchState ? { researchState: res.result.researchState } : {}),
              ...(nextActions?.length ? { interactiveActions: nextActions } : {}),
              ...(res.result?.citations?.length ? { citations: res.result.citations } : {}),
            })
            this._recordStreamEvent(runId, { runId, event: 'complete', completedCount: 1, failedCount: 0 })
            this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
          } catch (err) {
            const errMsg = (err as Error)?.message || String(err)
            await this.store
              .updateRound(char.id, roundId, { status: 'error', assistantText: latestText, error: errMsg })
              .catch(() => {})
            this._recordStreamEvent(runId, {
              runId,
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              event: 'error',
              error: errMsg,
            })
            this._recordStreamEvent(runId, { runId, event: 'complete', completedCount: 0, failedCount: 1 })
            this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
          } finally {
            this.activeRuns.delete(runId)
            this.submittedSignals.delete(ctrl.signal)
          }
        }).catch(() => {})

        return { ok: true, triggered: true, runId, roundId, mode: 'native_click' }
      }
    }

    // Choice / follow-up option button: immediately send the selected option text in this conversation!
    const replyPrompt = (matchedAction.replyText || matchedAction.label || '').trim()
    if (!replyPrompt) {
      return { ok: false, triggered: false, error: '该按钮没有可执行内容' }
    }
    const sent = await this.sendToCharacters({
      characterIds: [char.id],
      prompt: replyPrompt,
      async: true,
    })
    return {
      ok: true,
      triggered: true,
      runId: sent.runId,
      roundId: sent.roundIds[char.id],
      mode: 'reply',
    }
  }

  async confirmCharacterResearch(characterId: string): Promise<{
    ok: boolean
    confirmed?: boolean
    error?: string
    runId?: string
    roundId?: string
  }> {
    const char = this.store.get(characterId)
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!adapter) return { ok: false, confirmed: false, error: `未知的 AI 提供商: ${char.providerId}` }
    const lastRound = char.rounds.at(-1)
    if (!lastRound) return { ok: false, confirmed: false, error: '当前会话没有待确认的研究计划' }

    if (this._useNativeDriver(char.providerId, char.transport)) {
      const driver = this.nativeDrivers.get(char.providerId)
      const host = getNativeWebHost()
      if (driver?.confirmResearch && host) {
        this._supersedeCharacterRuns(characterId)
        const runId = `crun_${randomUUID()}`
        const roundId = lastRound.id
        const ctrl = new AbortController()
        const runControllers = new Map<string, AbortController>([[characterId, ctrl]])
        this.activeRuns.set(runId, runControllers)
        this.submittedSignals.add(ctrl.signal)
        this.runBuffers.set(runId, {
          runId,
          characterIds: [characterId],
          status: 'running',
          events: [],
          createdAt: Date.now(),
        })
        const startedAt = Date.now()
        const initialResearchState: ChatsResearchState = {
          ...(lastRound.researchState || {}),
          stage: 'researching',
          canConfirm: false,
        }
        await this.store.updateRound(characterId, roundId, {
          status: 'streaming',
          researchState: initialResearchState,
          error: undefined,
        })
        this.emitEvent('chats:changed', { kind: 'character', characterId, roundId })
        this._recordStreamEvent(runId, {
          runId,
          characterId,
          roundId,
          providerId: char.providerId,
          event: 'start',
          timestamp: startedAt,
        })
        this._recordStreamEvent(runId, {
          runId,
          characterId,
          roundId,
          providerId: char.providerId,
          event: 'status',
          phase: '已启动深度研究，正在检索资料…',
          researchState: initialResearchState,
        })

        let latestText = lastRound.assistantText || ''
        let latestCitations: ChatCitation[] | undefined

        // Run the research confirmation & streaming loop in the background under `_withCharacterLock`
        // so IPC/HTTP returns `{ ok: true, confirmed: true, runId, roundId }` immediately!
        void this._withCharacterLock(characterId, async () => {
          try {
            const res = await driver.confirmResearch!(
              host,
              { characterId, sessionUrl: char.sessionUrl, signal: ctrl.signal },
              {
                onStatus: (phase, extra) => {
                  this._recordStreamEvent(runId, {
                    runId,
                    characterId,
                    roundId,
                    providerId: char.providerId,
                    event: 'status',
                    phase,
                    ...(extra?.thinkingText ? { thinkingText: extra.thinkingText } : {}),
                    ...(extra?.researchState ? { researchState: extra.researchState } : {}),
                    ...(extra?.imageGen ? { imageGen: extra.imageGen } : {}),
                  })
                },
                onChunk: (delta, fullText, extra) => {
                  latestText = fullText
                  if (extra?.citations) latestCitations = extra.citations
                  this._recordStreamEvent(runId, {
                    runId,
                    characterId,
                    roundId,
                    providerId: char.providerId,
                    event: 'chunk',
                    delta,
                    fullText,
                    ...(extra?.researchState ? { researchState: extra.researchState } : {}),
                    ...(extra?.imageGen ? { imageGen: extra.imageGen } : {}),
                    ...(latestCitations?.length ? { citations: latestCitations } : {}),
                  })
                },
                onCitations: (citations) => {
                  latestCitations = citations
                },
              },
            )
            if (ctrl.signal.aborted) {
              await this.store.updateRound(characterId, roundId, {
                status: 'interrupted',
                assistantText: latestText,
                researchState: { ...initialResearchState, stage: 'researching', canConfirm: false },
                ...(latestCitations?.length ? { citations: latestCitations } : {}),
                error: 'Stopped by user',
              }).catch(() => {})
              this._recordStreamEvent(runId, { runId, event: 'complete', completedCount: 0, failedCount: 1, aborted: true })
              this.emitEvent('chats:changed', { kind: 'character', characterId, roundId })
              return
            }
            if (!res.confirmed) {
              await this.store.updateRound(characterId, roundId, {
                status: 'done',
                researchState: lastRound.researchState,
                error: res.error || '未在页面上找到可确认的研究计划按钮',
              }).catch(() => {})
              this._recordStreamEvent(runId, {
                runId,
                characterId,
                roundId,
                providerId: char.providerId,
                event: 'error',
                error: res.error || '未在页面上找到可确认的研究计划按钮',
              })
              this._recordStreamEvent(runId, { runId, event: 'complete', completedCount: 0, failedCount: 1 })
              this.emitEvent('chats:changed', { kind: 'character', characterId, roundId })
              return
            }
            const finalText = res.result?.fullText || latestText
            const finalResearch: ChatsResearchState = res.result?.researchState || {
              ...initialResearchState,
              stage: 'completed',
              canConfirm: false,
            }
            const finalCitations = res.result?.citations ?? latestCitations
            const latencyMs = Date.now() - startedAt
            await this.store.updateRound(
              characterId,
              roundId,
              {
                status: 'done',
                assistantText: finalText,
                researchState: finalResearch,
                ...(finalCitations?.length ? { citations: finalCitations } : {}),
                ...(res.result?.protocolMetrics ? { protocolMetrics: res.result.protocolMetrics } : {}),
                sessionUrl: res.result?.currentUrl || char.sessionUrl || null,
                latencyMs,
              },
              res.result?.currentUrl || char.sessionUrl || null,
            )
            this._recordStreamEvent(runId, {
              runId,
              characterId,
              roundId,
              providerId: char.providerId,
              event: 'done',
              fullText: finalText,
              currentUrl: res.result?.currentUrl || char.sessionUrl || '',
              latencyMs,
              researchState: finalResearch,
              ...(finalCitations?.length ? { citations: finalCitations } : {}),
            })
            this._recordStreamEvent(runId, { runId, event: 'complete', completedCount: 1, failedCount: 0 })
            this.emitEvent('chats:changed', { kind: 'character', characterId, roundId })
          } catch (err) {
            const aborted = ctrl.signal.aborted
            const errMsg = (err as Error)?.message || String(err)
            await this.store.updateRound(characterId, roundId, {
              status: aborted ? 'interrupted' : 'error',
              assistantText: latestText,
              ...(latestCitations?.length ? { citations: latestCitations } : {}),
              error: errMsg,
            }).catch(() => {})
            this._recordStreamEvent(runId, {
              runId,
              characterId,
              roundId,
              providerId: char.providerId,
              event: 'error',
              error: errMsg,
            })
            this._recordStreamEvent(runId, { runId, event: 'complete', completedCount: 0, failedCount: 1, ...(aborted ? { aborted: true } : {}) })
            this.emitEvent('chats:changed', { kind: 'character', characterId, roundId })
          } finally {
            this.activeRuns.delete(runId)
            this.submittedSignals.delete(ctrl.signal)
          }
        }).catch(() => {})

        return { ok: true, confirmed: true, runId, roundId }
      }
    }

    if (!this._isExt()) return { ok: false, confirmed: false, error: 'Chrome 中继未连接' }

    // Silently supersede any active plan_ready run on this character before acquiring the lock
    // (never fire stopGenerating on Chrome or stamp 'Stopped by user' onto the handed-off round).
    this._supersedeCharacterRuns(characterId)

    let tabId: number
    let confirmRes: { ok?: boolean; confirmed?: boolean; label?: string; error?: string } | null = null
    try {
      const prepared = await this._withCharacterLock(characterId, async () => {
        const tab = await this._ensureCharacterTab(char, adapter, 0)
        const recentlyHydrated = Boolean(tab.hydratedAt && Date.now() - tab.hydratedAt < 25_000)
        if (!recentlyHydrated) {
          await this._waitForTabHydrated(tab, adapter, 5500)
        }
        const res = await withProviderSend(adapter.id, async () => {
          if (this.extBridge!.confirmResearch) {
            return await this.extBridge!.confirmResearch(tab.tabId!, adapter.id)
          }
          return await this.extBridge!.tabOp<{ ok?: boolean; confirmed?: boolean; label?: string; error?: string }>(
            tab.tabId!,
            'confirmResearch',
            { adapter, providerId: adapter.id },
          )
        })
        return { tabId: tab.tabId!, res }
      })
      tabId = prepared.tabId
      confirmRes = prepared.res
    } catch (err) {
      return { ok: false, confirmed: false, error: (err as Error)?.message || String(err) }
    }

    if (!confirmRes?.ok || !confirmRes.confirmed) {
      return { ok: false, confirmed: false, error: confirmRes?.error || '未在页面上找到可确认的研究计划按钮' }
    }

    const runId = `crun_${randomUUID()}`
    const roundId = lastRound.id
    const ctrl = new AbortController()
    const runControllers = new Map<string, AbortController>([[characterId, ctrl]])
    this.activeRuns.set(runId, runControllers)
    this.submittedSignals.add(ctrl.signal)
    this.runBuffers.set(runId, {
      runId,
      characterIds: [characterId],
      status: 'running',
      events: [],
      createdAt: Date.now(),
    })

    const initialResearchState: ChatsResearchState = {
      ...(lastRound.researchState || {}),
      stage: 'researching',
      canConfirm: false,
    }
    const startedAt = Date.now()
    await this.store.updateRound(characterId, roundId, {
      status: 'streaming',
      researchState: initialResearchState,
      error: undefined,
    })
    this._recordStreamEvent(runId, {
      runId,
      characterId,
      roundId,
      providerId: char.providerId,
      event: 'start',
      timestamp: startedAt,
    })
    this._recordStreamEvent(runId, {
      runId,
      characterId,
      roundId,
      providerId: char.providerId,
      event: 'status',
      phase: '研究已启动，正在检索资料…',
      ...(lastRound.thinkingText !== undefined ? { thinkingText: lastRound.thinkingText } : {}),
      researchState: initialResearchState,
    })
    this.emitEvent('chats:changed', { kind: 'character', characterId, roundId })

    void (async () => {
      let completedCount = 0
      let failedCount = 0
      let anyAborted = false
      let latestText = lastRound.assistantText || ''
      let latestThinkingText = lastRound.thinkingText
      let latestResearchState: ChatsResearchState = initialResearchState
      let lastResearchKey = JSON.stringify(initialResearchState)
      let lastPhase = '研究已启动，正在检索资料…'
      const seenImageUrls = new Set<string>()
      let responseWatch: ReturnType<typeof watchRelayResponse> | undefined

      let extDisconnected = false
      let rejectDisconnect: ((err: Error) => void) | null = null
      const disconnectPromise = new Promise<never>((_resolve, reject) => {
        rejectDisconnect = reject
      })
      disconnectPromise.catch(() => {})
      const onExtDisconnected = () => {
        if (extDisconnected) return
        extDisconnected = true
        rejectDisconnect?.(new Error('Chrome Extension disconnected'))
      }
      this.extBridge?.once('disconnected', onExtDisconnected)

      const checkActive = () => {
        if (ctrl.signal.aborted) throw new Error('Stopped by user')
        if (extDisconnected || !this.extBridge?.connected) throw new Error('Chrome Extension disconnected')
      }
      const raceActive = async <T>(p: Promise<T>): Promise<T> => {
        checkActive()
        let onAbort: (() => void) | null = null
        const abortPromise = new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new Error('Stopped by user'))
          ctrl.signal.addEventListener('abort', onAbort, { once: true })
        })
        try {
          return await Promise.race([p, abortPromise, disconnectPromise])
        } finally {
          if (onAbort) ctrl.signal.removeEventListener('abort', onAbort)
        }
      }
      const sleepActive = async (ms: number): Promise<void> => {
        checkActive()
        let timer: ReturnType<typeof setTimeout> | null = null
        let onAbort: (() => void) | null = null
        const timerPromise = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms)
        })
        const abortPromise = new Promise<never>((_resolve, reject) => {
          onAbort = () => reject(new Error('Stopped by user'))
          ctrl.signal.addEventListener('abort', onAbort, { once: true })
        })
        try {
          await Promise.race([timerPromise, abortPromise, disconnectPromise])
        } finally {
          if (timer) clearTimeout(timer)
          if (onAbort) ctrl.signal.removeEventListener('abort', onAbort)
        }
        checkActive()
      }

      try {
        await this._withCharacterLock(characterId, async () => {
          const snapNow = async (): Promise<ResponseSnapshotResult> =>
            await raceActive(
              this.extBridge!.tabOp(tabId, 'responseSnapshot', {
                adapter,
                autoConfirmResearch: false,
                deepResearchEnabled: true,
                imageGenerationEnabled: false,
              }),
            )

          if (this.extBridge?.supports?.('responsePush')) {
            const watch = watchRelayResponse(this.extBridge, tabId)
            try {
              await raceActive(watch.start(adapter, { autoConfirmResearch: false, deepResearchEnabled: true }))
              responseWatch = watch
            } catch {
              watch.close()
              checkActive()
            }
          }

          let lastRawText = ''
          let lastChangeAt = Date.now()
          let lastGeneratingAt = Date.now()
          let wasGenerating = true
          let sawReportUpdate = false
          const totalTimeoutMs = 3600000

          for (;;) {
            const requiredStableMs = latestResearchState.stage === 'completed' ? 600 : 2200
            const readyToSettle: boolean = (latestResearchState.stage === 'completed' || sawReportUpdate) && !wasGenerating
            let nextQuietMs = 1500
            if (readyToSettle) {
              const stableAnchor = latestResearchState.stage === 'completed' ? lastChangeAt : Math.max(lastChangeAt, lastGeneratingAt)
              const remaining = requiredStableMs - (Date.now() - stableAnchor)
              nextQuietMs = Math.max(60, Math.min(320, remaining + 20))
            }
            const snap: ResponseSnapshotResult = responseWatch
              ? await raceActive(responseWatch.next(snapNow, nextQuietMs))
              : (await sleepActive(readyToSettle ? 220 : 450), await snapNow())
            checkActive()
            const now = Date.now()
            if (Array.isArray(snap?.imageUrls)) {
              for (const u of snap.imageUrls) if (u) seenImageUrls.add(u)
            }
            if (snap?.isGenerating || snap?.researchActive) lastGeneratingAt = now
            wasGenerating = Boolean(snap?.isGenerating)

            const derived = this._deriveResearchState(snap)
            if (derived && derived.stage !== 'plan_ready') {
              const key = JSON.stringify(derived)
              if (key !== lastResearchKey) {
                latestResearchState = derived
                lastResearchKey = key
                lastChangeAt = now
                this._recordStreamEvent(runId, {
                  runId,
                  characterId,
                  roundId,
                  providerId: char.providerId,
                  event: 'status',
                  phase: snap?.livePhase || lastPhase,
                  ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                  researchState: latestResearchState,
                })
              }
            }

            const nextThinking = typeof snap?.thinkingText === 'string' && snap.thinkingText.trim() ? snap.thinkingText.trim() : undefined
            if (nextThinking && nextThinking !== latestThinkingText) {
              latestThinkingText = nextThinking
              lastChangeAt = now
              this._recordStreamEvent(runId, {
                runId,
                characterId,
                roundId,
                providerId: char.providerId,
                event: 'status',
                phase: snap?.livePhase || lastPhase,
                thinkingText: latestThinkingText,
                researchState: latestResearchState,
              })
            }

            if (snap?.livePhase && snap.livePhase !== lastPhase) {
              lastPhase = snap.livePhase
              this._recordStreamEvent(runId, {
                runId,
                characterId,
                roundId,
                providerId: char.providerId,
                event: 'status',
                phase: lastPhase,
                ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                researchState: latestResearchState,
              })
            }

            if (snap?.lastText && snap.lastText !== lastRawText) {
              lastRawText = snap.lastText
              let cleaned = cleanExtractedText(lastRawText)
              if (cleaned) {
                if (snap.imageUrls?.length) {
                  cleaned = await this._stageReturnedImages(cleaned, { tabId, imageUrls: snap.imageUrls })
                }
                if (cleaned !== latestText) {
                  sawReportUpdate = true
                  const delta = computeDelta(latestText, cleaned)
                  latestText = cleaned
                  lastChangeAt = now
                  this._recordStreamEvent(runId, {
                    runId,
                    characterId,
                    roundId,
                    providerId: char.providerId,
                    event: 'chunk',
                    delta,
                    fullText: latestText,
                    ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                    researchState: latestResearchState,
                  })
                }
              }
            }

            if (snap?.providerError && !snap.isGenerating) {
              throw new Error(`${adapter.name}：${snap.providerError}`)
            }

            const settleRequiredMs = latestResearchState.stage === 'completed' ? 600 : 2200
            const settleAnchor = latestResearchState.stage === 'completed' ? lastChangeAt : Math.max(lastChangeAt, lastGeneratingAt)
            const doneResearch =
              (latestResearchState.stage === 'completed' || (sawReportUpdate && !snap?.researchActive)) &&
              !snap?.isGenerating &&
              now - settleAnchor >= settleRequiredMs
            if (doneResearch) {
              const stagedFinal = await this._stageReturnedImages(latestText, {
                tabId,
                imageUrls: [...seenImageUrls],
                finalize: true,
              })
              const finalResearch: ChatsResearchState = {
                ...latestResearchState,
                stage: 'completed',
                canConfirm: false,
              }
              const currentUrl = snap?.url || char.sessionUrl || ''
              const latencyMs = Date.now() - startedAt
              completedCount++
              await this.store.updateRound(
                characterId,
                roundId,
                {
                  status: 'done',
                  statusPhase: undefined,
                  error: undefined,
                  assistantText: stagedFinal,
                  ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                  researchState: finalResearch,
                  sessionUrl: currentUrl || null,
                  latencyMs,
                },
                currentUrl || char.sessionUrl || null,
              )
              this._recordStreamEvent(runId, {
                runId,
                characterId,
                roundId,
                providerId: char.providerId,
                event: 'done',
                fullText: stagedFinal,
                currentUrl,
                latencyMs,
                ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                researchState: finalResearch,
              })
              this.emitEvent('chats:changed', { kind: 'character', characterId, roundId })
              return
            }

            if (now - startedAt > totalTimeoutMs) {
              throw new Error(`${adapter.name} 深度研究超时，请查看对应网页会话。`)
            }
          }
        })
      } catch (err) {
        if (this.supersededSignals.has(ctrl.signal)) {
          this.supersededSignals.delete(ctrl.signal)
          return
        }
        const aborted = ctrl.signal.aborted
        if (aborted) anyAborted = true
        failedCount++
        const errMsg = (err as Error)?.message || String(err)
        await this.store
          .updateRound(characterId, roundId, {
            status: aborted ? 'interrupted' : 'error',
            assistantText: latestText,
            ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
            researchState: latestResearchState,
            error: errMsg,
          })
          .catch(() => {})
        this._recordStreamEvent(runId, {
          runId,
          characterId,
          roundId,
          providerId: char.providerId,
          event: 'error',
          error: errMsg,
        })
        this.emitEvent('chats:changed', { kind: 'character', characterId, roundId })
      } finally {
        responseWatch?.close()
        this.submittedSignals.delete(ctrl.signal)
        this.supersededSignals.delete(ctrl.signal)
        this.extBridge?.off('disconnected', onExtDisconnected)
        this.activeRuns.delete(runId)
        this._recordStreamEvent(runId, {
          runId,
          event: 'complete',
          completedCount,
          failedCount,
          ...(anyAborted ? { aborted: true } : {}),
        })
      }
    })()

    return { ok: true, confirmed: true, runId, roundId }
  }

  private async _triggerRemoteStop(characterId: string): Promise<void> {
    const char = this.store.getOptional(characterId)
    if (!char || this._isFixtureProvider(char.providerId)) return
    if (this._useNativeDriver(char.providerId, char.transport)) {
      const driver = this.nativeDrivers.get(char.providerId)
      const host = getNativeWebHost()
      if (driver && host) {
        await driver.stop(host, {
          characterId: char.id,
          sessionUrl: char.sessionUrl,
          remoteConversationId: char.remoteConversationId,
        }).catch(() => {})
        return
      }
    }
    const tab = this.characterTabs.get(characterId)
    const adapter = getProviderById(char.providerId, this.adapters)
    if (!tab || !adapter || !this._isTransportConnected()) return

    if (this._isExt()) {
      const result = await this.extBridge!.tabOp<{retired?:boolean}>(tab.tabId!, 'stopGenerating', { adapter }).catch(() => null)
      if (result?.retired && this.characterTabs.get(characterId) === tab) this.characterTabs.delete(characterId)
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
    const currentChar = this.store.get(characterId)
    if (!refresh) {
      const cached = cachedComposerChoices(scope, trigger, query)
      if (cached.length > 0 || !this._useNativeDriver(currentChar.providerId, currentChar.transport)) {
        return cached
      }
    }
    if (currentChar.transport === 'mac_ax') throw Error('Switch this conversation to Chrome extension or native mode to refresh native tools.')
    let usedNativeFallback = false
    if (this._useNativeDriver(currentChar.providerId, currentChar.transport)) {
      const driver = this.nativeDrivers.get(currentChar.providerId)!
      const host = getNativeWebHost()!
      const items = await driver
        .getComposerOptions(host, {
          characterId: currentChar.id,
          sessionUrl: currentChar.sessionUrl,
          trigger,
          query,
          refresh: Boolean(refresh),
        })
        .catch(() => [])
      // If native discovery found items OR Chrome extension is not connected (or an active turn is running), return immediately.
      if (items.length > 0 || !this._isExt() || [...this.activeRuns.values()].some((run) => run.has(characterId))) {
        return saveComposerChoices(scope, trigger, query, items)
      }
      // Otherwise seamlessly fall through to Chrome extension live composerOptions discovery!
      usedNativeFallback = true
    }
    if (!this._isExt()) throw Error('Connect the Chrome relay to browse native apps and skills.')
    if ([...this.activeRuns.values()].some(run => run.has(characterId))) throw Error('Wait for the current reply before refreshing browser tools.')
    const runExtComposerOptions = () =>
      this._withCharacterLock(characterId, async () => {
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
    if (usedNativeFallback) {
      return runExtComposerOptions().catch(() => saveComposerChoices(scope, trigger, query, []))
    }
    return runExtComposerOptions()
  }

  async inspectComposer(characterId: string, match?: string) {
    const character = this.store.get(characterId)
    const adapter = getProviderById(character.providerId, this.adapters)
    const tab = this.characterTabs.get(characterId)
    if (!adapter || !tab?.tabId || !this._isExt()) return { hasWarmTab: false }
    return this.extBridge!.tabOp(tab.tabId, 'composerStatus', { adapter, match })
  }

  async getAuthStatus(providerId?: ChatProviderId, refresh = false) {
    const host = getNativeWebHost()
    if (refresh && host?.isAvailable() && this._isExtConnected()) {
      await this.syncChromeAuth(providerId, { auto: false }).catch(() => null)
    }
    const targets: ChatProviderId[] = providerId
      ? [providerId]
      : ['gemini', 'chatgpt', 'grok', 'claude_code', 'doubao', 'qwen', 'kimi', 'claude', 'deepseek']
    const providers: Record<string, unknown> = {}
    const now = new Date().toISOString()
    await Promise.all(
      targets.map(async (pid) => {
        if (host?.isAvailable()) {
          const driver = this.nativeDrivers.get(pid)
          const needsDriverAuth =
            refresh ||
            Boolean(driver?.hasRecentChallenge?.()) ||
            pid === 'kimi' ||
            pid === 'qwen' ||
            pid === 'claude_code' ||
            pid === 'deepseek'
          const auth =
            driver && needsDriverAuth
              ? await driver.checkAuth(host, { force: refresh })
              : await host.getAuthStatus(pid)
          this.nativeAuthCache.set(pid, auth)
          const adapter = getProviderById(pid, this.adapters)
          if (adapter && isNativeDriverSupported(adapter.id)) {
            this._applyNativeAuthToProviderState(adapter, auth)
          }
          providers[pid] = auth
        } else {
          providers[pid] = {
            providerId: pid,
            authenticated: false,
            state: 'unavailable',
            checkedAt: now,
            detail: 'In-app browser is unavailable in headless mode.',
          }
        }
      }),
    )
    return {
      available: Boolean(host?.isAvailable()),
      providers,
    }
  }

  async getProtocolStatus(opts: { providerId?: ChatProviderId; characterId?: string } = {}) {
    const host = getNativeWebHost()
    const status = this.getStatusSnapshot()
    const character = opts.characterId ? this.store.getOptional(opts.characterId) : null
    const lastRound = character?.rounds.at(-1)
    const diagnostics = this.nativeDrivers.getDiagnostics(host)
    return {
      nativeWebViewAvailable: Boolean(host?.isAvailable()),
      activeWebView: host?.getActiveViewState() ?? null,
      relayMode: status.relayMode,
      extensionConnected: status.extensionConnected,
      transportConnected: status.transportConnected ?? status.extensionConnected,
      diagnostics,
      vendorRateLimit: getVendorSendMetrics(opts.providerId),
      ...(opts.providerId ? { providerId: opts.providerId } : {}),
      ...(character
        ? {
            characterId: character.id,
            characterProviderId: character.providerId,
            transport: character.transport ?? (this._useNativeDriver(character.providerId, character.transport) ? 'native_webview' : 'chrome_extension'),
            providerMode: character.providerMode ?? null,
            connectors: character.connectors ?? [],
            lastProtocolMetrics: lastRound?.protocolMetrics ?? null,
          }
        : {}),
      providers: status.providers.filter((p) => !opts.providerId || p.id === opts.providerId),
    }
  }

  async switchCharacterMode(characterId: string, mode: string) {
    const current = this.store.get(characterId)
    const clean = String(mode ?? '').trim()
    const resolved = resolveProviderMode(current.providerId, clean)
    const nextMode = resolved
      ? (resolved.applyProviderMode ?? null)
      : (clean && clean !== 'default' && clean !== 'chat' ? clean : null)

    const currentTools = new Set(current.tools || [])
    if (resolved) {
      // Clear mutually exclusive mode-backed tools when switching between cloud-native modes.
      if (current.providerId === 'gemini') {
        currentTools.delete('task')
        if (resolved.id === 'chat' || resolved.id === 'task') currentTools.delete('deep_research')
      } else if (current.providerId === 'grok') {
        currentTools.delete('think')
        currentTools.delete('deep_research')
      } else if (resolved.id === 'chat') {
        currentTools.delete('task')
        currentTools.delete('deep_research')
        currentTools.delete('think')
        currentTools.delete('canvas')
      }
      for (const toolId of resolved.applyTools ?? []) {
        currentTools.add(toolId)
      }
    } else if (current.providerId === 'gemini' && nextMode !== 'task') {
      currentTools.delete('task')
    }

    const updated = await this.store.update(characterId, {
      providerMode: nextMode,
      tools: [...currentTools],
      ...(resolved?.applyEffort ? { effort: resolved.applyEffort } : {}),
      preserveUpdatedAt: true,
    })
    this.emitEvent('chats:changed', { kind: 'character', characterId: updated.id })
    return updated
  }

  async getConnectors(opts: { providerId?: ChatProviderId; characterId?: string; refresh?: boolean } = {}) {
    const character = opts.characterId ? this.store.get(opts.characterId) : null
    const providerId = opts.providerId ?? character?.providerId
    const activeIds = character?.connectors ?? []
    const host = getNativeWebHost()

    if (providerId && this._useNativeDriver(providerId, character?.transport) && host) {
      const driver = this.nativeDrivers.get(providerId)!
      const liveConnectors = await this._withNativeAuthAutoSync(providerId, () =>
        driver.getConnectors(host, {
          characterId: character?.id,
          sessionUrl: character?.sessionUrl,
          activeIds,
          fresh: Boolean(opts.refresh),
        }),
      )
      const enabledSet = new Set(activeIds.map((id) => normalizeConnectorKey(id).toLowerCase()))
      const merged = new Map<string, ChatConnectorItem>()
      for (const item of liveConnectors) {
        const key = normalizeConnectorKey(item.id || item.label || item.name).toLowerCase()
        if (key && !merged.has(key)) merged.set(key, item)
      }
      // Seed from local disk composer-options cache when live probe returned empty or missed cached @ apps
      const providerScopes = this.store
        .list()
        .filter((c) => c.providerId === providerId)
        .map((c) => this.composerScope(c.id))
      for (const choice of cachedProviderComposerChoices(providerId, '@', '', providerScopes)) {
        if (choice.kind !== 'app' && choice.kind !== 'skill') continue
        const normId = normalizeConnectorKey(choice.label)
        const key = normId.toLowerCase()
        if (!key || merged.has(key)) continue
        merged.set(key, {
          id: normId,
          name: choice.label,
          label: choice.label,
          description: choice.description,
          providerId,
          kind: choice.kind === 'skill' ? 'plugin' : 'mcp',
          enabled: enabledSet.has(key),
          available: true,
          aliases: [choice.label, normId],
          trigger: '@',
        })
      }
      return {
        providerId,
        characterId: character?.id ?? null,
        connectors: [...merged.values()],
      }
    }

    const enabledSet = new Set(activeIds.map(normalizeConnectorKey))
    const items = new Map<string, ChatConnectorItem>()
    if (!providerId || providerId === 'grok' || providerId === 'gemini' || providerId === 'chatgpt') {
      for (const spec of DEFAULT_GROK_CONNECTORS) {
        items.set(spec.id, {
          id: spec.id,
          name: spec.name,
          label: spec.label,
          description: spec.description,
          providerId,
          kind: spec.kind,
          enabled: enabledSet.has(spec.id),
          available: true,
          aliases: [...spec.aliases],
          trigger: spec.trigger,
        })
      }
    }
    for (const id of enabledSet) {
      if (!items.has(id)) {
        items.set(id, { id, name: id, label: id, providerId, kind: 'connector', enabled: true, available: true })
      }
    }
    return {
      providerId: providerId ?? null,
      characterId: character?.id ?? null,
      connectors: [...items.values()],
    }
  }

  async toggleCharacterConnector(characterId: string, connector: string, enabled?: boolean) {
    const key = normalizeConnectorKey(connector)
    const current = this.store.get(characterId)
    const currentSet = new Set((current.connectors ?? []).map(normalizeConnectorKey))
    const nextEnabled = typeof enabled === 'boolean' ? enabled : !currentSet.has(key)
    if (nextEnabled) currentSet.add(key)
    else currentSet.delete(key)
    const connectors = [...currentSet]
    const updated = await this.store.update(current.id, { connectors, preserveUpdatedAt: true })
    this.emitEvent('chats:changed', { kind: 'character', characterId: updated.id })
    return { characterId: updated.id, connector: key, enabled: nextEnabled, connectors }
  }

  async getRemoteSessions(providerId: ChatProviderId, refresh = false, query = '', limit?: number, offset = 0) {
    return await this.getChromeSessions(providerId, refresh, query, limit, offset)
  }

  async readRemoteConversation(opts: ChromeConversationTarget & { remoteId?: string }) {
    if (opts.remoteId && !opts.url) {
      const encoded = encodeURIComponent(opts.remoteId)
      if (opts.providerId === 'chatgpt') opts = { ...opts, url: `https://chatgpt.com/c/${encoded}` }
      else if (opts.providerId === 'grok') opts = { ...opts, url: `https://grok.com/c/${encoded}` }
      else if (opts.providerId === 'gemini') opts = { ...opts, url: `https://gemini.google.com/app/${encoded}` }
      else if (opts.providerId === 'claude_code') opts = { ...opts, url: `http://127.0.0.1:8766/?chat=${encoded}` }
      else if (opts.providerId === 'doubao') opts = { ...opts, url: `https://www.doubao.com/chat/${encoded}` }
      else if (opts.providerId === 'qwen') opts = { ...opts, url: `https://www.qianwen.com/chat/${encoded}` }
      else if (opts.providerId === 'kimi') opts = { ...opts, url: `https://www.kimi.com/chat/${encoded}` }
      else if (opts.providerId === 'claude') opts = { ...opts, url: `https://claude.ai/chat/${encoded}` }
      else if (opts.providerId === 'deepseek') opts = { ...opts, url: `https://chat.deepseek.com/a/chat/s/${encoded}` }
    }
    return await this.readChromeConversation(opts)
  }

  async openRemoteConversation(
    opts: ChromeConversationTarget & {
      remoteId?: string
      name?: string
      avatar?: string
      character?: string
      avatarStyle?: string
    },
  ) {
    if (opts.remoteId && !opts.url) {
      const encoded = encodeURIComponent(opts.remoteId)
      if (opts.providerId === 'chatgpt') opts = { ...opts, url: `https://chatgpt.com/c/${encoded}` }
      else if (opts.providerId === 'grok') opts = { ...opts, url: `https://grok.com/c/${encoded}` }
      else if (opts.providerId === 'gemini') opts = { ...opts, url: `https://gemini.google.com/app/${encoded}` }
      else if (opts.providerId === 'claude_code') opts = { ...opts, url: `http://127.0.0.1:8766/?chat=${encoded}` }
      else if (opts.providerId === 'doubao') opts = { ...opts, url: `https://www.doubao.com/chat/${encoded}` }
      else if (opts.providerId === 'qwen') opts = { ...opts, url: `https://www.qianwen.com/chat/${encoded}` }
      else if (opts.providerId === 'kimi') opts = { ...opts, url: `https://www.kimi.com/chat/${encoded}` }
      else if (opts.providerId === 'claude') opts = { ...opts, url: `https://claude.ai/chat/${encoded}` }
      else if (opts.providerId === 'deepseek') opts = { ...opts, url: `https://chat.deepseek.com/a/chat/s/${encoded}` }
    }
    return await this.openChromeConversation(opts)
  }

  async regenerateRound(opts: { id: string; roundId?: string; async?: boolean }): Promise<ChatsSendResponse> {
    const chat = this.store.get(opts.id)
    const targetIndex = opts.roundId ? chat.rounds.findIndex((r) => r.id === opts.roundId) : chat.rounds.length - 1
    const target = targetIndex >= 0 ? chat.rounds[targetIndex] : undefined
    if (!target) throw Object.assign(Error('No round available to regenerate.'), { code: 'ROUND_NOT_FOUND', status: 404 })
    return await this.sendToCharacters({
      characterIds: [chat.id],
      prompt: target.prompt,
      attachments: target.attachments?.length ? target.attachments.map((att) => att.id) : undefined,
      model: target.model ?? chat.model,
      effort: target.effort ?? chat.effort,
      providerMode: target.providerMode ?? chat.providerMode,
      tools: target.tools ?? chat.tools,
      connectors: target.connectors ?? chat.connectors,
      composerSelections: target.composerSelections,
      ...(target.skills?.length ? { skills: target.skills } : {}),
      regeneratedFromRoundId: target.id,
      branchAction: 'regenerate',
      sourceRoundIndex: targetIndex,
      sourcePrompt: target.prompt,
      async: Boolean(opts.async),
    })
  }

  async editAndResendRound(opts: { id: string; roundId: string; prompt: string; async?: boolean }): Promise<ChatsSendResponse> {
    const chat = this.store.get(opts.id)
    const targetIndex = chat.rounds.findIndex((r) => r.id === opts.roundId)
    const target = targetIndex >= 0 ? chat.rounds[targetIndex] : undefined
    if (!target) throw Object.assign(Error('Round not found in this conversation.'), { code: 'ROUND_NOT_FOUND', status: 404 })
    return await this.sendToCharacters({
      characterIds: [chat.id],
      prompt: opts.prompt,
      attachments: target.attachments?.length ? target.attachments.map((att) => att.id) : undefined,
      model: target.model ?? chat.model,
      effort: target.effort ?? chat.effort,
      providerMode: target.providerMode ?? chat.providerMode,
      tools: target.tools ?? chat.tools,
      connectors: target.connectors ?? chat.connectors,
      composerSelections: target.composerSelections,
      ...(target.skills?.length ? { skills: target.skills } : {}),
      editedFromRoundId: target.id,
      branchAction: 'edit',
      sourceRoundIndex: targetIndex,
      sourcePrompt: target.prompt,
      async: Boolean(opts.async),
    })
  }

  async sendToCharacters(opts: {
    characterIds: string[]
    groupId?: string
    prompt: string
    attachments?: string[]
    newChat?: boolean
    model?: string
    effort?: string
    providerMode?: string
    tools?: string[]
    connectors?: string[]
    composerSelections?: ChatComposerChoice[]
    skills?: ChatSkillRef[]
    editedFromRoundId?: string
    regeneratedFromRoundId?: string
    branchAction?: 'regenerate' | 'edit'
    sourceRoundIndex?: number
    sourcePrompt?: string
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
    if (characters.some(character => isRetiredChatProvider(character.providerId))) {
      throw new Error('This Web AI provider has been retired from Chats. Existing history is still available.')
    }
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
    const attachedSkills = opts.skills?.length ? opts.skills : undefined
    const wirePromptText = attachedSkills?.length ? packPromptWithSkills(promptText, attachedSkills) : promptText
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
    if (
      selections &&
      characters.every(
        (char) =>
          (!this._isExt() && !this._useNativeDriver(char.providerId, char.transport)) ||
          this._isFixtureProvider(char.providerId),
      )
    ) {
      throw Error('Send native apps and skills through the native session or Chrome relay.')
    }
    if (!promptText.trim() && resolvedAttachments.length === 0 && !attachedSkills?.length) {
      throw new Error('prompt, attachments, or skills is required')
    }
    if (
      !this._isTransportConnected() &&
      characters.some(
        (character) =>
          !this._isFixtureProvider(character.providerId) &&
          character.transport !== 'mac_ax' &&
          !this._useNativeDriver(character.providerId, character.transport),
      )
    ) {
      throw Object.assign(new Error('Chrome relay is disconnected'), { code: 'CHATS_RELAY_OFFLINE' })
    }

    if (
      opts.request &&
      characters.some(
        (char) =>
          !this._isFixtureProvider(char.providerId) && !this._useNativeDriver(char.providerId, char.transport),
      ) &&
      !this._isExt()
    ) {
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
      // When retrying a failed or interrupted round, reuse that exact round IN PLACE so clicking
      // Retry replaces the red error card instead of stacking zombie error cards in history.
      const retryInPlaceTarget =
        opts.branchAction === 'regenerate' && opts.regeneratedFromRoundId && characters.length === 1
          ? char.rounds.find(
              (r) =>
                r.id === opts.regeneratedFromRoundId &&
                (r.status === 'error' || r.status === 'interrupted'),
            )
          : undefined
      const roundId = retryInPlaceTarget ? retryInPlaceTarget.id : `cr_${randomUUID()}`
      roundIds[char.id] = roundId
      runControllers.set(char.id, new AbortController())
      if (retryInPlaceTarget) {
        await this.store.updateRound(char.id, roundId, {
          prompt: promptText,
          ...(attachedSkills ? { skills: attachedSkills, wirePrompt: wirePromptText } : { skills: undefined, wirePrompt: undefined }),
          attachments: resolvedAttachments,
          assistantText: '',
          status: 'streaming',
          error: undefined,
          thinkingText: undefined,
          researchState: undefined,
          imageGen: undefined,
          toolCalls: undefined,
          citations: undefined,
          interactiveActions: undefined,
          replyDocuments: undefined,
          latencyMs: undefined,
          ...(char.accountId ? { accountId: char.accountId } : {}),
          ...(char.transport !== 'mac_ax'
            ? {
                model: opts.model || char.model,
                effort: opts.effort || char.effort || undefined,
                providerMode: opts.providerMode || char.providerMode || undefined,
                tools: opts.tools ?? char.tools,
                connectors:
                  opts.connectors?.length || char.connectors?.length
                    ? (opts.connectors ?? char.connectors ?? []).map(normalizeConnectorKey)
                    : undefined,
              }
            : {}),
          ...(selections ? { composerSelections: selections } : {}),
        })
      } else {
        const round: ChatRound = {
          id: roundId,
          prompt: promptText,
          ...(attachedSkills ? { skills: attachedSkills, wirePrompt: wirePromptText } : {}),
          attachments: resolvedAttachments,
          assistantText: '',
          status: 'streaming',
          ...(char.accountId ? {accountId:char.accountId} : {}),
          ...(char.transport !== 'mac_ax'
            ? {
                model: opts.model || char.model,
                ...(opts.effort || char.effort ? { effort: opts.effort || char.effort } : {}),
                ...(opts.providerMode || char.providerMode ? { providerMode: opts.providerMode || char.providerMode } : {}),
                tools: opts.tools ?? char.tools,
                ...(opts.connectors?.length || char.connectors?.length
                  ? { connectors: (opts.connectors ?? char.connectors ?? []).map(normalizeConnectorKey) }
                  : {}),
              }
            : {}),
          ...(selections ? { composerSelections: selections } : {}),
          ...(opts.editedFromRoundId ? { editedFromRoundId: opts.editedFromRoundId } : {}),
          ...(opts.regeneratedFromRoundId ? { regeneratedFromRoundId: opts.regeneratedFromRoundId } : {}),
          ...(opts.groupId ? { groupTurnId: runId } : {}),
          ...(opts.request ? { request: { ...opts.request, runId } } : {}),
          createdAt: now,
          updatedAt: now,
        }
        await this.store.appendRound(char.id, round)
      }
      if (opts.newChat) {
        await this.store.update(char.id, { sessionUrl: null, remoteConversationId: null, resetAccess: true })
        discardComposerChoices(this.composerScope(char.id))
      }
    }
    this.emitEvent('chats:changed', { kind: 'rounds', characterIds: uniqueIds, runId })

    const executeAll = async (): Promise<ChatsSendRunResult[]> => {
      let completedCount = 0
      let failedCount = 0
      let anyAborted = false
      const vendorDispatchSeq = new Map<string, number>()

      const settled = await Promise.allSettled(
        characters.map(async (char): Promise<ChatsSendRunResult> => {
          const roundId = roundIds[char.id]
          const ctrl = runControllers.get(char.id)!
          const startedAt = Date.now()
          const adapter = getProviderById(char.providerId, this.adapters)
          const vendorKey = canonicalSendVendor(char.providerId)
          const seqIdx = vendorDispatchSeq.get(vendorKey) ?? 0
          vendorDispatchSeq.set(vendorKey, seqIdx + 1)

          this._recordStreamEvent(runId, {
            runId,
            characterId: char.id,
            roundId,
            providerId: char.providerId,
            event: 'start',
            timestamp: startedAt,
          })
          if (seqIdx > 0) {
            this._recordStreamEvent(runId, {
              runId,
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              event: 'status',
              phase: 'staggered_queue',
            })
          }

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
          let latestThinkingText: string | undefined
          let latestResearchState: ChatsResearchState | undefined
          let latestImageGen: ChatImageGenState | undefined
          let latestToolCalls: ChatToolCall[] | undefined
          let latestCitations: ChatCitation[] | undefined
          let submittedThreadUrl: string | undefined
          let submittedRemoteConversationId: string | undefined
          try {
            const result = await this._withCharacterLock(char.id, async () => {
              if (ctrl.signal.aborted) throw Error('Stopped by user')
              opts.assertRequestAccess?.()
              const latestChar = this.store.get(char.id)
              if (this._isFixtureProvider(adapter.id)) {
                // Enforce the exact same >=500ms (±10ms) canonical vendor lock on fixture runs too!
                const fixtureSlot = await beginVendorSendSlot(char.providerId, ctrl.signal, { maxHoldMs: 800 })
                try {
                  return await this.fixtureDriver.runPrompt({
                    character: latestChar,
                    prompt: wirePromptText,
                    attachments: resolvedAttachments,
                    newChat: Boolean(opts.newChat),
                    model: opts.model,
                    tools: opts.tools,
                    signal: ctrl.signal,
                    onStatus: (phase) => {
                      fixtureSlot.release()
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
                      fixtureSlot.release()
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
                  }) as {
                    fullText: string
                    currentUrl: string
                    remoteConversationId?: string
                    thinkingText?: string
                    researchState?: ChatsResearchState
                    interactiveActions?: ChatInteractiveAction[]
                    nativeSelections?: string[]
                    toolCalls?: ChatToolCall[]
                    citations?: ChatCitation[]
                    protocolMetrics?: ChatProtocolMetrics
                    providerHistoryVerified?: true
                    replyDocuments?: ChatReplyDocument[]
                  }
                } finally {
                  fixtureSlot.release()
                }
              }

              const perTargetSelections =
                selections &&
                !this._isFixtureProvider(latestChar.providerId) &&
                (this._isExt() || this._useNativeDriver(latestChar.providerId, latestChar.transport))
                  ? selections
                  : undefined

              const MAX_TRANSIENT_DELAY_RETRIES = 2
              for (let attempt = 0; ; attempt++) {
                try {
                  return await this._runCharacterPrompt(latestChar, adapter, wirePromptText, {
                    newChat: Boolean(opts.newChat || (opts.request && !latestChar.sessionUrl)),
                    attachments: resolvedAttachments,
                    model: opts.model,
                    effort: opts.effort,
                    providerMode: opts.providerMode,
                    tools: opts.tools,
                    connectors: opts.connectors,
                    selections: perTargetSelections,
                    branchAction: opts.branchAction,
                    sourceRoundIndex: opts.sourceRoundIndex,
                    sourcePrompt: opts.sourcePrompt,
                    onEffortUnavailable: async (requested, effort) => {
                      await this.store.updateRound(char.id, roundId, { requestedEffort: requested, effort })
                      this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
                    },
                    onNativeSelections: async (nativeSelections) => {
                      await this.store.updateRound(char.id, roundId, { nativeSelections })
                      this.emitEvent('chats:changed', { kind: 'character', characterId: char.id, roundId })
                    },
                    rememberSubmittedThread: (url, remoteConversationId) => {
                      if (remoteConversationId && submittedRemoteConversationId !== remoteConversationId) {
                        submittedRemoteConversationId = remoteConversationId
                        void this.store.update(char.id, { remoteConversationId }).catch(() => {})
                      }
                      if (submittedThreadUrl === url || isProvisionalChatGPTUrl(url)) return
                      submittedThreadUrl = url
                      // Preserve the receipt while streaming so a restart can recover this exact turn.
                      void this.store.updateRound(char.id, roundId, { sessionUrl: url }, url).catch(() => {})
                    },
                    expectedUrl: opts.newChat ? '' : (latestChar.sessionUrl || ''),
                    signal: ctrl.signal,
                    assertRequestAccess: opts.assertRequestAccess,
                    onStatus: (phase, extra) => {
                      if (extra?.thinkingText !== undefined) latestThinkingText = extra.thinkingText
                      if (extra?.researchState !== undefined) latestResearchState = extra.researchState
                      if (extra?.imageGen !== undefined) latestImageGen = extra.imageGen
                      const statusImageGen =
                        extra?.imageGen ?? (phase === 'provider_creating_image' ? latestImageGen : undefined)
                      this._recordStreamEvent(runId, {
                        runId,
                        characterId: char.id,
                        roundId,
                        providerId: char.providerId,
                        event: 'status',
                        phase,
                        ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                        ...(latestResearchState ? { researchState: latestResearchState } : {}),
                        ...(statusImageGen ? { imageGen: statusImageGen } : {}),
                      })
                    },
                    onChunk: (delta, fullText, extra) => {
                      latestText = fullText
                      if (extra?.thinkingText !== undefined) latestThinkingText = extra.thinkingText
                      if (extra?.researchState !== undefined) latestResearchState = extra.researchState
                      if (extra?.imageGen !== undefined) latestImageGen = extra.imageGen
                      if (extra?.toolCalls?.length) latestToolCalls = extra.toolCalls
                      if (extra?.citations?.length) latestCitations = extra.citations
                      this._recordStreamEvent(runId, {
                        runId,
                        characterId: char.id,
                        roundId,
                        providerId: char.providerId,
                        event: 'chunk',
                        delta,
                        fullText,
                        ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                        ...(latestResearchState ? { researchState: latestResearchState } : {}),
                        ...(extra?.imageGen ? { imageGen: extra.imageGen } : {}),
                        ...(latestToolCalls?.length ? { toolCalls: latestToolCalls } : {}),
                        ...(latestCitations?.length ? { citations: latestCitations } : {}),
                      })
                    },
                    onToolCall: (toolCalls) => {
                      latestToolCalls = toolCalls
                      this._recordStreamEvent(runId, {
                        runId,
                        characterId: char.id,
                        roundId,
                        providerId: char.providerId,
                        event: 'chunk',
                        delta: '',
                        fullText: latestText,
                        ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                        ...(latestResearchState ? { researchState: latestResearchState } : {}),
                        toolCalls: latestToolCalls,
                        ...(latestCitations?.length ? { citations: latestCitations } : {}),
                      })
                    },
                    onCitations: (citations) => {
                      latestCitations = citations
                      this._recordStreamEvent(runId, {
                        runId,
                        characterId: char.id,
                        roundId,
                        providerId: char.providerId,
                        event: 'chunk',
                        delta: '',
                        fullText: latestText,
                        ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                        ...(latestResearchState ? { researchState: latestResearchState } : {}),
                        ...(latestToolCalls?.length ? { toolCalls: latestToolCalls } : {}),
                        citations: latestCitations,
                      })
                    },
                  })
                } catch (runErr) {
                  if (
                    attempt < MAX_TRANSIENT_DELAY_RETRIES &&
                    !latestText &&
                    !ctrl.signal.aborted &&
                    isTransientDelayFallbackError(runErr)
                  ) {
                    const backoffMs = 1200 * (attempt + 1) + randomInt(100, 450)
                    this._recordStreamEvent(runId, {
                      runId,
                      characterId: char.id,
                      roundId,
                      providerId: char.providerId,
                      event: 'status',
                      phase: 'delay_fallback_retry',
                    })
                    await sleepWithSignal(backoffMs, undefined, { signal: ctrl.signal })
                    continue
                  }
                  throw runErr
                }
              }
            })

            const latencyMs = Date.now() - startedAt
            completedCount++
            const finalThinking = result.thinkingText ?? latestThinkingText
            const finalResearchState = result.researchState ?? latestResearchState
            const finalToolCalls = result.toolCalls?.length ? result.toolCalls : latestToolCalls
            const finalCitations = result.citations?.length ? result.citations : latestCitations
            const finalInteractiveActions = result.interactiveActions?.length ? result.interactiveActions : undefined
            const finalNativeSelections = result.nativeSelections?.length ? result.nativeSelections : undefined
            await this.store.updateRound(
              char.id,
              roundId,
              {
                status: 'done',
                assistantText: result.fullText,
                error: undefined,
                imageGen: undefined,
                ...(result.replyDocuments?.length ? { replyDocuments: result.replyDocuments } : {}),
                ...(finalThinking !== undefined ? { thinkingText: finalThinking } : {}),
                ...(finalResearchState ? { researchState: finalResearchState } : {}),
                ...(finalInteractiveActions ? { interactiveActions: finalInteractiveActions } : {}),
                ...(finalNativeSelections ? { nativeSelections: finalNativeSelections } : {}),
                ...(finalToolCalls?.length ? { toolCalls: finalToolCalls } : {}),
                ...(finalCitations?.length ? { citations: finalCitations } : {}),
                ...(result.protocolMetrics ? { protocolMetrics: result.protocolMetrics } : {}),
                sessionUrl: result.currentUrl || null,
                ...(result.providerHistoryVerified ? { providerHistoryVerified: true } : {}),
                latencyMs,
              },
              result.currentUrl || char.sessionUrl || null,
            )
            if (result.fullText.trim()) {
              await this.store.healRecoveredRounds(char.id, roundId).catch(() => {})
            }
            if (result.remoteConversationId || submittedRemoteConversationId) {
              await this.store
                .update(char.id, { remoteConversationId: result.remoteConversationId || submittedRemoteConversationId })
                .catch(() => {})
            }
            this._recordStreamEvent(runId, {
              runId,
              characterId: char.id,
              roundId,
              providerId: char.providerId,
              event: 'done',
              fullText: result.fullText,
              currentUrl: result.currentUrl || '',
              latencyMs,
              ...(finalThinking !== undefined ? { thinkingText: finalThinking } : {}),
              ...(finalResearchState ? { researchState: finalResearchState } : {}),
              ...(finalInteractiveActions ? { interactiveActions: finalInteractiveActions } : {}),
              ...(finalNativeSelections ? { nativeSelections: finalNativeSelections } : {}),
              ...(finalToolCalls?.length ? { toolCalls: finalToolCalls } : {}),
              ...(finalCitations?.length ? { citations: finalCitations } : {}),
              ...(result.replyDocuments?.length ? { replyDocuments: result.replyDocuments } : {}),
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
            if (this.supersededSignals.has(ctrl.signal)) {
              this.supersededSignals.delete(ctrl.signal)
              completedCount++
              return {
                characterId: char.id,
                roundId,
                providerId: char.providerId,
                ok: true,
                fullText: latestText,
                sessionUrl: submittedThreadUrl || char.sessionUrl || null,
                latencyMs: Date.now() - startedAt,
              }
            }
            const aborted = ctrl.signal.aborted
            if (aborted) anyAborted = true
            failedCount++
            const errMsg = (err as Error)?.message || String(err)
            await this.store
              .updateRound(char.id, roundId, {
                status: aborted ? 'interrupted' : 'error',
                assistantText: latestText,
                imageGen: undefined,
                ...(latestThinkingText !== undefined ? { thinkingText: latestThinkingText } : {}),
                ...(latestResearchState ? { researchState: latestResearchState } : {}),
                ...(latestToolCalls?.length ? { toolCalls: latestToolCalls } : {}),
                ...(latestCitations?.length ? { citations: latestCitations } : {}),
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
      model?: string
      effort?: string
      providerMode?: string
      tools?: string[]
      connectors?: string[]
      expectedUrl: string
      signal: AbortSignal
      assertRequestAccess?: () => void
      selections?: ChatComposerChoice[]
      branchAction?: 'regenerate' | 'edit'
      sourceRoundIndex?: number
      sourcePrompt?: string
      onNativeSelections?: (labels: string[]) => Promise<void>
      onEffortUnavailable?: (requested: string, applied?: string) => Promise<void>
      rememberSubmittedThread?: (url: string, remoteConversationId?: string) => void
      onStatus: (phase: string, extra?: { thinkingText?: string; researchState?: ChatsResearchState; imageGen?: ChatImageGenState; providerHistoryVerified?: true }) => void
      onChunk: (
        delta: string,
        fullText: string,
        extra?: {
          thinkingText?: string
          researchState?: ChatsResearchState
          imageGen?: ChatImageGenState
          toolCalls?: ChatToolCall[]
          citations?: ChatCitation[]
          providerHistoryVerified?: true
        },
      ) => void
      onToolCall?: (toolCalls: ChatToolCall[]) => void
      onCitations?: (citations: ChatCitation[]) => void
    },
  ): Promise<{
    fullText: string
    currentUrl: string
    remoteConversationId?: string
    thinkingText?: string
    researchState?: ChatsResearchState
    interactiveActions?: ChatInteractiveAction[]
    nativeSelections?: string[]
    toolCalls?: ChatToolCall[]
    citations?: ChatCitation[]
    protocolMetrics?: ChatProtocolMetrics
    providerHistoryVerified?: true
    replyDocuments?: ChatReplyDocument[]
  }> {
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
    if (this._useNativeDriver(adapter.id, character.transport)) {
      const driver = this.nativeDrivers.get(adapter.id)!
      const host = getNativeWebHost()!
      const trace = this.transportTrace('native_webview', adapter.id, continuing)
      const startedAt = performance.now()
      const markStep = (phase: ChatTransportTrace['steps'][number]['phase']) => {
        trace.steps.push({ phase, ms: Math.round(performance.now() - startedAt) })
      }
      this.submittedSignals.add(opts.signal)
      markStep('target-ready')
      markStep('submitted')
      let sawFirst = false
      try {
        const effectivePrompt =
          (prompt && prompt.trim()) ||
          (opts.attachments.length > 0 ? '请查看并分析我发送的附件内容。' : '')
        const nativeResult = await this._withNativeAuthAutoSync(
          adapter.id,
          () =>
            driver.sendPrompt(
              host,
              {
                characterId: character.id,
                prompt: effectivePrompt,
                attachments: opts.attachments,
                sessionUrl: opts.newChat ? null : (opts.expectedUrl || character.sessionUrl),
                remoteConversationId: opts.newChat ? undefined : character.remoteConversationId,
                newChat: opts.newChat,
                accountId: character.accountId,
                model: opts.model || character.model,
                effort: opts.effort || character.effort,
                providerMode: opts.providerMode || character.providerMode,
                tools: opts.tools ?? character.tools,
                connectors: opts.connectors ?? character.connectors,
                composerSelections: opts.selections,
                branchAction: opts.branchAction,
                sourceRoundIndex: opts.sourceRoundIndex,
                sourcePrompt: opts.sourcePrompt,
                signal: opts.signal,
              },
              {
                onStatus: (phase, extra) => opts.onStatus(phase, extra),
                onChunk: (delta, fullText, extra) => {
                  if (!sawFirst) {
                    sawFirst = true
                    markStep('first-reply')
                  }
                  trace.updates += 1
                  opts.onChunk(delta, fullText, extra)
                },
                onToolCall: (toolCalls) => opts.onToolCall?.(toolCalls),
                onCitations: (citations) => opts.onCitations?.(citations),
                onConversationUrl: (url, remoteConversationId) => opts.rememberSubmittedThread?.(url, remoteConversationId),
              },
            ),
          () => !sawFirst,
        )
        markStep('complete')
        try { this.saveTransportTrace(trace) } catch { /* Timings do not affect message delivery. */ }
        this._markProviderReady(adapter, { currentModel: opts.model || character.model || undefined })
        if (nativeResult.nativeSelections?.length) {
          await opts.onNativeSelections?.(nativeResult.nativeSelections).catch(() => {})
        }
        return {
          fullText: nativeResult.fullText,
          currentUrl: nativeResult.currentUrl,
          remoteConversationId: nativeResult.remoteConversationId,
          thinkingText: nativeResult.thinkingText,
          researchState: nativeResult.researchState,
          interactiveActions: nativeResult.interactiveActions,
          nativeSelections: nativeResult.nativeSelections,
          toolCalls: nativeResult.toolCalls,
          citations: nativeResult.citations,
          replyDocuments: nativeResult.replyDocuments,
          protocolMetrics: nativeResult.protocolMetrics,
        }
      } finally {
        this.submittedSignals.delete(opts.signal)
      }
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
      let onAbort: (() => void) | null = null
      const abortPromise = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error('Stopped by user'))
        opts.signal.addEventListener('abort', onAbort, { once: true })
      })
      const racers: Promise<T>[] = [p, abortPromise]
      if (disconnectPromise) racers.push(disconnectPromise)
      try {
        return await Promise.race(racers)
      } finally {
        if (onAbort) opts.signal.removeEventListener('abort', onAbort)
      }
    }

    const sleepActive = async (ms: number): Promise<void> => {
      checkActive()
      let timer: ReturnType<typeof setTimeout> | null = null
      let onAbort: (() => void) | null = null
      const timerPromise = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
      })
      const abortPromise = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error('Stopped by user'))
        opts.signal.addEventListener('abort', onAbort, { once: true })
      })
      const racers: Promise<void>[] = [timerPromise, abortPromise]
      if (disconnectPromise) racers.push(disconnectPromise)
      try {
        await Promise.race(racers)
      } finally {
        if (timer) clearTimeout(timer)
        if (onAbort) opts.signal.removeEventListener('abort', onAbort)
      }
      checkActive()
    }

    let responseWatch: ReturnType<typeof watchRelayResponse> | undefined
    let finishOpening: (() => void) | undefined
    let queuedFreshDraft = false
    try {
      if (useExt && adapter.id === 'gemini' && !continuing) {
        // /app is a shared, unbound draft. Give the first turn a thread and a
        // response before another session begins editing a fresh Gemini draft.
        const previous = this.openingGeminiThread ?? Promise.resolve()
        const opened = new Promise<void>(resolve => { finishOpening = resolve })
        const tail = previous.then(() => opened)
        queuedFreshDraft = Boolean(this.openingGeminiThread)
        if (queuedFreshDraft) opts.onStatus('正在等待 Gemini 建立上一条新会话…')
        this.openingGeminiThread = tail
        void tail.then(() => { if (this.openingGeminiThread === tail) this.openingGeminiThread = undefined })
        let cancel!: () => void
        const cancelled = new Promise<never>((_, reject) => { cancel = () => reject(Error('Stopped by user')) })
        opts.signal.addEventListener('abort', cancel, { once: true })
        try {
          await raceActive(Promise.race([previous, cancelled]))
          checkActive()
        } finally {
          opts.signal.removeEventListener('abort', cancel)
        }
      }
      const warmedBeforeQueue = queuedFreshDraft && this.characterTabs.has(character.id)
      const tab = await raceActive(this._ensureCharacterTab(character, adapter, 0))
      const { sessionId, tabId } = tab

      const effectiveModel = opts.model || character.model
      const effectiveEffort = opts.effort || character.effort
      const effectiveTools = (opts.tools ?? character.tools ?? []).filter((t) => t && t !== 'temp_chat')
      const deepResearchEnabled = effectiveTools.includes('deep_research')
      const imageGenerationEnabled = effectiveTools.includes('image')

      const inspectNow = async () =>
        useExt
          ? await raceActive(this.extBridge!.tabOp(tabId!, 'inspectPage', { adapter }))
          : await this.cdp!.evaluate(sessionId!, buildPageInspectExpression(adapter))

      const snapNow = async (): Promise<ResponseSnapshotResult> =>
        useExt
          ? await raceActive(
              this.extBridge!.tabOp(tabId!, 'responseSnapshot', {
                adapter,
                autoConfirmResearch: false,
                deepResearchEnabled,
                imageGenerationEnabled,
              }),
            )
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

      const normUrl = (u: string) => String(u || '').split(adapter.id === 'claude_code' ? '#' : /[?#]/)[0].replace(/\/+$/, '')

      const waitForComposer = async (deadline: number) => {
        let info = await inspectNow()
        while (!info?.hasInput && !info?.hasLoginPrompt && !isChallengePage(info || {}) &&
          !isChatGPTThreadLimited(adapter.id, info) && Date.now() < deadline) {
          await sleepActive(80)
          info = await inspectNow()
        }
        return info
      }

      const expectedUrl = !opts.newChat && /^https?:\/\//i.test(opts.expectedUrl ?? '') ? opts.expectedUrl : undefined
      checkActive()
      let pageInfo = await waitForComposer(Date.now() + 6000)
      let beforeSnap
      const landingUrl = adapter.newChatUrl || adapter.url
      if (warmedBeforeQueue && normUrl(pageInfo?.url) === normUrl(landingUrl)) {
        // Another Gemini conversation claimed the shared landing page after this blank tab was warmed.
        const composer = await raceActive(this.extBridge!.tabOp<{ hasDraft: boolean }>(tabId!, 'composerStatus', { adapter }).catch(() => null))
        if (composer?.hasDraft === false) {
          await navNow(landingUrl, 0)
          pageInfo = await waitForComposer(Date.now() + 6000)
        }
      }
      if (opts.newChat) {
        const targetUrl = adapter.newChatUrl || adapter.url
        if (pageInfo?.hasInput && normUrl(pageInfo.url) === normUrl(targetUrl)) {
          beforeSnap = await snapNow()
        }
        if (!beforeSnap || beforeSnap.count > 0) {
          await navNow(targetUrl, useExt ? 0 : 500)
          pageInfo = await waitForComposer(Date.now() + 6000)
          beforeSnap = undefined
        }
      } else if (expectedUrl && normUrl(pageInfo?.url) !== normUrl(expectedUrl)) {
        opts.onStatus('正在切回对应会话…')
        await navNow(expectedUrl, useExt ? 0 : 600)
        pageInfo = await waitForComposer(Date.now() + 5000)
      }

      checkActive()
      if (isChatGPTThreadLimited(adapter.id, pageInfo)) throw Error(CHATGPT_THREAD_LIMIT_MESSAGE)
      if (isChallengePage(pageInfo || {})) {
        this.providerStates.set(
          adapter.id,
          this._makeProviderView(adapter, {
            authenticated: false,
            status: 'challenge_blocked',
            statusDetail: 'Security verification required',
          }),
        )
        this.emitEvent('chats:changed', { kind: 'providers' })
        throw new Error('Security verification required')
      }
      if (!pageInfo?.hasInput) {
        const needsLogin = Boolean(pageInfo?.hasLoginPrompt)
        const detail = needsLogin
          ? `${adapter.name} sign-in required in Chrome`
          : `${adapter.name} input is not ready`
        this.providerStates.set(adapter.id, this._makeProviderView(adapter, {
          authenticated: !needsLogin && Boolean(pageInfo?.hasLoggedInMarker),
          status: needsLogin ? 'unauthenticated' : 'error',
          statusDetail: detail,
        }))
        this.emitEvent('chats:changed', { kind: 'providers' })
        throw new Error(detail)
      }
      tab.hydratedUrl = pageInfo.url
      tab.hydratedAt = Date.now()
      const detectedPageModel = sanitizeCurrentModel(pageInfo.currentModel)
      this._markProviderReady(adapter, {
        ...(detectedPageModel ? { currentModel: detectedPageModel } : {}),
      })

      // Ensure the live webpage tab matches the character/override model, thinking effort & tools before submitting.
      if (
        useExt &&
        effectiveModel &&
        (adapter.modelTriggerSelectors?.length || adapter.modelTriggerTextRegex) &&
        (!detectedPageModel || !matchesModelName(detectedPageModel, effectiveModel))
      ) {
        await raceActive(
          this.extBridge!.tabOp(tabId!, 'switchModel', { adapter, modelName: effectiveModel }),
        )
        if (effectiveEffort) pageInfo = await inspectNow()
      }
      const detectedPageEffort = sanitizeCurrentEffort(pageInfo.currentEffort)
      if (
        useExt &&
        effectiveEffort &&
        (!detectedPageEffort || detectedPageEffort.toLowerCase() !== effectiveEffort.toLowerCase())
      ) {
        const preferIfAvailable = adapter.id === 'gemini' && !opts.effort
        const applied = await raceActive(this.extBridge!.tabOp(tabId!, 'switchEffort', {
          adapter, effortName: effectiveEffort, preferIfAvailable,
        }))
        if (applied?.unavailable && preferIfAvailable) {
          await opts.onEffortUnavailable?.(effectiveEffort, applied.currentEffort || undefined)
        }
      }
      if (useExt && effectiveTools.length > 0) {
        const curMeta = await raceActive(
          this.extBridge!.tabOp(tabId!, 'extractMeta', { adapter, skipConversations: true }),
        )
        const activeOnPage = new Set(
          ((curMeta?.tools || []) as ChatToolState[])
            .filter((t) => t?.active)
            .map((t) => String(t.id || '').toLowerCase()),
        )
        for (const toolId of effectiveTools) {
          if (toolId === 'task' || toolId === 'builder') continue
          if (activeOnPage.has(toolId.toLowerCase())) continue
          const result = await raceActive(
            this.extBridge!.tabOp(tabId!, 'toggleTool', { adapter, toolIdOrName: toolId, enabled: true }).catch(async cause => {
              if (!/当前未找到功能/.test(String(cause?.message ?? cause))) throw cause
              await this._pruneDeadTool(adapter.id, toolId, character.id)
              throw Error(`${cause.message}。本轮尚未发送，请查看已更新的工具列表。`)
            }),
          )
          if (!result?.tools?.some((tool: ChatToolState) => tool.id === toolId && tool.active)) {
            throw Error(`${adapter.name} 网页未启用 ${toolId}，消息尚未发送`)
          }
        }
      }

      if (expectedUrl && normUrl(pageInfo.url) !== normUrl(expectedUrl)) {
        throw new Error(`${adapter.name} 未能打开对应会话，请恢复草稿后重试`)
      }
      // On cold resumed threads (e.g. chatgpt.com/c/...), the composer often mounts 150-500ms before
      // existing [data-response-body] transcript nodes finish hydrating. Wait briefly before recording
      // baselineCount/baselineText so late-hydrating history is never mistaken for a brand-new reply.
      const expectExistingHistory = Boolean(
        continuing &&
        !opts.newChat &&
        expectedUrl &&
        normUrl(expectedUrl) !== normUrl(adapter.newChatUrl || adapter.url),
      )
      const nativeCopilot = useExt && adapter.id === 'claude_code' && this.extBridge!.supports?.('copilotConversation')
      if (expectExistingHistory && !nativeCopilot) {
        beforeSnap ??= await snapNow()
        if (!beforeSnap?.count || !cleanExtractedText(beforeSnap.lastText || '')) {
          const hydrateDeadline = Date.now() + 1400
          while (Date.now() < hydrateDeadline) {
            await sleepActive(120)
            const hydrated = await snapNow()
            beforeSnap = hydrated
            if ((hydrated?.count ?? 0) > 0 && cleanExtractedText(hydrated.lastText || '')) break
          }
        }
      }
      if (useExt && !nativeCopilot && this.extBridge!.supports?.('responsePush')) {
        const watch = watchRelayResponse(this.extBridge!, tabId!)
        try {
          const watchSnap = await raceActive(
            watch.start(adapter, { autoConfirmResearch: false, deepResearchEnabled, imageGenerationEnabled }),
          )
          beforeSnap = watchSnap ?? beforeSnap
          responseWatch = watch
        } catch {
          watch.close()
          checkActive()
        }
      }
      beforeSnap ??= await snapNow()
      if (opts.assertRequestAccess && opts.newChat) {
        const startUrl = adapter.newChatUrl || adapter.url
        if (normUrl(pageInfo.url) !== normUrl(startUrl) || beforeSnap?.count !== 0) {
          throw Error('The browser did not open a fresh conversation')
        }
      }
      if (beforeSnap?.isGenerating) {
        opts.onStatus('正在等待网页完成上一条回复…')
        const deadline = Date.now() + 30_000
        do {
          await sleepActive(350)
          beforeSnap = await snapNow()
        } while (beforeSnap.isGenerating && Date.now() < deadline)
        if (beforeSnap.isGenerating) throw Error(`${adapter.name} 网页仍在生成上一条回复，本条消息尚未发送`)
      }
      const copilotBefore = nativeCopilot
        ? await raceActive(this.extBridge!.tabOp<{chatId:string|null;lastUserId:number;accountId?:string}>(tabId!,'copilotConversation',{action:'baseline'})) : null
      const portalAccount = character.accountId || copilotBefore?.accountId
      if (!character.accountId && portalAccount && copilotBefore?.chatId && expectedUrl &&
        new URL(expectedUrl).searchParams.get('chat') === copilotBefore.chatId) {
        await this.store.update(character.id,{accountId:portalAccount})
        this.emitEvent('chats:changed',{kind:'character',characterId:character.id})
      }
      const beforeCount = beforeSnap?.count ?? 0
      const beforeLastText = beforeSnap?.lastText ?? ''
      mark('target-ready')

      const initialResearchUrls = useExt && adapter.id === 'gemini' && deepResearchEnabled && !expectExistingHistory
        ? await raceActive(this.getChromeSessions('gemini', true).then(({sessions}) => new Set(sessions.map(item => item.url).filter(Boolean))).catch(() => undefined))
        : undefined
      const effectivePrompt =
        (prompt && prompt.trim()) ||
        (opts.attachments.length > 0 ? '请查看并分析我发送的附件内容。' : '')

      let postedUrl = ''
      let providerReceived = false
      let awaitingInlineReceipt = false
      checkActive()
      if (useExt) {
        const files = await Promise.all(opts.attachments.map(async (item) => {
          const data = await fs.readFile(item.path)
          if (data.length > 20 * 1024 * 1024) throw new Error(`附件超过 20 MB：${item.name}`)
          return { name: item.name, mimeType: guessMimeType(item.path, item.mimeType), base64: data.toString('base64') }
        }))
        if (files.length) opts.onStatus('正在上传附件…')
        if (!responseWatch && !nativeCopilot && this.extBridge!.supports?.('responsePush')) {
          const watch = watchRelayResponse(this.extBridge!, tabId!)
          try {
            await raceActive(watch.start(adapter, { autoConfirmResearch: false, deepResearchEnabled, imageGenerationEnabled }))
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
          'button[data-testid="send-button"]:not([disabled]):not([aria-disabled="true"])',
          'button#composer-submit-button[aria-label^="Send" i]:not([disabled]):not([aria-disabled="true"])',
          'button#composer-submit-button[aria-label*="发送"]:not([disabled]):not([aria-disabled="true"])',
          'button#composer-submit-button:not([disabled]):not([aria-disabled="true"]):not([aria-label*="Stop" i]):not([aria-label*="停止"]):not([data-testid="stop-button"])',
          'button[aria-label="Send prompt" i]:not([disabled]):not([aria-disabled="true"])',
          'button[aria-label="Send message" i]:not([disabled]):not([aria-disabled="true"])',
          'button[type="submit"][aria-label*="Send" i]:not([disabled]):not([aria-disabled="true"])',
          'button[type="submit"][aria-label*="发送"]:not([disabled]):not([aria-disabled="true"])',
          'form button[type="submit"]:not([disabled]):not([aria-disabled="true"]):not([aria-label*="Stop" i]):not([aria-label*="停止"]):not([data-testid="stop-button"])',
        ] } : adapter
        const submitRes = await raceActive(withProviderSend(adapter.id, () => {
          checkActive()
          opts.assertRequestAccess?.()
          this.submittedSignals.add(opts.signal)
          return this.extBridge!.tabOp(tabId!, opts.selections?.length ? 'injectAndSubmitNative' : 'injectAndSubmit', {
            adapter: submitAdapter, prompt: effectivePrompt, files,
            ...(effectiveTools.length ? { tools: effectiveTools } : {}),
            ...(portalAccount ? { accountId: portalAccount, explicitModel: Boolean(effectiveModel) } : {}),
            expectedPageUrl: pageInfo.url, singleSubmit, selections: opts.selections,
          }, 30000).catch((error: Error) => {
            if (error.message.includes('Unknown op: injectAndSubmitNative')) {
              throw Error('请重载 Aexus Chrome 中继后再发送带原生 @ 的消息。')
            }
            throw error
          })
        }, opts.signal))
        providerReceived = submitRes?.accepted === true
        awaitingInlineReceipt = submitRes?.awaitingInlineReceipt === true && !providerReceived
        if (providerReceived && submitRes.currentUrl) {
          const acceptedUrl = validateProviderUrl(adapter, submitRes.currentUrl)
          if (!isProvisionalChatGPTUrl(acceptedUrl) && normUrl(acceptedUrl) !== normUrl(adapter.newChatUrl || adapter.url)) {
            postedUrl = acceptedUrl
            opts.rememberSubmittedThread?.(postedUrl)
          }
        }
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

          if (character.accountId) {
            await this.cdp!.evaluate(sessionId!, bindClaudeAccountExpression(character.accountId, !effectiveModel))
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

          checkActive()
          if (character.accountId) await this.cdp!.evaluate(sessionId!, 'globalThis.aexusVerifyClaudeAccount()')
          this.submittedSignals.add(opts.signal)
          await this._submitPrompt(sessionId!, adapter, effectivePrompt)
          await sleep(150)
        }

        await withProviderSend(adapter.id, () => this.useHiddenTargets
          ? runInjectAndSubmit()
          : this._withCdpFocusLock(runInjectAndSubmit), opts.signal)
      }

      mark('submitted')
      opts.onStatus('waiting_reply')
      let useResponseWatch = useExt && Boolean(this.extBridge?.supports?.('responseWatch'))
      let responseRevision: string | undefined
      let observedResponse: ResponseSnapshotResult | undefined
      const nextResponse = async (): Promise<ResponseSnapshotResult> => {
        if (useResponseWatch) {
          try {
            const update = await raceActive(
              this.extBridge!.tabOp<{
                revision: string
                snapshot?: ResponseSnapshotResult
                patch?: Omit<ResponseSnapshotResult, 'lastText'> & { append: string }
              }>(
                tabId!,
                'waitForResponse',
                { adapter, after: responseRevision, waitMs: 600, autoConfirmResearch: false, deepResearchEnabled, imageGenerationEnabled },
                2200,
              ),
            )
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
      let totalTimeoutMs = Math.max(
        adapter.totalTimeoutMs ?? 140000,
        opts.selections?.length ? 240000 : 0,
        deepResearchEnabled || imageGenerationEnabled ? 900000 : 0,
      )
      const stableAfterStopMs = 1150
      const stableWithoutStopMs = 2300

      const streamStart = Date.now()
      let lastFullText = ''
      let lastRawText: string | undefined
      let lastPhase = ''
      let lastThinkingText: string | undefined
      let lastResearchState: ChatsResearchState | undefined
      let lastResearchStateKey = ''
      const seenImageUrls = new Set<string>()
      let sawReconnect = false
      let sawImagePreparation = false
      let lastChangeAt = streamStart
      let sawNewResponse = false
      let sawResearchActive = deepResearchEnabled
      let lastGeneratingAt = 0
      let wasGenerating = false
      let submittedThreadUrl = postedUrl
      let nextThreadCheck = streamStart + 30_000
      let nextResearchPanelRead = 0
      let checkedInlineReceipt = false
      const historyDelay = deepResearchEnabled ? 30_000 : 90_000
      let nextHistoryCheck = streamStart + historyDelay
      let resumedSavedPlan = false
      const incompleteReply = () => {
        if (submittedThreadUrl) return `${adapter.name} 已收到消息，但尚未返回完整回复。请查看对应网页会话。`
        if (providerReceived) return `${adapter.name} 网页已显示本条消息，但${sawReconnect ? '重连后仍' : '尚'}未返回回复或独立会话链接。请先查看官网的发送记录，避免重复提交。`
        return `${adapter.name} 响应超时（未检测到新回复）`
      }

      const finishWithUrl = async (text: string, snapshotUrl?: string, finalResearch?: ChatsResearchState) => {
        const stagedText = await this._stageReturnedImages(text, {
          tabId,
          imageUrls: [...seenImageUrls],
          finalize: true,
        })
        const observedUrl = snapshotUrl || await getUrlNow().catch((err) => {
          checkActive()
          return ''
        })
        const onGeminiLandingPage = adapter.id === 'gemini' && normUrl(observedUrl) === normUrl(landingUrl)
        const currentUrl = isProvisionalChatGPTUrl(observedUrl) || onGeminiLandingPage ? submittedThreadUrl || '' : observedUrl
        if (trace) {
          mark('complete')
          try { this.saveTransportTrace(trace) } catch { /* Timings do not affect message delivery. */ }
        }
        const resolvedResearch = finalResearch ?? lastResearchState
        return {
          fullText: stagedText,
          currentUrl,
          ...(lastThinkingText !== undefined ? { thinkingText: lastThinkingText } : {}),
          ...(resolvedResearch ? { researchState: resolvedResearch } : {}),
        }
      }

      if (copilotBefore) {
        const watchId = randomUUID()
        let revision = -1
        const followPortal = (waitMs: number) => raceActive(this.extBridge!.tabOp<CopilotReply>(tabId!,'copilotConversation',{
          action:'follow',watchId,after:revision,before:copilotBefore,prompt:effectivePrompt,accountId:portalAccount,waitMs,
        }))
        try {
          for (;;) {
            checkActive()
            opts.assertRequestAccess?.()
            const reply = await followPortal(8000).catch(error => {
              checkActive()
              if (error?.code !== 'CHROME_RELAY_TIMEOUT') throw error
              return followPortal(0)
            })
            checkActive()
            opts.assertRequestAccess?.()
            if (reply.revision !== revision) {
              revision = reply.revision
              if (reply.url && !submittedThreadUrl) {
                submittedThreadUrl = validateProviderUrl(adapter,reply.url)
                opts.rememberSubmittedThread?.(submittedThreadUrl)
              }
              if (reply.phase && reply.phase !== lastPhase) { lastPhase=reply.phase;opts.onStatus(lastPhase) }
              const thought = reply.thinkingAppend !== undefined ? (lastThinkingText || '') + reply.thinkingAppend : reply.thinkingText
              const thinkingChanged = thought !== undefined && thought !== lastThinkingText
              if (thinkingChanged) lastThinkingText = thought
              const text = reply.append !== undefined ? lastFullText + reply.append : reply.text
              if (text !== undefined && text !== lastFullText) {
                if (!lastFullText) mark('first-reply')
                if (trace) trace.updates++
                opts.onChunk(computeDelta(lastFullText,text),text,thinkingChanged ? {thinkingText:lastThinkingText} : undefined)
                lastFullText=text
              } else if (thinkingChanged) opts.onStatus(lastPhase || 'thinking',{thinkingText:lastThinkingText})
              if (reply.error) throw Error(`${adapter.name}：${reply.error}`)
              if (reply.done) return { ...await finishWithUrl(lastFullText,submittedThreadUrl), replyDocuments: reply.documents }
            }
          }
        } finally {
          void this.extBridge!.tabOp(tabId!,'copilotConversation',{action:'release',watchId}).catch(()=>{})
        }
      }

      const computeRequiredStableMs = (text: string) => {
        if (sawResearchActive) return 4500
        if (lastGeneratingAt) return responseWatch ? 700 : stableAfterStopMs
        const trimmedTail = text.trim()
        const looksComplete =
          trimmedTail.length <= 24 ||
          /[。！？.!?"'”’）)\]`\n]$/.test(trimmedTail)
        if (responseWatch) return looksComplete ? 2200 : 3200
        return stableWithoutStopMs + (looksComplete ? 0 : 2000)
      }

      for (;;) {
        let nextQuietMs = wasGenerating && (sawResearchActive || Date.now() - lastChangeAt > 10000) ? 2000 : wasGenerating ? 550 : 380
        if (responseWatch && !sawNewResponse && !wasGenerating) nextQuietMs = 1200
        if (responseWatch && sawNewResponse && !wasGenerating && lastFullText.length > 0) {
          const reqMs = computeRequiredStableMs(lastFullText)
          const remaining = reqMs - (Date.now() - Math.max(lastChangeAt, lastGeneratingAt))
          nextQuietMs = Math.max(60, Math.min(320, remaining + 20))
        }
        const snap: ResponseSnapshotResult = responseWatch ? await raceActive(responseWatch.next(snapNow, nextQuietMs)) : await nextResponse()
        checkActive()
        const now = Date.now()
        const elapsed = now - streamStart
        if (useExt && adapter.id === 'chatgpt' && deepResearchEnabled && snap.count > beforeCount && snap.url &&
            !isProvisionalChatGPTUrl(snap.url) && now >= nextResearchPanelRead) {
          nextResearchPanelRead = now + 3000
          const panel = await raceActive(this.readChatGptResearchPanel(tabId!, snap.url))
          if (panel) {
            if (!lastFullText) mark('first-reply')
            opts.onChunk(computeDelta(lastFullText, panel.text), panel.text, {researchState: panel.researchState})
            return await finishWithUrl(panel.text, snap.url, panel.researchState)
          }
        }
        if (Array.isArray(snap?.imageUrls)) {
          for (const u of snap.imageUrls) if (u) seenImageUrls.add(u)
        }
        if (snap?.livePhase === 'provider_creating_image') sawImagePreparation = true
        if (!sawReconnect && snap?.livePhase === 'provider_reconnecting') {
          sawReconnect = true
          totalTimeoutMs = Math.max(totalTimeoutMs, elapsed + 120_000)
        }
        const nextResearchState = this._deriveResearchState(snap)
        if (snap?.researchActive || nextResearchState?.stage === 'researching') {
          sawResearchActive = true
          const researching = nextResearchState?.stage === 'researching' || /已启动|正在检索|研究进行中|正在撰写报告/.test(snap.livePhase || '')
          totalTimeoutMs = Math.max(totalTimeoutMs, researching ? 3600000 : 900000)
        }
        if (snap?.isGenerating || wasGenerating) lastGeneratingAt = now
        wasGenerating = Boolean(snap?.isGenerating)

        const urlNavigated = Boolean(snap?.url && beforeSnap?.url && normUrl(snap.url) !== normUrl(beforeSnap.url))
        if (!submittedThreadUrl && opts.rememberSubmittedThread && snap?.url && (snap.isGenerating || snap.count > beforeCount || (urlNavigated && snap.count > 0) || (adapter.id === 'gemini' && providerReceived && /\/app\/[a-z0-9]+/i.test(snap.url)))) {
          try {
            const conversationUrl = validateProviderUrl(adapter, snap.url)
            if (!isProvisionalChatGPTUrl(conversationUrl) && normUrl(conversationUrl) !== normUrl(adapter.newChatUrl || adapter.url)) {
              opts.rememberSubmittedThread(conversationUrl)
              submittedThreadUrl = conversationUrl
            }
          } catch { /* Only retain provider conversation URLs. */ }
        }
        if (awaitingInlineReceipt && !checkedInlineReceipt && elapsed >= 12000 && !snap?.isGenerating &&
            !sawNewResponse && !submittedThreadUrl && snap.count === beforeCount) {
          checkedInlineReceipt = true
          const composer = await raceActive(this.extBridge!.tabOp<{hasDraft: boolean}>(tabId!, 'composerStatus', {adapter}).catch(() => null))
          if (composer?.hasDraft) throw Error('ChatGPT 网页仍保留这条草稿，尚未确认收到。请先查看原会话。')
        }

        // Gemini can acknowledge a new Deep Research prompt on /app and publish its thread
        // in the sidebar before the submitting tab ever navigates. Resume only the verified turn.
        if (initialResearchUrls?.size && providerReceived && !submittedThreadUrl && !sawNewResponse &&
            !snap.isGenerating && !snap.count && now >= nextThreadCheck) {
          nextThreadCheck = now + 45_000
          const url = await raceActive(this.findNewGeminiResearchThread(initialResearchUrls, effectivePrompt).catch(() => undefined))
          checkActive()
          if (url && normUrl(await getUrlNow()) === normUrl(adapter.newChatUrl || adapter.url)) {
            opts.rememberSubmittedThread?.(url)
            submittedThreadUrl = url
            responseWatch?.close()
            responseWatch = undefined
            await navNow(url, 0)
            await waitForComposer(Date.now() + 6000)
            continue
          }
        }
        if (adapter.id === 'gemini' && snap.count > beforeCount &&
            /^我们的服务器已达负载上限[。！.!]?\s*请稍后再试[。！.!]?$/.test(snap.lastText?.trim() || '')) {
          throw Error(snap.lastText.trim())
        }

        const nextThinking = typeof snap?.thinkingText === 'string' && snap.thinkingText.trim() ? snap.thinkingText.trim() : undefined
        const thinkingChanged = nextThinking !== undefined && nextThinking !== lastThinkingText
        if (thinkingChanged) {
          lastThinkingText = nextThinking
          lastChangeAt = now
        }
        const nextResearchKey = nextResearchState ? JSON.stringify(nextResearchState) : ''
        const researchChanged = Boolean(nextResearchState && nextResearchKey !== lastResearchStateKey)
        if (researchChanged) {
          lastResearchState = nextResearchState
          lastResearchStateKey = nextResearchKey
          lastChangeAt = now
        }

        const phaseChanged = Boolean(
          (!sawNewResponse || snap?.researchActive || snap?.awaitingResearchInput || snap?.researchPlanReady || nextResearchState || snap?.livePhase === 'provider_reconnecting') &&
          snap?.livePhase &&
          snap.livePhase !== lastPhase,
        )
        if (phaseChanged || thinkingChanged || researchChanged) {
          if (snap?.livePhase) lastPhase = snap.livePhase
          const nextPhase = lastPhase || nextResearchState?.stage || 'thinking'
          opts.onStatus(nextPhase, {
            ...(lastThinkingText !== undefined ? { thinkingText: lastThinkingText } : {}),
            ...(lastResearchState ? { researchState: lastResearchState } : {}),
            ...(nextPhase === 'provider_creating_image' ? { imageGen: { status: 'generating' } } : {}),
          })
        }

        const hasNewNode = (snap?.count ?? 0) > beforeCount
        if (submittedThreadUrl && hasNewNode && snap.researchActive) finishOpening?.()
        const sameNodeChanged =
          (snap?.count ?? 0) === beforeCount &&
          beforeCount > 0 &&
          (snap?.lastText ?? '') !== beforeLastText

        const postedInNewThread = Boolean(
          (urlNavigated || (postedUrl && normUrl(beforeSnap?.url || '') !== normUrl(postedUrl) && normUrl(snap?.url || '') === normUrl(postedUrl))) &&
          (snap?.count ?? 0) > 0 &&
          (snap?.lastText ?? '') !== beforeLastText,
        )
        if ((hasNewNode || sameNodeChanged || postedInNewThread) && (snap.lastText !== lastRawText || (snap.imageUrls?.length ?? 0) > 0)) {
          lastRawText = snap.lastText
          let cleaned = cleanExtractedText(lastRawText || '')
          if (cleaned) {
            if (snap.imageUrls?.length) {
              cleaned = await this._stageReturnedImages(cleaned, { tabId, imageUrls: snap.imageUrls })
            }
            sawNewResponse = true
            if (cleaned !== lastFullText) {
              if (!lastFullText) mark('first-reply')
              if (trace) trace.updates += 1
              const delta = computeDelta(lastFullText, cleaned)
              lastFullText = cleaned
              lastChangeAt = now
              opts.onChunk(delta, lastFullText, {
                ...(lastThinkingText !== undefined ? { thinkingText: lastThinkingText } : {}),
                ...(lastResearchState ? { researchState: lastResearchState } : {}),
              })
              if (submittedThreadUrl && !snap.isGenerating) finishOpening?.()
            }
          }
        }

        if (snap.providerError && !snap.isGenerating && (hasNewNode || postedInNewThread ||
          (snap.count === beforeCount && snap.providerError !== beforeSnap.providerError))) {
          throw Error(`${adapter.name}：${snap.providerError}`)
        }
        // The managed tab can stay on a progress animation after the provider has saved a
        // reply. Re-read only the confirmed thread, without refreshing or resending the prompt.
        const waitingForSavedReply = deepResearchEnabled ? snap.researchActive : providerReceived && snap.isGenerating && !sawNewResponse
        if (useExt && adapter.id === 'gemini' && waitingForSavedReply &&
          submittedThreadUrl && now >= nextHistoryCheck && now - lastChangeAt >= historyDelay) {
          nextHistoryCheck = now + (deepResearchEnabled ? 60_000 : 180_000)
          const saved = await raceActive(this.readChromeConversation(
            { providerId: adapter.id, url: submittedThreadUrl }, { prompt: effectivePrompt, beforeCount, research: deepResearchEnabled, image: imageGenerationEnabled, followPlan: deepResearchEnabled && !resumedSavedPlan },
          ).catch(() => null))
          checkActive()
          if (saved?.pendingResearchPlan) {
            // The original tab can stay on “Generating plan” after a freshly opened copy
            // of the same verified turn already offers Start research.
            resumedSavedPlan = true
            responseWatch?.close()
            responseWatch = undefined
            responseRevision = undefined
            observedResponse = undefined
            await navNow(submittedThreadUrl, 0)
            await waitForComposer(Date.now() + 6000)
            continue
          }
          const reply = saved?.messages.at(-1)
          if (reply?.role === 'assistant') return await finishWithUrl(reply.text, submittedThreadUrl)
        }
        const planReady = Boolean(snap?.researchPlanReady || lastResearchState?.stage === 'plan_ready')
        const awaitingUserResearchAction = Boolean(
          planReady ||
          snap?.awaitingResearchInput ||
          lastResearchState?.stage === 'clarifying',
        )
        const requiredStableMs = awaitingUserResearchAction ? 550
          : snap?.livePhase === 'provider_document_preparing' ? 4000 : computeRequiredStableMs(lastFullText)
        if (
          awaitingUserResearchAction &&
          snap &&
          (planReady || !snap.isGenerating) &&
          now - (planReady ? lastChangeAt : Math.max(lastChangeAt, lastGeneratingAt)) >= requiredStableMs
        ) {
          const fallbackResearchText =
            lastFullText ||
            lastResearchState?.planSummary ||
            lastResearchState?.questions?.join('\n') ||
            ''
          if (fallbackResearchText || lastResearchState) {
            return await finishWithUrl(fallbackResearchText, snap?.url, lastResearchState)
          }
        }
        if (
          sawNewResponse &&
          lastFullText.length > 0 &&
          snap && (!sawImagePreparation || Boolean(snap.lastText)) && !snap.isGenerating &&
          now - Math.max(lastChangeAt, lastGeneratingAt) >= requiredStableMs
        ) {
          const completedResearch =
            lastResearchState?.stage === 'researching'
              ? { ...lastResearchState, stage: 'completed' as const, canConfirm: false }
              : lastResearchState
          if (useExt && adapter.id === 'grok' && submittedThreadUrl) {
            // The live Grok tab can report completion with a short stub while
            // the same conversation has already saved a longer answer.
            const verified = await raceActive(this.readChromeConversation(
              {providerId: adapter.id, url: submittedThreadUrl},
              {prompt: effectivePrompt, beforeCount, research: deepResearchEnabled, image: imageGenerationEnabled,
                nativeSelections: opts.selections?.map(choice => choice.label)},
            ).catch(() => null))
            checkActive()
            const saved = verified?.messages.at(-1)
            if (saved?.role !== 'assistant') throw Error(incompleteReply())
            return { ...await finishWithUrl(saved.text, submittedThreadUrl, completedResearch), providerHistoryVerified: true as const }
          }
          return await finishWithUrl(lastFullText, snap?.url, completedResearch)
        }

        if (!sawNewResponse && !sawImagePreparation && elapsed > firstTokenTimeoutMs && !snap?.isGenerating) {
          const check = await inspectNow().catch((err) => {
            checkActive()
            return {}
          })
          if (isChallengePage(check || {})) {
            throw new Error('站点安全验证拦截（已自动跳过）')
          }
          throw new Error(incompleteReply())
        }

        if (elapsed > totalTimeoutMs) {
          if (adapter.id === 'gemini' && providerReceived && submittedThreadUrl && snap.isGenerating && totalTimeoutMs < 900000) {
            totalTimeoutMs = 900000
            opts.onStatus('provider_delayed')
            continue
          }
          if (lastFullText.length > 0 && snap && (!sawImagePreparation || Boolean(snap.lastText)) && !snap.isGenerating) {
            return await finishWithUrl(lastFullText, snap.url)
          }
          throw new Error(incompleteReply())
        }
      }
    } finally {
      finishOpening?.()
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
        await waitForProviderSendGap()
        const after = await this.cdp!.evaluate(sessionId, buildReadInputValueExpression(adapter))
        const stillHasPrompt =
          (after?.length ?? 0) > 0 && (!snippet || String(after?.text || '').includes(snippet))
        if (stillHasPrompt && Number.isFinite(res.cx) && Number.isFinite(res.cy)) {
          await this.cdp!.clickAt(sessionId, res.cx, res.cy).catch(() => {})
          await waitForProviderSendGap()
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
      await waitForProviderSendGap()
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
      await waitForProviderSendGap()
      if (await stillHasText()) {
        await this.cdp!.evaluate(sessionId, buildDispatchEnterExpression(adapter))
      }
    } else if (await stillHasText()) {
      await this.cdp!.pressEnter(sessionId)
      await waitForProviderSendGap()
      if (await stillHasText()) {
        await this.cdp!.evaluate(sessionId, buildDispatchEnterExpression(adapter))
      }
    }
  }
}
