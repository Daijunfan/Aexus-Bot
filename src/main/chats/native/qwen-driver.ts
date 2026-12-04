import crypto from 'node:crypto'
import type {
  ChatChromeConversation,
  ChatCitation,
  ChatComposerChoice,
  ChatComposerTrigger,
  ChatConnectorItem,
  ChatInteractiveAction,
  ChatProtocolMetrics,
  ChatProviderModelOption,
} from '../../../shared/chats'
import type { NativeAuthStatus, NativeWebHost } from '../native-host'
import {
  createMetricsTracker,
  createSseParser,
  type NativeConversationHistory,
  type NativeMetaAndModels,
  type NativeProtocolDiagnostics,
  type NativeProviderDriver,
  type NativeSendCallbacks,
  type NativeSendRequest,
  type NativeSendResult,
} from './types'
import {
  appendStagedNativeImages,
  applySlashSelectionsToTools,
  applyToolsInNativeView,
  buildStaticToolList,
  clickInteractiveButtonInNativeView,
  clickStopInNativeView,
  createWakeSignal,
  detectInteractiveButtonsInNativeView,
  detectNativePageBlocker,
  listConversationsFromNativeView,
  readConversationFromNativeView,
  selectModelInNativeView,
  snapshotNativeViewResponse,
  submitPromptInNativeView,
  uploadAttachmentsInNativeView,
  waitForNativeSelector,
} from './webview-helper'
import { acquireVendorSendSlot, withProviderSend } from '../provider-send'

const QWEN_ORIGIN = 'https://www.qianwen.com'
const QWEN_API_ORIGIN = 'https://chat2-api.qianwen.com'
const QWEN_CHALLENGE_TTL_MS = 10 * 60 * 1000
const QWEN_AUTH_CACHE_TTL_MS = 20_000
const QWEN_AUTH_REQUIRED_MSG = 'Qwen sign-in required. Sign in inside the app first.'

const QWEN_INPUT_SELECTORS = [
  'div[role="textbox"][contenteditable="true"][data-placeholder*="千问"]',
  'div[role="textbox"][contenteditable="true"]',
  'textarea',
]

const QWEN_SEND_SELECTORS = [
  'button[aria-label="发送消息"]:not([disabled])',
  'button[aria-label*="发送"]:not([disabled])',
  '[class*="operateBtn"]:not([class*="disabled"])',
  'button[type="submit"]:not([disabled])',
]

const QWEN_STOP_SELECTORS = [
  'button[aria-label*="停止生成"]',
  'button[aria-label*="停止"]',
  '[class*="stopBtn"]',
  '[class*="stop-btn"]',
]

const QWEN_STREAMING_SELECTORS = [
  '.qk-markdown[class*="typing"]',
  '[class*="answerItem"][class*="generating"]',
  '[class*="answer"][class*="streaming"]',
  '[data-streaming="true"]',
]

const QWEN_RESPONSE_SELECTORS = [
  '.message-card-wrap.answer .qk-markdown',
  '.message-card-wrap.answer .markdown-body',
  '.qk-markdown',
  '[class*="answerItem"] [class*="markdown"]',
  '.tongyi-markdown',
  '.markdown-body',
]

const QWEN_USER_SELECTORS = ['[class*="questionItem"]', '[class*="userMessage"]']

const QWEN_UPLOAD_TRIGGERS = ['button[aria-label="添加附件"]', 'button[aria-label*="上传"]']

const QWEN_DEFAULT_MODELS: ChatProviderModelOption[] = [
  { id: 'qwen-fast', name: 'Qwen Fast', description: 'Fast everyday responses', selected: true },
  { id: 'qwen-think', name: 'Qwen Think', description: 'Deep step-by-step reasoning', selected: false },
  { id: 'qwen-max', name: 'Qwen Max', description: 'Flagship general model', selected: false },
]

const QWEN_TOOLS = [
  { id: 'think', name: 'Deep Think', icon: 'brain' },
  { id: 'web_search', name: 'Web Search', icon: 'globe' },
  { id: 'deep_research', name: 'Deep Research', icon: 'doc.text.magnifyingglass', inMenu: true },
  { id: 'image', name: 'Image Gen', icon: 'photo', inMenu: true },
  { id: 'code', name: 'Code Mode', icon: 'chevron.left.forwardslash.chevron.right', inMenu: true },
  { id: 'translate', name: 'Translate', icon: 'character.book.closed', inMenu: true },
  { id: 'writing', name: 'AI Writing', icon: 'pencil.and.outline', inMenu: true },
  { id: 'ppt', name: 'Slides / PPT', icon: 'rectangle.on.rectangle', inMenu: true },
] as const

const QWEN_TOOL_LABELS: Record<string, readonly string[]> = {
  think: ['思考研究', '深度思考'],
  web_search: ['联网搜索', '搜索'],
  deep_research: ['深度研究', '深入研究', 'Deep Research'],
  image: ['AI生图', '图像生成'],
  code: ['代码', '编程'],
  translate: ['翻译'],
  writing: ['AI写作', '写作'],
  ppt: ['PPT创作'],
}

