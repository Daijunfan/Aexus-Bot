import type {
  ChatChromeConversation,
  ChatCitation,
  ChatComposerChoice,
  ChatComposerTrigger,
  ChatConnectorItem,
  ChatInteractiveAction,
  ChatProtocolMetrics,
  ChatProviderModelOption,
  ChatToolState,
} from '../../../shared/chats'
import { computeDelta } from '../adapters/base'
import type { NativeAuthStatus, NativeWebHost } from '../native-host'
import {
  createMetricsTracker,
  createSseParser,
  extractDomain,
  type NativeConversationHistory,
  type NativeConversationMessage,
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
import { acquireVendorSendSlot, withProviderSend } from '../provider-send'

const DEEPSEEK_ORIGIN = 'https://chat.deepseek.com'
const DEEPSEEK_API = `${DEEPSEEK_ORIGIN}/api/v0`
const DEEPSEEK_AUTH_REQUIRED_MSG = 'DeepSeek sign-in required. Sign in inside the app first.'

const DEEPSEEK_INPUT_SELECTORS = [
  'textarea[placeholder*="DeepSeek"]',
  'textarea[placeholder*="Message"]',
  'textarea#chat-input',
  'textarea',
] as const

const DEEPSEEK_SEND_SELECTORS = [
  'div[role="button"].ds-button--primary.ds-button--circle:not(.ds-button--disabled)',
  'div[role="button"][aria-disabled="false"].ds-button--primary',
  'div[role="button"][class*="send"]:not([aria-disabled="true"])',
  'button[type="submit"]:not([disabled])',
] as const

const DEEPSEEK_STOP_SELECTORS = [
  'div[role="button"][aria-label*="Stop" i]',
  'div[role="button"][aria-label*="Cancel" i]',
  'div[role="button"][aria-label*="停止生成"]',
  'div[role="button"][aria-label*="停止"]',
  'button[aria-label*="Stop" i]',
  'button[aria-label*="停止"]',
  'div[role="button"].ds-button--stop',
] as const

const DEEPSEEK_STREAMING_SELECTORS = [
  '.ds-markdown--generating',
  '.ds-message--generating',
  '[data-streaming="true"]',
  '[data-is-streaming="true"]',
  '.ds-thinking-content[data-streaming="true"]',
  '.ds-loading',
] as const

const DEEPSEEK_RESPONSE_SELECTORS = [
  '.ds-markdown.ds-assistant-message-main-content',
  '.ds-markdown',
  '[data-role="assistant"] .ds-markdown',
] as const

const DEEPSEEK_USER_SELECTORS = [
  '[class*="user-message"]',
  '[data-role="user"]',
  '.fbb737a4',
] as const

const DEEPSEEK_UPLOAD_TRIGGERS = [
  'div[role="button"][aria-label*="上传"]',
  'div[role="button"][aria-label*="Attach" i]',
  'button[aria-label*="上传"]',
] as const

const DEFAULT_DEEPSEEK_MODELS: ChatProviderModelOption[] = [
  { id: 'deepseek-chat', name: 'DeepSeek V3', description: 'Default chat model', selected: true },
  { id: 'deepseek-reasoner', name: 'DeepSeek R1', description: 'Step-by-step deep reasoning', selected: false },
]

const DEFAULT_DEEPSEEK_TOOLS: ChatToolState[] = buildStaticToolList([
  { id: 'think', name: 'DeepThink (R1)', icon: 'brain', inMenu: true },
  { id: 'web_search', name: 'Web Search', icon: 'globe', inMenu: true },
])

export function extractDeepSeekSessionId(url?: string | null): string | undefined {
  if (!url) return undefined
  const match = /\/a\/chat\/s\/([a-zA-Z0-9_-]{8,})/.exec(url) || /\/chat\/([a-zA-Z0-9_-]{8,})/.exec(url)
  return match?.[1]
}

export function buildDeepSeekUrl(sessionId?: string): string {
  return sessionId ? `${DEEPSEEK_ORIGIN}/a/chat/s/${sessionId}` : `${DEEPSEEK_ORIGIN}/`
}

export function parseDeepSeekUserToken(raw: string | null | undefined): string | null {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return null
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { value?: unknown; token?: unknown }
      const val = typeof parsed?.value === 'string' ? parsed.value.trim() : typeof parsed?.token === 'string' ? parsed.token.trim() : ''
      return val || null
    } catch {
      return null
    }
  }
  return trimmed.replace(/^"+|"+$/g, '') || null
}

/**
 * Stateful parser for DeepSeek `/api/v0/chat/completion` SSE frames.
 * Supports both DeepSeek's JSON-patch v2 format (`{ p, o, v }` + `fragments`)
 * and classic OpenAI-compatible `choices[0].delta.{content, reasoning_content}` format.
 */
