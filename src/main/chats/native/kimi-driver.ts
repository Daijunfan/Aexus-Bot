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
  snapshotNativeViewResponse,
  submitPromptInNativeView,
  uploadAttachmentsInNativeView,
  waitForNativeSelector,
} from './webview-helper'
import { acquireVendorSendSlot, beginVendorSendSlot, withProviderSend } from '../provider-send'

const KIMI_ORIGIN = 'https://www.kimi.com'
const KIMI_AUTH_CACHE_TTL_MS = 20_000
const KIMI_AUTH_REQUIRED_MSG = 'Kimi sign-in required. Sign in inside the app first.'

const KIMI_INPUT_SELECTORS = [
  'div.chat-input-editor[role="textbox"][contenteditable="true"]',
  'div.chat-input-editor[contenteditable="true"]',
  'div[role="textbox"][contenteditable="true"]',
  'textarea',
]

const KIMI_SEND_SELECTORS = [
  'div.send-button-container:not(.disabled) .send-button',
  'div.send-button-container:not(.disabled) button:not([disabled])',
  'div.send-button-container:not(.disabled)',
  'button[class*="send"]:not([disabled])',
  'button[aria-label*="发送"]:not([disabled])',
]

const KIMI_STOP_SELECTORS = [
  'div.stop-message-btn',
  'button[aria-label*="停止生成"]',
  'button[aria-label*="停止"]',
  '[class*="stop-btn"]',
  '[class*="stopBtn"]',
]

const KIMI_STREAMING_SELECTORS = [
  '[class*="segment-generating"]',
  '[class*="message-generating"]',
  '[class*="streaming"]',
  '[data-streaming="true"]',
]

const KIMI_RESPONSE_SELECTORS = [
  '.segment-content-box .markdown',
  '[class*="markdown-container"]',
  '.markdown',
]

const KIMI_USER_SELECTORS = ['[class*="segment-user"]', '[class*="user-content"]', '[data-role="user"]']

const KIMI_UPLOAD_TRIGGERS = ['button[aria-label*="上传"]', 'button[class*="attach"]', 'label[class*="upload"]']

const KIMI_DEFAULT_MODELS: ChatProviderModelOption[] = [
  { id: 'k2', name: 'Kimi K2', description: 'Flagship general & coding model', selected: true },
  { id: 'k1.5', name: 'K1.5 Thinking', description: 'Deep step-by-step reasoning', selected: false },
]

const KIMI_TOOLS = [
  { id: 'think', name: 'Deep Think', icon: 'brain' },
  { id: 'web_search', name: 'Web Search', icon: 'globe' },
  { id: 'deep_research', name: 'Deep Research', icon: 'doc.text.magnifyingglass', inMenu: true },
] as const

const KIMI_TOOL_LABELS: Record<string, readonly string[]> = {
  think: ['长思考', '深度思考', 'K1.5', 'Thinking'],
  web_search: ['联网搜索', '搜索', 'Search'],
  deep_research: ['深度研究', '深入研究', '研究', 'Deep Research'],
}

function extractKimiChatId(url?: string | null): string | undefined {
  if (!url) return undefined
  const m = url.match(/\/chat\/([a-zA-Z0-9_-]{8,64})/)
  return m?.[1]
}

function buildKimiUrl(chatId?: string): string {
  return chatId ? `${KIMI_ORIGIN}/chat/${encodeURIComponent(chatId)}` : `${KIMI_ORIGIN}/`
}

/**
 * Parse Kimi SSE (`event: cmpl` / `k1` / `search_plus` / `all_done`) or Connect/gRPC-Web JSON frames
 * (`/apiv2/kimi.gateway.chat.v1.ChatService/Chat` & `/api/chat/{id}/completion/stream`).
 */