function extractQwenSessionId(url?: string | null): string | undefined {
  if (!url) return undefined
  const m = url.match(/\/chat\/([a-zA-Z0-9_-]{8,64})/)
  return m?.[1]
}

function buildQwenUrl(sessionId?: string): string {
  return sessionId ? `${QWEN_ORIGIN}/chat/${encodeURIComponent(sessionId)}` : `${QWEN_ORIGIN}/`
}

/**
 * Parse a Qwen (`chat2-api.qianwen.com/api/v2/chat` or `/dialog/conversation`) SSE JSON frame.
 */
export function parseQwenSsePayload(
  rawData: string,
  state: {
    text: string
    thinking: string
    sessionId?: string
    citations: Map<string, ChatCitation>
    imageUrls: Set<string>
    done: boolean
  },
): { textDelta: string; thinkingDelta: string } {
  const trimmed = rawData.trim()
  if (!trimmed || trimmed === '[DONE]') {
    if (trimmed === '[DONE]') state.done = true
    return { textDelta: '', thinkingDelta: '' }
  }
  let payload: Record<string, any>
  try {
    payload = JSON.parse(trimmed)
  } catch {
    return { textDelta: '', thinkingDelta: '' }
  }

  const data = payload.data && typeof payload.data === 'object' ? payload.data : payload
  const sid = data.sessionId || data.session_id || payload.sessionId
  if (typeof sid === 'string' && sid.length >= 8) state.sessionId = sid

  const status = String(data.msgStatus || payload.msgStatus || '').toLowerCase()
  if (status === 'finished' || status === 'done' || status === 'stop' || data.finished === true) {
    state.done = true
  }

  let textDelta = ''
  let thinkingDelta = ''

  const updateFullText = (full: string) => {
    if (!full) return
    if (full.startsWith(state.text)) {
      const d = full.slice(state.text.length)
      if (d) {
        state.text = full
        textDelta += d
      }
    } else if (full.length > state.text.length) {
      state.text = full
      textDelta = full
    }
  }

  const updateThinking = (full: string) => {
    if (!full) return
    if (full.startsWith(state.thinking)) {
      const d = full.slice(state.thinking.length)
      if (d) {
        state.thinking = full
        thinkingDelta += d
      }
    } else if (full.length > state.thinking.length) {
      state.thinking = full
      thinkingDelta = full
    }
  }

  const absorbSearch = (list: unknown) => {
    if (!Array.isArray(list)) return
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const url = String((item as any).url || (item as any).link || '').trim()
      if (!/^https?:\/\//i.test(url) || state.citations.has(url)) continue
      let domain: string | undefined
      try {
        domain = new URL(url).hostname
      } catch {
        // ignore
      }
      state.citations.set(url, {
        title: String((item as any).title || (item as any).hostname || domain || url).trim(),
        url,
        snippet: typeof (item as any).snippet === 'string' ? (item as any).snippet : undefined,
        domain,
      })
    }
  }

  // Qwen v2 `contents` array: [{ contentType: 'think'|'text'|'search'|'image', content: '...' }]
  const contents = Array.isArray(data.contents) ? data.contents : Array.isArray(payload.contents) ? payload.contents : []
  let assembledText = ''
  let assembledThink = ''
  for (const part of contents) {
    if (!part || typeof part !== 'object') continue
    const ct = String(part.contentType || part.type || '').toLowerCase()
    const raw = typeof part.content === 'string' ? part.content : ''
    if (ct === 'think' || ct === 'thinking' || ct === 'deep_thinking' || ct === 'reasoning') {
      if (raw.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(raw)
          assembledThink += String(parsed.thought || parsed.content || parsed.text || '')
        } catch {
          assembledThink += raw
        }
      } else {
        assembledThink += raw
      }
    } else if (ct === 'search' || ct === 'web_search' || ct === 'search_info') {
      if (raw.trim().startsWith('{') || raw.trim().startsWith('[')) {
        try {
          const parsed = JSON.parse(raw)
          absorbSearch(Array.isArray(parsed) ? parsed : parsed.list || parsed.results || parsed.web_search)
        } catch {
          // ignore
        }
      }
    } else if (ct === 'image' || ct === 't2i') {
      if (raw.trim().startsWith('{') || raw.trim().startsWith('[')) {
        try {
          const parsed = JSON.parse(raw)
          const arr = Array.isArray(parsed) ? parsed : parsed.images || parsed.list || [parsed]
          for (const img of arr) {
            const u = img?.url || img?.imageUrl || img?.imgUrl
            if (typeof u === 'string' && /^https?:\/\//i.test(u)) state.imageUrls.add(u)
          }
        } catch {
          // ignore
        }
      }
    } else if (raw) {
      assembledText += raw
    }
  }

  if (assembledThink) updateThinking(assembledThink)
  if (assembledText) updateFullText(assembledText)

  if (!contents.length) {
    if (typeof data.reasoning_content === 'string' && data.reasoning_content) {
      state.thinking += data.reasoning_content
      thinkingDelta += data.reasoning_content
    }
    if (typeof data.content === 'string' && data.content) {
      updateFullText(data.content)
    } else if (typeof data.delta === 'string' && data.delta) {
      state.text += data.delta
      textDelta += data.delta
    }
  }

  if (data.search_info?.search_results) absorbSearch(data.search_info.search_results)

  return { textDelta, thinkingDelta }
}