export function createDeepSeekSseStateParser(handlers: {
  onAnswerDelta: (delta: string) => void
  onThinkingDelta: (delta: string) => void
  onCitations: (citations: ChatCitation[]) => void
  onSessionId?: (sessionId: string) => void
  onMessageId?: (messageId: string) => void
}) {
  let activePath = ''
  let activeFragmentType: 'RESPONSE' | 'THINK' | 'SEARCH' | '' = ''
  const fragmentTypes = new Map<number, string>()

  const absorbSearchResults = (list: unknown) => {
    if (!Array.isArray(list)) return
    const cites: ChatCitation[] = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const url = String((item as any).url || (item as any).link || '').trim()
      if (!url || !/^https?:\/\//i.test(url)) continue
      cites.push({
        title: String((item as any).title || extractDomain(url) || url).slice(0, 160),
        url,
        domain: extractDomain(url),
        ...((item as any).snippet ? { snippet: String((item as any).snippet).slice(0, 220) } : {}),
      })
    }
    if (cites.length) handlers.onCitations(cites)
  }

  const applyPatch = (p: string | undefined, _o: string | undefined, v: unknown) => {
    const path = p !== undefined ? p : activePath
    if (p !== undefined) activePath = p

    // Fragment list append/init: p === 'response/fragments'
    if (path === 'response/fragments' && Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const frag = v[i]
        if (!frag || typeof frag !== 'object') continue
        const fType = String((frag as any).type || '').toUpperCase()
        const idx = typeof (frag as any).id === 'number' ? (frag as any).id : fragmentTypes.size
        if (fType) {
          fragmentTypes.set(idx, fType)
          if (fType === 'THINK' || fType === 'RESPONSE' || fType === 'SEARCH') {
            activeFragmentType = fType
          }
        }
        if (typeof (frag as any).content === 'string' && (frag as any).content) {
          if (fType === 'THINK') handlers.onThinkingDelta((frag as any).content)
          else if (fType === 'RESPONSE' || !fType) handlers.onAnswerDelta((frag as any).content)
        }
        if (Array.isArray((frag as any).results)) absorbSearchResults((frag as any).results)
      }
      return
    }

    // Fragment content delta: p === 'response/fragments/0/content'
    const fragMatch = /^response\/fragments\/(\d+)\/(content|results|type)$/.exec(path)
    if (fragMatch) {
      const idx = Number(fragMatch[1])
      const field = fragMatch[2]
      if (field === 'type' && typeof v === 'string') {
        const upper = v.toUpperCase()
        fragmentTypes.set(idx, upper)
        if (upper === 'THINK' || upper === 'RESPONSE' || upper === 'SEARCH') activeFragmentType = upper
        return
      }
      if (field === 'results') {
        absorbSearchResults(v)
        return
      }
      if (field === 'content' && typeof v === 'string' && v) {
        const fType = fragmentTypes.get(idx) || activeFragmentType || 'RESPONSE'
        if (fType === 'THINK') handlers.onThinkingDelta(v)
        else handlers.onAnswerDelta(v)
        return
      }
    }

    if (path.includes('thinking_content') || path.includes('reasoning_content')) {
      if (typeof v === 'string' && v) handlers.onThinkingDelta(v)
      return
    }
    if (path === 'response/content' || path === 'content') {
      if (typeof v === 'string' && v) handlers.onAnswerDelta(v)
      return
    }
    if (path.includes('search_results') || path.includes('results')) {
      absorbSearchResults(v)
      return
    }
    // Continuation shorthand `{ v: "token" }` inheriting activePath / activeFragmentType
    if (typeof v === 'string' && v) {
      if (path.includes('think') || (!path && activeFragmentType === 'THINK')) {
        handlers.onThinkingDelta(v)
      } else if (path.includes('content') || path.includes('fragments') || activeFragmentType === 'RESPONSE') {
        handlers.onAnswerDelta(v)
      }
    }
  }

  return {
    pushPayload(raw: string): void {
      if (!raw || raw === '[DONE]') return
      let obj: Record<string, any>
      try {
        obj = JSON.parse(raw)
      } catch {
        return
      }
      if (!obj || typeof obj !== 'object') return

      if (typeof obj.chat_session_id === 'string' && obj.chat_session_id) {
        handlers.onSessionId?.(obj.chat_session_id)
      }
      if (typeof obj.response_message_id === 'number' || typeof obj.response_message_id === 'string') {
        handlers.onMessageId?.(String(obj.response_message_id))
      }

      // Root response object init: `{ v: { response: { message_id, fragments: [...] } } }`
      if (obj.v && typeof obj.v === 'object' && !Array.isArray(obj.v) && (obj.v as any).response) {
        const resp = (obj.v as any).response
        if (resp.message_id !== undefined) handlers.onMessageId?.(String(resp.message_id))
        if (Array.isArray(resp.fragments)) applyPatch('response/fragments', 'SET', resp.fragments)
        if (typeof resp.thinking_content === 'string' && resp.thinking_content) {
          handlers.onThinkingDelta(resp.thinking_content)
        }
        if (typeof resp.content === 'string' && resp.content) {
          handlers.onAnswerDelta(resp.content)
        }
        return
      }

      // Batch JSON patch `{ o: 'BATCH', v: [...] }` or `{ p, o, v }`
      if (obj.o === 'BATCH' && Array.isArray(obj.v)) {
        for (const item of obj.v) {
          if (item && typeof item === 'object') {
            applyPatch(typeof item.p === 'string' ? item.p : undefined, typeof item.o === 'string' ? item.o : undefined, item.v)
          }
        }
        return
      }
      if ('v' in obj && !('choices' in obj)) {
        if (Array.isArray(obj.v) && obj.p === undefined) {
          for (const item of obj.v) {
            if (item && typeof item === 'object') {
              applyPatch(typeof item.p === 'string' ? item.p : undefined, typeof item.o === 'string' ? item.o : undefined, item.v)
            }
          }
          return
        }
        applyPatch(typeof obj.p === 'string' ? obj.p : undefined, typeof obj.o === 'string' ? obj.o : undefined, obj.v)
        return
      }

      // OpenAI-compatible SSE shape `{ choices: [{ delta: { content, reasoning_content } }] }`
      const delta = obj?.choices?.[0]?.delta
      if (delta && typeof delta === 'object') {
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
          handlers.onThinkingDelta(delta.reasoning_content)
        }
        if (typeof delta.content === 'string' && delta.content) {
          handlers.onAnswerDelta(delta.content)
        }
      }
      if (Array.isArray(obj.search_results)) absorbSearchResults(obj.search_results)
    },
  }
}