export function parseKimiStreamPayload(
  rawData: string,
  state: {
    text: string
    thinking: string
    chatId?: string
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
    // Handle Connect / gRPC-Web 5-byte frame header before JSON object
    const jsonStart = trimmed.indexOf('{')
    if (jsonStart > 0) {
      try {
        payload = JSON.parse(trimmed.slice(jsonStart))
      } catch {
        return { textDelta: '', thinkingDelta: '' }
      }
    } else {
      return { textDelta: '', thinkingDelta: '' }
    }
  }

  const cid = payload.chat?.id || payload.chat_id || payload.chatId
  if (typeof cid === 'string' && cid.length >= 8) state.chatId = cid

  const ev = String(payload.event || '').toLowerCase()
  if (ev === 'all_done' || ev === 'done' || payload.done === true || payload.event === 'error') {
    state.done = true
  }

  let textDelta = ''
  let thinkingDelta = ''

  // Legacy Kimi SSE format
  if (ev === 'cmpl' && typeof payload.text === 'string' && payload.text) {
    state.text += payload.text
    textDelta += payload.text
  } else if ((ev === 'k1' || ev === 'think') && typeof payload.text === 'string' && payload.text) {
    state.thinking += payload.text
    thinkingDelta += payload.text
  } else if (ev === 'search_plus' && payload.msg && typeof payload.msg === 'object') {
    const url = String(payload.msg.url || '').trim()
    if (/^https?:\/\//i.test(url) && !state.citations.has(url)) {
      let domain: string | undefined
      try {
        domain = new URL(url).hostname
      } catch {
        // ignore
      }
      state.citations.set(url, {
        title: String(payload.msg.title || payload.msg.site_name || domain || url).trim(),
        url,
        domain,
      })
    }
  }

  // Kimi v2 Connect ChatService envelope (`block.text.content` / `block.think.content` / `op`)
  const block = payload.block
  if (block && typeof block === 'object') {
    if (typeof block.text?.content === 'string' && block.text.content) {
      const piece = block.text.content
      if (payload.op === 'set' && piece.length >= state.text.length) {
        const d = piece.startsWith(state.text) ? piece.slice(state.text.length) : piece
        state.text = piece
        textDelta += d
      } else {
        state.text += piece
        textDelta += piece
      }
    }
    if (typeof block.think?.content === 'string' && block.think.content) {
      const piece = block.think.content
      state.thinking += piece
      thinkingDelta += piece
    }
    if (Array.isArray(block.webSearch?.items)) {
      for (const item of block.webSearch.items) {
        const url = String(item?.url || '').trim()
        if (!/^https?:\/\//i.test(url) || state.citations.has(url)) continue
        let domain: string | undefined
        try {
          domain = new URL(url).hostname
        } catch {
          // ignore
        }
        state.citations.set(url, {
          title: String(item?.title || domain || url).trim(),
          url,
          snippet: typeof item?.snippet === 'string' ? item.snippet : undefined,
          domain,
        })
      }
    }
  }

  return { textDelta, thinkingDelta }
}

/**
 * Native Electron WebContentsView + wire stream driver for Kimi (`https://www.kimi.com/`).
 */
export class KimiNativeDriver implements NativeProviderDriver {
  readonly providerId = 'kimi' as const
  private lastMetrics: ChatProtocolMetrics | undefined
  private lastUpdatedAt: string | undefined
  private activeStreams = 0
  private cachedAuth: { at: number; status: NativeAuthStatus } | null = null

  clearAuthCache(): void {
    this.cachedAuth = null
  }

  private viewKey(characterId?: string): string {
    return characterId ? `kimi:${characterId}` : 'kimi:default'
  }

  private async getAuthBearer(host: NativeWebHost): Promise<string | null> {
    try {
      const cookies = await host.getCookies('kimi', `${KIMI_ORIGIN}/`)
      const tokenCookie = cookies.find((c) => c.name === 'kimi-auth' || c.name === 'access_token')
      if (tokenCookie?.value) return tokenCookie.value
    } catch {
      // ignore
    }
    return null
  }

  async checkAuth(host: NativeWebHost, opts?: { force?: boolean }): Promise<NativeAuthStatus> {
    if (!opts?.force && this.cachedAuth && Date.now() - this.cachedAuth.at < KIMI_AUTH_CACHE_TTL_MS) {
      return this.cachedAuth.status
    }
    const bearer = await this.getAuthBearer(host)
    if (!bearer) {
      const status: NativeAuthStatus = {
        providerId: 'kimi',
        authenticated: false,
        state: 'login_required',
        url: `${KIMI_ORIGIN}/`,
        checkedAt: new Date().toISOString(),
        detail: KIMI_AUTH_REQUIRED_MSG,
      }
      this.cachedAuth = { at: Date.now(), status }
      return status
    }
    try {
      const res = await host.fetchInSession('kimi', `${KIMI_ORIGIN}/api/user`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${bearer}`,
          Origin: KIMI_ORIGIN,
          Referer: `${KIMI_ORIGIN}/`,
        },
        timeoutMs: 8000,
      })
      if (res.status === 401 || res.status === 403) {
        const status: NativeAuthStatus = {
          providerId: 'kimi',
          authenticated: false,
          state: 'login_required',
          url: `${KIMI_ORIGIN}/`,
          checkedAt: new Date().toISOString(),
          detail: KIMI_AUTH_REQUIRED_MSG,
        }
        this.cachedAuth = { at: Date.now(), status }
        return status
      }
      if (res.ok) {
        const parsed = JSON.parse(res.bodyText || '{}') as Record<string, any>
        const hasIdentity = Boolean(parsed?.id || parsed?.name || parsed?.nickname || parsed?.mobile || parsed?.email)
        if (!hasIdentity) {
          const status: NativeAuthStatus = {
            providerId: 'kimi',
            authenticated: false,
            state: 'login_required',
            url: `${KIMI_ORIGIN}/`,
            checkedAt: new Date().toISOString(),
            detail: KIMI_AUTH_REQUIRED_MSG,
          }
          this.cachedAuth = { at: Date.now(), status }
          return status
        }
        const label = parsed?.name || parsed?.nickname || parsed?.mobile || undefined
        const status: NativeAuthStatus = {
          providerId: 'kimi',
          authenticated: true,
          state: 'ready',
          ...(label ? { accountLabel: String(label) } : {}),
          url: `${KIMI_ORIGIN}/`,
          checkedAt: new Date().toISOString(),
          detail: label ? `${label} signed in` : 'Kimi native session signed in',
        }
        this.cachedAuth = { at: Date.now(), status }
        return status
      }
    } catch {
      // Network error: fall back to cookie check below
    }
    const base = await host.getAuthStatus('kimi')
    const status = base.authenticated ? { ...base, detail: 'Kimi native session signed in' } : base
    this.cachedAuth = { at: Date.now(), status }
    return status
  }

  async getMetaAndModels(
    _host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; fresh?: boolean },
  ): Promise<NativeMetaAndModels> {
    return {
      providerId: 'kimi',
      currentModel: KIMI_DEFAULT_MODELS[0].name,
      models: KIMI_DEFAULT_MODELS.map((m) => ({ ...m })),
      tools: buildStaticToolList(KIMI_TOOLS),
      toolsVerified: true,
      connectors: [],
      supportsUpload: true,
      supportsTempChat: false,
      currentUrl: opts?.sessionUrl || `${KIMI_ORIGIN}/`,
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
    const items: ChatComposerChoice[] = KIMI_TOOLS.map((t) => ({
      trigger: '/',
      query: opts.query,
      label: t.name,
      description: `Kimi · ${t.name}`,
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
    const bearer = await this.getAuthBearer(host)

    if (bearer) {
      try {
        const res = await host.fetchInSession('kimi', `${KIMI_ORIGIN}/api/chat/list`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bearer}`,
            Origin: KIMI_ORIGIN,
            Referer: `${KIMI_ORIGIN}/`,
          },
          body: JSON.stringify({ offset, size: limit, q: opts?.query || '' }),
          timeoutMs: 8000,
        })
        if (res.ok) {
          const parsed = JSON.parse(res.bodyText || '{}') as { items?: Array<Record<string, any>> }
          if (Array.isArray(parsed?.items)) {
            return parsed.items
              .map((item) => {
                const id = String(item.id || '').trim()
                const title = String(item.name || item.title || 'Kimi Chat').trim()
                if (!id) return null
                return {
                  id,
                  title,
                  url: buildKimiUrl(id),
                  active: false,
                  updatedAt: typeof item.updated_at === 'string' ? item.updated_at : undefined,
                }
              })
              .filter((x): x is NonNullable<typeof x> => Boolean(x))
          }
        }
      } catch {
        // Fall back to warm WebView sidebar
      }
    }

    const key = this.viewKey('history')
    await host.ensureView(key, 'kimi', `${KIMI_ORIGIN}/`)
    await waitForNativeSelector(host, key, ['a[href*="/chat/"]', ...KIMI_INPUT_SELECTORS], 10_000)
    const items = await listConversationsFromNativeView(host, key, {
      selectors: ['a[href*="/chat/"]', 'nav [class*="chat-item"]'],
      limit,
      offset,
      query: q,
    })
    return items
  }

  async readConversation(
    host: NativeWebHost,
    opts: { url?: string; remoteConversationId?: string; title?: string },
  ): Promise<NativeConversationHistory> {
    const cid = opts.remoteConversationId || extractKimiChatId(opts.url)
    const targetUrl = opts.url || buildKimiUrl(cid)
    const key = this.viewKey('history')
    await host.ensureView(key, 'kimi', targetUrl)
    await host.navigateView(key, targetUrl).catch(() => undefined)
    await waitForNativeSelector(host, key, [...KIMI_RESPONSE_SELECTORS, ...KIMI_INPUT_SELECTORS], 12_000)
    await new Promise((r) => setTimeout(r, 800))
    const dom = await readConversationFromNativeView(host, key, {
      userSelectors: KIMI_USER_SELECTORS,
      assistantSelectors: KIMI_RESPONSE_SELECTORS,
    })
    return {
      providerId: 'kimi',
      title: dom.title || opts.title || 'Kimi Chat',
      url: dom.url || targetUrl,
      remoteConversationId: extractKimiChatId(dom.url) || cid,
      messages: dom.messages,
    }
  }

  async sendPrompt(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
  ): Promise<NativeSendResult> {
    const tracker = createMetricsTracker('kimi-gateway-stream', '/completion/stream')
    const key = this.viewKey(req.characterId)
    this.activeStreams += 1

    let tapCleanup: (() => void) | undefined
    try {
      const requestedTools = applySlashSelectionsToTools(req.tools, req.composerSelections)
      if ((req.model && /k1\.5|长思考|think/i.test(req.model)) || req.effort === 'high' || req.effort === 'Deep Think') {
        if (!requestedTools.includes('think')) requestedTools.push('think')
      }

      const streamState = {
        text: '',
        thinking: '',
        chatId: req.newChat ? undefined : req.remoteConversationId || extractKimiChatId(req.sessionUrl),
        citations: new Map<string, ChatCitation>(),
        imageUrls: new Set<string>(),
        done: false,
      }

      const emitParsed = (data: string) => {
        const { textDelta, thinkingDelta } = parseKimiStreamPayload(data, streamState)
        if (thinkingDelta && !textDelta) {
          callbacks.onStatus('thinking', { thinkingText: streamState.thinking })
        }
        if (textDelta) {
          tracker.markChunk()
          const cits = streamState.citations.size > 0 ? [...streamState.citations.values()] : undefined
          callbacks.onChunk(textDelta, streamState.text, {
            ...(streamState.thinking ? { thinkingText: streamState.thinking } : {}),
            ...(cits ? { citations: cits } : {}),
          })
          if (cits) callbacks.onCitations?.(cits)
        }
        if (streamState.chatId) {
          callbacks.onConversationUrl?.(buildKimiUrl(streamState.chatId), streamState.chatId)
        }
      }

      // Fast direct Chromium-TLS HTTP streaming path when authenticated with Bearer JWT and no browser-only uploads or Deep Research.
      const bearer = await this.getAuthBearer(host)
      if (bearer && req.attachments.length === 0 && !requestedTools.includes('deep_research')) {
        try {
          const headers = {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${bearer}`,
            Origin: KIMI_ORIGIN,
            Referer: `${KIMI_ORIGIN}/`,
          }
          let directChatId = streamState.chatId
          if (!directChatId) {
            callbacks.onStatus('Preparing…')
            const createRes = await host.fetchInSession('kimi', `${KIMI_ORIGIN}/api/chat`, {
              method: 'POST',
              headers,
              body: JSON.stringify({ name: 'New Chat', is_example: false, kimiplus_id: 'kimi' }),
              timeoutMs: 8000,
            })
            if (createRes.status === 401 || createRes.status === 403) {
              this.cachedAuth = null
              throw Object.assign(new Error(KIMI_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
            }
            if (createRes.ok) {
              const parsed = JSON.parse(createRes.bodyText || '{}') as { id?: string }
              if (parsed?.id) {
                directChatId = parsed.id
                streamState.chatId = parsed.id
                callbacks.onConversationUrl?.(buildKimiUrl(parsed.id), parsed.id)
              }
            }
          }

          if (directChatId) {
            callbacks.onStatus('Sending message…')
            const directParser = createSseParser((data) => emitParsed(data))
            const slot = await beginVendorSendSlot('kimi', req.signal)
            let meta: Awaited<ReturnType<NativeWebHost['streamFetchInSession']>>
            try {
              meta = await host.streamFetchInSession(
                'kimi',
                `${KIMI_ORIGIN}/api/chat/${encodeURIComponent(directChatId)}/completion/stream`,
                {
                  method: 'POST',
                  headers: { ...headers, Accept: 'text/event-stream' },
                  body: JSON.stringify({
                    messages: [{ role: 'user', content: req.prompt }],
                    refs: [],
                    use_search: requestedTools.includes('web_search'),
                    model: requestedTools.includes('think') ? 'k1.5' : 'kimi',
                    kimiplus_id: 'kimi',
                  }),
                  timeoutMs: 180_000,
                  onResponseHeaders: () => slot.release(),
                },
                (chunk) => {
                  slot.release()
                  directParser.push(chunk)
                },
                req.signal,
              )
            } finally {
              slot.release()
            }
            directParser.end()
            tracker.setStatus(meta.status)
            if (meta.status === 401 || meta.status === 403) {
              this.cachedAuth = null
              throw Object.assign(new Error(KIMI_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
            }
            if (meta.ok && streamState.text.trim()) {
              const citations = streamState.citations.size > 0 ? [...streamState.citations.values()] : undefined
              const metrics = tracker.finish()
              this.lastMetrics = metrics
              this.lastUpdatedAt = new Date().toISOString()
              return {
                fullText: streamState.text.trim(),
                currentUrl: buildKimiUrl(directChatId),
                remoteConversationId: directChatId,
                ...(streamState.thinking ? { thinkingText: streamState.thinking } : {}),
                ...(citations ? { citations } : {}),
                protocolMetrics: metrics,
              }
            }
          }
        } catch (err) {
          if (
            err instanceof Error &&
            ((err as any).code === 'NATIVE_AUTH_REQUIRED' || /未登录|登录已过期|sign-in required|sign in|aborted/i.test(err.message))
          ) {
            throw err
          }
          // Fall back cleanly to genuine official WebView runtime below.
          tracker.markFallback()
        }
      }

      // Seamless official WebView runtime fallback (handles attachments, Deep Research, or future Connect/WAF changes)
      const targetUrl = req.newChat ? `${KIMI_ORIGIN}/` : req.sessionUrl || buildKimiUrl(req.remoteConversationId)
      callbacks.onStatus('Preparing…')
      await host.ensureView(key, 'kimi', targetUrl)
      const currentPageUrl = await host.executeInView<string>(key, 'location.href').catch(() => '')
      const onFreshHome = /^https:\/\/www\.kimi\.com\/?(?:\?.*)?$/i.test(currentPageUrl)
      if ((req.newChat && !onFreshHome) || (targetUrl !== `${KIMI_ORIGIN}/` && currentPageUrl !== targetUrl)) {
        await host.navigateView(key, targetUrl).catch(() => undefined)
      }

      const ready = await waitForNativeSelector(host, key, KIMI_INPUT_SELECTORS, 15_000)
      if (!ready) {
        throw Object.assign(new Error(KIMI_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
      }

      const beforeSnap = await snapshotNativeViewResponse(host, key, {
        responseSelectors: KIMI_RESPONSE_SELECTORS,
        streamingSelectors: KIMI_STREAMING_SELECTORS,
        stopSelectors: KIMI_STOP_SELECTORS,
      })

      await applyToolsInNativeView(host, key, requestedTools, KIMI_TOOL_LABELS, {
        inputSelectors: KIMI_INPUT_SELECTORS,
      })

      if (req.attachments.length > 0) {
        callbacks.onStatus('Uploading attachments…')
        await uploadAttachmentsInNativeView(host, key, req.attachments, KIMI_UPLOAD_TRIGGERS)
      }

      let wireMatched = false
      let wireFinished = false
      let wireRequestId: string | undefined
      let authErrorStatus: number | undefined
      let lastWireChunkAt = 0
      const wake = createWakeSignal()

      const sseParser = createSseParser((data) => {
        emitParsed(data)
        if (streamState.text || streamState.thinking) lastWireChunkAt = Date.now()
        if (streamState.done) wake.wake()
      })

      tapCleanup = await host.installNetworkTap(
        key,
        { urlPatterns: ['/completion/stream', 'kimi.gateway.chat.v1.ChatService/Chat', '/api/chat/'] },
        (ev) => {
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
            wireMatched = true
            lastWireChunkAt = Date.now()
            if (ev.chunk.includes('data:')) {
              sseParser.push(ev.chunk)
            } else {
              for (const line of ev.chunk.split('\n')) {
                if (line.trim()) emitParsed(line)
              }
              if (streamState.done) wake.wake()
            }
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
        'kimi',
        () =>
          submitPromptInNativeView(host, key, req.prompt, {
            inputSelectors: KIMI_INPUT_SELECTORS,
            sendSelectors: KIMI_SEND_SELECTORS,
            submitMode: 'enter_or_button',
          }),
        req.signal,
      )
      if (!submit.ok) {
        throw new Error(`Kimi message submission failed: ${submit.reason || 'unknown'}`)
      }

      const submitDoneAt = Date.now()
      const deadline = submitDoneAt + 180_000
      let lastDomText = ''
      let stableTicks = 0
      let sawActivity = false
      let pollCount = 0

      while (Date.now() < deadline) {
        if (req.signal.aborted) {
          await clickStopInNativeView(host, key, KIMI_STOP_SELECTORS)
          throw new Error('Stopped by user')
        }

        if (authErrorStatus === 401 || authErrorStatus === 403) {
          this.cachedAuth = null
          throw Object.assign(new Error(KIMI_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
        }

        if (wireFinished && streamState.done) {
          break
        }

        if (streamState.text.length > 0 && Date.now() - lastWireChunkAt < 2_500) {
          sawActivity = true
          await wake.wait(350, req.signal)
          continue
        }

        const snap = await snapshotNativeViewResponse(host, key, {
          responseSelectors: KIMI_RESPONSE_SELECTORS,
          streamingSelectors: KIMI_STREAMING_SELECTORS,
          stopSelectors: KIMI_STOP_SELECTORS,
        })

        const urlCid = extractKimiChatId(snap.url)
        if (urlCid && urlCid !== streamState.chatId) {
          streamState.chatId = urlCid
          callbacks.onConversationUrl?.(buildKimiUrl(urlCid), urlCid)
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
          if (blocker.kind === 'login') {
            this.cachedAuth = null
            throw Object.assign(new Error(KIMI_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
          }
          if (blocker.kind === 'challenge') {
            throw Object.assign(
              new Error('NATIVE_CHALLENGE_REQUIRED: Kimi security verification required. Click "Verify in App" to complete it and retry.'),
              { code: 'NATIVE_CHALLENGE_REQUIRED', status: 403 },
            )
          }
          if (Date.now() - submitDoneAt > 25_000 && !snap.streaming) {
            throw new Error('Kimi did not respond. Check sign-in status and try again.')
          }
        }

        await wake.wait(280, req.signal)
      }

      const finalSnap = await snapshotNativeViewResponse(host, key, {
        responseSelectors: KIMI_RESPONSE_SELECTORS,
        streamingSelectors: KIMI_STREAMING_SELECTORS,
        stopSelectors: KIMI_STOP_SELECTORS,
      })
      for (const imgUrl of finalSnap.imageUrls) streamState.imageUrls.add(imgUrl)

      const isFinalDomFresh = finalSnap.count > beforeSnap.count || finalSnap.text !== beforeSnap.text
      const domBest = (isFinalDomFresh ? finalSnap.text.trim() : '') || lastDomText.trim()
      let finalText = domBest.length >= streamState.text.trim().length && domBest ? domBest : streamState.text.trim()
      finalText = await appendStagedNativeImages(host, 'kimi', finalText, [...streamState.imageUrls])

      if (!finalText) {
        throw new Error('Kimi returned an empty reply. Check sign-in status and try again.')
      }

      const remoteConversationId =
        streamState.chatId || extractKimiChatId(finalSnap.url) || req.remoteConversationId
      const currentUrl = remoteConversationId ? buildKimiUrl(remoteConversationId) : finalSnap.url || `${KIMI_ORIGIN}/`
      const citations = streamState.citations.size > 0 ? [...streamState.citations.values()] : undefined
      const interactiveActions = await detectInteractiveButtonsInNativeView(host, key, {
        turnSelectors: KIMI_RESPONSE_SELECTORS,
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
    const targetUrl = opts.sessionUrl || `${KIMI_ORIGIN}/`
    await host.ensureView(viewKey, 'kimi', targetUrl)
    const beforeSnap = await snapshotNativeViewResponse(host, viewKey, {
      responseSelectors: KIMI_RESPONSE_SELECTORS,
      streamingSelectors: KIMI_STREAMING_SELECTORS,
      stopSelectors: KIMI_STOP_SELECTORS,
    })
    const clicked = await withProviderSend(
      'kimi',
      () =>
        clickInteractiveButtonInNativeView(host, viewKey, opts.action.nativeLabel || opts.action.label, {
          turnSelectors: KIMI_RESPONSE_SELECTORS,
        }),
      opts.signal,
    )
    if (!clicked) {
      return { triggered: false, error: `Button "${opts.action.label}" not found on the Kimi page.` }
    }
    const tracker = createMetricsTracker('kimi-action', '/completion/stream')
    let fullText = ''
    let activeUrl = targetUrl
    const deadline = Date.now() + 180_000
    let quietTicks = 0
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300))
      const snap = await snapshotNativeViewResponse(host, viewKey, {
        responseSelectors: KIMI_RESPONSE_SELECTORS,
        streamingSelectors: KIMI_STREAMING_SELECTORS,
        stopSelectors: KIMI_STOP_SELECTORS,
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
        ...(extractKimiChatId(activeUrl) ? { remoteConversationId: extractKimiChatId(activeUrl) } : {}),
        protocolMetrics: tracker.finish(),
      },
    }
  }

  async stop(host: NativeWebHost, opts: { characterId: string }): Promise<void> {
    await clickStopInNativeView(host, this.viewKey(opts.characterId), KIMI_STOP_SELECTORS)
  }

  getProtocolDiagnostics(host: NativeWebHost | null): NativeProtocolDiagnostics {
    return {
      providerId: 'kimi',
      transport: 'native_webview',
      available: Boolean(host?.isAvailable()),
      lastMetrics: this.lastMetrics,
      lastUpdatedAt: this.lastUpdatedAt,
      activeStreams: this.activeStreams,
    }
  }
}