/**
 * Native hybrid REST + signed-WebView SSE driver for 通义千问 Qwen (`https://www.qianwen.com/`).
 * Uses direct `chat2-api.qianwen.com` calls for `/api/v1/model/list` and `/api/v2/session/page/list`,
 * and live-signed hidden `WebContentsView` + wire SSE tap for `/api/v2/chat` & `/api/v1/chat/cancel`.
 */
export class QwenNativeDriver implements NativeProviderDriver {
  readonly providerId = 'qwen' as const
  private lastMetrics: ChatProtocolMetrics | undefined
  private lastUpdatedAt: string | undefined
  private activeStreams = 0
  private lastChallengeAt = 0
  private cachedAuth: { at: number; status: NativeAuthStatus } | null = null
  private cachedModels: { at: number; models: ChatProviderModelOption[] } | null = null
  private hydratedViews = new Set<string>()
  private deviceUt = crypto.randomUUID()

  hasRecentChallenge(): boolean {
    return this.lastChallengeAt > 0 && Date.now() - this.lastChallengeAt < QWEN_CHALLENGE_TTL_MS
  }

  clearAuthCache(): void {
    this.cachedAuth = null
    this.cachedModels = null
    this.lastChallengeAt = 0
  }

  private viewKey(characterId?: string): string {
    return characterId ? `qwen:${characterId}` : 'qwen:default'
  }

  private async resolveQwenUt(host: NativeWebHost): Promise<string> {
    try {
      const cookies = await host.getCookies('qwen', `${QWEN_ORIGIN}/`)
      const cna = cookies.find((c) => (c.name === 'cna' || c.name === 'utdid' || c.name === 'ut') && c.value)?.value
      if (cna && cna.length >= 8) return cna
    } catch {
      // ignore
    }
    return this.deviceUt
  }

  private async buildQwenApiUrl(host: NativeWebHost, apiPath: string): Promise<string> {
    const ut = await this.resolveQwenUt(host)
    const qs = new URLSearchParams({
      biz_id: 'ai_qwen',
      chat_client: 'h5',
      device: 'pc',
      fr: 'pc',
      pr: 'qwen',
      ut,
      la: 'zh-CN',
      tz: 'Asia/Shanghai',
      wv: '4.17.0',
      tq: 'SD',
      ve: '4.17.0',
    })
    return `${QWEN_API_ORIGIN}${apiPath}?${qs.toString()}`
  }