/**
 * DeepSeek Native Driver (`chat.deepseek.com`, `persist:chats-deepseek`).
 * - Direct Chromium-TLS API for auth check (`/api/v0/users/current`), remote session list (`/api/v0/chat_session/fetch_page`),
 *   full history import (`/api/v0/chat/history_messages`), and stop (`/api/v0/chat/stop_generation`).
 * - Official warm WebContentsView + live SSE network tap on `/api/v0/chat/completion` so DeepSeek's genuine
 *   frontend WASM computes authentic Proof-of-Work without ever spoofing anti-bot checks.
 */
export class DeepSeekNativeDriver implements NativeProviderDriver {
  readonly providerId = 'deepseek' as const
  private cachedToken: { token: string; at: number } | null = null
  private cachedAuth: { at: number; status: NativeAuthStatus } | null = null
  private lastMetrics: ChatProtocolMetrics | undefined
  private lastUpdatedAt: string | undefined
  private activeStreams = 0
  private readonly activeStops = new Map<string, () => Promise<void>>()

  private viewKey(characterId?: string): string {
    return characterId ? `deepseek:${characterId}` : 'deepseek:pool'
  }

  clearAuthCache(): void {
    this.cachedToken = null
    this.cachedAuth = null
  }

  setSyncedToken(rawToken: string | null | undefined): void {
    const parsed = parseDeepSeekUserToken(rawToken)
    if (parsed) {
      this.cachedToken = { token: parsed, at: Date.now() }
      this.cachedAuth = null
    }
  }

  private async resolveBearerToken(host: NativeWebHost, opts?: { ensureView?: boolean }): Promise<string | null> {
    if (this.cachedToken && Date.now() - this.cachedToken.at < 3 * 60_000) {
      return this.cachedToken.token
    }
    const readFromView = async (): Promise<string | null> => {
      try {
        const raw = await host.executeInView<string | null>(
          this.viewKey(),
          `(() => {
            try {
              const direct = localStorage.getItem('userToken') || localStorage.getItem('ds_token') || localStorage.getItem('token');
              if (direct) return direct;
              for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && /token|auth/i.test(k)) {
                  const v = localStorage.getItem(k);
                  if (v && v.length > 20) return v;
                }
              }
            } catch {}
            return null;
          })()`,
        )
        const parsed = parseDeepSeekUserToken(raw)
        if (parsed) {
          this.cachedToken = { token: parsed, at: Date.now() }
          return parsed
        }
      } catch {
        // View may not be created yet.
      }
      return null
    }

    const fromExisting = await readFromView()
    if (fromExisting) return fromExisting

    if (opts?.ensureView && host.isAvailable()) {
      try {
        await host.ensureView(this.viewKey(), 'deepseek', `${DEEPSEEK_ORIGIN}/`)
        return await readFromView()
      } catch {
        return null
      }
    }
    return null
  }

  private apiHeaders(token: string | null, extra: Record<string, string> = {}): Record<string, string> {
    return {
      accept: 'application/json',
      origin: DEEPSEEK_ORIGIN,
      referer: `${DEEPSEEK_ORIGIN}/`,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extra,
    }
  }

  async checkAuth(host: NativeWebHost, opts?: { force?: boolean }): Promise<NativeAuthStatus> {
    if (!opts?.force && this.cachedAuth && Date.now() - this.cachedAuth.at < 20_000) {
      return this.cachedAuth.status
    }
    const now = new Date().toISOString()
    if (opts?.force) {
      this.cachedToken = null
      this.cachedAuth = null
    }
    const cacheAndReturn = (status: NativeAuthStatus): NativeAuthStatus => {
      this.cachedAuth = { at: Date.now(), status }
      return status
    }
    const token = await this.resolveBearerToken(host, { ensureView: Boolean(opts?.force) })
    if (token) {
      try {
        const res = await host.fetchInSession('deepseek', `${DEEPSEEK_API}/users/current`, {
          method: 'GET',
          headers: this.apiHeaders(token),
          timeoutMs: 8000,
        })
        if (res.ok) {
          const parsed = JSON.parse(res.bodyText || '{}') as Record<string, any>
          const user = parsed?.data?.biz_data || parsed?.data || parsed
          const label = user?.email || user?.mobile_number || user?.id_profile?.name || user?.id
          if (parsed?.code === 0 || label) {
            return cacheAndReturn({
              providerId: 'deepseek',
              authenticated: true,
              state: 'ready',
              ...(label ? { accountLabel: String(label) } : {}),
              url: `${DEEPSEEK_ORIGIN}/`,
              checkedAt: now,
              detail: label ? `${String(label)} signed in` : 'DeepSeek native session signed in',
            })
          }
        }
        if (res.status === 401 || res.status === 403) {
          this.cachedToken = null
          return cacheAndReturn({
            providerId: 'deepseek',
            authenticated: false,
            state: 'login_required',
            url: `${DEEPSEEK_ORIGIN}/`,
            checkedAt: now,
            detail: DEEPSEEK_AUTH_REQUIRED_MSG,
          })
        }
      } catch {
        // Fall through to host cookie / WebView status.
      }
    }

    const base = await host.getAuthStatus('deepseek')
    if (base.authenticated || host.isAvailable()) {
      // Cookies exist or warm view may hold an active DeepSeek session; validate via token or live WebView DOM.
      const probedToken = await this.resolveBearerToken(host, { ensureView: Boolean(base.authenticated || opts?.force) })
      if (probedToken) {
        try {
          const res = await host.fetchInSession('deepseek', `${DEEPSEEK_API}/users/current`, {
            method: 'GET',
            headers: this.apiHeaders(probedToken),
            timeoutMs: 8000,
          })
          if (res.ok) {
            const parsed = JSON.parse(res.bodyText || '{}') as Record<string, any>
            const user = parsed?.data?.biz_data || parsed?.data || parsed
            const label = user?.email || user?.mobile_number || user?.id
            if (parsed?.code === 0 || label) {
              return cacheAndReturn({
                providerId: 'deepseek',
                authenticated: true,
                state: 'ready',
                ...(label ? { accountLabel: String(label) } : {}),
                url: `${DEEPSEEK_ORIGIN}/`,
                checkedAt: now,
                detail: label ? `${String(label)} signed in` : 'DeepSeek native session signed in',
              })
            }
          }
        } catch {
          // Ignore network flake; check WebView DOM below.
        }
      }
      if (host.isAvailable()) {
        try {
          const viewKey = this.viewKey()
          if (base.authenticated) {
            await host.ensureView(viewKey, 'deepseek', `${DEEPSEEK_ORIGIN}/`)
          }
          const domAuth = await host.executeInView<{ signedIn: boolean; chatCount: number }>(
            viewKey,
            `(() => {
              const href = location.href || '';
              if (/\\/sign_in|\\/login/i.test(href)) return { signedIn: false, chatCount: 0 };
              const chats = document.querySelectorAll('a[href*="/a/chat/s/"]').length;
              const hasComposer = Boolean(document.querySelector('textarea#chat-input, textarea[placeholder*="DeepSeek"], textarea[placeholder*="Message"], textarea'));
              const loginBtn = [...document.querySelectorAll('button, a')].some(el => /^(?:log\\s*in|sign\\s*in|登录|注册)$/i.test((el.innerText || '').trim()));
              return { signedIn: chats > 0 || (hasComposer && !loginBtn), chatCount: chats };
            })()`,
          )
          if (domAuth?.signedIn) {
            return cacheAndReturn({
              providerId: 'deepseek',
              authenticated: true,
              state: 'ready',
              url: `${DEEPSEEK_ORIGIN}/`,
              checkedAt: now,
              detail: domAuth.chatCount > 0 ? `DeepSeek native session signed in (${domAuth.chatCount} chats)` : 'DeepSeek native session signed in',
            })
          }
        } catch {
          // Ignore unmounted view probe.
        }
      }
      return cacheAndReturn({
        providerId: 'deepseek',
        authenticated: false,
        state: 'login_required',
        url: `${DEEPSEEK_ORIGIN}/`,
        checkedAt: now,
        detail: DEEPSEEK_AUTH_REQUIRED_MSG,
      })
    }
    return cacheAndReturn(base)
  }