  private async qwenApiHeaders(host: NativeWebHost, withJson = false): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      Origin: QWEN_ORIGIN,
      Referer: `${QWEN_ORIGIN}/`,
      ...(withJson ? { 'Content-Type': 'application/json' } : {}),
    }
    try {
      const cookies = await host.getCookies('qwen', `${QWEN_API_ORIGIN}/`)
      const xsrf = cookies.find((c) => c.name === 'XSRF-TOKEN' && c.value)?.value
      if (xsrf) headers['X-XSRF-TOKEN'] = decodeURIComponent(xsrf)
    } catch {
      // ignore
    }
    return headers
  }

  async checkAuth(host: NativeWebHost, opts?: { force?: boolean }): Promise<NativeAuthStatus> {
    if (!opts?.force && this.hasRecentChallenge()) {
      return {
        providerId: 'qwen',
        authenticated: true,
        state: 'challenge_required',
        url: `${QWEN_ORIGIN}/`,
        checkedAt: new Date().toISOString(),
        detail: 'Qwen security verification required. Click "Verify in App" to complete it.',
      }
    }
    if (!opts?.force && this.cachedAuth && Date.now() - this.cachedAuth.at < QWEN_AUTH_CACHE_TTL_MS) {
      return this.cachedAuth.status
    }
    const base = await host.getAuthStatus('qwen')
    if (!base.authenticated) {
      this.cachedAuth = { at: Date.now(), status: base }
      return base
    }
    try {
      const url = await this.buildQwenApiUrl(host, '/api/v2/session/page/list')
      const res = await host.fetchInSession('qwen', url, {
        method: 'POST',
        headers: await this.qwenApiHeaders(host, true),
        body: JSON.stringify({ pageSize: 1, pageNo: 1 }),
        timeoutMs: 8000,
      })
      if (res.status === 401 || res.status === 403) {
        const status: NativeAuthStatus = {
          providerId: 'qwen',
          authenticated: false,
          state: 'login_required',
          url: `${QWEN_ORIGIN}/`,
          checkedAt: new Date().toISOString(),
          detail: QWEN_AUTH_REQUIRED_MSG,
        }
        this.cachedAuth = { at: Date.now(), status }
        return status
      }
      if (res.ok) {
        const parsed = JSON.parse(res.bodyText || '{}') as Record<string, any>
        const errCode = String(parsed?.errorCode || parsed?.code || '')
        const errMsg = String(parsed?.errorMsg || parsed?.msg || '')
        if (parsed?.success === false && (/login|unauth|401|token/i.test(errCode) || /登录|未授权/.test(errMsg))) {
          const status: NativeAuthStatus = {
            providerId: 'qwen',
            authenticated: false,
            state: 'login_required',
            url: `${QWEN_ORIGIN}/`,
            checkedAt: new Date().toISOString(),
            detail: QWEN_AUTH_REQUIRED_MSG,
          }
          this.cachedAuth = { at: Date.now(), status }
          return status
        }
        if (parsed?.success === true || parsed?.data?.list || Array.isArray(parsed?.data)) {
          this.lastChallengeAt = 0
          const status: NativeAuthStatus = {
            providerId: 'qwen',
            authenticated: true,
            state: 'ready',
            url: `${QWEN_ORIGIN}/`,
            checkedAt: new Date().toISOString(),
            detail: 'Qwen native session signed in',
          }
          this.cachedAuth = { at: Date.now(), status }
          return status
        }
      }
    } catch {
      // Fall through to cookie check
    }
    const status = base.authenticated ? { ...base, detail: 'Qwen native session signed in' } : base
    this.cachedAuth = { at: Date.now(), status }
    return status
  }

  async getMetaAndModels(
    host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; fresh?: boolean },
  ): Promise<NativeMetaAndModels> {
    let models =
      !opts?.fresh && this.cachedModels && Date.now() - this.cachedModels.at < 60_000
        ? this.cachedModels.models.map((m) => ({ ...m }))
        : QWEN_DEFAULT_MODELS.map((m) => ({ ...m }))
    if (opts?.fresh || !this.cachedModels || Date.now() - this.cachedModels.at >= 60_000) {
      try {
        const url = await this.buildQwenApiUrl(host, '/api/v1/model/list')
        const res = await host.fetchInSession('qwen', url, {
          method: 'GET',
          headers: await this.qwenApiHeaders(host, false),
          timeoutMs: 6000,
        })
        if (res.ok) {
          const parsed = JSON.parse(res.bodyText || '{}') as { data?: Array<Record<string, any>> | { list?: Array<Record<string, any>> } }
          const list = Array.isArray(parsed?.data)
            ? parsed.data
            : Array.isArray((parsed?.data as any)?.list)
              ? (parsed.data as any).list
              : []
          const live = list
            .map((item: Record<string, any>, idx: number) => {
              const id = String(item.modelCode || item.model || item.id || '').trim()
              const name = String(item.modelName || item.name || item.title || id).trim()
              if (!id || !name) return null
              return {
                id,
                name,
                description: typeof item.description === 'string' ? item.description : '',
                selected: idx === 0,
              }
            })
            .filter((x: ChatProviderModelOption | null): x is ChatProviderModelOption => Boolean(x))
          if (live.length > 0) {
            models = live
            this.cachedModels = { at: Date.now(), models: live.map((m: ChatProviderModelOption) => ({ ...m })) }
          }
        }
      } catch {
        // Keep defaults
      }
    }

    return {
      providerId: 'qwen',
      currentModel: models[0]?.name || 'Qwen Fast',
      models,
      tools: buildStaticToolList(QWEN_TOOLS),
      toolsVerified: true,
      connectors: [],
      supportsUpload: true,
      supportsTempChat: false,
      currentUrl: opts?.sessionUrl || `${QWEN_ORIGIN}/`,
    }
  }

  async getConnectors(): Promise<ChatConnectorItem[]> {
    return []
  }

  async getComposerOptions(
    _host: NativeWebHost,
    opts: { trigger: ChatComposerTrigger; query: string },
  ): Promise<ChatComposerChoice[]> {
    if (opts.trigger !== '/') return []
    const q = opts.query.trim().toLowerCase()
    const items: ChatComposerChoice[] = QWEN_TOOLS.map((t) => ({
      trigger: '/',
      query: opts.query,
      label: t.name,
      description: `Qwen · ${t.name}`,
      kind: 'tool',
    }))
    return q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items
  }

  async listConversations(
    host: NativeWebHost,
    opts?: { limit?: number; offset?: number; query?: string },
  ): Promise<ChatChromeConversation[]> {
    const limit = Math.max(1, Math.min(opts?.limit ?? 40, 100))
    const offset = Math.max(0, opts?.offset ?? 0)
    const q = (opts?.query || '').trim().toLowerCase()

    // Fast direct API path via chat2-api.qianwen.com/api/v2/session/page/list
    try {
      const url = await this.buildQwenApiUrl(host, '/api/v2/session/page/list')
      const res = await host.fetchInSession('qwen', url, {
        method: 'POST',
        headers: await this.qwenApiHeaders(host, true),
        body: JSON.stringify({ pageSize: Math.min(limit + offset, 100), pageNo: 1 }),
        timeoutMs: 8000,
      })
      if (res.ok) {
        const parsed = JSON.parse(res.bodyText || '{}') as {
          data?: { list?: Array<Record<string, any>>; items?: Array<Record<string, any>> } | Array<Record<string, any>>
        }
        const list = Array.isArray(parsed?.data)
          ? parsed.data
          : parsed?.data?.list || parsed?.data?.items || []
        if (Array.isArray(list) && list.length > 0) {
          const mapped = list
            .map((item) => {
              const id = String(item.session_id || item.sessionId || item.id || '').trim()
              const title = String(item.title || item.summary || 'Qwen Chat').trim()
              if (!id) return null
              const ts = Number(item.last_req_timestamp || item.update_time || item.created_at || 0)
              return {
                id,
                title,
                url: buildQwenUrl(id),
                active: false,
                updatedAt: ts > 0 ? new Date(ts > 1e12 ? ts : ts * 1000).toISOString() : undefined,
              }
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x))
          const filtered = q ? mapped.filter((c) => c.title.toLowerCase().includes(q)) : mapped
          return filtered.slice(offset, offset + limit)
        }
      }
    } catch {
      // Fall back to warm WebView sidebar
    }

    const key = this.viewKey('history')
    await host.ensureView(key, 'qwen', `${QWEN_ORIGIN}/`)
    await waitForNativeSelector(host, key, ['.sider-scrollbar .text-ellipsis', '.sider-scrollbar a'], 8_000)
    await new Promise((r) => setTimeout(r, 700))
    return listConversationsFromNativeView(host, key, {
      selectors: ['.sider-scrollbar a[href*="/chat/"]', '.sider-scrollbar .text-ellipsis', 'a[href*="/chat/"]'],
      limit,
      offset,
      query: opts?.query,
    })
  }

  async readConversation(
    host: NativeWebHost,
    opts: { url?: string; remoteConversationId?: string; title?: string },
  ): Promise<NativeConversationHistory> {
    const sid = opts.remoteConversationId || extractQwenSessionId(opts.url)
    const targetUrl = opts.url || buildQwenUrl(sid)
    const key = this.viewKey('history')
    await host.ensureView(key, 'qwen', targetUrl)
    await host.navigateView(key, targetUrl).catch(() => undefined)
    await waitForNativeSelector(host, key, [...QWEN_RESPONSE_SELECTORS, ...QWEN_INPUT_SELECTORS], 12_000)
    await new Promise((r) => setTimeout(r, 800))
    const dom = await readConversationFromNativeView(host, key, {
      userSelectors: QWEN_USER_SELECTORS,
      assistantSelectors: QWEN_RESPONSE_SELECTORS,
    })
    return {
      providerId: 'qwen',
      title: dom.title || opts.title || 'Qwen Chat',
      url: dom.url || targetUrl,
      remoteConversationId: extractQwenSessionId(dom.url) || sid,
      messages: dom.messages,
    }
  }

  async sendPrompt(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
  ): Promise<NativeSendResult> {
    const tracker = createMetricsTracker('qwen-v2-chat-sse', '/api/v2/chat')
    const key = this.viewKey(req.characterId)
    this.activeStreams += 1

    let tapCleanup: (() => void) | undefined
    try {
      const targetUrl = req.newChat ? `${QWEN_ORIGIN}/` : req.sessionUrl || buildQwenUrl(req.remoteConversationId)
      callbacks.onStatus('Preparing…')
      await host.ensureView(key, 'qwen', targetUrl)
      const currentPageUrl = await host.executeInView<string>(key, 'location.href').catch(() => '')
      const onFreshHome = /^https:\/\/www\.qianwen\.com\/?(?:\?.*)?$/i.test(currentPageUrl)
      const needsNav = req.newChat
        ? !onFreshHome
        : targetUrl !== `${QWEN_ORIGIN}/` && currentPageUrl !== targetUrl
      if (needsNav) {
        this.hydratedViews.delete(key)
        await host.navigateView(key, targetUrl).catch(() => undefined)
      }

      const ready = await waitForNativeSelector(host, key, QWEN_INPUT_SELECTORS, 15_000)
      if (!ready) {
        const auth = await host.getAuthStatus('qwen')
        if (!auth.authenticated) {
          throw Object.assign(new Error(QWEN_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
        }
        throw new Error('Qwen input is not ready. Please try again.')
      }
      // Wait for Qwen React/Slate composer toolbar on cold views; skip sleep on already-hydrated warm views.
      const wasHydrated = this.hydratedViews.has(key)
      await waitForNativeSelector(host, key, ['button[aria-label="发送消息"]', 'button[aria-label*="发送"]'], 8_000)
      if (!wasHydrated) {
        await new Promise((r) => setTimeout(r, 450))
        this.hydratedViews.add(key)
      }

      const beforeSnap = await snapshotNativeViewResponse(host, key, {
        responseSelectors: QWEN_RESPONSE_SELECTORS,
        streamingSelectors: QWEN_STREAMING_SELECTORS,
        stopSelectors: QWEN_STOP_SELECTORS,
      })

      if (req.model) {
        const normM = req.model.trim().toLowerCase()
        const matchedCached = this.cachedModels?.models.find(
          (m) => m.id.toLowerCase() === normM || m.name.toLowerCase() === normM,
        )
        const aliases: string[] = [req.model]
        if (matchedCached) aliases.push(matchedCached.name, matchedCached.id)
        if (/fast|快速/.test(normM)) aliases.push('Qwen-快速', '快速', 'Qwen-Fast')
        else if (/think|思考/.test(normM)) aliases.push('Qwen-思考', '思考', '思考研究')
        else if (/max|旗舰/.test(normM)) aliases.push('Qwen-Max', 'Qwen3-Max', 'Max')
        await selectModelInNativeView(host, key, req.model, {
          triggerSelectors: [
            '[data-testid*="model" i] button',
            'button[data-testid*="model" i]',
            '[class*="modelSelect" i]',
            '[class*="model-select" i]',
            '[class*="modelSwitch" i]',
            '[class*="model-switch" i]',
            'button[class*="model" i]',
            'header button[aria-haspopup]',
          ],
          labelAliases: aliases,
        })
      }

      const requestedTools = applySlashSelectionsToTools(req.tools, req.composerSelections)
      if (
        ((req.model && /思考|think/i.test(req.model)) || req.effort === 'high' || req.effort === 'Deep Think') &&
        !requestedTools.includes('think')
      ) {
        requestedTools.push('think')
      }
      await applyToolsInNativeView(host, key, requestedTools, QWEN_TOOL_LABELS, {
        inputSelectors: QWEN_INPUT_SELECTORS,
      })

      if (req.attachments.length > 0) {
        callbacks.onStatus('Uploading attachments…')
        await uploadAttachmentsInNativeView(host, key, req.attachments, QWEN_UPLOAD_TRIGGERS)
      }

      const streamState = {
        text: '',
        thinking: '',
        sessionId: req.remoteConversationId || extractQwenSessionId(targetUrl),
        citations: new Map<string, ChatCitation>(),
        imageUrls: new Set<string>(),
        done: false,
      }
      let wireMatched = false
      let wireFinished = false
      let wireRequestId: string | undefined
      let wafChallenge = false
      let authErrorStatus: number | undefined
      let lastWireChunkAt = 0
      const wake = createWakeSignal()

      const sseParser = createSseParser((data) => {
        if (data.includes('_____tmd_____') || data.includes('x5secdata') || data.includes('rgv587_flag')) {
          wafChallenge = true
          this.lastChallengeAt = Date.now()
          wake.wake()
          return
        }
        const { textDelta, thinkingDelta } = parseQwenSsePayload(data, streamState)
        if (thinkingDelta && !textDelta) {
          lastWireChunkAt = Date.now()
          callbacks.onStatus('thinking', { thinkingText: streamState.thinking })
        }
        if (textDelta) {
          lastWireChunkAt = Date.now()
          tracker.markChunk()
          const cits = streamState.citations.size > 0 ? [...streamState.citations.values()] : undefined
          callbacks.onChunk(textDelta, streamState.text, {
            ...(streamState.thinking ? { thinkingText: streamState.thinking } : {}),
            ...(cits ? { citations: cits } : {}),
          })
          if (cits) callbacks.onCitations?.(cits)
        }
        if (streamState.sessionId) {
          callbacks.onConversationUrl?.(buildQwenUrl(streamState.sessionId), streamState.sessionId)
        }
        if (streamState.done) wake.wake()
      })

      tapCleanup = await host.installNetworkTap(
        key,
        { urlPatterns: ['/api/v2/chat', '/dialog/conversation', '/api/v1/chat/completions', '/api/chat/completions'] },
        (ev) => {
          const evUrl = String(ev.url || '')
          if (evUrl.includes('_____tmd_____') || evUrl.includes('punish')) {
            wafChallenge = true
            this.lastChallengeAt = Date.now()
            wake.wake()
            return
          }
          if (ev.kind === 'response') {
            if (ev.status === 401 || ev.status === 403) {
              authErrorStatus = ev.status
              wake.wake()
              return
            }
            wireMatched = true
            wireRequestId = ev.requestId
            if (typeof ev.status === 'number') tracker.setStatus(ev.status)
          } else if (ev.kind === 'chunk' && ev.chunk) {
            if (ev.chunk.includes('_____tmd_____') || ev.chunk.includes('rgv587_flag')) {
              wafChallenge = true
              this.lastChallengeAt = Date.now()
              wake.wake()
              return
            }
            wireMatched = true
            lastWireChunkAt = Date.now()
            sseParser.push(ev.chunk)
          } else if (ev.kind === 'finished') {
            if (ev.requestId === wireRequestId || (wireMatched && streamState.done)) {
              sseParser.end()
              wireFinished = true
              wake.wake()
            }
          }
        },
      )

      callbacks.onStatus('Sending message…')
      const submit = await withProviderSend(
        'qwen',
        () =>
          submitPromptInNativeView(host, key, req.prompt, {
            inputSelectors: QWEN_INPUT_SELECTORS,
            sendSelectors: QWEN_SEND_SELECTORS,
            submitMode: 'button_or_enter',
          }),
        req.signal,
      )
      if (!submit.ok) {
        throw new Error(`Qwen message submission failed: ${submit.reason || 'unknown'}`)
      }

      const submitDoneAt = Date.now()
      const deadline = submitDoneAt + 180_000
      let lastDomText = ''
      let stableTicks = 0
      let sawActivity = false
      let pollCount = 0

      while (Date.now() < deadline) {
        if (req.signal.aborted) {
          await clickStopInNativeView(host, key, QWEN_STOP_SELECTORS)
          throw new Error('Stopped by user')
        }

        if (wafChallenge) {
          throw Object.assign(
            new Error('NATIVE_CHALLENGE_REQUIRED: Qwen security verification required. Click "Verify in App" to complete it and retry.'),
            { code: 'NATIVE_CHALLENGE_REQUIRED', status: 403 },
          )
        }
        if (authErrorStatus === 401 || authErrorStatus === 403) {
          throw Object.assign(new Error(QWEN_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
        }

        if (wireFinished && streamState.done) {
          break
        }

        // While wire SSE is streaming actively, skip heavy DOM Markdown snapshots (>90% less CPU, 0ms wakeup on finish).
        if (streamState.text.length > 0 && Date.now() - lastWireChunkAt < 2_500) {
          sawActivity = true
          await wake.wait(350, req.signal)
          continue
        }

        const snap = await snapshotNativeViewResponse(host, key, {
          responseSelectors: QWEN_RESPONSE_SELECTORS,
          streamingSelectors: QWEN_STREAMING_SELECTORS,
          stopSelectors: QWEN_STOP_SELECTORS,
        })

        const urlSid = extractQwenSessionId(snap.url)
        if (urlSid && urlSid !== streamState.sessionId) {
          streamState.sessionId = urlSid
          callbacks.onConversationUrl?.(buildQwenUrl(urlSid), urlSid)
        }
        for (const imgUrl of snap.imageUrls) streamState.imageUrls.add(imgUrl)

        const isNewDomReply = snap.count > beforeSnap.count || (snap.text && snap.text !== beforeSnap.text)
        if (snap.streaming || isNewDomReply || wireMatched) sawActivity = true

        if (isNewDomReply && snap.text && snap.text !== lastDomText) {
          if (snap.text.length > streamState.text.length) {
            const prevBest = streamState.text.length >= lastDomText.length ? streamState.text : lastDomText
            const delta = snap.text.startsWith(prevBest) ? snap.text.slice(prevBest.length) : snap.text
            if (delta) {
              tracker.markChunk()
              callbacks.onChunk(delta, snap.text, streamState.thinking ? { thinkingText: streamState.thinking } : undefined)
            }
          }
          lastDomText = snap.text
          stableTicks = 0
        } else if (sawActivity && !snap.streaming && (streamState.done || (isNewDomReply && lastDomText.trim()))) {
          stableTicks += 1
          if (stableTicks >= 3) break
        } else if (snap.streaming) {
          stableTicks = 0
        }

        pollCount += 1
        if (!isNewDomReply && !streamState.text && pollCount % 4 === 0) {
          const blocker = await detectNativePageBlocker(host, key)
          if (blocker.kind === 'challenge') {
            this.lastChallengeAt = Date.now()
            throw Object.assign(
              new Error('NATIVE_CHALLENGE_REQUIRED: Qwen security verification required. Click "Verify in App" to complete it and retry.'),
              { code: 'NATIVE_CHALLENGE_REQUIRED', status: 403 },
            )
          }
          if (blocker.kind === 'login') {
            throw Object.assign(new Error(QWEN_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
          }
          if (Date.now() - submitDoneAt > 25_000 && !snap.streaming) {
            throw new Error('Qwen did not respond. Check sign-in or verification status and try again.')
          }
        }

        await wake.wait(280, req.signal)
      }

      const finalSnap = await snapshotNativeViewResponse(host, key, {
        responseSelectors: QWEN_RESPONSE_SELECTORS,
        streamingSelectors: QWEN_STREAMING_SELECTORS,
        stopSelectors: QWEN_STOP_SELECTORS,
      })
      for (const imgUrl of finalSnap.imageUrls) streamState.imageUrls.add(imgUrl)

      const isFinalDomFresh = finalSnap.count > beforeSnap.count || finalSnap.text !== beforeSnap.text
      const domBest = (isFinalDomFresh ? finalSnap.text.trim() : '') || lastDomText.trim()
      let finalText = domBest.length >= streamState.text.trim().length && domBest ? domBest : streamState.text.trim()
      finalText = await appendStagedNativeImages(host, 'qwen', finalText, [...streamState.imageUrls])

      if (!finalText) {
        throw new Error('Qwen returned an empty reply. Check sign-in status and try again.')
      }
      this.lastChallengeAt = 0

      const remoteConversationId =
        streamState.sessionId || extractQwenSessionId(finalSnap.url) || req.remoteConversationId
      const currentUrl = remoteConversationId ? buildQwenUrl(remoteConversationId) : finalSnap.url || `${QWEN_ORIGIN}/`
      const citations = streamState.citations.size > 0 ? [...streamState.citations.values()] : undefined
      const interactiveActions = await detectInteractiveButtonsInNativeView(host, key, {
        turnSelectors: QWEN_RESPONSE_SELECTORS,
      }).catch(() => [])
      const metrics = tracker.finish()
      this.lastMetrics = metrics
      this.lastUpdatedAt = new Date().toISOString()

      return {
        fullText: finalText,
        currentUrl,
        remoteConversationId,
        ...(streamState.thinking ? { thinkingText: streamState.thinking } : {}),
        ...(interactiveActions.length ? { interactiveActions } : {}),
        ...(citations ? { citations } : {}),
        protocolMetrics: metrics,
      }
    } catch (err) {
      tracker.setError(err instanceof Error ? err.message : String(err))
      this.lastMetrics = tracker.finish()
      this.lastUpdatedAt = new Date().toISOString()
      throw err
    } finally {
      tapCleanup?.()
      this.activeStreams = Math.max(0, this.activeStreams - 1)
    }
  }

  async triggerInteractiveAction(
    host: NativeWebHost,
    opts: {
      characterId: string
      sessionUrl?: string | null
      action: ChatInteractiveAction
      signal: AbortSignal
    },
    callbacks: NativeSendCallbacks,
  ): Promise<{ triggered: boolean; result?: NativeSendResult; error?: string }> {
    const viewKey = this.viewKey(opts.characterId)
    const targetUrl = opts.sessionUrl || `${QWEN_ORIGIN}/`
    await host.ensureView(viewKey, 'qwen', targetUrl)
    const beforeSnap = await snapshotNativeViewResponse(host, viewKey, {
      responseSelectors: QWEN_RESPONSE_SELECTORS,
      streamingSelectors: QWEN_STREAMING_SELECTORS,
      stopSelectors: QWEN_STOP_SELECTORS,
    })
    const clicked = await withProviderSend(
      'qwen',
      () =>
        clickInteractiveButtonInNativeView(host, viewKey, opts.action.nativeLabel || opts.action.label, {
          turnSelectors: QWEN_RESPONSE_SELECTORS,
        }),
      opts.signal,
    )
    if (!clicked) {
      return { triggered: false, error: `Button "${opts.action.label}" not found on the Qwen page.` }
    }
    const tracker = createMetricsTracker('qwen-action', '/api/v2/chat')
    let fullText = ''
    let activeUrl = targetUrl
    const deadline = Date.now() + 180_000
    let quietTicks = 0
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300))
      const snap = await snapshotNativeViewResponse(host, viewKey, {
        responseSelectors: QWEN_RESPONSE_SELECTORS,
        streamingSelectors: QWEN_STREAMING_SELECTORS,
        stopSelectors: QWEN_STOP_SELECTORS,
      })
      if (snap.url) activeUrl = snap.url
      const isFresh = snap.count > beforeSnap.count || (snap.text && snap.text !== beforeSnap.text)
      if (isFresh && snap.text && snap.text !== fullText) {
        tracker.markChunk()
        const delta = snap.text.startsWith(fullText) ? snap.text.slice(fullText.length) : snap.text
        fullText = snap.text
        quietTicks = 0
        callbacks.onChunk(delta, fullText)
      } else if (fullText && !snap.streaming) {
        quietTicks += 1
        if (quietTicks >= 4) break
      }
    }
    return {
      triggered: true,
      result: {
        fullText,
        currentUrl: activeUrl,
        ...(extractQwenSessionId(activeUrl) ? { remoteConversationId: extractQwenSessionId(activeUrl) } : {}),
        protocolMetrics: tracker.finish(),
      },
    }
  }

  async stop(host: NativeWebHost, opts: { characterId: string }): Promise<void> {
    await clickStopInNativeView(host, this.viewKey(opts.characterId), QWEN_STOP_SELECTORS)
  }

  getProtocolDiagnostics(host: NativeWebHost | null): NativeProtocolDiagnostics {
    return {
      providerId: 'qwen',
      transport: 'native_webview',
      available: Boolean(host?.isAvailable()),
      lastMetrics: this.lastMetrics,
      lastUpdatedAt: this.lastUpdatedAt,
      activeStreams: this.activeStreams,
    }
  }
}