  async getMetaAndModels(
    _host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; fresh?: boolean },
  ): Promise<NativeMetaAndModels> {
    return {
      providerId: 'deepseek',
      currentModel: 'DeepSeek V3',
      models: DEFAULT_DEEPSEEK_MODELS.map((m) => ({ ...m })),
      tools: DEFAULT_DEEPSEEK_TOOLS.map((t) => ({ ...t })),
      toolsVerified: true,
      supportsUpload: true,
      supportsTempChat: false,
      currentUrl: opts?.sessionUrl || `${DEEPSEEK_ORIGIN}/`,
    }
  }

  async getConnectors(): Promise<ChatConnectorItem[]> {
    return []
  }

  async getComposerOptions(
    _host: NativeWebHost,
    opts: {
      characterId: string
      sessionUrl?: string | null
      trigger: ChatComposerTrigger
      query: string
      refresh?: boolean
    },
  ): Promise<ChatComposerChoice[]> {
    if (opts.trigger === '@') return []
    const q = opts.query.trim().toLowerCase()
    return DEFAULT_DEEPSEEK_TOOLS.filter((t) => !q || t.name.toLowerCase().includes(q) || t.id.includes(q)).map((t) => ({
      trigger: '/' as const,
      query: opts.query,
      label: t.name,
      kind: 'tool' as const,
    }))
  }

  async listConversations(
    host: NativeWebHost,
    opts?: { limit?: number; offset?: number; query?: string },
  ): Promise<ChatChromeConversation[]> {
    const limit = Math.min(100, Math.max(1, opts?.limit ?? 40))
    const offset = Math.max(0, opts?.offset ?? 0)
    const term = (opts?.query || '').trim().toLowerCase()

    const token = await this.resolveBearerToken(host, { ensureView: true })
    if (token) {
      try {
        const res = await host.fetchInSession(
          'deepseek',
          `${DEEPSEEK_API}/chat_session/fetch_page?lte_cursor.pinned=false`,
          {
            method: 'GET',
            headers: this.apiHeaders(token),
            timeoutMs: 10_000,
          },
        )
        if (res.ok) {
          const parsed = JSON.parse(res.bodyText || '{}') as Record<string, any>
          const list =
            parsed?.data?.biz_data?.chat_sessions ||
            parsed?.data?.chat_sessions ||
            parsed?.chat_sessions ||
            []
          if (Array.isArray(list) && list.length > 0) {
            return list
              .map((item: any) => {
                const id = String(item?.id || item?.chat_session_id || '').trim()
                if (!id) return null
                return {
                  id,
                  title: String(item?.title || 'DeepSeek Chat').trim(),
                  url: buildDeepSeekUrl(id),
                  active: false,
                }
              })
              .filter((x): x is NonNullable<typeof x> => Boolean(x))
              .filter((item) => !term || item.title.toLowerCase().includes(term))
              .slice(offset, offset + limit)
          }
        }
      } catch {
        // Fall through to WebView DOM sidebar listing.
      }
    }

    const viewKey = this.viewKey()
    await host.ensureView(viewKey, 'deepseek', `${DEEPSEEK_ORIGIN}/`)
    await waitForNativeSelector(host, viewKey, DEEPSEEK_INPUT_SELECTORS, 6000)
    return listConversationsFromNativeView(host, viewKey, {
      selectors: ['a[href*="/a/chat/s/"]', 'nav a[href*="/chat/"]'],
      hrefPattern: '/a/chat/s/',
      limit,
      offset,
      query: opts?.query,
    })
  }

  async readConversation(
    host: NativeWebHost,
    opts: { url?: string; remoteConversationId?: string; title?: string },
  ): Promise<NativeConversationHistory> {
    let sessionId = opts.remoteConversationId || extractDeepSeekSessionId(opts.url)
    let targetUrl = opts.url || (sessionId ? buildDeepSeekUrl(sessionId) : undefined)
    if (!sessionId && opts.title) {
      const list = await this.listConversations(host, { limit: 50, query: opts.title })
      const exact = list.find((c) => c.title.toLowerCase() === opts.title!.trim().toLowerCase()) ?? list[0]
      sessionId = exact ? extractDeepSeekSessionId(exact.url) || exact.id : undefined
      targetUrl = exact?.url
    }
    if (!targetUrl) {
      throw new Error('Provide a valid DeepSeek conversation URL or title.')
    }

    // 1. Direct JSON history API (fast, preserves reasoning traces, code blocks & citations!)
    const token = await this.resolveBearerToken(host, { ensureView: true })
    if (token && sessionId) {
      try {
        const res = await host.fetchInSession(
          'deepseek',
          `${DEEPSEEK_API}/chat/history_messages?chat_session_id=${encodeURIComponent(sessionId)}`,
          {
            method: 'GET',
            headers: this.apiHeaders(token),
            timeoutMs: 12_000,
          },
        )
        if (res.ok) {
          const parsed = JSON.parse(res.bodyText || '{}') as Record<string, any>
          const biz = parsed?.data?.biz_data || parsed?.data || parsed
          const rawMsgs = Array.isArray(biz?.chat_messages) ? biz.chat_messages : []
          const messages: NativeConversationMessage[] = []
          for (const m of rawMsgs) {
            const roleRaw = String(m?.role || '').toUpperCase()
            const role: 'user' | 'assistant' = roleRaw === 'USER' ? 'user' : 'assistant'
            let text = typeof m?.content === 'string' ? m.content.trim() : ''
            let thinkingText =
              typeof m?.reasoning_content === 'string' && m.reasoning_content.trim()
                ? m.reasoning_content.trim()
                : typeof m?.thinking_content === 'string' && m.thinking_content.trim()
                  ? m.thinking_content.trim()
                  : ''
            const citations: ChatCitation[] = []

            if (Array.isArray(m?.fragments)) {
              const respParts: string[] = []
              const thinkParts: string[] = []
              for (const frag of m.fragments) {
                const fType = String(frag?.type || '').toUpperCase()
                if (fType === 'THINK' && typeof frag?.content === 'string') thinkParts.push(frag.content)
                else if (fType === 'SEARCH' && Array.isArray(frag?.results)) {
                  for (const item of frag.results) {
                    const u = String(item?.url || '').trim()
                    if (u && /^https?:\/\//i.test(u)) {
                      citations.push({
                        title: String(item?.title || extractDomain(u) || u).slice(0, 160),
                        url: u,
                        domain: extractDomain(u),
                        ...(item?.snippet ? { snippet: String(item.snippet).slice(0, 220) } : {}),
                      })
                    }
                  }
                } else if (typeof frag?.content === 'string' && frag.content) {
                  respParts.push(frag.content)
                }
              }
              if (!text && respParts.length) text = respParts.join('\n\n').trim()
              if (!thinkingText && thinkParts.length) thinkingText = thinkParts.join('\n\n').trim()
            }

            if (Array.isArray(m?.search_results)) {
              for (const item of m.search_results) {
                const u = String(item?.url || '').trim()
                if (u && /^https?:\/\//i.test(u)) {
                  citations.push({
                    title: String(item?.title || extractDomain(u) || u).slice(0, 160),
                    url: u,
                    domain: extractDomain(u),
                    ...(item?.snippet ? { snippet: String(item.snippet).slice(0, 220) } : {}),
                  })
                }
              }
            }

            if (!text) continue
            messages.push({
              role,
              text,
              ...(typeof m?.inserted_at === 'number' ? { created: Math.floor(m.inserted_at) } : {}),
              ...(thinkingText ? { thinkingText } : {}),
              ...(citations.length ? { citations } : {}),
            })
          }
          if (messages.length > 0) {
            return {
              providerId: 'deepseek',
              title: String(biz?.chat_session?.title || opts.title || 'DeepSeek Chat').trim(),
              url: buildDeepSeekUrl(sessionId),
              remoteConversationId: sessionId,
              messages,
            }
          }
        }
      } catch {
        // Fall back to DOM reading below.
      }
    }

    // 2. Fallback: read rendered conversation from warm WebView
    const viewKey = this.viewKey()
    await host.ensureView(viewKey, 'deepseek', targetUrl)
    await waitForNativeSelector(host, viewKey, DEEPSEEK_RESPONSE_SELECTORS, 8000)
    const dom = await readConversationFromNativeView(host, viewKey, {
      userSelectors: DEEPSEEK_USER_SELECTORS,
      assistantSelectors: DEEPSEEK_RESPONSE_SELECTORS,
    })
    const resolvedId = extractDeepSeekSessionId(dom.url || targetUrl) || sessionId
    return {
      providerId: 'deepseek',
      title: dom.title || opts.title || 'DeepSeek Chat',
      url: dom.url || targetUrl,
      ...(resolvedId ? { remoteConversationId: resolvedId } : {}),
      messages: dom.messages,
    }
  }

  async sendPrompt(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
  ): Promise<NativeSendResult> {
    const tracker = createMetricsTracker('deepseek-webview-sse', `${DEEPSEEK_API}/chat/completion`)
    this.activeStreams += 1
    const viewKey = this.viewKey(req.characterId)

    let activeSessionId = req.newChat
      ? undefined
      : req.remoteConversationId || extractDeepSeekSessionId(req.sessionUrl)
    let activeMessageId: string | undefined
    const targetUrl = req.newChat ? `${DEEPSEEK_ORIGIN}/` : req.sessionUrl || buildDeepSeekUrl(activeSessionId)

    const tools = applySlashSelectionsToTools(req.tools, req.composerSelections)
    const effortLower = (req.effort || '').toLowerCase()
    const modelLower = (req.model || '').toLowerCase()
    // Respect explicit user Think OFF toggle (`req.tools` passed without 'think') even when DeepSeek R1 is selected;
    // only default Think ON from the R1 model name when `req.tools` was not explicitly specified.
    const explicitToolsList = Array.isArray(req.tools)
    const wantThink =
      tools.includes('think') ||
      effortLower === 'high' ||
      effortLower === 'deep think' ||
      effortLower === '深度思考' ||
      (!explicitToolsList && (modelLower.includes('r1') || modelLower.includes('reasoner')))
    const wantSearch = tools.includes('web_search') || tools.includes('deep_research')

    let fullText = ''
    let thinkingText = ''
    let activeUrl = targetUrl
    const citationMap = new Map<string, ChatCitation>()
    const generatedImages = new Set<string>()
    let wireCompleted = false
    let receivedWireText = false
    let lastWireAt = 0
    const wake = createWakeSignal()

    const abortController = new AbortController()
    const onParentAbort = () => {
      abortController.abort(req.signal.reason)
      wake.wake()
    }
    if (req.signal.aborted) abortController.abort(req.signal.reason)
    else req.signal.addEventListener('abort', onParentAbort, { once: true })

    this.activeStops.set(req.characterId, async () => {
      abortController.abort(new Error('Stopped by user'))
      wake.wake()
      const token = await this.resolveBearerToken(host).catch(() => null)
      if (token && activeSessionId) {
        await host
          .fetchInSession('deepseek', `${DEEPSEEK_API}/chat/stop_generation`, {
            method: 'POST',
            headers: this.apiHeaders(token, { 'content-type': 'application/json' }),
            body: JSON.stringify({
              chat_session_id: activeSessionId,
              ...(activeMessageId ? { message_id: Number(activeMessageId) || activeMessageId } : {}),
            }),
            timeoutMs: 5000,
          })
          .catch(() => {})
      }
      await clickStopInNativeView(host, viewKey, DEEPSEEK_STOP_SELECTORS).catch(() => {})
    })

    let removeTap: (() => void) | undefined
    try {
      await host.ensureView(viewKey, 'deepseek', targetUrl)
      const ready = await waitForNativeSelector(host, viewKey, DEEPSEEK_INPUT_SELECTORS, 12_000)
      if (!ready) {
        const blocker = await detectNativePageBlocker(host, viewKey)
        const signedOut = await host
          .executeInView<boolean>(
            viewKey,
            `Boolean(location.pathname.includes('sign_in') || document.querySelector('input[type="password"]'))`,
          )
          .catch(() => false)
        if (signedOut || blocker.kind === 'login') {
          tracker.setError('NATIVE_AUTH_REQUIRED')
          throw Object.assign(new Error(DEEPSEEK_AUTH_REQUIRED_MSG), {
            code: 'NATIVE_AUTH_REQUIRED',
            status: 401,
          })
        }
        if (blocker.kind === 'challenge') {
          tracker.setError('NATIVE_CHALLENGE_REQUIRED')
          throw Object.assign(
            new Error('NATIVE_CHALLENGE_REQUIRED: DeepSeek security verification required. Click "Verify in App" to complete it and retry.'),
            {
              code: 'NATIVE_CHALLENGE_REQUIRED',
              status: 403,
            },
          )
        }
        throw new Error('DeepSeek input is not ready. Check sign-in status and try again.')
      }

      // Refresh cached bearer token from live DeepSeek page localStorage
      await this.resolveBearerToken(host).catch(() => null)

      // Toggle DeepThink (R1) and Web Search cleanly (both ON and OFF on warm views!)
      await host
        .executeInView(
          viewKey,
          `(async () => {
            const wantThink = ${JSON.stringify(wantThink)};
            const wantSearch = ${JSON.stringify(wantSearch)};
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const toggleBtn = async (labels, wantOn) => {
              const btns = Array.from(document.querySelectorAll('button, div[role="button"]'));
              for (const btn of btns) {
                if (btn.closest('nav, aside, [role="navigation"]')) continue;
                const r = btn.getBoundingClientRect();
                if (r.width <= 0 || r.height <= 0) continue;
                const txt = ((btn.innerText || btn.getAttribute('aria-label') || '').trim()).toLowerCase();
                if (!txt || txt.length > 28) continue;
                if (!labels.some((l) => txt === l || txt.includes(l))) continue;
                const cls = String(btn.className || '');
                const isActive =
                  btn.getAttribute('aria-pressed') === 'true' ||
                  btn.getAttribute('aria-checked') === 'true' ||
                  btn.getAttribute('data-state') === 'on' ||
                  /ds-toggle-button--selected|selected|active/i.test(cls) ||
                  /rgb\\(77,\\s*107,\\s*254\\)|rgba\\(77,\\s*107,\\s*254/i.test(getComputedStyle(btn).color || '') ||
                  /rgb\\(219,\\s*234,\\s*254\\)|rgba\\(77,\\s*107,\\s*254/i.test(getComputedStyle(btn).backgroundColor || '');
                if (isActive !== wantOn) {
                  btn.click();
                  await sleep(160);
                }
                return true;
              }
              return false;
            };
            await toggleBtn(['深度思考', 'deepthink', 'r1'], wantThink);
            await toggleBtn(['联网搜索', 'search'], wantSearch);
          })()`,
        )
        .catch(() => {})

      if (req.attachments.length > 0) {
        await uploadAttachmentsInNativeView(host, viewKey, req.attachments, DEEPSEEK_UPLOAD_TRIGGERS)
      }

      const beforeSnap = await snapshotNativeViewResponse(host, viewKey, {
        responseSelectors: DEEPSEEK_RESPONSE_SELECTORS,
        streamingSelectors: DEEPSEEK_STREAMING_SELECTORS,
        stopSelectors: DEEPSEEK_STOP_SELECTORS,
      })

      const stateParser = createDeepSeekSseStateParser({
        onAnswerDelta: (delta) => {
          if (!delta) return
          receivedWireText = true
          lastWireAt = Date.now()
          tracker.markChunk()
          fullText += delta
          callbacks.onChunk(delta, fullText, {
            ...(thinkingText ? { thinkingText } : {}),
            ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
          })
        },
        onThinkingDelta: (delta) => {
          if (!delta) return
          lastWireAt = Date.now()
          thinkingText += delta
          callbacks.onStatus('thinking', { thinkingText })
        },
        onCitations: (cites) => {
          for (const c of cites) citationMap.set(c.url, c)
          if (citationMap.size) callbacks.onCitations?.([...citationMap.values()])
        },
        onSessionId: (sid) => {
          if (sid && sid !== activeSessionId) {
            activeSessionId = sid
            activeUrl = buildDeepSeekUrl(sid)
            callbacks.onConversationUrl?.(activeUrl, sid)
          }
        },
        onMessageId: (mid) => {
          activeMessageId = mid
        },
      })

      const sseParser = createSseParser((data) => {
        if (data === '[DONE]') {
          wireCompleted = true
          wake.wake()
          return
        }
        stateParser.pushPayload(data)
      })

      let activeReqId: string | undefined
      removeTap = await host.installNetworkTap(
        viewKey,
        { urlPatterns: ['/api/v0/chat/completion', '/api/v0/chat/regenerate'], methods: ['POST'] },
        (ev) => {
          const piece = ev.chunk || ev.bodySnippet
          if (ev.kind === 'response' && ev.status) {
            tracker.setStatus(ev.status)
          } else if (ev.kind === 'chunk' && typeof piece === 'string' && piece) {
            if (ev.requestId) activeReqId = ev.requestId
            wireCompleted = false
            lastWireAt = Date.now()
            sseParser.push(piece)
          } else if (ev.kind === 'finished' || ev.kind === 'failed' || ev.kind === 'error') {
            if (activeReqId && ev.requestId && ev.requestId !== activeReqId) return
            sseParser.end()
            wireCompleted = true
            wake.wake()
          }
        },
      )

      callbacks.onStatus('waiting_reply')
      const submitted = await withProviderSend(
        'deepseek',
        () =>
          submitPromptInNativeView(host, viewKey, req.prompt, {
            inputSelectors: DEEPSEEK_INPUT_SELECTORS,
            sendSelectors: DEEPSEEK_SEND_SELECTORS,
            submitMode: 'button_or_enter',
          }),
        req.signal,
      )
      if (!submitted.ok) {
        throw new Error(`DeepSeek send failed (${submitted.reason || 'submit_failed'})`)
      }

      const deadline = Date.now() + 240_000
      const noActivityDeadline = Date.now() + 30_000
      let quietTicks = 0
      let lastObservedDom = ''
      let lastTextLen = 0
      while (!abortController.signal.aborted && Date.now() < deadline) {
        const wireHot = receivedWireText && !wireCompleted && Date.now() - lastWireAt < 1_800
        await wake.wait(wireHot ? 450 : 180, abortController.signal)
        if (abortController.signal.aborted) break

        const snap = await snapshotNativeViewResponse(host, viewKey, {
          responseSelectors: DEEPSEEK_RESPONSE_SELECTORS,
          streamingSelectors: DEEPSEEK_STREAMING_SELECTORS,
          stopSelectors: DEEPSEEK_STOP_SELECTORS,
        })
        if (snap.url && snap.url !== activeUrl) {
          activeUrl = snap.url
          const sid = extractDeepSeekSessionId(activeUrl)
          if (sid) activeSessionId = sid
          callbacks.onConversationUrl?.(activeUrl, activeSessionId)
        }
        for (const imgUrl of snap.imageUrls) generatedImages.add(imgUrl)

        if (fullText.length > lastTextLen) {
          lastTextLen = fullText.length
          quietTicks = 0
        }
        if (wireCompleted && receivedWireText && fullText && !snap.streaming) {
          break
        }
        const hasNewDom =
          Boolean(snap.text) &&
          (snap.count > beforeSnap.count || (beforeSnap.count > 0 && snap.text !== beforeSnap.text))
        const domHasMore = hasNewDom && wireCompleted && snap.text.length > fullText.length + 16
        if (((!receivedWireText || !fullText) && hasNewDom && snap.text !== lastObservedDom) || (domHasMore && snap.text !== fullText)) {
          lastObservedDom = snap.text
          tracker.markChunk()
          const delta = computeDelta(fullText, snap.text)
          fullText = snap.text
          quietTicks = 0
          callbacks.onChunk(delta, fullText, {
            ...(thinkingText ? { thinkingText } : {}),
            ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
          })
        } else if (fullText && !snap.streaming) {
          quietTicks += 1
          if ((wireCompleted && quietTicks >= 2) || quietTicks >= 5) break
        } else if (!fullText && !thinkingText && !snap.streaming && Date.now() > noActivityDeadline) {
          const blocker = await detectNativePageBlocker(host, viewKey)
          if (blocker.kind === 'login') {
            tracker.setError('NATIVE_AUTH_REQUIRED')
            throw Object.assign(new Error(DEEPSEEK_AUTH_REQUIRED_MSG), {
              code: 'NATIVE_AUTH_REQUIRED',
              status: 401,
            })
          }
          if (blocker.kind === 'challenge') {
            tracker.setError('NATIVE_CHALLENGE_REQUIRED')
            throw Object.assign(
              new Error('NATIVE_CHALLENGE_REQUIRED: DeepSeek security verification required. Click "Verify in App" to complete it and retry.'),
              {
                code: 'NATIVE_CHALLENGE_REQUIRED',
                status: 403,
              },
            )
          }
          throw new Error('DeepSeek response timed out (no new reply detected).')
        }
      }

      if (abortController.signal.aborted) throw new Error('Stopped by user')
      if (generatedImages.size > 0) {
        fullText = await appendStagedNativeImages(host, 'deepseek', fullText, [...generatedImages])
      }
      if (!fullText) {
        throw new Error('DeepSeek returned an empty reply.')
      }

      const interactiveActions = await detectInteractiveButtonsInNativeView(host, viewKey, {
        turnSelectors: DEEPSEEK_RESPONSE_SELECTORS,
      }).catch(() => [])

      const metrics = tracker.finish()
      this.lastMetrics = metrics
      this.lastUpdatedAt = new Date().toISOString()

      return {
        fullText,
        currentUrl: activeUrl,
        ...(activeSessionId ? { remoteConversationId: activeSessionId } : {}),
        ...(thinkingText ? { thinkingText } : {}),
        ...(interactiveActions.length ? { interactiveActions } : {}),
        ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
        protocolMetrics: metrics,
      }
    } finally {
      removeTap?.()
      req.signal.removeEventListener('abort', onParentAbort)
      this.activeStreams = Math.max(0, this.activeStreams - 1)
      this.activeStops.delete(req.characterId)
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
    const targetUrl = opts.sessionUrl || `${DEEPSEEK_ORIGIN}/`
    await host.ensureView(viewKey, 'deepseek', targetUrl)
    const beforeSnap = await snapshotNativeViewResponse(host, viewKey, {
      responseSelectors: DEEPSEEK_RESPONSE_SELECTORS,
      streamingSelectors: DEEPSEEK_STREAMING_SELECTORS,
      stopSelectors: DEEPSEEK_STOP_SELECTORS,
    })
    const clicked = await withProviderSend(
      'deepseek',
      () =>
        clickInteractiveButtonInNativeView(host, viewKey, opts.action.nativeLabel || opts.action.label, {
          turnSelectors: DEEPSEEK_RESPONSE_SELECTORS,
        }),
      opts.signal,
    )
    if (!clicked) {
      return { triggered: false, error: `Button "${opts.action.label}" not found on the DeepSeek page.` }
    }
    const tracker = createMetricsTracker('deepseek-action', `${DEEPSEEK_API}/chat/completion`)
    let fullText = ''
    let activeUrl = targetUrl
    const deadline = Date.now() + 180_000
    let quietTicks = 0
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300))
      const snap = await snapshotNativeViewResponse(host, viewKey, {
        responseSelectors: DEEPSEEK_RESPONSE_SELECTORS,
        streamingSelectors: DEEPSEEK_STREAMING_SELECTORS,
        stopSelectors: DEEPSEEK_STOP_SELECTORS,
      })
      if (snap.url) activeUrl = snap.url
      const isFresh = snap.count > beforeSnap.count || (snap.text && snap.text !== beforeSnap.text)
      if (isFresh && snap.text && snap.text !== fullText) {
        tracker.markChunk()
        const delta = computeDelta(fullText, snap.text)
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
        ...(extractDeepSeekSessionId(activeUrl) ? { remoteConversationId: extractDeepSeekSessionId(activeUrl) } : {}),
        protocolMetrics: tracker.finish(),
      },
    }
  }

  async stop(
    host: NativeWebHost,
    opts: { characterId: string; sessionUrl?: string | null; remoteConversationId?: string },
  ): Promise<void> {
    const fn = this.activeStops.get(opts.characterId)
    if (fn) {
      await fn().catch(() => {})
      return
    }
    await clickStopInNativeView(host, this.viewKey(opts.characterId), DEEPSEEK_STOP_SELECTORS).catch(() => {})
  }

  getProtocolDiagnostics(host: NativeWebHost | null): NativeProtocolDiagnostics {
    return {
      providerId: 'deepseek',
      transport: 'native_webview',
      available: Boolean(host?.isAvailable()),
      ...(this.lastMetrics ? { lastMetrics: this.lastMetrics } : {}),
      ...(this.lastUpdatedAt ? { lastUpdatedAt: this.lastUpdatedAt } : {}),
      activeStreams: this.activeStreams,
    }
  }
}
