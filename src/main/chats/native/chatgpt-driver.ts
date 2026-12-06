import { randomUUID } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_APP_HOME } from '../../../shared/core-paths'
import type {
  ChatChromeConversation,
  ChatCitation,
  ChatComposerChoice,
  ChatComposerTrigger,
  ChatConnectorItem,
  ChatImageGenState,
  ChatInteractiveAction,
  ChatProtocolMetrics,
  ChatProviderEffortOption,
  ChatProviderModelOption,
  ChatsResearchState,
  ChatToolCall,
  ChatToolState,
} from '../../../shared/chats'
import { normalizeConnectorKey } from '../../../shared/chats-capabilities'
import { computeDelta } from '../adapters/base'
import type { NativeAuthStatus, NativeFetchInit, NativeFetchResponse, NativeWebHost } from '../native-host'
import {
  createMetricsTracker,
  createSseParser,
  extractDomain,
  resolveRequestedConnectors,
  stripRequestedConnectorMentions,
  stageNativeGeneratedImage,
  stageNativeGeneratedImageData,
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
  applySlashSelectionsToTools,
  clickInteractiveButtonInNativeView,
  detectInteractiveButtonsInNativeView,
  discoverComposerOptionsInNativeView,
} from './webview-helper'
import { acquireVendorSendSlot, beginVendorSendSlot } from '../provider-send'

const CHATGPT_ORIGIN = 'https://chatgpt.com'
const CHATGPT_BACKEND = `${CHATGPT_ORIGIN}/backend-api`
const CHATGPT_AUTH_REQUIRED_MSG = 'ChatGPT sign-in required. Sign in inside the app first.'
const SENTINEL_FALLBACK_STATUSES = new Set([400, 403, 404, 418, 422, 429])
const CHATGPT_INPUT_SELECTORS = [
  'div.ProseMirror[role="textbox"][contenteditable="true"]',
  '#prompt-textarea[contenteditable="true"]',
  'div.ProseMirror[contenteditable="true"]',
  '#prompt-textarea',
  'textarea[data-id="root"]',
] as const
const CHATGPT_TURN_SELECTORS = [
  'article[data-testid^="conversation-turn-"] [data-message-author-role="assistant"]',
  '[data-message-author-role="assistant"]',
  '[data-turn="assistant"]',
] as const

const DEFAULT_CHATGPT_TOOLS: ChatToolState[] = [
  { id: 'web_search', name: 'Web Search', icon: 'globe', active: false, inMenu: true },
  { id: 'deep_research', name: 'Deep Research', icon: 'doc.text.magnifyingglass', active: false, inMenu: true },
  { id: 'image', name: 'Image Gen', icon: 'photo', active: false, inMenu: true },
  { id: 'canvas', name: 'Canvas', icon: 'rectangle.and.pencil.and.ellipsis', active: false, inMenu: true },
  { id: 'temp_chat', name: 'Temp Chat', icon: 'eye.slash', active: false },
]

const DEFAULT_CHATGPT_EFFORTS: ChatProviderEffortOption[] = [
  { id: 'instant', name: 'Instant', description: 'Fast responses without extended thinking', selected: false },
  { id: 'medium', name: 'Medium', description: 'Balanced reasoning and speed', selected: true },
  { id: 'high', name: 'High', description: 'Deep reasoning for complex analysis', selected: false },
  { id: 'extra_high', name: 'Extra High', description: 'Maximum reasoning effort for hard problems', selected: false },
]

function isImageGenToolName(name: string): boolean {
  return /image_gen|dalle|text2im|\bt2i\b|t2uay3k\.sj1|picture_v2|create_image|image_generation/i.test(name)
}

function extractImageGenPromptFromInput(raw: string): string | undefined {
  const promptMatch = /"prompt"\s*:\s*"((?:\\.|[^"\\]){4,240})"/.exec(raw)
  if (!promptMatch) return undefined
  try {
    const parsedPrompt = JSON.parse(`"${promptMatch[1]}"`)
    if (typeof parsedPrompt === 'string' && parsedPrompt.trim()) return parsedPrompt.trim()
  } catch {
    // Partial JSON string; wait for more tokens.
  }
  return undefined
}

type ChatGptSessionCache = {
  accessToken: string
  accountId?: string
  email?: string
  expiresAt: number
}

function extractChatGptConversationId(url?: string | null): string | undefined {
  if (!url) return undefined
  const match = /\/c\/([a-f0-9-]{8,})/i.exec(url)
  return match?.[1]
}

function buildChatGptUrl(conversationId?: string): string {
  return conversationId ? `${CHATGPT_ORIGIN}/c/${conversationId}` : `${CHATGPT_ORIGIN}/`
}

function extractCitationsFromMetadata(metadata: Record<string, any> | undefined): ChatCitation[] {
  if (!metadata || typeof metadata !== 'object') return []
  const out: ChatCitation[] = []
  const seen = new Set<string>()
  const push = (title: string, url: string, snippet?: string) => {
    const cleanUrl = String(url || '').trim()
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl) || seen.has(cleanUrl)) return
    seen.add(cleanUrl)
    out.push({
      title: String(title || extractDomain(cleanUrl) || cleanUrl).trim().slice(0, 160),
      url: cleanUrl,
      domain: extractDomain(cleanUrl),
      ...(snippet ? { snippet: String(snippet).trim().slice(0, 240) } : {}),
    })
  }

  const refs = Array.isArray(metadata.content_references) ? metadata.content_references : []
  for (const ref of refs) {
    if (Array.isArray(ref?.items)) {
      for (const item of ref.items) {
        push(item?.title || item?.attribution || item?.name, item?.url, item?.snippet)
      }
    }
    if (ref?.url) push(ref.title || ref.attribution, ref.url, ref.snippet)
  }

  const citations = Array.isArray(metadata.citations) ? metadata.citations : []
  for (const cite of citations) {
    const meta = cite?.metadata || cite
    push(meta?.title || meta?.name, meta?.url, meta?.text || meta?.snippet)
  }
  return out
}

function extractTextFromChatGptContent(content: Record<string, any> | undefined): {
  text: string
  thinking?: string
} {
  if (!content || typeof content !== 'object') return { text: '' }
  if (content.content_type === 'thoughts' && Array.isArray(content.thoughts)) {
    const thinking = content.thoughts
      .map((t: any) => [t?.summary, t?.content].filter(Boolean).join('\n'))
      .filter(Boolean)
      .join('\n\n')
      .trim()
    return { text: '', ...(thinking ? { thinking } : {}) }
  }
  if (content.content_type === 'reasoning_recap' && typeof content.content === 'string') {
    return { text: '', thinking: content.content.trim() }
  }
  if (typeof content.text === 'string') {
    return { text: content.text }
  }
  if (Array.isArray(content.parts)) {
    const parts: string[] = []
    for (const part of content.parts) {
      if (typeof part === 'string') {
        parts.push(part)
      } else if (part && typeof part === 'object') {
        if (typeof part.text === 'string') parts.push(part.text)
        else if (part.content_type === 'image_asset_pointer' && typeof part.asset_pointer === 'string') {
          parts.push(`![image](${part.asset_pointer})`)
        }
      }
    }
    return { text: parts.join('\n') }
  }
  return { text: '' }
}

export class ChatGptNativeDriver implements NativeProviderDriver {
  readonly providerId = 'chatgpt' as const
  private sessionCache: ChatGptSessionCache | null = null
  private cachedModels: { at: number; models: ChatProviderModelOption[]; currentModel: string } | null = null
  private cachedConnectors: { at: number; items: ChatConnectorItem[] } | null = null
  private readonly gizmoIdByName = new Map<string, string>()
  private readonly connectorIdByName = new Map<string, string>()
  private readonly lastNodeByConversation = new Map<string, string>()
  private preferOfficialViewUntil = 0
  private readonly modelSlugByName = new Map<string, string>()
  private lastMetrics: ChatProtocolMetrics | undefined
  private lastUpdatedAt: string | undefined
  private activeStreams = 0
  private readonly activeStops = new Map<string, () => Promise<void>>()

  private viewKey(characterId?: string): string {
    return characterId ? `chatgpt:${characterId}` : 'chatgpt:pool'
  }

  clearAuthCache(): void {
    this.sessionCache = null
    this.cachedModels = null
    this.cachedConnectors = null
    this.preferOfficialViewUntil = 0
  }

  private resolveModelSlug(requested?: string): string {
    const clean = String(requested || '').trim()
    if (!clean) return 'auto'
    const mapped = this.modelSlugByName.get(clean.toLowerCase())
    if (mapped) return mapped
    if (/^[a-z0-9._-]+$/i.test(clean) && !/\s/.test(clean)) return clean
    return 'auto'
  }

  private readLocalCodexFallbackSession(): ChatGptSessionCache | null {
    const envHome = process.env.AEXUS_BOT_HOME?.trim()
    if (envHome) {
      try {
        if (path.resolve(envHome) !== path.resolve(DEFAULT_APP_HOME)) return null
      } catch {
        return null
      }
    }
    if (process.env.AEXUS_BOT_DISABLE_LOCAL_APP_CREDS === '1') return null
    try {
      const codexRoot = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex')
      const authPath = path.join(codexRoot, 'auth.json')
      if (!fsSync.existsSync(authPath)) return null
      const data = JSON.parse(fsSync.readFileSync(authPath, 'utf8')) as Record<string, any>
      const tokens = data?.tokens && typeof data.tokens === 'object' ? data.tokens : {}
      const accessToken = typeof tokens.access_token === 'string' ? tokens.access_token.trim() : ''
      if (!accessToken || accessToken.split('.').length !== 3) return null
      const payloadRaw = accessToken.split('.')[1]
      const padded = payloadRaw + '='.repeat((4 - (payloadRaw.length % 4)) % 4)
      const claims = JSON.parse(Buffer.from(padded, 'base64url').toString('utf8')) as Record<string, any>
      const expMs = typeof claims.exp === 'number' ? claims.exp * 1000 : Date.now() + 30 * 60_000
      if (expMs <= Date.now() + 60_000) return null
      const authClaims =
        claims['https://api.openai.com/auth'] && typeof claims['https://api.openai.com/auth'] === 'object'
          ? (claims['https://api.openai.com/auth'] as Record<string, any>)
          : {}
      const accountId =
        (typeof tokens.account_id === 'string' && tokens.account_id.trim()) ||
        (typeof authClaims.chatgpt_account_id === 'string' && authClaims.chatgpt_account_id.trim()) ||
        undefined
      const email = typeof claims.email === 'string' ? claims.email : undefined
      return {
        accessToken,
        accountId,
        email,
        expiresAt: Math.min(expMs, Date.now() + 4 * 60 * 1000),
      }
    } catch {
      return null
    }
  }

  private async resolveSession(host: NativeWebHost, force = false): Promise<ChatGptSessionCache | null> {
    if (!force && this.sessionCache && Date.now() < this.sessionCache.expiresAt) {
      return this.sessionCache
    }
    try {
      const res = await host.fetchInSession('chatgpt', `${CHATGPT_ORIGIN}/api/auth/session`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        timeoutMs: 8000,
      })
      if (res.ok) {
        const parsed = JSON.parse(res.bodyText || '{}') as Record<string, any>
        const accessToken = typeof parsed?.accessToken === 'string' ? parsed.accessToken.trim() : ''
        if (accessToken) {
          const accountId =
            typeof parsed?.account?.id === 'string'
              ? parsed.account.id
              : typeof parsed?.user?.account_id === 'string'
                ? parsed.user.account_id
                : undefined
          const email = typeof parsed?.user?.email === 'string' ? parsed.user.email : undefined
          this.sessionCache = {
            accessToken,
            accountId,
            email,
            expiresAt: Date.now() + 4 * 60 * 1000,
          }
          return this.sessionCache
        }
      }
    } catch {
      // Fall through to local Codex OAuth fallback.
    }
    const localCodex = this.readLocalCodexFallbackSession()
    if (localCodex) {
      this.sessionCache = localCodex
      return localCodex
    }
    return null
  }

  private authHeaders(session: ChatGptSessionCache, extra: Record<string, string> = {}): Record<string, string> {
    return {
      authorization: `Bearer ${session.accessToken}`,
      origin: CHATGPT_ORIGIN,
      referer: `${CHATGPT_ORIGIN}/`,
      'oai-language': 'zh-CN',
      ...(session.accountId ? { 'chatgpt-account-id': session.accountId } : {}),
      ...extra,
    }
  }

  /** Fetch with automatic single-retry on 401 token refresh OR transient network reset. */
  private async fetchWithAuthRetry(
    host: NativeWebHost,
    url: string,
    init: Omit<NativeFetchInit, 'headers'> & { headers?: Record<string, string> } = {},
  ): Promise<{ res: NativeFetchResponse; session: ChatGptSessionCache }> {
    let session = await this.resolveSession(host, false)
    if (!session) {
      throw Object.assign(new Error(CHATGPT_AUTH_REQUIRED_MSG), {
        code: 'NATIVE_AUTH_REQUIRED',
        status: 401,
      })
    }
    const doFetch = async (sess: ChatGptSessionCache): Promise<NativeFetchResponse> => {
      try {
        return await host.fetchInSession('chatgpt', url, {
          ...init,
          headers: this.authHeaders(sess, init.headers),
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (/ERR_CONNECTION_CLOSED|ERR_HTTP2|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg)) {
          await new Promise((r) => setTimeout(r, 300))
          return await host.fetchInSession('chatgpt', url, {
            ...init,
            headers: this.authHeaders(sess, init.headers),
          })
        }
        throw err
      }
    }
    let res = await doFetch(session)
    if (res.status === 401) {
      this.sessionCache = null
      const refreshed = await this.resolveSession(host, true)
      if (!refreshed) {
        throw Object.assign(new Error(CHATGPT_AUTH_REQUIRED_MSG), {
          code: 'NATIVE_AUTH_REQUIRED',
          status: 401,
        })
      }
      session = refreshed
      res = await doFetch(session)
    }
    return { res, session }
  }

  /** Stage a ChatGPT-hosted or external image URL, attaching auth headers ONLY for chatgpt.com endpoints. */
  private async stageChatGptImage(
    host: NativeWebHost,
    imageUrl: string,
    session?: ChatGptSessionCache | null,
  ): Promise<string | null> {
    const clean = String(imageUrl || '').trim()
    if (!clean) return null
    if (clean.startsWith('data:image/')) {
      return stageNativeGeneratedImageData('chatgpt', clean)
    }
    let headers: Record<string, string> | undefined
    if (/^https:\/\/(?:www\.)?chatgpt\.com\//i.test(clean)) {
      const sess = session ?? (await this.resolveSession(host, false).catch(() => null))
      if (sess) {
        headers = this.authHeaders(sess, { accept: 'image/*,*/*' })
      }
    }
    return stageNativeGeneratedImage(host, 'chatgpt', clean, headers)
  }

  /** Fallback JSON fetch executed inside the warm ChatGPT Chromium WebView (uses full browser TLS/HTTP3 stack). */
  private async fetchJsonViaWarmView<T = Record<string, any>>(
    host: NativeWebHost,
    url: string,
    viewKey?: string,
  ): Promise<T | null> {
    if (!host.isAvailable()) return null
    try {
      const key = viewKey || this.viewKey()
      await host.ensureView(key, 'chatgpt', `${CHATGPT_ORIGIN}/`)
      const res = await host.executeInView<{ ok: boolean; status: number; bodyText?: string }>(
        key,
        `(async () => {
          try {
            const sessResp = await fetch('/api/auth/session', { credentials: 'include' });
            const sess = sessResp.ok ? await sessResp.json().catch(() => ({})) : {};
            const token = typeof sess?.accessToken === 'string' ? sess.accessToken : '';
            const accountId = sess?.account?.id || sess?.user?.account_id || '';
            const headers = { accept: 'application/json' };
            if (token) headers.authorization = 'Bearer ' + token;
            if (accountId) headers['chatgpt-account-id'] = accountId;
            const resp = await fetch(${JSON.stringify(url)}, { credentials: 'include', headers });
            const bodyText = await resp.text();
            return { ok: resp.ok, status: resp.status, bodyText };
          } catch {
            return { ok: false, status: 0 };
          }
        })()`,
      )
      if (!res?.ok || !res.bodyText) return null
      return JSON.parse(res.bodyText) as T
    } catch {
      return null
    }
  }

  async checkAuth(host: NativeWebHost): Promise<NativeAuthStatus> {
    const session = await this.resolveSession(host, true)
    if (session) {
      return {
        providerId: 'chatgpt',
        authenticated: true,
        state: 'ready',
        ...(session.email ? { email: session.email, accountLabel: session.email } : {}),
        url: `${CHATGPT_ORIGIN}/`,
        checkedAt: new Date().toISOString(),
        detail: session.email ? `${session.email} signed in` : 'ChatGPT native session signed in',
      }
    }
    return host.getAuthStatus('chatgpt')
  }

  async getMetaAndModels(
    host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; fresh?: boolean },
  ): Promise<NativeMetaAndModels> {
    if (opts?.fresh) {
      this.sessionCache = null
      this.cachedModels = null
    }
    const cacheFresh = !opts?.fresh && this.cachedModels && Date.now() - this.cachedModels.at < 60_000
    const models: ChatProviderModelOption[] = cacheFresh
      ? this.cachedModels!.models.map((m) => ({ ...m }))
      : []
    let currentModel = cacheFresh ? this.cachedModels!.currentModel : ''

    if (!cacheFresh) {
      const { res } = await this.fetchWithAuthRetry(host, `${CHATGPT_BACKEND}/models`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        timeoutMs: 10000,
      })

      if (res.ok) {
        try {
          const data = JSON.parse(res.bodyText || '{}') as {
            models?: Array<{ slug?: string; title?: string; description?: string; enabled_tools?: string[]; tags?: string[] }>
          }
          const seenNames = new Set<string>()
          const isInternalSlug = (slug: string, title: string) =>
            /-wm$/i.test(slug) ||
            /^chatgpt_alpha_/i.test(slug) ||
            /reserved_gate|multisys_rollout|canary|internal_test/i.test(`${slug} ${title}`)
          for (const item of data.models ?? []) {
            const slug = String(item?.slug || '').trim()
            const rawName = String(item?.title || slug).trim()
            if (!slug || !rawName) continue
            if (isInternalSlug(slug, rawName)) continue
            let name = rawName
            if (seenNames.has(name.toLowerCase())) {
              if (/-instant$/i.test(slug) && !/\binstant\b/i.test(name)) name = `${rawName} Instant`
              else if (/-thinking$/i.test(slug) && !/\bthinking\b/i.test(name)) name = `${rawName} Thinking`
              else if (/-t?-?mini$/i.test(slug) && !/\b(mini|luna)\b/i.test(name)) name = `${rawName} Mini`
              else continue
            }
            if (seenNames.has(name.toLowerCase())) continue
            seenNames.add(name.toLowerCase())
            this.modelSlugByName.set(name.toLowerCase(), slug)
            this.modelSlugByName.set(rawName.toLowerCase(), this.modelSlugByName.get(rawName.toLowerCase()) || slug)
            this.modelSlugByName.set(slug.toLowerCase(), slug)
            models.push({
              id: slug,
              name,
              description: typeof item?.description === 'string' ? item.description : '',
              selected: models.length === 0,
            })
          }
          currentModel = models[0]?.name || ''
          if (models.length > 0) {
            this.cachedModels = { at: Date.now(), models: models.map((m) => ({ ...m })), currentModel }
          }
        } catch {
          // Non-fatal; preserve empty/fallback models.
        }
      }
    }

    const connectors = await this.getConnectors(host, {
      characterId: opts?.characterId,
      sessionUrl: opts?.sessionUrl,
      fresh: opts?.fresh,
    }).catch(() => [])

    return {
      providerId: 'chatgpt',
      currentModel,
      models,
      currentEffort: 'Medium',
      efforts: DEFAULT_CHATGPT_EFFORTS.map((e) => ({ ...e })),
      tools: DEFAULT_CHATGPT_TOOLS.map((t) => ({ ...t })),
      toolsVerified: true,
      connectors,
      supportsUpload: true,
      supportsTempChat: true,
      currentUrl: opts?.sessionUrl || `${CHATGPT_ORIGIN}/`,
    }
  }

  async getConnectors(
    host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; activeIds?: readonly string[]; fresh?: boolean },
  ): Promise<ChatConnectorItem[]> {
    const activeSet = new Set((opts?.activeIds ?? []).map((id) => normalizeConnectorKey(id).toLowerCase()))
    const applyActive = (items: ChatConnectorItem[]) =>
      items.map((item) => {
        const rawId = this.connectorIdByName.get(item.id.toLowerCase()) || this.gizmoIdByName.get(item.id.toLowerCase()) || ''
        return {
          ...item,
          enabled: activeSet.has(item.id.toLowerCase()) || (rawId ? activeSet.has(rawId.toLowerCase()) : false),
        }
      })

    if (!opts?.fresh && this.cachedConnectors && Date.now() - this.cachedConnectors.at < 60_000 && this.cachedConnectors.items.length > 0) {
      return applyActive(this.cachedConnectors.items)
    }

    const discovered = new Map<string, ChatConnectorItem>()
    const registerItem = (raw: {
      remoteId?: string
      name?: string
      description?: string
      kind?: ChatConnectorItem['kind']
    }) => {
      const rawName = String(raw.name || '').trim()
      if (!rawName || rawName.length > 100) return
      const normId = normalizeConnectorKey(rawName)
      const key = normId.toLowerCase()
      const remoteId = String(raw.remoteId || '').trim()
      if (!rawName || /^(?:icon|avatar|logo|image|menu|button|send|stop|attach|voice|more)$/i.test(rawName)) return
      if (remoteId.startsWith('g-')) this.gizmoIdByName.set(key, remoteId)
      else if (remoteId) this.connectorIdByName.set(key, remoteId)
      const existing = discovered.get(key)
      discovered.set(key, {
        id: normId,
        name: existing?.name || rawName,
        label: existing?.label || rawName,
        description: raw.description || existing?.description,
        providerId: 'chatgpt',
        kind: raw.kind || existing?.kind || (remoteId.startsWith('g-') ? 'app' : 'connector'),
        enabled: activeSet.has(key) || (remoteId ? activeSet.has(remoteId.toLowerCase()) : false),
        available: true,
        trigger: '@',
      })
    }

    const absorbGizmoList = (list: unknown) => {
      if (!Array.isArray(list)) return
      for (const entry of list) {
        const g = (entry as any)?.resource?.gizmo || (entry as any)?.gizmo || entry
        const rawName = String(g?.display?.name || g?.name || g?.title || '').trim()
        const rawId = String(g?.id || '').trim()
        if (!rawName) continue
        registerItem({
          remoteId: rawId || undefined,
          name: rawName,
          description: typeof g?.display?.description === 'string'
            ? g.display.description.slice(0, 140)
            : typeof g?.description === 'string'
              ? g.description.slice(0, 140)
              : undefined,
          kind: rawId.startsWith('g-') ? 'app' : 'connector',
        })
      }
    }

    const absorbConnectorList = (list: unknown) => {
      if (!Array.isArray(list)) return
      for (const entry of list) {
        if (!entry || typeof entry !== 'object') continue
        const c = (entry as any)?.connector || (entry as any)?.app || entry
        const rawName = String(c?.display_name || c?.displayName || c?.name || c?.title || c?.label || c?.slug || '').trim()
        const rawId = String(c?.id || c?.connector_id || c?.app_id || '').trim()
        if (!rawName) continue
        if (c?.connected === false || c?.is_connected === false || c?.status === 'disconnected') continue
        registerItem({
          remoteId: rawId || undefined,
          name: rawName,
          description: typeof c?.description === 'string' ? c.description.slice(0, 140) : undefined,
          kind: 'connector',
        })
      }
    }

    // 1. Probe all ChatGPT GPT / App / Connector REST endpoints in parallel (fast ~150ms path)
    const absorbEndpointPayload = (data: Record<string, any> | null) => {
      if (!data) return
      absorbGizmoList(data?.gizmos)
      absorbGizmoList(data?.recent)
      absorbGizmoList(data?.pinned)
      absorbGizmoList(data?.sidebar_gizmos)
      absorbGizmoList(data?.items)
      if (Array.isArray(data?.categories)) {
        for (const cat of data.categories) {
          absorbGizmoList(cat?.gizmos)
          absorbGizmoList(cat?.list?.items)
        }
      }
      absorbConnectorList(data?.connectors)
      absorbConnectorList(data?.connectors_list)
      absorbConnectorList(data?.user_connectors)
      absorbConnectorList(data?.mcp_connectors)
      absorbConnectorList(data?.links)
      absorbConnectorList(data?.connected_apps)
      absorbConnectorList(data?.apps)
      absorbConnectorList(data?.results)
      if (Array.isArray(data)) {
        absorbConnectorList(data)
        absorbGizmoList(data)
      }
    }
    const endpoints = [
      `${CHATGPT_BACKEND}/gizmos/bootstrap`,
      `${CHATGPT_BACKEND}/gizmos/snorlax/sidebar`,
      `${CHATGPT_BACKEND}/gizmos/discovery/mine`,
      `${CHATGPT_BACKEND}/aip/connectors/links`,
      `${CHATGPT_BACKEND}/aip/connectors`,
      `${CHATGPT_BACKEND}/connectors/links`,
      `${CHATGPT_BACKEND}/connectors`,
    ]
    let anyNetworkError = false
    await Promise.all(
      endpoints.map(async (url) => {
        try {
          const { res } = await this.fetchWithAuthRetry(host, url, {
            method: 'GET',
            headers: { accept: 'application/json' },
            timeoutMs: 6000,
          })
          if (!res.ok) return
          const data = JSON.parse(res.bodyText || '{}') as Record<string, any>
          absorbEndpointPayload(data)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (/ERR_CONNECTION_CLOSED|ERR_HTTP2|ECONNRESET|ETIMEDOUT|fetch failed/i.test(msg)) {
            anyNetworkError = true
          }
          // Endpoint may vary by ChatGPT tier/region; ignore cleanly.
        }
      }),
    )

    // 1b. If direct net.fetch hit proxy TLS reset, retry key discovery endpoints via in-page Chromium fetch
    if (discovered.size === 0 && anyNetworkError && host.isAvailable()) {
      const viewKey = this.viewKey(opts?.characterId)
      for (const relUrl of ['/backend-api/gizmos/bootstrap', '/backend-api/aip/connectors/links', '/backend-api/connectors/links']) {
        const data = await this.fetchJsonViaWarmView<Record<string, any>>(host, relUrl, viewKey)
        absorbEndpointPayload(data)
      }
    }

    // 2. Live warm-WebView `@` + `+ -> Apps` DOM discovery when API returned empty OR fresh sync was requested!
    // Always use the shared pool view key so background connector discovery NEVER races with or wipes
    // an active character view (`chatgpt:${characterId}`) right after importing/opening a conversation.
    if ((discovered.size === 0 || opts?.fresh) && host.isAvailable()) {
      try {
        const probeViewKey = this.viewKey()
        await host.ensureView(probeViewKey, 'chatgpt', `${CHATGPT_ORIGIN}/`)
        const liveChoices = await discoverComposerOptionsInNativeView(host, probeViewKey, {
          providerId: 'chatgpt',
          inputSelectors: CHATGPT_INPUT_SELECTORS,
          trigger: '@',
          query: '',
          includeAppsMenu: true,
        })
        for (const choice of liveChoices) {
          registerItem({
            name: choice.label,
            description: choice.description,
            kind: choice.kind === 'skill' ? 'plugin' : 'app',
          })
        }
      } catch {
        // Non-fatal: keep whatever backend endpoints returned.
      }
    }

    const items = [...discovered.values()]
    if (items.length > 0) {
      this.cachedConnectors = { at: Date.now(), items }
    }
    return applyActive(items)
  }

  async getComposerOptions(
    host: NativeWebHost,
    opts: {
      characterId: string
      sessionUrl?: string | null
      trigger: ChatComposerTrigger
      query: string
      refresh?: boolean
    },
  ): Promise<ChatComposerChoice[]> {
    const term = opts.query.trim().toLowerCase()
    if (opts.trigger === '@') {
      const connectors = await this.getConnectors(host, {
        characterId: opts.characterId,
        sessionUrl: opts.sessionUrl,
        fresh: opts.refresh,
      })
      return connectors
        .filter(
          (item) =>
            !term ||
            item.name.toLowerCase().includes(term) ||
            (item.description || '').toLowerCase().includes(term),
        )
        .map((item) => ({
          trigger: '@' as const,
          query: opts.query,
          label: item.label || item.name,
          description: item.description,
          kind: item.kind === 'plugin' ? ('skill' as const) : ('app' as const),
          origin: 'apps-menu' as const,
        }))
    }
    return DEFAULT_CHATGPT_TOOLS
      .filter((tool) => !term || tool.name.toLowerCase().includes(term) || tool.id.includes(term))
      .map((tool) => ({
        trigger: '/' as const,
        query: opts.query,
        label: tool.name,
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
    const mapItems = (data: { items?: Array<{ id?: string; title?: string }> } | null) =>
      (data?.items ?? [])
        .filter((item) => item?.id)
        .map((item) => ({
          id: String(item.id),
          title: String(item.title || 'ChatGPT Conversation').trim(),
          url: buildChatGptUrl(String(item.id)),
        }))
        .filter((item) => !term || item.title.toLowerCase().includes(term))
    try {
      const { res } = await this.fetchWithAuthRetry(
        host,
        `${CHATGPT_BACKEND}/conversations?offset=${offset}&limit=${limit}&order=updated`,
        {
          method: 'GET',
          headers: { accept: 'application/json' },
          timeoutMs: 10000,
        },
      )
      if (res.ok) {
        const data = JSON.parse(res.bodyText || '{}') as { items?: Array<{ id?: string; title?: string }> }
        return mapItems(data)
      }
    } catch {
      // Fall through to warm-WebView in-page fetch below.
    }
    const viaView = await this.fetchJsonViaWarmView<{ items?: Array<{ id?: string; title?: string }> }>(
      host,
      `/backend-api/conversations?offset=${offset}&limit=${limit}&order=updated`,
    )
    return mapItems(viaView)
  }

  async readConversation(
    host: NativeWebHost,
    opts: { url?: string; remoteConversationId?: string; title?: string },
  ): Promise<NativeConversationHistory> {
    let conversationId = opts.remoteConversationId || extractChatGptConversationId(opts.url)
    if (!conversationId && opts.title) {
      const list = await this.listConversations(host, { limit: 50, query: opts.title })
      const exact = list.find((c) => c.title.toLowerCase() === opts.title!.trim().toLowerCase()) ?? list[0]
      conversationId = exact?.id
    }
    if (!conversationId) {
      throw new Error('Provide a valid ChatGPT conversation URL or title.')
    }

    let data: Record<string, any> | null = null
    let lastStatus = 0
    try {
      const { res } = await this.fetchWithAuthRetry(
        host,
        `${CHATGPT_BACKEND}/conversation/${encodeURIComponent(conversationId)}`,
        {
          method: 'GET',
          headers: { accept: 'application/json' },
          timeoutMs: 12000,
        },
      )
      lastStatus = res.status
      if (res.ok) {
        data = JSON.parse(res.bodyText || '{}') as Record<string, any>
      }
    } catch {
      // Fall through to warm-WebView in-page fetch below (handles Cloudflare/WAF cookies cleanly).
    }
    if (!data) {
      data = await this.fetchJsonViaWarmView<Record<string, any>>(
        host,
        `/backend-api/conversation/${encodeURIComponent(conversationId)}`,
      )
    }
    if (!data || typeof data !== 'object') {
      throw new Error(`Failed to read ChatGPT conversation${lastStatus ? ` (HTTP ${lastStatus})` : ''}`)
    }
    const mapping = (data.mapping || {}) as Record<string, any>
    const currentNode = typeof data.current_node === 'string' ? data.current_node : ''
    if (conversationId && currentNode) {
      if (this.lastNodeByConversation.size > 200) {
        const oldest = this.lastNodeByConversation.keys().next().value
        if (oldest) this.lastNodeByConversation.delete(oldest)
      }
      this.lastNodeByConversation.set(conversationId, currentNode)
    }

    // Walk active branch from current_node back to root, then reverse.
    const chain: any[] = []
    const visited = new Set<string>()
    let cursor = currentNode
    while (cursor && mapping[cursor] && !visited.has(cursor)) {
      visited.add(cursor)
      chain.push(mapping[cursor])
      cursor = mapping[cursor].parent
    }
    chain.reverse()

    const messages: NativeConversationMessage[] = []
    let pendingThinking = ''
    let pendingToolCalls: ChatToolCall[] = []
    let currentModel = ''

    for (const node of chain) {
      const msg = node?.message
      if (!msg) continue
      const role = msg?.author?.role
      const recipient = String(msg?.recipient || 'all')
      const { text, thinking } = extractTextFromChatGptContent(msg.content)
      const citations = extractCitationsFromMetadata(msg.metadata)
      const modelSlug = typeof msg?.metadata?.model_slug === 'string' ? msg.metadata.model_slug : undefined
      if (modelSlug) currentModel = modelSlug

      if (role === 'user') {
        if (text.trim()) {
          messages.push({
            role: 'user',
            text: text.trim(),
            ...(typeof msg.create_time === 'number' ? { created: msg.create_time } : {}),
          })
        }
        pendingThinking = ''
        pendingToolCalls = []
        continue
      }

      if (role === 'tool') {
        const toolName = String(msg?.author?.name || 'tool')
        if (!isImageGenToolName(toolName) && msg?.content?.content_type !== 'multimodal_text') {
          pendingToolCalls.push({
            id: String(msg.id || randomUUID()),
            name: toolName,
            status: 'done',
            ...(text.trim() ? { output: text.trim().slice(0, 600) } : {}),
          })
        }
        continue
      }

      if (role === 'assistant') {
        if (thinking) {
          pendingThinking = pendingThinking ? `${pendingThinking}\n\n${thinking}` : thinking
        }
        if (recipient !== 'all' && text.trim()) {
          if (!isImageGenToolName(recipient)) {
            pendingToolCalls.push({
              id: String(msg.id || randomUUID()),
              name: recipient,
              status: 'done',
              input: text.trim().slice(0, 400),
            })
          }
          continue
        }
        if (text.trim()) {
          const prev = messages.at(-1)
          if (prev && prev.role === 'assistant') {
            prev.text = `${prev.text}\n\n${text.trim()}`.trim()
            if (pendingThinking) prev.thinkingText = pendingThinking
            if (pendingToolCalls.length) prev.toolCalls = [...(prev.toolCalls ?? []), ...pendingToolCalls]
            if (citations.length) prev.citations = [...(prev.citations ?? []), ...citations]
          } else {
            messages.push({
              role: 'assistant',
              text: text.trim(),
              ...(typeof msg.create_time === 'number' ? { created: msg.create_time } : {}),
              ...(modelSlug ? { modelId: modelSlug } : {}),
              ...(pendingThinking ? { thinkingText: pendingThinking } : {}),
              ...(pendingToolCalls.length ? { toolCalls: [...pendingToolCalls] } : {}),
              ...(citations.length ? { citations } : {}),
            })
          }
          pendingThinking = ''
          pendingToolCalls = []
        }
      }
    }

    // Resolve any `file-service://` or `sediment://` image pointers in imported history so images render cleanly!
    for (const msg of messages) {
      if (msg.text.includes('file-service://') || msg.text.includes('sediment://')) {
        msg.text = await this.resolveFileServiceImages(host, msg.text)
      }
    }

    return {
      providerId: 'chatgpt',
      title: String(data.title || 'ChatGPT Conversation'),
      url: buildChatGptUrl(conversationId),
      remoteConversationId: conversationId,
      ...(currentModel ? { currentModel } : {}),
      messages,
    }
  }

  private async resolveFileServiceImages(
    host: NativeWebHost,
    rawText: string,
    opts?: {
      fallbackDomImageUrls?: string[]
      stagedPointerMap?: Map<string, string>
      session?: ChatGptSessionCache | null
    },
  ): Promise<string> {
    if (!rawText.includes('file-service://') && !rawText.includes('sediment://')) return rawText
    let out = rawText
    const pointerRe = /!\[([^\]]*)\]\(((?:file-service|sediment):\/\/([a-zA-Z0-9_-]+))\)/g
    const matches = [...out.matchAll(pointerRe)]
    const usedFallbacks = new Set<string>()
    let activeSession = opts?.session ?? null
    for (const match of matches) {
      const alt = match[1] || 'image'
      const fullPointer = match[2]
      const fileId = match[3]
      if (!fileId) continue
      const preStaged = opts?.stagedPointerMap?.get(fullPointer) || opts?.stagedPointerMap?.get(fileId)
      if (preStaged) {
        out = out.replace(match[0], `![${alt}](${preStaged})`)
        continue
      }
      let stagedUrl: string | null = null
      try {
        const { res: dlMeta, session: sess } = await this.fetchWithAuthRetry(
          host,
          `${CHATGPT_BACKEND}/files/${encodeURIComponent(fileId)}/download`,
          { method: 'GET', headers: { accept: 'application/json' }, timeoutMs: 10_000 },
        )
        activeSession = sess
        if (dlMeta.ok) {
          const info = JSON.parse(dlMeta.bodyText || '{}') as { download_url?: string }
          if (info.download_url) {
            stagedUrl = await this.stageChatGptImage(host, info.download_url, activeSession)
          }
        }
      } catch {
        // Best-effort download API lookup; continue to fallback paths.
      }
      if (!stagedUrl && opts?.fallbackDomImageUrls?.length) {
        const matchedDom =
          opts.fallbackDomImageUrls.find((u) => !usedFallbacks.has(u) && u.includes(fileId)) ??
          opts.fallbackDomImageUrls.find((u) => !usedFallbacks.has(u))
        if (matchedDom) {
          usedFallbacks.add(matchedDom)
          stagedUrl = await this.stageChatGptImage(host, matchedDom, activeSession)
        }
      }
      if (!stagedUrl) {
        try {
          stagedUrl = await this.stageChatGptImage(
            host,
            `${CHATGPT_BACKEND}/estuary/content?id=${encodeURIComponent(fileId)}`,
            activeSession,
          )
        } catch {
          // Best-effort estuary endpoint fallback.
        }
      }
      if (stagedUrl) {
        opts?.stagedPointerMap?.set(fullPointer, stagedUrl)
        opts?.stagedPointerMap?.set(fileId, stagedUrl)
        out = out.replace(match[0], `![${alt}](${stagedUrl})`)
      }
    }
    return out
  }

  private async uploadAttachments(
    host: NativeWebHost,
    attachments: NativeSendRequest['attachments'],
  ): Promise<Array<{ id: string; name: string; mimeType: string; size: number; isImage: boolean }>> {
    const uploaded: Array<{ id: string; name: string; mimeType: string; size: number; isImage: boolean }> = []
    for (const item of attachments) {
      const buf = await fs.readFile(item.path)
      const { res: initRes } = await this.fetchWithAuthRetry(host, `${CHATGPT_BACKEND}/files`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          file_name: item.name,
          file_size: buf.byteLength,
          use_case: item.isImage ? 'multimodal' : 'my_files',
        }),
        timeoutMs: 15000,
      })
      if (!initRes.ok) {
        throw new Error(`ChatGPT attachment upload init failed (HTTP ${initRes.status})`)
      }
      const initData = JSON.parse(initRes.bodyText || '{}') as { file_id?: string; upload_url?: string }
      if (!initData.file_id || !initData.upload_url) {
        throw new Error('ChatGPT did not return an attachment upload URL.')
      }
      // Never send ChatGPT Authorization/cookies to pre-signed third-party Blob upload_url!
      const putRes = await host.fetchInSession('chatgpt', initData.upload_url, {
        method: 'PUT',
        headers: {
          'x-ms-blob-type': 'BlockBlob',
          'content-type': item.mimeType || 'application/octet-stream',
        },
        body: new Uint8Array(buf),
        credentials: 'omit',
        timeoutMs: 30000,
      })
      if (!putRes.ok) {
        throw new Error(`ChatGPT attachment upload failed (HTTP ${putRes.status})`)
      }
      const { res: uploadedRes } = await this.fetchWithAuthRetry(
        host,
        `${CHATGPT_BACKEND}/files/${encodeURIComponent(initData.file_id)}/uploaded`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
          timeoutMs: 15000,
        },
      )
      if (!uploadedRes.ok) {
        throw new Error(`ChatGPT attachment confirmation failed (HTTP ${uploadedRes.status})`)
      }
      uploaded.push({
        id: initData.file_id,
        name: item.name,
        mimeType: item.mimeType,
        size: buf.byteLength,
        isImage: Boolean(item.isImage),
      })
    }
    return uploaded
  }

  async sendPrompt(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
  ): Promise<NativeSendResult> {
    const tracker = createMetricsTracker('chatgpt-backend-sse', `${CHATGPT_BACKEND}/conversation`)
    this.activeStreams += 1
    const viewKey = this.viewKey(req.characterId)

    let activeConversationId = req.newChat
      ? undefined
      : req.remoteConversationId || extractChatGptConversationId(req.sessionUrl)
    let fullText = ''
    let thinkingText = ''
    const toolCalls: ChatToolCall[] = []
    const citationMap = new Map<string, ChatCitation>()
    let researchState: ChatsResearchState | undefined
    let usingViewFallback = false

    const abortController = new AbortController()
    const onParentAbort = () => abortController.abort(req.signal.reason)
    if (req.signal.aborted) abortController.abort(req.signal.reason)
    else req.signal.addEventListener('abort', onParentAbort, { once: true })

    const registerStop = (getSession: () => ChatGptSessionCache | null) => {
      this.activeStops.set(req.characterId, async () => {
        abortController.abort(new Error('Stopped by user'))
        const sess = getSession()
        if (sess && activeConversationId) {
          await host
            .fetchInSession('chatgpt', `${CHATGPT_BACKEND}/stop_conversation`, {
              method: 'POST',
              headers: this.authHeaders(sess, { 'content-type': 'application/json' }),
              body: JSON.stringify({ conversation_id: activeConversationId }),
              timeoutMs: 5000,
            })
            .catch(() => {})
        }
        if (usingViewFallback) {
          await host
            .executeInView(
              viewKey,
              `(() => {
                const btn = document.querySelector('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]');
                btn?.click();
              })()`,
            )
            .catch(() => {})
        }
      })
    }

    try {
      let session = await this.resolveSession(host)
      if (!session) {
        tracker.setError('NATIVE_AUTH_REQUIRED')
        throw Object.assign(new Error(CHATGPT_AUTH_REQUIRED_MSG), {
          code: 'NATIVE_AUTH_REQUIRED',
          status: 401,
        })
      }
      registerStop(() => session)

      const requestedConnectors = resolveRequestedConnectors(req.prompt, req.connectors, req.composerSelections)
      const mapChatGptMentionLabel = (raw: string): string => {
        const norm = normalizeConnectorKey(raw)
        if (norm === 'djf-mac') return 'djf_mac'
        if (norm === 'djf-GPU') return 'djf_gpu'
        return raw.trim()
      }
      const seenAtCompact = new Set<string>()
      const requestedAtLabels: string[] = []
      for (const rawLabel of [
        ...(req.composerSelections ?? [])
          .filter((s) => s?.trigger === '@' && s.kind !== 'skill' && s.label?.trim())
          .map((s) => s.label.trim()),
        ...requestedConnectors,
      ]) {
        const mapped = mapChatGptMentionLabel(rawLabel)
        const compact = mapped.toLowerCase().replace(/[-_\s]+/g, '')
        if (!compact || seenAtCompact.has(compact)) continue
        seenAtCompact.add(compact)
        requestedAtLabels.push(mapped)
      }
      const tools = applySlashSelectionsToTools(req.tools, req.composerSelections)
      const tempChat = tools.includes('temp_chat')
      const deepResearch = tools.includes('deep_research')
      const webSearch = tools.includes('web_search')
      const thinkTool = tools.includes('think')
      const imageGen = tools.includes('image')
      const canvas = tools.includes('canvas')
      const matchedGizmoId = requestedAtLabels
        .map((lbl) => this.gizmoIdByName.get(normalizeConnectorKey(lbl).toLowerCase()))
        .find(Boolean)
      const needsOfficialViewForMentions = Boolean(
        !matchedGizmoId &&
          (requestedConnectors.length > 0 ||
            req.composerSelections?.some((s) => s?.trigger === '@' && s.kind !== 'skill')) &&
          typeof host.replaceFocusedTextInView === 'function' &&
          host.isAvailable(),
      )

      let parentMessageId: string = randomUUID()
      let wireAction: 'next' | 'variant' = 'next'
      const cachedParent =
        activeConversationId && !req.branchAction ? this.lastNodeByConversation.get(activeConversationId) : undefined
      if (cachedParent) {
        parentMessageId = cachedParent
      } else if (activeConversationId) {
        try {
          const { res: convRes, session: refreshed } = await this.fetchWithAuthRetry(
            host,
            `${CHATGPT_BACKEND}/conversation/${encodeURIComponent(activeConversationId)}`,
            { method: 'GET', headers: { accept: 'application/json' }, timeoutMs: 8000 },
          )
          session = refreshed
          if (convRes.ok) {
            const conv = JSON.parse(convRes.bodyText || '{}') as {
              current_node?: string
              mapping?: Record<
                string,
                {
                  id?: string
                  parent?: string | null
                  message?: { id?: string; author?: { role?: string }; content?: { parts?: unknown[] } } | null
                }
              >
            }
            if (conv.current_node) parentMessageId = conv.current_node

            // True in-place branching for chats.regenerate (action='variant') and chats.round-edit (earlier parent_message_id)
            if (req.branchAction && conv.mapping && conv.current_node) {
              const chain: Array<{ id: string; parent: string | null; role: string; text: string }> = []
              const visited = new Set<string>()
              let cur: string | null | undefined = conv.current_node
              while (cur && !visited.has(cur)) {
                visited.add(cur)
                const node:
                  | {
                      id?: string
                      parent?: string | null
                      message?: { id?: string; author?: { role?: string }; content?: { parts?: unknown[] } } | null
                    }
                  | undefined = conv.mapping[cur]
                if (!node) break
                const role = node.message?.author?.role || ''
                const parts: unknown[] = Array.isArray(node.message?.content?.parts) ? node.message!.content!.parts! : []
                const text = parts
                  .filter((p: unknown): p is string => typeof p === 'string')
                  .join('\n')
                  .trim()
                if (role === 'user' || role === 'assistant') {
                  chain.push({
                    id: node.message?.id || node.id || cur,
                    parent: node.parent ?? null,
                    role,
                    text,
                  })
                }
                cur = node.parent
              }
              chain.reverse()
              const userNodes = chain.filter((n) => n.role === 'user')
              const idx =
                typeof req.sourceRoundIndex === 'number' &&
                req.sourceRoundIndex >= 0 &&
                req.sourceRoundIndex < userNodes.length
                  ? req.sourceRoundIndex
                  : userNodes.length - 1
              const targetUser =
                (req.sourcePrompt
                  ? userNodes.find((n) => n.text === req.sourcePrompt?.trim())
                  : undefined) ?? userNodes[idx]
              if (targetUser) {
                if (req.branchAction === 'regenerate') {
                  wireAction = 'variant'
                  parentMessageId = targetUser.id
                } else if (req.branchAction === 'edit' && targetUser.parent) {
                  wireAction = 'next'
                  parentMessageId = targetUser.parent
                }
              }
            }
          }
        } catch {
          // Fall back to fresh parentMessageId.
        }
      }

      let uploadedFiles: Array<{ id: string; name: string; mimeType: string; size: number; isImage: boolean }> = []
      let uploadHitSentinel = false
      if (req.attachments.length > 0) {
        try {
          uploadedFiles = await this.uploadAttachments(host, req.attachments)
        } catch (err) {
          const msg = (err as Error)?.message || ''
          if (/HTTP (?:400|403|404|418|422|429)\b/.test(msg)) {
            uploadHitSentinel = true
          } else {
            throw err
          }
        }
      }
      const hasImages = uploadedFiles.some((f) => f.isImage)
      const messageContent = hasImages
        ? {
            content_type: 'multimodal_text',
            parts: [
              ...uploadedFiles
                .filter((f) => f.isImage)
                .map((f) => ({
                  content_type: 'image_asset_pointer',
                  asset_pointer: `file-service://${f.id}`,
                  size_bytes: f.size,
                })),
              ...(req.prompt ? [req.prompt] : []),
            ],
          }
        : {
            content_type: 'text',
            parts: [req.prompt],
          }

      const systemHints: string[] = []
      if (webSearch) systemHints.push('search')
      if (deepResearch) systemHints.push('research')
      if (imageGen) systemHints.push('picture_v2')
      if (canvas) systemHints.push('canvas')

      const payload: Record<string, any> = {
        action: wireAction,
        ...(wireAction === 'next'
          ? {
              messages: [
                {
                  id: randomUUID(),
                  author: { role: 'user' },
                  content: messageContent,
                  metadata: {
                    ...(uploadedFiles.length
                      ? {
                          attachments: uploadedFiles.map((f) => ({
                            id: f.id,
                            name: f.name,
                            mimeType: f.mimeType,
                            size: f.size,
                          })),
                        }
                      : {}),
                    ...(requestedConnectors.length ? { selected_connectors: requestedConnectors } : {}),
                  },
                },
              ],
            }
          : {}),
        parent_message_id: parentMessageId,
        model: this.resolveModelSlug(req.model),
        timezone_offset_min: new Date().getTimezoneOffset(),
        history_and_training_disabled: tempChat,
        conversation_mode: matchedGizmoId
          ? { kind: 'gizmo_interaction', gizmo_id: matchedGizmoId }
          : { kind: 'primary_assistant' },
        ...(activeConversationId ? { conversation_id: activeConversationId } : {}),
        ...(systemHints.length ? { system_hints: systemHints } : {}),
        ...(req.effort
          ? { reasoning_effort: req.effort.toLowerCase().replace(/\s+/g, '_') }
          : thinkTool
            ? { reasoning_effort: 'high' }
            : {}),
      }

      // Stateful ChatGPT delta_encoding: "v1" + legacy full-snapshot SSE accumulator
      let activeRole = 'assistant'
      let activeRecipient = 'all'
      let activeContentType = 'text'
      let activeMessageId = ''
      let activeToolName = ''
      let imageGenInputBuf = ''
      let lastPath = ''
      let lastOp = 'append'
      let imageGenState: ChatImageGenState | undefined
      let sawImageGenActivity = false
      let imageGenSeq = 0
      let lastPartialB64Sig = ''
      const generatedAssetPointers = new Set<string>()
      const stagedPointerMap = new Map<string, string>()
      const startedPreviewFetches = new Set<string>()
      const pendingImageTasks: Promise<void>[] = []

      const normalizeImageProgress = (raw: unknown): number | undefined => {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined
        if (raw > 0 && raw <= 1) return Math.max(1, Math.min(100, Math.round(raw * 100)))
        return Math.max(0, Math.min(100, Math.round(raw)))
      }

      const emitImageGenStatus = (patch: Partial<ChatImageGenState>) => {
        sawImageGenActivity = true
        const prev = imageGenState
        const nextProgress =
          patch.progress !== undefined
            ? prev?.progress !== undefined && patch.status !== 'done'
              ? Math.max(prev.progress, patch.progress)
              : patch.progress
            : prev?.progress
        const nextPreview = patch.previewUrl ?? prev?.previewUrl
        const nextStatus: ChatImageGenState['status'] =
          patch.status === 'done'
            ? 'done'
            : nextPreview
              ? 'partial'
              : patch.status ?? prev?.status ?? 'generating'
        const nextPrompt = patch.prompt ?? prev?.prompt
        const nextAspect = patch.aspectRatio ?? prev?.aspectRatio
        if (
          prev &&
          prev.status === nextStatus &&
          prev.progress === nextProgress &&
          prev.previewUrl === nextPreview &&
          prev.prompt === nextPrompt &&
          prev.aspectRatio === nextAspect
        ) {
          return
        }
        imageGenState = {
          status: nextStatus,
          ...(nextProgress !== undefined ? { progress: nextProgress } : {}),
          ...(nextPreview ? { previewUrl: nextPreview } : {}),
          ...(nextPrompt ? { prompt: nextPrompt } : {}),
          ...(nextAspect ? { aspectRatio: nextAspect } : {}),
        }
        callbacks.onStatus('provider_creating_image', {
          ...(thinkingText ? { thinkingText } : {}),
          ...(researchState ? { researchState } : {}),
          imageGen: imageGenState,
        })
      }

      const stagePartialBase64 = (b64: string, progress?: number, prompt?: string) => {
        const trimmed = b64.trim()
        if (trimmed.length < 64) return
        const sig = `${trimmed.length}:${trimmed.slice(0, 28)}:${trimmed.slice(-28)}`
        if (sig === lastPartialB64Sig) {
          if (progress !== undefined || prompt) emitImageGenStatus({ status: 'partial', progress, prompt })
          return
        }
        lastPartialB64Sig = sig
        const staged = stageNativeGeneratedImageData('chatgpt', trimmed)
        if (staged) {
          emitImageGenStatus({
            status: 'partial',
            progress: progress ?? Math.min(92, Math.max(25, (imageGenState?.progress ?? 15) + 18)),
            previewUrl: staged,
            ...(prompt ? { prompt } : {}),
          })
        } else {
          emitImageGenStatus({ status: 'generating', progress, prompt })
        }
      }

      const stageLivePreviewSource = (src: string, progress?: number, pointerKey?: string) => {
        const clean = src.trim()
        if (!clean) return
        if (clean.startsWith('data:image/')) {
          stagePartialBase64(clean, progress)
          return
        }
        if (!/^https?:\/\//i.test(clean) || startedPreviewFetches.has(clean)) return
        startedPreviewFetches.add(clean)
        const mySeq = ++imageGenSeq
        const task = this.stageChatGptImage(host, clean, session)
          .then((staged) => {
            if (!staged) return
            if (pointerKey) stagedPointerMap.set(pointerKey, staged)
            if (mySeq >= imageGenSeq || !imageGenState?.previewUrl) {
              emitImageGenStatus({
                status: 'partial',
                progress: progress ?? Math.min(95, Math.max(45, (imageGenState?.progress ?? 30) + 20)),
                previewUrl: staged,
              })
            }
          })
          .catch(() => {})
        pendingImageTasks.push(task)
      }

      const resolvePointerForPreview = (pointer: string, progress?: number) => {
        const clean = pointer.trim()
        const match = /^(?:file-service|sediment):\/\/([a-zA-Z0-9_-]+)$/.exec(clean)
        if (!match) return
        const fileId = match[1]
        generatedAssetPointers.add(clean)
        sawImageGenActivity = true
        const cached = stagedPointerMap.get(clean) || stagedPointerMap.get(fileId)
        if (cached) {
          emitImageGenStatus({ status: 'partial', progress: progress ?? 94, previewUrl: cached })
          return
        }
        if (startedPreviewFetches.has(clean)) return
        startedPreviewFetches.add(clean)
        emitImageGenStatus({
          status: imageGenState?.previewUrl ? 'partial' : 'generating',
          progress: progress ?? Math.max(imageGenState?.progress ?? 0, 72),
        })
        const mySeq = ++imageGenSeq
        const task = (async () => {
          let staged: string | null = null
          try {
            const { res: dlMeta, session: refreshedSess } = await this.fetchWithAuthRetry(
              host,
              `${CHATGPT_BACKEND}/files/${encodeURIComponent(fileId)}/download`,
              { method: 'GET', headers: { accept: 'application/json' }, timeoutMs: 10_000 },
            )
            session = refreshedSess
            if (dlMeta.ok) {
              const info = JSON.parse(dlMeta.bodyText || '{}') as { download_url?: string }
              if (info.download_url) {
                staged = await this.stageChatGptImage(host, info.download_url, session)
              }
            }
          } catch {
            // Fall through to estuary lookup.
          }
          if (!staged) {
            try {
              staged = await this.stageChatGptImage(
                host,
                `${CHATGPT_BACKEND}/estuary/content?id=${encodeURIComponent(fileId)}`,
                session,
              )
            } catch {
              // Best effort.
            }
          }
          if (staged) {
            stagedPointerMap.set(clean, staged)
            stagedPointerMap.set(fileId, staged)
            if (mySeq >= imageGenSeq || !imageGenState?.previewUrl) {
              emitImageGenStatus({
                status: 'partial',
                progress: progress ?? 94,
                previewUrl: staged,
              })
            }
          }
        })()
        pendingImageTasks.push(task)
      }

      const collectPointersFromValue = (val: unknown, progress?: number) => {
        if (!val) return
        if (Array.isArray(val)) {
          for (const item of val) collectPointersFromValue(item, progress)
          return
        }
        if (typeof val === 'object') {
          const obj = val as Record<string, any>
          if (obj.content_type === 'image_asset_pointer' && typeof obj.asset_pointer === 'string') {
            resolvePointerForPreview(obj.asset_pointer, progress)
          }
          if (Array.isArray(obj.parts)) {
            collectPointersFromValue(obj.parts, progress)
          }
        }
      }

      const inspectImageGenMetadata = (obj: Record<string, any> | undefined) => {
        if (!obj || typeof obj !== 'object') return
        const asyncMeta = obj.image_gen_async && typeof obj.image_gen_async === 'object' ? obj.image_gen_async : undefined
        const progress =
          normalizeImageProgress(obj.estimated_progress) ??
          normalizeImageProgress(obj.progress) ??
          normalizeImageProgress(asyncMeta?.estimated_progress) ??
          normalizeImageProgress(asyncMeta?.progress)
        const promptRaw =
          (typeof obj.image_gen_prompt === 'string' && obj.image_gen_prompt) ||
          (typeof obj.dalle?.prompt === 'string' && obj.dalle.prompt) ||
          (typeof asyncMeta?.prompt === 'string' && asyncMeta.prompt) ||
          undefined
        const prompt = promptRaw ? promptRaw.trim().slice(0, 240) : undefined
        const partialB64 =
          (typeof obj.partial_image_b64 === 'string' && obj.partial_image_b64) ||
          (typeof asyncMeta?.partial_image_b64 === 'string' && asyncMeta.partial_image_b64) ||
          undefined
        if (partialB64) {
          stagePartialBase64(partialB64, progress, prompt)
        }
        const partialList = Array.isArray(obj.partial_images)
          ? obj.partial_images
          : Array.isArray(asyncMeta?.partial_images)
            ? asyncMeta.partial_images
            : undefined
        if (partialList && partialList.length > 0) {
          const latest = partialList[partialList.length - 1]
          if (typeof latest === 'string') {
            if (/^https?:\/\//i.test(latest)) stageLivePreviewSource(latest, progress)
            else if (/^(?:file-service|sediment):\/\//i.test(latest)) resolvePointerForPreview(latest, progress)
            else stagePartialBase64(latest, progress, prompt)
          } else if (latest && typeof latest === 'object') {
            const pProg = normalizeImageProgress(latest.progress) ?? normalizeImageProgress(latest.estimated_progress) ?? progress
            const b64 = latest.b64_json || latest.partial_image_b64 || latest.image_b64 || latest.data
            const url = latest.url || latest.image_url
            const ptr = latest.asset_pointer
            if (typeof b64 === 'string') stagePartialBase64(b64, pProg, prompt)
            else if (typeof ptr === 'string') resolvePointerForPreview(ptr, pProg)
            else if (typeof url === 'string') stageLivePreviewSource(url, pProg)
          }
        }
        if (typeof asyncMeta?.asset_pointer === 'string') {
          resolvePointerForPreview(asyncMeta.asset_pointer, progress)
        } else if (typeof asyncMeta?.image_url === 'string') {
          stageLivePreviewSource(asyncMeta.image_url, progress)
        }
        if (
          !partialB64 &&
          !(partialList && partialList.length > 0) &&
          (progress !== undefined || prompt || asyncMeta || obj.image_gen_title || obj.dalle)
        ) {
          emitImageGenStatus({
            status: imageGenState?.previewUrl ? 'partial' : 'generating',
            ...(progress !== undefined ? { progress } : {}),
            ...(prompt ? { prompt } : {}),
          })
        }
      }

      const emitAnswerDelta = (delta: string) => {
        if (!delta) return
        tracker.markChunk()
        fullText += delta
        callbacks.onChunk(delta, fullText, {
          ...(thinkingText ? { thinkingText } : {}),
          ...(researchState ? { researchState } : {}),
          ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
          ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
        })
      }

      const emitThinkingDelta = (delta: string) => {
        if (!delta) return
        thinkingText += delta
        callbacks.onStatus('thinking', {
          thinkingText,
          ...(researchState ? { researchState } : {}),
        })
      }

      const absorbMetadata = (metadata: Record<string, any> | undefined) => {
        if (!metadata || typeof metadata !== 'object') return
        inspectImageGenMetadata(metadata)
        const newCites = extractCitationsFromMetadata(metadata)
        if (newCites.length) {
          for (const cite of newCites) citationMap.set(cite.url, cite)
          callbacks.onCitations?.([...citationMap.values()])
        }
        if (deepResearch && metadata.deep_research && typeof metadata.deep_research === 'object') {
          const stage = metadata.deep_research.stage || 'researching'
          researchState = {
            stage: stage === 'completed' ? 'completed' : stage === 'plan_ready' ? 'plan_ready' : 'researching',
            title: metadata.deep_research.title,
            sourcesCount: citationMap.size || undefined,
          }
        }
      }

      // Buffer delta_encoding: "v1" append chunks for partial_image_b64 before staging
      const partialB64Buffers = new Map<string, { data: string; dirty: boolean }>()

      const isCompleteBase64Image = (raw: string): boolean => {
        let payload = raw.trim()
        if (!payload) return false
        if (/^data:image\//i.test(payload)) {
          const idx = payload.indexOf('base64,')
          if (idx === -1) return false
          payload = payload.slice(idx + 7)
        }
        payload = payload.replace(/\s+/g, '')
        if (payload.length < 128) return false
        try {
          if (payload.startsWith('iVBOR')) {
            const tail = Buffer.from(payload.slice(-64), 'base64')
            return tail.includes(Buffer.from('IEND'))
          }
          if (payload.startsWith('/9j/')) {
            const tailStr = payload.slice(-32)
            const aligned = tailStr.slice(tailStr.length % 4)
            const tail = Buffer.from(aligned, 'base64')
            for (let i = tail.length - 1; i >= 1; i--) {
              if (tail[i - 1] === 0xff && tail[i] === 0xd9) return true
            }
            return false
          }
          if (payload.startsWith('UklGR')) {
            const head = Buffer.from(payload.slice(0, 16), 'base64')
            if (head.length >= 8) {
              const riffSize = head.readUInt32LE(4)
              const estBytes = Math.floor((payload.length * 3) / 4)
              return estBytes >= riffSize + 8
            }
          }
          if (payload.startsWith('R0lGOD')) {
            const tailStr = payload.slice(-16)
            const aligned = tailStr.slice(tailStr.length % 4)
            const tail = Buffer.from(aligned, 'base64')
            return tail.length > 0 && tail[tail.length - 1] === 0x3b
          }
        } catch {
          return false
        }
        return false
      }

      const flushPartialB64 = (targetPath?: string) => {
        if (targetPath !== undefined) {
          const entry = partialB64Buffers.get(targetPath)
          if (entry?.dirty && entry.data.trim().length >= 64) {
            entry.dirty = false
            stagePartialBase64(entry.data)
          }
          return
        }
        for (const entry of partialB64Buffers.values()) {
          if (entry.dirty && entry.data.trim().length >= 64) {
            entry.dirty = false
            stagePartialBase64(entry.data)
          }
        }
      }

      const applyV1Op = (path: string | undefined, op: string | undefined, value: any) => {
        // Detect new root message / conversation envelope BEFORE falling back to stale `lastPath`
        // (multi-message thinking turns like gpt-6-2-thinking emit user -> thoughts -> assistant
        // without repeating `p: ""` after prior `/message/status` or `/message/metadata` patches).
        const isRootMessageEnvelope =
          (path === undefined || path === '' || path === '/') &&
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          ('message' in value || 'conversation_id' in value)
        const p = isRootMessageEnvelope ? '' : path !== undefined ? path : lastPath
        const o = op !== undefined ? op : lastOp
        if (isRootMessageEnvelope) lastPath = ''
        else if (path !== undefined) lastPath = path
        if (op !== undefined) lastOp = op

        if (!p.includes('partial_image_b64') && partialB64Buffers.size > 0) {
          flushPartialB64()
        }

        // Root message initialization: { p: "", o: "add", v: { message: {...}, conversation_id: "..." } }
        if ((!p || p === '/') && value && typeof value === 'object') {
          partialB64Buffers.clear()
          if (typeof value.conversation_id === 'string' && value.conversation_id) {
            if (activeConversationId !== value.conversation_id) {
              activeConversationId = value.conversation_id
              callbacks.onConversationUrl?.(buildChatGptUrl(activeConversationId), activeConversationId)
            }
          }
          if (value.message && typeof value.message === 'object') {
            const msg = value.message
            activeRole = String(msg?.author?.role || 'assistant')
            activeRecipient = String(msg?.recipient || 'all')
            activeContentType = String(msg?.content?.content_type || 'text')
            activeMessageId = String(msg?.id || '')
            activeToolName = String(msg?.author?.name || activeRecipient || '')
            imageGenInputBuf = ''
            absorbMetadata(msg.metadata)
            const isImgTool = isImageGenToolName(activeToolName)
            const { text, thinking } = extractTextFromChatGptContent(msg.content)
            if (isImgTool || activeContentType === 'multimodal_text') {
              const parsedPrompt = isImgTool && activeRole !== 'tool' && text ? extractImageGenPromptFromInput(text) : undefined
              emitImageGenStatus({
                status: imageGenState?.previewUrl ? 'partial' : 'generating',
                progress: imageGenState?.progress ?? 8,
                ...(parsedPrompt ? { prompt: parsedPrompt } : {}),
              })
            }
            collectPointersFromValue(msg.content?.parts, 94)
            if (
              (activeRole === 'tool' || (activeRole === 'assistant' && activeRecipient !== 'all')) &&
              !isImgTool &&
              activeContentType !== 'multimodal_text'
            ) {
              const name = String(msg?.author?.name || activeRecipient || 'tool')
              const existing = toolCalls.find((t) => t.id === activeMessageId)
              if (!existing) {
                toolCalls.push({ id: activeMessageId || randomUUID(), name, status: 'running' })
                callbacks.onToolCall?.([...toolCalls])
              }
            }
            if (thinking) emitThinkingDelta(computeDelta(thinkingText, thinking))
            if (text && activeRole === 'assistant' && activeRecipient === 'all' && activeContentType !== 'thoughts') {
              emitAnswerDelta(computeDelta(fullText, text))
            }
          }
          return
        }

        if (p === '/conversation_id' && typeof value === 'string' && value) {
          if (activeConversationId !== value) {
            activeConversationId = value
            callbacks.onConversationUrl?.(buildChatGptUrl(activeConversationId), activeConversationId)
          }
          return
        }

        if (p.startsWith('/message/metadata')) {
          if (p === '/message/metadata' && value && typeof value === 'object') {
            absorbMetadata(value)
          } else if (p.includes('partial_image_b64')) {
            if (typeof value === 'string') {
              if (o === 'append') {
                const prev = partialB64Buffers.get(p)?.data ?? ''
                const combined = prev + value
                partialB64Buffers.set(p, { data: combined, dirty: true })
                if (isCompleteBase64Image(combined)) {
                  flushPartialB64(p)
                }
              } else {
                partialB64Buffers.set(p, { data: value, dirty: true })
                if (isCompleteBase64Image(value)) {
                  flushPartialB64(p)
                }
              }
            }
          } else if (p.includes('partial_images')) {
            inspectImageGenMetadata({ partial_images: Array.isArray(value) ? value : [value] })
          } else if (p.includes('estimated_progress') || p.endsWith('/progress')) {
            const prog = normalizeImageProgress(value)
            if (prog !== undefined) {
              emitImageGenStatus({ status: imageGenState?.previewUrl ? 'partial' : 'generating', progress: prog })
            }
          } else if (p.includes('image_gen')) {
            if (value && typeof value === 'object') inspectImageGenMetadata({ image_gen_async: value })
            else if (typeof value === 'string' && p.includes('prompt')) emitImageGenStatus({ prompt: value.slice(0, 240) })
          } else if (p.includes('content_references') || p.includes('citations')) {
            const items = Array.isArray(value) ? value : [value]
            absorbMetadata(p.includes('content_references') ? { content_references: items } : { citations: items })
          } else if (p.includes('deep_research') && value && typeof value === 'object') {
            absorbMetadata({ deep_research: value })
          }
          return
        }

        // Never let sticky activeContentType === 'thoughts' hijack explicit /message/content/parts paths!
        if (
          p.includes('/message/content/thoughts') ||
          (activeContentType === 'thoughts' && !p.includes('/message/content/parts'))
        ) {
          if (typeof value === 'string') {
            emitThinkingDelta(value)
          } else if (value && typeof value === 'object') {
            const chunk = [value.summary, value.content].filter(Boolean).join('\n')
            if (chunk) emitThinkingDelta(thinkingText ? `\n${chunk}` : chunk)
          }
          return
        }

        // Route tool calls / non-"all" recipient code/search payloads into toolCalls, NEVER fullText!
        if (activeRole === 'tool' || (activeRole === 'assistant' && activeRecipient !== 'all')) {
          if (p.includes('/message/content/parts') && value && typeof value === 'object') {
            collectPointersFromValue(value, 94)
          }
          if (isImageGenToolName(activeToolName) || activeContentType === 'multimodal_text') {
            if (typeof value === 'string' && value && activeRole !== 'tool') {
              imageGenInputBuf = `${imageGenInputBuf}${value}`.slice(0, 600)
              const parsedPrompt = extractImageGenPromptFromInput(imageGenInputBuf)
              if (parsedPrompt) emitImageGenStatus({ prompt: parsedPrompt })
            }
            return
          }
          if (typeof value === 'string' && value) {
            const existing = toolCalls.find((t) => t.id === activeMessageId) ?? toolCalls.at(-1)
            if (existing) {
              if (activeRole === 'tool') existing.output = `${existing.output || ''}${value}`.slice(0, 600)
              else existing.input = `${existing.input || ''}${value}`.slice(0, 400)
              callbacks.onToolCall?.([...toolCalls])
            }
          }
          return
        }

        if (activeRole === 'assistant' && (p.includes('/message/content/parts') || p === '/message/content/text')) {
          if (typeof value === 'string') {
            if (o === 'replace') emitAnswerDelta(computeDelta(fullText, value))
            else emitAnswerDelta(value)
          } else if (Array.isArray(value)) {
            collectPointersFromValue(value, 94)
            const joined = value.filter((x) => typeof x === 'string').join('')
            if (joined) emitAnswerDelta(computeDelta(fullText, joined))
          } else if (value && typeof value === 'object') {
            collectPointersFromValue(value, 94)
          }
        }
      }

      const handleSsePayload = (raw: string) => {
        if (!raw || raw === '[DONE]') {
          flushPartialB64()
          return
        }
        let parsed: any
        try {
          parsed = JSON.parse(raw)
        } catch {
          return
        }
        // Ignore primitive JSON SSE frames such as `event: delta_encoding` -> `data: "v1"`.
        if (!parsed || typeof parsed !== 'object') {
          return
        }
        if (typeof parsed.conversation_id === 'string' && parsed.conversation_id) {
          if (activeConversationId !== parsed.conversation_id) {
            activeConversationId = parsed.conversation_id
            callbacks.onConversationUrl?.(buildChatGptUrl(activeConversationId), activeConversationId)
          }
        }

        // Modern ChatGPT delta_encoding: "v1" frames
        if ('v' in parsed && !('message' in parsed)) {
          if (parsed.o === 'patch' && Array.isArray(parsed.v)) {
            for (const patch of parsed.v) {
              if (patch && typeof patch === 'object') {
                applyV1Op(
                  typeof patch.p === 'string' ? patch.p : undefined,
                  typeof patch.o === 'string' ? patch.o : undefined,
                  patch.v,
                )
              }
            }
            return
          }
          if (Array.isArray(parsed.v) && parsed.p === undefined && parsed.o === undefined) {
            for (const patch of parsed.v) {
              if (patch && typeof patch === 'object') {
                applyV1Op(
                  typeof patch.p === 'string' ? patch.p : undefined,
                  typeof patch.o === 'string' ? patch.o : undefined,
                  patch.v,
                )
              }
            }
            return
          }
          const explicitPath =
            typeof parsed.p === 'string'
              ? parsed.p
              : parsed.v && typeof parsed.v === 'object' && ('message' in parsed.v || 'conversation_id' in parsed.v)
                ? ''
                : undefined
          applyV1Op(
            explicitPath,
            typeof parsed.o === 'string' ? parsed.o : undefined,
            parsed.v,
          )
          return
        }

        // Legacy full-snapshot SSE frames
        const msg = parsed.message
        if (!msg) return
        const role = msg?.author?.role
        const recipient = String(msg?.recipient || 'all')
        absorbMetadata(msg.metadata)
        collectPointersFromValue(msg.content?.parts, 94)
        if (role === 'tool' || (role === 'assistant' && recipient !== 'all')) {
          const toolName = String(msg?.author?.name || recipient || 'tool')
          const isImgTool = isImageGenToolName(toolName)
          const { text: toolOut } = extractTextFromChatGptContent(msg.content)
          if (isImgTool || msg?.content?.content_type === 'multimodal_text') {
            const parsedPrompt = isImgTool && role !== 'tool' && toolOut ? extractImageGenPromptFromInput(toolOut) : undefined
            emitImageGenStatus({
              status: imageGenState?.previewUrl ? 'partial' : 'generating',
              progress: imageGenState?.progress ?? 12,
              ...(parsedPrompt ? { prompt: parsedPrompt } : {}),
            })
            return
          }
          const existing = toolCalls.find((t) => t.id === msg.id)
          if (existing) {
            existing.status = role === 'tool' ? 'done' : 'running'
            if (toolOut) {
              if (role === 'tool') existing.output = toolOut.slice(0, 600)
              else existing.input = toolOut.slice(0, 400)
            }
          } else {
            toolCalls.push({
              id: String(msg.id || randomUUID()),
              name: toolName,
              status: role === 'tool' ? 'done' : 'running',
              ...(toolOut ? (role === 'tool' ? { output: toolOut.slice(0, 600) } : { input: toolOut.slice(0, 400) }) : {}),
            })
          }
          callbacks.onToolCall?.([...toolCalls])
          return
        }
        if (role !== 'assistant') return
        if (msg?.content?.content_type === 'multimodal_text') {
          emitImageGenStatus({
            status: imageGenState?.previewUrl ? 'partial' : 'generating',
            progress: imageGenState?.progress ?? 20,
          })
        }

        const { text, thinking } = extractTextFromChatGptContent(msg.content)
        if (typeof msg.id === 'string' && msg.id) activeMessageId = msg.id
        if (thinking && thinking !== thinkingText) {
          emitThinkingDelta(computeDelta(thinkingText, thinking))
        }
        if (text && text !== fullText) {
          emitAnswerDelta(computeDelta(fullText, text))
        }
      }

      const executeStream = async (sess: ChatGptSessionCache) => {
        const parser = createSseParser((data) => handleSsePayload(data))
        const slot = await beginVendorSendSlot('chatgpt', req.signal)
        try {
          const meta = await host.streamFetchInSession(
            'chatgpt',
            `${CHATGPT_BACKEND}/conversation`,
            {
              method: 'POST',
              headers: this.authHeaders(sess, {
                'content-type': 'application/json',
                accept: 'text/event-stream',
              }),
              body: JSON.stringify(payload),
              timeoutMs: deepResearch ? 900_000 : 180_000,
              onResponseHeaders: () => slot.release(),
            },
            (chunk) => {
              slot.release()
              parser.push(chunk)
            },
            abortController.signal,
          )
          parser.end()
          flushPartialB64()
          return meta
        } finally {
          slot.release()
        }
      }

      callbacks.onStatus('waiting_reply')
      const skipDirectForSentinel =
        uploadHitSentinel || needsOfficialViewForMentions || Date.now() < this.preferOfficialViewUntil
      let meta = skipDirectForSentinel
        ? { ok: false, status: 403, statusText: 'Forbidden', url: `${CHATGPT_BACKEND}/conversation`, headers: {} }
        : await executeStream(session)

      // Single-retry 401 refresh if direct stream rejected stale Bearer token
      if (meta.status === 401 && !fullText) {
        this.sessionCache = null
        const refreshed = await this.resolveSession(host, true)
        if (!refreshed) {
          throw Object.assign(new Error(CHATGPT_AUTH_REQUIRED_MSG), {
            code: 'NATIVE_AUTH_REQUIRED',
            status: 401,
          })
        }
        session = refreshed
        meta = await executeStream(session)
      }
      tracker.setStatus(meta.status)

      // If ChatGPT requires its official Sentinel runtime headers, execute through the genuine
      // in-app WebContentsView with a live network tap (never spoofing anti-bot checks!).
      let viewTapStatus: number | undefined
      let interactiveActions: ChatInteractiveAction[] = []
      let nativeSelections: string[] = matchedGizmoId ? [...requestedAtLabels] : []
      let viewImageUrls: string[] = []
      const shouldFallbackToOfficialView =
        !fullText &&
        !sawImageGenActivity &&
        generatedAssetPointers.size === 0 &&
        ((!meta.ok && SENTINEL_FALLBACK_STATUSES.has(meta.status)) || (meta.ok && !abortController.signal.aborted))
      if (shouldFallbackToOfficialView) {
        if (!meta.ok && !uploadHitSentinel && !needsOfficialViewForMentions) {
          this.preferOfficialViewUntil = Date.now() + 10 * 60_000
        }
        usingViewFallback = true
        tracker.markFallback()
        const viewMeta = await this.sendViaOfficialView(
          host,
          viewKey,
          { ...req, tools },
          activeConversationId,
          requestedAtLabels,
          abortController.signal,
          handleSsePayload,
          {
            onText: (nextText) => {
              if (nextText && nextText !== fullText) {
                emitAnswerDelta(computeDelta(fullText, nextText))
              }
            },
            onThinking: (nextThinking) => {
              if (nextThinking && nextThinking !== thinkingText) {
                thinkingText = nextThinking
                callbacks.onStatus('thinking', { thinkingText })
              }
            },
            onToolCalls: (nextTools) => {
              if (nextTools.length) {
                toolCalls.length = 0
                toolCalls.push(...nextTools)
                callbacks.onToolCall?.([...toolCalls])
              }
            },
            onUrl: (url) => {
              const cid = extractChatGptConversationId(url)
              if (cid) activeConversationId = cid
              callbacks.onConversationUrl?.(url, cid)
            },
            onStatus: (status) => {
              viewTapStatus = status
              tracker.setStatus(status)
            },
            onImageGen: (patch) => {
              emitImageGenStatus(patch)
            },
            onLiveDomImage: (src, isPartial) => {
              stageLivePreviewSource(src, isPartial ? undefined : 95)
            },
            hasText: () => fullText.length > 0,
            hasImage: () => sawImageGenActivity || generatedAssetPointers.size > 0 || stagedPointerMap.size > 0,
            getTextLength: () => fullText.length,
          },
        )
        if (viewMeta.confirmedMentions.length) nativeSelections = viewMeta.confirmedMentions
        if (viewMeta.interactiveActions.length) interactiveActions = viewMeta.interactiveActions
        if (viewMeta.imageUrls.length) viewImageUrls = viewMeta.imageUrls
      } else if (!meta.ok && !fullText && !sawImageGenActivity && generatedAssetPointers.size === 0) {
        if (meta.status === 401) {
          this.sessionCache = null
          throw Object.assign(new Error(CHATGPT_AUTH_REQUIRED_MSG), {
            code: 'NATIVE_AUTH_REQUIRED',
            status: 401,
          })
        }
        throw new Error(`ChatGPT request failed (HTTP ${meta.status})`)
      }

      flushPartialB64()

      for (const tc of toolCalls) {
        if (tc.status === 'running') tc.status = 'done'
      }

      if (pendingImageTasks.length > 0) {
        await Promise.allSettled(pendingImageTasks)
      }

      // Include any generated image_asset_pointer from tool/assistant messages not already embedded in fullText
      if (generatedAssetPointers.size > 0) {
        const missingPointers: string[] = []
        for (const pointer of generatedAssetPointers) {
          const preStaged = stagedPointerMap.get(pointer)
          if (fullText.includes(pointer) || (preStaged && fullText.includes(preStaged))) continue
          missingPointers.push(`![image](${preStaged || pointer})`)
        }
        if (missingPointers.length) {
          const addition = `${fullText ? '\n\n' : ''}${missingPointers.join('\n\n')}`
          fullText += addition
        }
      }

      // Resolve any ChatGPT `file-service://` or `sediment://` image pointers to locally staged `/api/chats-attachments/...` URLs
      if (fullText.includes('file-service://') || fullText.includes('sediment://')) {
        fullText = await this.resolveFileServiceImages(host, fullText, {
          fallbackDomImageUrls: viewImageUrls,
          stagedPointerMap,
          session,
        })
      }

      // Stage any final DOM-captured generated images not already embedded via pointer resolution
      if (viewImageUrls.length > 0) {
        const stagedMd: string[] = []
        let lastFinalStaged: string | undefined
        for (const imgUrl of viewImageUrls) {
          const alreadyResolved = [...stagedPointerMap.entries()].some(
            ([key, val]) => (key === imgUrl || imgUrl.includes(key)) && fullText.includes(val),
          )
          if (alreadyResolved) continue
          const staged = await this.stageChatGptImage(host, imgUrl, session)
          if (staged && !fullText.includes(staged)) {
            stagedMd.push(`![image](${staged})`)
            lastFinalStaged = staged
          }
        }
        if (stagedMd.length) {
          const addition = `${fullText ? '\n\n' : ''}${stagedMd.join('\n\n')}`
          fullText += addition
          callbacks.onChunk(addition, fullText, {
            ...(thinkingText ? { thinkingText } : {}),
            ...(researchState ? { researchState } : {}),
            ...(lastFinalStaged ? { imageGen: { status: 'done', progress: 100, previewUrl: lastFinalStaged } } : {}),
            ...(interactiveActions.length ? { interactiveActions } : {}),
            ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
            ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
          })
        }
      } else if (sawImageGenActivity && fullText.includes('/api/chats-attachments/')) {
        const lastImg = [...stagedPointerMap.values()].at(-1)
        callbacks.onChunk('', fullText, {
          ...(thinkingText ? { thinkingText } : {}),
          ...(researchState ? { researchState } : {}),
          imageGen: { status: 'done', progress: 100, ...(lastImg ? { previewUrl: lastImg } : {}) },
          ...(interactiveActions.length ? { interactiveActions } : {}),
          ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
          ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
        })
      }

      // If interactive buttons include a Deep Research confirmation button, surface plan_ready cleanly too!
      if (interactiveActions.some((a) => a.kind === 'confirm_research') && researchState?.stage !== 'plan_ready') {
        researchState = {
          ...(researchState ?? {}),
          stage: 'plan_ready',
          canConfirm: true,
          planSummary: fullText.slice(0, 500),
        }
      }

      if (activeConversationId && activeMessageId) {
        if (this.lastNodeByConversation.size > 200) {
          const oldest = this.lastNodeByConversation.keys().next().value
          if (oldest) this.lastNodeByConversation.delete(oldest)
        }
        this.lastNodeByConversation.set(activeConversationId, activeMessageId)
      }
      if (usingViewFallback && viewTapStatus === undefined && fullText) {
        tracker.setStatus(200)
      }
      const metrics = tracker.finish()
      if (usingViewFallback) {
        metrics.endpoint = 'webview-sse'
      }
      this.lastMetrics = metrics
      this.lastUpdatedAt = new Date().toISOString()

      return {
        fullText,
        currentUrl: buildChatGptUrl(activeConversationId),
        ...(activeConversationId ? { remoteConversationId: activeConversationId } : {}),
        ...(thinkingText ? { thinkingText } : {}),
        ...(researchState ? { researchState } : {}),
        ...(interactiveActions.length ? { interactiveActions } : {}),
        ...(nativeSelections.length ? { nativeSelections } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
        protocolMetrics: metrics,
      }
    } finally {
      req.signal.removeEventListener('abort', onParentAbort)
      this.activeStreams = Math.max(0, this.activeStreams - 1)
      this.activeStops.delete(req.characterId)
    }
  }

  private async sendViaOfficialView(
    host: NativeWebHost,
    viewKey: string,
    req: NativeSendRequest,
    conversationId: string | undefined,
    requestedMentions: string[],
    signal: AbortSignal,
    onSseData: (raw: string) => void,
    sink: {
      onText: (text: string) => void
      onThinking?: (thinking: string) => void
      onToolCalls?: (tools: ChatToolCall[]) => void
      onUrl: (url: string) => void
      onStatus?: (status: number) => void
      onImageGen?: (patch: Partial<ChatImageGenState>) => void
      onLiveDomImage?: (src: string, isPartial: boolean) => void
      hasText: () => boolean
      hasImage?: () => boolean
      getTextLength: () => number
    },
  ): Promise<{ confirmedMentions: string[]; interactiveActions: ChatInteractiveAction[]; imageUrls: string[] }> {
    const targetUrl = buildChatGptUrl(conversationId)
    await host.ensureView(viewKey, 'chatgpt', targetUrl)

    let streamFinished = false
    let sawExplicitDone = false
    let streamFinishedAt = 0
    let receivedStreamChunks = false
    let activeChunkReqId: string | undefined
    const isMainConversationStreamUrl = (rawUrl: string): boolean => {
      try {
        const pathname = new URL(rawUrl).pathname.replace(/\/+$/, '')
        return pathname === '/backend-api/f/conversation' || pathname === '/backend-api/conversation'
      } catch {
        return /\/backend-api\/(?:f\/)?conversation(?:\?|$)/.test(rawUrl)
      }
    }
    const markStreamFinished = (explicitDone = false) => {
      if (explicitDone) sawExplicitDone = true
      if (!streamFinished) {
        streamFinished = true
        streamFinishedAt = Date.now()
      }
    }
    const tapSseParser = createSseParser((data) => {
      if (data === '[DONE]') {
        onSseData('[DONE]')
        markStreamFinished(true)
        return
      }
      receivedStreamChunks = true
      onSseData(data)
    })

    let removeTap = await host.installNetworkTap(
      viewKey,
      { urlPatterns: ['/backend-api/f/conversation', '/backend-api/conversation'], methods: ['POST'] },
      (ev) => {
        if (!ev.url || !isMainConversationStreamUrl(ev.url)) return
        const piece = ev.chunk || ev.bodySnippet
        if (ev.kind === 'response' && ev.status) {
          sink.onStatus?.(ev.status)
        } else if (ev.kind === 'chunk' && typeof piece === 'string' && piece) {
          if (ev.requestId) activeChunkReqId = ev.requestId
          // If a new follow-up/resumed POST stream begins after an earlier short one finished, re-open tracking.
          if (streamFinished && !sawExplicitDone) {
            streamFinished = false
            streamFinishedAt = 0
          }
          tapSseParser.push(piece)
        } else if (ev.kind === 'finished' || ev.kind === 'failed' || ev.kind === 'error') {
          // Only finish for the SAME requestId that actually delivered SSE chunks (never let an unrelated
          // CDP Network.loadingFinished or aborted sibling POST cut off the live fetch stream mid-sentence!).
          if (activeChunkReqId) {
            if (ev.requestId && ev.requestId !== activeChunkReqId) return
          } else if (ev.requestId && !ev.requestId.startsWith('ft_') && !ev.requestId.startsWith('xhr_')) {
            return
          }
          tapSseParser.end()
          markStreamFinished(false)
        }
      },
    )

    try {
      const stagedFiles = await Promise.all(
        req.attachments.map(async (item) => ({
          name: item.name,
          mimeType: item.mimeType || 'application/octet-stream',
          base64: (await fs.readFile(item.path)).toString('base64'),
        })),
      )
      // Resolve imported raw model slugs (e.g. "gpt-6-2-thinking") to their human display name too
      // so the live ChatGPT model switcher matches cleanly without opening & failing a Radix dropdown.
      const requestedModelRaw = String(req.model || '').trim()
      const matchedModelOption = requestedModelRaw
        ? this.cachedModels?.models.find(
            (m) =>
              m.id.toLowerCase() === requestedModelRaw.toLowerCase() ||
              m.name.toLowerCase() === requestedModelRaw.toLowerCase(),
          )
        : undefined
      const wantModelCandidates = [
        ...new Set(
          [requestedModelRaw, matchedModelOption?.name, matchedModelOption?.id]
            .filter((s): s is string => Boolean(s && s.trim()))
            .map((s) => s.trim()),
        ),
      ]
      const prepareScript = `(async () => {
          const wantModel = ${JSON.stringify(matchedModelOption?.name || requestedModelRaw)};
          const wantModelCandidates = ${JSON.stringify(wantModelCandidates)};
          const wantEffort = ${JSON.stringify(req.effort || '')};
          const wantTools = ${JSON.stringify(req.tools ?? [])};
          const files = ${JSON.stringify(stagedFiles)};
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const isVisible = node => {
            if (!node) return false;
            const r = node.getBoundingClientRect();
            const st = getComputedStyle(node);
            return (r.width > 0 && r.height > 0) && st.visibility !== 'hidden' && st.display !== 'none';
          };
          const isInsideTurn = node => Boolean(
            node && node.closest('article[data-testid^="conversation-turn-"], section[data-turn], [data-message-author-role], [data-turn]')
          );
          const normModel = s => String(s || '').toLowerCase().replace(/chatgpt/g, 'gpt').replace(/[^a-z0-9]+/g, ' ').trim();
          const wantProModel = wantModelCandidates.some((cand) => /\\bpro\\b/i.test(normModel(cand)));
          const modelMatches = (labelText) => {
            const hay = normModel(labelText);
            if (!hay) return false;
            if (!wantProModel && /\\bpro\\b/i.test(hay)) return false;
            return wantModelCandidates.some((cand) => {
              const needle = normModel(cand);
              if (!needle) return false;
              const compactNeedle = needle.replace(/^gpt\\s+/, '');
              const baseNeedle = needle.replace(/\\s+(?:thinking|instant|reasoning)$/, '').trim();
              const compactBase = baseNeedle.replace(/^gpt\\s+/, '').trim();
              return (
                hay.includes(needle) ||
                (compactNeedle.length >= 3 && hay.includes(compactNeedle)) ||
                (baseNeedle.length >= 5 && hay.includes(baseNeedle)) ||
                (compactBase.length >= 3 && (hay === compactBase || hay === 'gpt ' + compactBase || hay.startsWith('gpt ' + compactBase + ' ')))
              );
            });
          };
          const openRadixTrigger = async (btn) => {
            if (!btn) return;
            const r = btn.getBoundingClientRect();
            const opts = { bubbles: true, composed: true, cancelable: true, isPrimary: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerType: 'mouse' };
            try { btn.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch {}
            try { btn.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
            try { btn.click(); } catch {}
            await sleep(240);
          };
          const getTurnContainers = () => {
            const articles = document.querySelectorAll('article[data-testid^="conversation-turn-"]');
            if (articles.length > 0) return [...articles];
            return [...document.querySelectorAll('section[data-turn]')];
          };
          const getAssistantTurns = () => {
            const primary = document.querySelectorAll('article[data-testid^="conversation-turn-"] [data-message-author-role="assistant"], section[data-turn="assistant"] [data-message-author-role="assistant"]');
            if (primary.length > 0) return [...primary];
            const byRole = document.querySelectorAll('[data-message-author-role="assistant"]');
            if (byRole.length > 0) return [...byRole];
            return [...document.querySelectorAll('section[data-turn="assistant"], [data-turn="assistant"]')];
          };
          const extractTurnText = (node) => {
            if (!node) return '';
            const mds = [...node.querySelectorAll('.markdown')];
            if (mds.length > 0) {
              return mds.map((m) => (m.innerText || '').trim()).filter(Boolean).join('\\n\\n').trim();
            }
            return (node.innerText || '').trim();
          };
          const findInput = () => {
            for (const sel of [
              'div.ProseMirror[role="textbox"][contenteditable="true"]',
              '#prompt-textarea[contenteditable="true"]',
              'div.ProseMirror[contenteditable="true"]',
              '#prompt-textarea',
              'textarea[data-id="root"]',
            ]) {
              for (const node of document.querySelectorAll(sel)) {
                if (isVisible(node)) return node;
              }
            }
            return null;
          };
          const detectBlocker = () => {
            const href = String(location.href || '');
            const title = String(document.title || '');
            if (/\\/auth\\/login|auth0\\.openai\\.com/i.test(href)) {
              return 'ChatGPT sign-in required. Sign in inside the app first.';
            }
            if (/just a moment|attention required|verify you are human/i.test(title)) {
              return 'ChatGPT security verification is required in the web view.';
            }
            const bodyHead = (document.body?.innerText || '').slice(0, 1200);
            if (/unable to load conversation|conversation not found|a temporary limit is preventing this chat from loading/i.test(bodyHead)) {
              return 'ChatGPT could not load this imported conversation. Open Web View to inspect or start a new chat.';
            }
            return '';
          };
          const initialBlocker = detectBlocker();
          if (initialBlocker) return { ok: false, error: initialBlocker, url: location.href };
          // If the previous turn just finished SSE [DONE], briefly wait for React to swap Stop -> idle composer
          for (let i = 0; i < 20; i++) {
            const stopVis = [...document.querySelectorAll('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]')]
              .some((b) => isVisible(b) && !isInsideTurn(b));
            if (!stopVis) break;
            await sleep(150);
          }
          let el = findInput();
          for (let i = 0; !el && i < 40; i++) {
            const blocker = detectBlocker();
            if (blocker) return { ok: false, error: blocker, url: location.href };
            await sleep(150);
            el = findInput();
          }
          if (!el) return { ok: false, error: 'ChatGPT input is not ready. Check sign-in status in the web view.' };

          // Best-effort apply model / effort / tools when live view is ready
          let menuMayBeOpen = false;
          try {
            const tempBtn = document.querySelector('button[aria-label*="Temporary" i], button[aria-label*="临时" i]');
            if (isVisible(tempBtn)) {
              const tempOn = tempBtn.getAttribute('aria-pressed') === 'true';
              const wantTemp = wantTools.includes('temp_chat');
              if (wantTemp !== tempOn) {
                tempBtn.click();
                await sleep(200);
              }
            }
            const effNorm = wantEffort ? wantEffort.toLowerCase().replace(/_/g, ' ').trim() : '';
            const wantProEffort = effNorm === 'pro';
            const effTokens =
              effNorm === 'extra high'
                ? ['extra high', 'extra_high', '极高']
                : effNorm === 'high'
                  ? ['high', '高']
                  : effNorm === 'medium'
                    ? ['medium', '标准', '中']
                    : effNorm === 'low' || effNorm === 'instant'
                      ? ['instant', 'low', 'light', '即时', '低']
                      : effNorm
                        ? [effNorm]
                        : [];
            const matchesEffortText = (txt) => {
              const low = String(txt || '').toLowerCase().replace(/_/g, ' ').trim();
              if (!low) return false;
              if (!wantProEffort && /\\bpro\\b/i.test(low)) return false;
              if (effNorm === 'high' && (low.includes('extra high') || low.includes('极高'))) return false;
              return effTokens.some((tok) => low.includes(tok));
            };
            const applyEffortInOpenPopover = async () => {
              if (!effNorm) return false;
              const opt = [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"]')]
                .find((b) => isVisible(b) && matchesEffortText(b.innerText || b.getAttribute('aria-label') || ''));
              if (opt) {
                opt.click();
                await sleep(200);
                return true;
              }
              const slider = [...document.querySelectorAll('[role="slider"], input[type="range"]')].find(isVisible);
              if (!slider) return false;
              const min = Number(slider.getAttribute('aria-valuemin') ?? slider.min ?? 0);
              const max = Number(slider.getAttribute('aria-valuemax') ?? slider.max ?? 4);
              if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return false;
              const isVertical = slider.getAttribute('aria-orientation') === 'vertical';
              const sliderBox = slider.closest('[role="menu"], [role="dialog"], [data-radix-popper-content-wrapper], [role="group"]') || slider.parentElement;
              const readSliderLabel = () => {
                const vt = (slider.getAttribute('aria-valuetext') || '').trim();
                if (vt && !/^\\d+$/.test(vt)) return vt;
                if (sliderBox) {
                  const effortLabelRe = /^(?:instant|low|light|standard|medium|high|extra\\s*high|extended|pro|即时|低|中|高|极高|标准)$/i;
                  for (const n of sliderBox.querySelectorAll('span, div, p')) {
                    if (!isVisible(n) || n.children.length > 1) continue;
                    const t = (n.innerText || '').trim();
                    if (t && t.length <= 24 && effortLabelRe.test(t)) return t;
                  }
                }
                return '';
              };
              const moveTo = async (targetVal) => {
                slider.focus?.();
                if (slider.tagName === 'INPUT' && slider.type === 'range') {
                  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
                  if (setter) setter.call(slider, String(targetVal));
                  else slider.value = String(targetVal);
                  slider.dispatchEvent(new Event('input', { bubbles: true }));
                  slider.dispatchEvent(new Event('change', { bubbles: true }));
                  await sleep(100);
                  return true;
                }
                for (let g = 0; g < 12; g++) {
                  const cur = Number(slider.getAttribute('aria-valuenow') ?? NaN);
                  if (!Number.isFinite(cur) || cur === targetVal) return true;
                  const key = targetVal > cur ? (isVertical ? 'ArrowUp' : 'ArrowRight') : (isVertical ? 'ArrowDown' : 'ArrowLeft');
                  slider.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }));
                  slider.dispatchEvent(new KeyboardEvent('keyup', { key, code: key, bubbles: true, cancelable: true }));
                  await sleep(90);
                }
                return Number(slider.getAttribute('aria-valuenow') ?? NaN) === targetVal;
              };
              const curLabel = readSliderLabel();
              if (curLabel && matchesEffortText(curLabel)) return true;
              const labelsByStep = [];
              for (let step = min; step <= max; step++) {
                await moveTo(step);
                const lbl = readSliderLabel();
                labelsByStep.push({ step, lbl });
                if (lbl && matchesEffortText(lbl)) {
                  await sleep(140);
                  return true;
                }
              }
              // Fallback: if slider ends on Pro at max step and we want Extra High, pick the highest non-Pro step!
              if (!wantProEffort) {
                const nonProSteps = labelsByStep.filter((x) => !/\\bpro\\b/i.test(x.lbl || ''));
                const target = effNorm === 'extra high' || effNorm === 'high'
                  ? nonProSteps[nonProSteps.length - 1]
                  : effNorm === 'instant' || effNorm === 'low'
                    ? nonProSteps[0]
                    : nonProSteps[Math.floor(nonProSteps.length / 2)];
                if (target) {
                  await moveTo(target.step);
                  await sleep(140);
                  return true;
                }
              }
              return false;
            };

            const switcher = document.querySelector('button[data-testid="model-switcher-dropdown-button"], button[aria-label*="Model selector" i]');
            const currentSwitcherText = switcher ? (switcher.innerText || switcher.getAttribute('aria-label') || '') : '';
            const currentlyOnPro = /\\bpro\\b/i.test(normModel(currentSwitcherText));
            let effortApplied = false;
            if (isVisible(switcher) && (
              (wantModel && wantModel.toLowerCase() !== 'auto' && wantModel !== '自动' && !modelMatches(currentSwitcherText)) ||
              (!wantProModel && currentlyOnPro) ||
              Boolean(effNorm)
            )) {
              await openRadixTrigger(switcher);
              // First switch model if needed
              if ((wantModel && wantModel.toLowerCase() !== 'auto' && wantModel !== '自动' && !modelMatches(currentSwitcherText)) || (!wantProModel && currentlyOnPro)) {
                let opts = [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [data-testid^="model-switcher-"]')].filter(isVisible);
                let match = wantModel && wantModel.toLowerCase() !== 'auto' && wantModel !== '自动'
                  ? opts.find(b => modelMatches(b.innerText || b.getAttribute('aria-label') || ''))
                  : null;
                if (!match) {
                  const moreSub = opts.find(b => /^(?:more\\s+models|legacy\\s+models|other\\s+models|更多模型|旧版模型)$/i.test((b.innerText || b.getAttribute('aria-label') || '').trim().split('\\n')[0]));
                  if (moreSub) {
                    const r = moreSub.getBoundingClientRect();
                    moreSub.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerType: 'mouse' }));
                    moreSub.click();
                    await sleep(260);
                    opts = [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [data-testid^="model-switcher-"]')].filter(isVisible);
                    match = wantModel && wantModel.toLowerCase() !== 'auto' && wantModel !== '自动'
                      ? opts.find(b => modelMatches(b.innerText || b.getAttribute('aria-label') || ''))
                      : null;
                  }
                }
                if (!match && !wantProModel && currentlyOnPro) {
                  match = opts.find(b => {
                    const hay = normModel(b.innerText || b.getAttribute('aria-label') || '');
                    return hay && !/\\bpro\\b|research/i.test(hay) && /6 2|thinking/i.test(hay);
                  }) || opts.find(b => {
                    const hay = normModel(b.innerText || b.getAttribute('aria-label') || '');
                    return hay && !/\\bpro\\b|research/i.test(hay);
                  });
                }
                if (match) {
                  match.click();
                  await sleep(260);
                  // Re-open switcher if clicking model closed it and we still need to set effort!
                  if (effNorm && !document.querySelector('[role="slider"], input[type="range"]')) {
                    const sw2 = document.querySelector('button[data-testid="model-switcher-dropdown-button"], button[aria-label*="Model selector" i]');
                    if (isVisible(sw2)) await openRadixTrigger(sw2);
                  }
                }
              }
              if (effNorm) {
                effortApplied = await applyEffortInOpenPopover();
              }
              if (document.querySelector('[role="menu"], [role="listbox"], [role="slider"]')) {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                await sleep(100);
              }
            }
            if (effNorm && !effortApplied) {
              const effTrigger = [...document.querySelectorAll('form button, header button')].find(
                b => isVisible(b) && /(?:effort|thinking|instant|low|medium|high|extra high|pro|思考|极高|标准)/i.test(b.getAttribute('aria-label') || b.innerText || '') && !/send|发送|stop|停止|voice|语音|attach|上传|model selector/i.test(b.getAttribute('aria-label') || '') && b.getAttribute('data-testid') !== 'model-switcher-dropdown-button'
              );
              const curEffTxt = effTrigger ? ((effTrigger.innerText || '') + ' ' + (effTrigger.getAttribute('aria-label') || '')) : '';
              if (effTrigger && (!matchesEffortText(curEffTxt) || (!wantProEffort && /\\bpro\\b/i.test(curEffTxt)))) {
                await openRadixTrigger(effTrigger);
                effortApplied = await applyEffortInOpenPopover();
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                await sleep(80);
              }
            }
            // HARD FAIL-CLOSED PRO GUARD: never burn ChatGPT Pro quota when caller requested non-Pro / Extra High!
            if (!wantProModel && !wantProEffort) {
              const swAfter = document.querySelector('button[data-testid="model-switcher-dropdown-button"], button[aria-label*="Model selector" i]');
              const swLabel = swAfter ? (swAfter.innerText || swAfter.getAttribute('aria-label') || '').trim() : '';
              const effBtnAfter = [...document.querySelectorAll('form button, header button')].find(
                b => isVisible(b) && /(?:^|\\s)pro(?:$|\\s)/i.test((b.innerText || '').trim()) && b.getAttribute('data-testid') !== 'model-switcher-dropdown-button' && !/upgrade|plus|business|team|enterprise/i.test(b.innerText || '')
              );
              if (/\\bpro\\b/i.test(normModel(swLabel)) || effBtnAfter) {
                return {
                  ok: false,
                  error: 'Refused to send on ChatGPT Pro to protect Pro quota (active switcher="' + swLabel + '", effort="' + (effBtnAfter?.innerText || '').trim() + '").',
                  url: location.href,
                };
              }
            }
            const toolLabelMap = {
              web_search: ['search', 'web search', '联网搜索', '搜索'],
              deep_research: ['deep research', '深度研究'],
              image: ['create image', 'image', '创建图像', '生成图片'],
              canvas: ['canvas', '画布'],
              think: ['think', 'reason', '深度思考', '思考'],
            };
            const formScope = el.closest('form') || document;
            const findActiveToolPill = (labels) =>
              [...formScope.querySelectorAll('button, [role="button"]')].find((b) => {
                if (!isVisible(b) || b.closest('nav, aside, [role="navigation"]')) return false;
                const tid = (b.getAttribute('data-testid') || '').toLowerCase();
                if (tid === 'composer-plus-btn' || tid === 'send-button' || tid === 'stop-button' || tid === 'model-switcher-dropdown-button') return false;
                if (b.getAttribute('type') === 'submit') return false;
                const labelTxt = ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')).trim().toLowerCase();
                if (!labelTxt || labelTxt.length > 64) return false;
                if (!labels.some((l) => labelTxt.includes(l))) return false;
                const cls = typeof b.className === 'string' ? b.className : '';
                return (
                  b.getAttribute('aria-pressed') === 'true' ||
                  b.getAttribute('aria-checked') === 'true' ||
                  b.getAttribute('data-state') === 'on' ||
                  tid.includes('pill') ||
                  /(?:remove|deselect|close|取消|移除)/i.test(b.getAttribute('aria-label') || '') ||
                  /interactive-label-accent|bg-token-interactive-bg-accent/i.test(cls)
                );
              });

            // 1. Explicitly turn OFF any active tools on warm WebViews that are NOT in wantTools
            for (const [tid, labels] of Object.entries(toolLabelMap)) {
              if (wantTools.includes(tid)) continue;
              const activePill = findActiveToolPill(labels);
              if (activePill) {
                const closeInner = activePill.querySelector('button[aria-label*="Remove" i], button[aria-label*="Close" i], button[aria-label*="移除"], button[aria-label*="取消"]');
                (closeInner && isVisible(closeInner) ? closeInner : activePill).click();
                await sleep(180);
              }
            }

            // 2. Turn ON requested tools that are not yet active
            const requestedMenuTools = wantTools.filter(t => t in toolLabelMap);
            for (const tid of requestedMenuTools) {
              const labels = toolLabelMap[tid];
              if (findActiveToolPill(labels)) continue;
              const directBtn = [...formScope.querySelectorAll('button, [role="button"]')].find((b) => {
                if (!isVisible(b) || b.closest('nav, aside, [role="navigation"]')) return false;
                const bTid = (b.getAttribute('data-testid') || '').toLowerCase();
                if (bTid === 'composer-plus-btn' || bTid === 'send-button' || bTid === 'stop-button') return false;
                const txt = (b.innerText || b.getAttribute('aria-label') || '').trim().toLowerCase();
                return txt && txt.length <= 32 && labels.some((l) => txt === l || txt.includes(l));
              });
              if (directBtn) {
                directBtn.click();
                await sleep(180);
                continue;
              }
              const plusBtn = document.querySelector('form button[data-testid="composer-plus-btn"], form button[aria-label*="Tools" i], form button[aria-label*="工具"], form button[aria-label*="Add files and more" i]');
              if (isVisible(plusBtn)) {
                plusBtn.click();
                await sleep(220);
                const item = [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"]')]
                  .find(b => isVisible(b) && labels.some(l => (b.innerText || b.getAttribute('aria-label') || '').toLowerCase().includes(l)));
                if (item) {
                  item.click();
                  await sleep(200);
                } else {
                  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                  await sleep(80);
                }
              }
            }
            if (document.querySelector('[role="menu"], [role="listbox"]')) {
              menuMayBeOpen = true;
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              await sleep(80);
            }
          } catch {
            // Non-fatal: continue with submission even if optional toolbar selectors changed.
          }

          // Re-acquire input in case model/tool toggles re-mounted the composer
          el = findInput() || el;
          const isExistingConversation = /\\/c\\/[a-f0-9-]{8,}/i.test(location.href);
          if (isExistingConversation && getAssistantTurns().length === 0) {
            for (let i = 0; i < 25 && getAssistantTurns().length === 0; i++) {
              const blocker = detectBlocker();
              if (blocker) return { ok: false, error: blocker, url: location.href };
              await sleep(160);
            }
          }
          const initialTurns = getAssistantTurns();
          const beforeCount = initialTurns.length;
          const beforeLastTurn = initialTurns[initialTurns.length - 1];
          const beforeLastText = extractTurnText(beforeLastTurn);
          const beforeUserCount = document.querySelectorAll('[data-message-author-role="user"], section[data-turn="user"]').length;
          const beforeArticleCount = getTurnContainers().length;
          if (files.length > 0) {
            const dt = new DataTransfer();
            for (const f of files) {
              const bin = atob(f.base64);
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              dt.items.add(new File([bytes], f.name, { type: f.mimeType }));
            }
            const fileInput = document.querySelector('form input[type="file"], input[type="file"]');
            if (fileInput) {
              fileInput.files = dt.files;
              fileInput.dispatchEvent(new Event('change', { bubbles: true }));
              await sleep(600);
            }
          }

          // Focus composer and select all existing contents (including any restored localStorage draft)
          el = findInput() || el;
          el.focus();
          if (el.isContentEditable) {
            try {
              const sel = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(el);
              sel?.removeAllRanges();
              sel?.addRange(range);
            } catch {}
          } else if (typeof el.select === 'function') {
            el.select();
          }
          const hasOpenMenu = menuMayBeOpen || Boolean(document.querySelector('[role="menu"], [role="listbox"]'));
          return { ok: true, url: location.href, beforeCount, beforeLastText, beforeUserCount, beforeArticleCount, hasOpenMenu };
        })()`

      type PreparedResult = {
        ok: boolean
        error?: string
        url?: string
        beforeCount?: number
        beforeLastText?: string
        beforeUserCount?: number
        beforeArticleCount?: number
        hasOpenMenu?: boolean
      }
      let prepared: PreparedResult | undefined
      try {
        prepared = await host.executeInView<PreparedResult>(viewKey, prepareScript)
      } catch (prepErr) {
        if ((prepErr as { code?: string })?.code === 'VIEW_NAVIGATED' && !signal.aborted) {
          // Imported /c/... views occasionally bounce through an auth/SPA full reload right after dom-ready.
          // Wait briefly for the new document to settle, re-arm the network tap, and retry once cleanly.
          await new Promise((r) => setTimeout(r, 1500))
          if (signal.aborted) throw new Error('Stopped by user')
          removeTap()
          removeTap = await host.installNetworkTap(
            viewKey,
            { urlPatterns: ['/backend-api/f/conversation', '/backend-api/conversation'], methods: ['POST'] },
            (ev) => {
              if (!ev.url || !isMainConversationStreamUrl(ev.url)) return
              const piece = ev.chunk || ev.bodySnippet
              if (ev.kind === 'response' && ev.status) {
                sink.onStatus?.(ev.status)
              } else if (ev.kind === 'chunk' && typeof piece === 'string' && piece) {
                if (ev.requestId) activeChunkReqId = ev.requestId
                if (streamFinished && !sawExplicitDone) {
                  streamFinished = false
                  streamFinishedAt = 0
                }
                tapSseParser.push(piece)
              } else if (ev.kind === 'finished' || ev.kind === 'failed' || ev.kind === 'error') {
                if (activeChunkReqId) {
                  if (ev.requestId && ev.requestId !== activeChunkReqId) return
                } else if (ev.requestId && !ev.requestId.startsWith('ft_') && !ev.requestId.startsWith('xhr_')) {
                  return
                }
                tapSseParser.end()
                markStreamFinished(false)
              }
            },
          )
          prepared = await host.executeInView<PreparedResult>(viewKey, prepareScript)
        } else {
          throw prepErr
        }
      }
      if (!prepared?.ok) {
        throw new Error(prepared?.error || 'Failed to prepare ChatGPT in-app session.')
      }
      if (prepared.hasOpenMenu && typeof host.pressKeyInView === 'function') {
        await host.pressKeyInView(viewKey, 'Escape').catch(() => {})
        await new Promise((r) => setTimeout(r, 120))
      }

      // Use Electron's native Blink IME + emulated focus + trusted click path so hidden detached views
      // focus ProseMirror cleanly on Turn 1 AND Turn 2+ without ever showing/focusing the main window.
      const chatGptInputSelector = 'div.ProseMirror[role="textbox"][contenteditable="true"], #prompt-textarea[contenteditable="true"], div.ProseMirror[contenteditable="true"], #prompt-textarea'
      const confirmedMentions: string[] = []
      const mentionsToPick = requestedMentions.filter(Boolean)
      const stripTrailingChatGptTypedMention = async (typedSuffix: string): Promise<boolean> =>
        Boolean(
          await host
            .executeInView<boolean>(
              viewKey,
              `(() => {
                const el = document.querySelector(${JSON.stringify(chatGptInputSelector)});
                if (!el) return false;
                const suffix = ${JSON.stringify(typedSuffix)};
                const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                let lastText = null;
                let n;
                while ((n = walker.nextNode())) lastText = n;
                if (lastText && typeof lastText.nodeValue === 'string') {
                  const trimmedEnd = lastText.nodeValue.trimEnd();
                  if (trimmedEnd.toLowerCase().endsWith(suffix.toLowerCase())) {
                    lastText.nodeValue = trimmedEnd.slice(0, trimmedEnd.length - suffix.length).trimEnd();
                    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
                    return true;
                  }
                }
                return false;
              })()`,
            )
            .catch(() => false),
        )
      if (mentionsToPick.length > 0 && typeof host.replaceFocusedTextInView === 'function') {
        const tryClickChatGptMention = async (label: string, attempts = 8): Promise<boolean> =>
          Boolean(
            await host.executeInView<boolean>(
              viewKey,
              `(async () => {
                const want = ${JSON.stringify(label.trim().toLowerCase())};
                const norm = (s) => String(s || '').toLowerCase().replace(/[-_\\s]+/g, '');
                const wantNorm = norm(want);
                const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
                const isVis = (el) => {
                  if (!el) return false;
                  const r = el.getBoundingClientRect();
                  const st = getComputedStyle(el);
                  return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
                };
                const sel = '[role="option"], [role="menuitem"], [role="menuitemradio"], [cmdk-item], [data-radix-popper-content-wrapper] button';
                for (let i = 0; i < ${attempts}; i++) {
                  const opts = Array.from(document.querySelectorAll(sel)).filter(isVis);
                  const exact = opts.find((b) => {
                    const txt = (b.innerText || b.getAttribute('aria-label') || '').trim().split('\\n')[0].toLowerCase();
                    return txt === want || norm(txt) === wantNorm;
                  });
                  const partial = exact || opts.find((b) => {
                    const txt = (b.innerText || b.getAttribute('aria-label') || '').trim().split('\\n')[0].toLowerCase();
                    return txt.includes(want) || norm(txt).includes(wantNorm);
                  });
                  if (partial) {
                    partial.click();
                    await sleep(200);
                    return true;
                  }
                  await sleep(90);
                }
                return false;
              })()`,
            ),
          )

        for (const label of mentionsToPick) {
          const append = confirmedMentions.length > 0
          await host.replaceFocusedTextInView(viewKey, append ? ' @' : '@', chatGptInputSelector, { append })
          await new Promise((r) => setTimeout(r, 200))
          await host.replaceFocusedTextInView(viewKey, label, chatGptInputSelector, { append: true })
          let picked = await tryClickChatGptMention(label, 8)
          if (!picked && /[-_]/.test(label)) {
            const prefix = label.split(/[-_]/)[0] || label
            if (append) {
              await stripTrailingChatGptTypedMention(`@${label}`)
              await host.replaceFocusedTextInView(viewKey, ` @${prefix}`, chatGptInputSelector, { append: true })
            } else {
              await host.replaceFocusedTextInView(viewKey, `@${prefix}`, chatGptInputSelector)
            }
            picked = await tryClickChatGptMention(label, 6)
            if (!picked && append) {
              await stripTrailingChatGptTypedMention(`@${prefix}`)
            }
          }
          if (!picked) {
            // Clear typed `@label` and try opening ChatGPT's `+ -> Apps / More` menu
            if (typeof host.pressKeyInView === 'function') {
              await host.pressKeyInView(viewKey, 'Escape', chatGptInputSelector).catch(() => {})
            }
            if (append) {
              await stripTrailingChatGptTypedMention(`@${label}`)
            } else {
              await host.replaceFocusedTextInView(viewKey, '', chatGptInputSelector)
            }
            picked = Boolean(
              await host.executeInView<boolean>(
                viewKey,
                `(async () => {
                  const want = ${JSON.stringify(label.trim().toLowerCase())};
                  const norm = (s) => String(s || '').toLowerCase().replace(/[-_\\s]+/g, '');
                  const wantNorm = norm(want);
                  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
                  const isVis = (el) => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
                  const plus = Array.from(document.querySelectorAll('button[data-testid="composer-plus-btn"], button[aria-label*="Add files" i], button[aria-label*="添加文件"]')).find(isVis);
                  if (!plus) return false;
                  const r = plus.getBoundingClientRect();
                  plus.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true, cancelable: true, isPrimary: true, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerType: 'mouse' }));
                  await sleep(240);
                  let items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [data-radix-popper-content-wrapper] button')).filter(isVis);
                  if (!items.length) { plus.click(); await sleep(240); items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [data-radix-popper-content-wrapper] button')).filter(isVis); }
                  const sub = items.find((b) => /^(?:more|apps?|connected apps?|connectors?|plugins?|更多|应用|插件)$/i.test((b.innerText || b.getAttribute('aria-label') || '').trim().split('\\n')[0]));
                  if (sub) {
                    sub.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, composed: true }));
                    sub.click();
                    await sleep(260);
                    items = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], [data-radix-popper-content-wrapper] button')).filter(isVis);
                  }
                  const hit = items.find((b) => {
                    const txt = (b.innerText || b.getAttribute('aria-label') || '').toLowerCase();
                    return txt.includes(want) || norm(txt).includes(wantNorm);
                  });
                  if (hit) { hit.click(); await sleep(200); return true; }
                  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                  return false;
                })()`,
              ),
            )
          }
          if (picked) confirmedMentions.push(label)
        }
      }

      const cleanedPrompt = confirmedMentions.length > 0 ? stripRequestedConnectorMentions(req.prompt, confirmedMentions) : req.prompt
      const remainingMentions = mentionsToPick.filter(
        (m) => !confirmedMentions.includes(m) && !cleanedPrompt.toLowerCase().includes(`@${m.toLowerCase()}`),
      )
      const effectivePrompt = remainingMentions.length
        ? `${remainingMentions.map((m) => `@${m}`).join(' ')} ${cleanedPrompt}`.trim()
        : cleanedPrompt
      if (typeof host.replaceFocusedTextInView === 'function') {
        if (confirmedMentions.length > 0) {
          await host.replaceFocusedTextInView(viewKey, ` ${effectivePrompt}`, chatGptInputSelector, { append: true })
        } else {
          await host.replaceFocusedTextInView(viewKey, effectivePrompt, chatGptInputSelector)
        }
      }

      const beforeCount = prepared.beforeCount ?? 0
      const beforeLastText = prepared.beforeLastText ?? ''
      const beforeUserCount = prepared.beforeUserCount ?? 0
      const beforeArticleCount = prepared.beforeArticleCount ?? 0
      const hasBoundMentions = confirmedMentions.length > 0

      const cgptViewSlot = await beginVendorSendSlot('chatgpt', req.signal, { maxHoldMs: 15000 })
      let submitted: { ok: boolean; error?: string; url?: string } | undefined
      try {
        submitted = await host.executeInView<{ ok: boolean; error?: string; url?: string }>(
        viewKey,
        `(async () => {
          const prompt = ${JSON.stringify(effectivePrompt)};
          const hasBoundMentions = ${JSON.stringify(hasBoundMentions)};
          const beforeCount = ${JSON.stringify(beforeCount)};
          const beforeUserCount = ${JSON.stringify(beforeUserCount)};
          const beforeArticleCount = ${JSON.stringify(beforeArticleCount)};
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const norm = s => String(s || '').replace(/\\s+/g, ' ').trim();
          const isVisible = node => {
            if (!node) return false;
            const r = node.getBoundingClientRect();
            const st = getComputedStyle(node);
            return (r.width > 0 && r.height > 0) && st.visibility !== 'hidden' && st.display !== 'none';
          };
          const isInsideTurn = (node) => Boolean(
            node && node.closest('article[data-testid^="conversation-turn-"], section[data-turn], [data-message-author-role], [data-turn]')
          );
          const getTurnContainers = () => {
            const articles = document.querySelectorAll('article[data-testid^="conversation-turn-"]');
            if (articles.length > 0) return [...articles];
            return [...document.querySelectorAll('section[data-turn]')];
          };
          const getAssistantTurns = () => {
            const primary = document.querySelectorAll('article[data-testid^="conversation-turn-"] [data-message-author-role="assistant"], section[data-turn="assistant"] [data-message-author-role="assistant"]');
            if (primary.length > 0) return [...primary];
            const byRole = document.querySelectorAll('[data-message-author-role="assistant"]');
            if (byRole.length > 0) return [...byRole];
            return [...document.querySelectorAll('section[data-turn="assistant"], [data-turn="assistant"]')];
          };
          const findInput = () => {
            for (const sel of [
              'div.ProseMirror[role="textbox"][contenteditable="true"]',
              '#prompt-textarea[contenteditable="true"]',
              'div.ProseMirror[contenteditable="true"]',
              '#prompt-textarea',
              'textarea[data-id="root"]',
            ]) {
              for (const node of document.querySelectorAll(sel)) {
                if (isVisible(node)) return node;
              }
            }
            return null;
          };
          const realisticClick = (target) => {
            if (!target) return;
            const r = target.getBoundingClientRect();
            const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
            try { target.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch {}
            try { target.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
            try { target.dispatchEvent(new PointerEvent('pointerup', opts)); } catch {}
            try { target.dispatchEvent(new MouseEvent('mouseup', opts)); } catch {}
            target.click();
          };
          let el = findInput();
          if (!el) return { ok: false, error: 'ChatGPT input was unmounted. Please try again.' };

          const getComposerText = () => (el.isContentEditable ? (el.innerText || el.textContent || '') : (el.value || '')).trim();
          const selectAllInEl = () => {
            el.focus();
            if (el.isContentEditable) {
              try {
                const sel = window.getSelection();
                const range = document.createRange();
                range.selectNodeContents(el);
                sel?.removeAllRanges();
                sel?.addRange(range);
              } catch {}
            } else if (typeof el.select === 'function') {
              el.select();
            }
          };

          const ensurePromptInComposer = async () => {
            const expected = norm(prompt);
            if (!expected) return true;
            if (hasBoundMentions ? norm(getComposerText()).includes(expected) : norm(getComposerText()) === expected) return true;

            el = findInput() || el;
            if (!el.isContentEditable) {
              const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(el, prompt);
              else el.value = prompt;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              await sleep(60);
              return norm(getComposerText()) === expected;
            }

            // Fallback 1: Clear stale content + ProseMirror-native synthetic ClipboardEvent('paste')
            selectAllInEl();
            document.execCommand('selectAll', false);
            document.execCommand('delete', false);
            if (norm(getComposerText()).length > 0) {
              const emptyP = document.createElement('p');
              emptyP.appendChild(document.createElement('br'));
              el.replaceChildren(emptyP);
              el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
              await sleep(60);
            }
            selectAllInEl();
            try {
              const dt = new DataTransfer();
              dt.setData('text/plain', prompt);
              const pasteEv = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
              el.dispatchEvent(pasteEv);
              await sleep(90);
            } catch {}
            if (norm(getComposerText()) === expected) return true;

            // Fallback 2: execCommand('insertText') after clean clear
            selectAllInEl();
            document.execCommand('selectAll', false);
            document.execCommand('delete', false);
            document.execCommand('insertText', false, prompt);
            await sleep(70);
            if (norm(getComposerText()) === expected) return true;

            // Fallback 3: ProseMirror-structured <p> paragraphs + InputEvent
            const lines = prompt.split(/\\r?\\n/);
            const nodes = lines.map(line => {
              const p = document.createElement('p');
              if (line) p.textContent = line;
              else p.appendChild(document.createElement('br'));
              return p;
            });
            el.replaceChildren(...nodes);
            el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
            await sleep(90);
            return norm(getComposerText()) === expected;
          };

          const synced = await ensurePromptInComposer();
          if (!synced) {
            return {
              ok: false,
              error: 'ChatGPT input text did not match the prompt (stale draft detected); send aborted.',
            };
          }

          const sendSelector = [
            'form button[type="submit"]:not([disabled])',
            'button[aria-label="Send"]:not([disabled])',
            'button[aria-label*="Send" i]:not([disabled])',
            'button[aria-label*="发送" i]:not([disabled])',
            'button[data-testid="send-button"]:not([disabled])',
            'button#composer-submit-button:not([disabled])',
          ].join(', ');
          const isExcludedButton = (b) => {
            const label = [
              b.getAttribute('aria-label') || '',
              b.getAttribute('data-testid') || '',
              b.getAttribute('title') || '',
              b.innerText || '',
            ].join(' ');
            return /(?:stop|停止|voice|语音|dictate|听写|speech|attach|upload|上传|add files|mic|microphone|麦克风)/i.test(label);
          };
          const findSendButton = () => {
            const formScope = el.closest('form');
            const scoped = formScope ? [...formScope.querySelectorAll(sendSelector)] : [];
            const inForm = scoped.find(b => isVisible(b) && !isInsideTurn(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !isExcludedButton(b));
            if (inForm) return inForm;
            const candidates = [...document.querySelectorAll(sendSelector)];
            return candidates.find(b => isVisible(b) && !isInsideTurn(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !isExcludedButton(b)) || null;
          };
          const hasVisibleStop = () =>
            [...document.querySelectorAll('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]')]
              .some((b) => isVisible(b) && !isInsideTurn(b));

          const hasTurnStarted = () => {
            if (norm(prompt).length > 0 && getComposerText().length === 0) return true;
            if (hasVisibleStop()) return true;
            if (getAssistantTurns().length > beforeCount) return true;
            if (document.querySelectorAll('[data-message-author-role="user"], section[data-turn="user"]').length > beforeUserCount) return true;
            if (getTurnContainers().length > beforeArticleCount) return true;
            return false;
          };
          const waitForTurnStart = async (timeoutMs) => {
            const until = Date.now() + timeoutMs;
            while (Date.now() < until) {
              if (hasTurnStarted()) return true;
              await sleep(80);
            }
            return hasTurnStarted();
          };

          let btn = null;
          const pollDeadline = Date.now() + 2500;
          while (!btn && Date.now() < pollDeadline) {
            btn = findSendButton();
            if (btn) break;
            await sleep(80);
          }

          let started = false;
          if (btn) {
            realisticClick(btn);
            started = await waitForTurnStart(1600);
          }
          if (!started) {
            if (!(await ensurePromptInComposer())) {
              return { ok: false, error: 'Failed to write prompt into ChatGPT input.' };
            }
            const retryBtn = findSendButton();
            if (retryBtn) {
              realisticClick(retryBtn);
              started = await waitForTurnStart(1000);
            }
          }
          if (!started) {
            el.focus();
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
            started = await waitForTurnStart(900);
          }
          if (!started) {
            const formScope = el.closest('form');
            if (formScope && typeof formScope.requestSubmit === 'function') {
              try { formScope.requestSubmit(); } catch {}
              started = await waitForTurnStart(800);
            }
          }
          if (!started) {
            const formScope = el.closest('form');
            const btns = [...(formScope || document).querySelectorAll('button')]
              .filter(isVisible)
              .map(b => (b.getAttribute('data-testid') || b.id || '') + ':' + (b.getAttribute('aria-label') || b.innerText || '').trim().slice(0, 24) + (b.disabled ? '[disabled]' : ''))
              .slice(0, 8);
            const docBtns = [...document.querySelectorAll('button')]
              .filter(isVisible)
              .map(b => (b.getAttribute('data-testid') || b.id || '') + ':' + (b.getAttribute('aria-label') || b.innerText || '').trim().slice(0, 20))
              .slice(-10);
            const elRect = el.getBoundingClientRect();
            return {
              ok: false,
              needsTrustedEnter: true,
              composerLen: getComposerText().length,
              btnFound: Boolean(btn),
              formBtns: btns,
              docBtns,
              elMeta: el.tagName + '#' + el.id + '(' + Math.round(elRect.width) + 'x' + Math.round(elRect.height) + ')@' + window.innerWidth + 'x' + window.innerHeight + ' form=' + Boolean(formScope),
              error: 'ChatGPT send button was not ready (submission did not start generation).',
            };
          }
          return { ok: true, url: location.href };
        })()`,
        )
        if (!submitted?.ok && (submitted as { needsTrustedEnter?: boolean })?.needsTrustedEnter && typeof host.pressKeyInView === 'function') {
          // Final trusted Chromium Enter key submission while Blink focus emulation is enabled (kept inside vendor send lock)
          await host.pressKeyInView(viewKey, 'Enter', chatGptInputSelector)
          const afterEnter = await host.executeInView<{ started: boolean }>(
            viewKey,
            `(async () => {
            const beforeCount = ${JSON.stringify(beforeCount)};
            const beforeUserCount = ${JSON.stringify(beforeUserCount)};
            const beforeArticleCount = ${JSON.stringify(beforeArticleCount)};
            const sleep = ms => new Promise(r => setTimeout(r, ms));
            const isVisible = node => {
              if (!node) return false;
              const r = node.getBoundingClientRect();
              const st = getComputedStyle(node);
              return (r.width > 0 && r.height > 0) && st.visibility !== 'hidden' && st.display !== 'none';
            };
            const findInput = () => {
              for (const sel of [
                'div.ProseMirror[role="textbox"][contenteditable="true"]',
                '#prompt-textarea[contenteditable="true"]',
                'div.ProseMirror[contenteditable="true"]',
                '#prompt-textarea',
              ]) {
                for (const node of document.querySelectorAll(sel)) {
                  if (isVisible(node)) return node;
                }
              }
              return null;
            };
            const hasStarted = () => {
              const el = findInput();
              const txt = el ? (el.isContentEditable ? (el.innerText || el.textContent || '') : (el.value || '')).trim() : '';
              if (txt.length === 0) return true;
              if ([...document.querySelectorAll('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]')].some(isVisible)) return true;
              if (document.querySelectorAll('article[data-testid^="conversation-turn-"] [data-message-author-role="assistant"]').length > beforeCount) return true;
              if (document.querySelectorAll('[data-message-author-role="user"]').length > beforeUserCount) return true;
              if (document.querySelectorAll('article[data-testid^="conversation-turn-"]').length > beforeArticleCount) return true;
              return false;
            };
            const until = Date.now() + 2000;
            while (Date.now() < until) {
              if (hasStarted()) return { started: true };
              await sleep(80);
            }
            return { started: hasStarted() };
          })()`,
          )
          if (afterEnter?.started) {
            submitted = { ok: true }
          }
        }
      } finally {
        cgptViewSlot.release()
      }
      if (!submitted?.ok) {
        const diag = submitted as { btnFound?: boolean; composerLen?: number; formBtns?: string[]; docBtns?: string[]; elMeta?: string }
        const extra = diag?.formBtns || diag?.btnFound !== undefined
          ? ` [btn=${String(diag.btnFound)}, len=${String(diag.composerLen)}, el=${String(diag.elMeta)}, formBtns=${JSON.stringify(diag.formBtns || [])}, docBtns=${JSON.stringify(diag.docBtns || [])}]`
          : ''
        throw new Error(`${submitted?.error || 'ChatGPT in-app submission failed'}${extra}`)
      }

      const isHeavyTurn = requestedMentions.length > 0 || /extra|high/i.test(req.effort || '')
      const pollStartedAt = Date.now()
      const deadline = pollStartedAt + (isHeavyTurn ? 360_000 : 180_000)
      const noActivityDeadline = pollStartedAt + (isHeavyTurn ? 120_000 : 35_000)
      const noOutputGeneratingDeadline = pollStartedAt + (isHeavyTurn ? 240_000 : 120_000)
      let quietTicks = 0
      let consecutivePollErrors = 0
      let lastObserved = ''
      let lastSinkLen = 0
      let hasLiveImage = false
      let imageGenStartedAt = 0
      let activeCid = conversationId
      let lastBackendPollAt = 0
      let lastBackendText = ''
      let backendStableCount = 0
      const liveDomImages = new Set<string>()
      const seenLiveFrameKeys = new Set<string>()
      const hasAnyOutput = () => Boolean(lastObserved || sink.hasText() || hasLiveImage || sink.hasImage?.())
      const tryBackendSync = async (): Promise<boolean> => {
        if (!activeCid) return false
        lastBackendPollAt = Date.now()
        try {
          const hist = await this.readConversation(host, { remoteConversationId: activeCid })
          const assistants = hist.messages.filter((m) => m.role === 'assistant')
          const latest = assistants[assistants.length - 1]
          const isNewAssistant = Boolean(
            latest?.text &&
              (assistants.length > beforeCount || (beforeCount > 0 && latest.text !== beforeLastText)),
          )
          if (isNewAssistant && latest) {
            if (latest.thinkingText) sink.onThinking?.(latest.thinkingText)
            if (latest.toolCalls?.length) sink.onToolCalls?.(latest.toolCalls)
            if (latest.text !== lastObserved) {
              lastObserved = latest.text
              quietTicks = 0
              sink.onText(latest.text)
            }
            if (latest.text === lastBackendText) {
              backendStableCount += 1
            } else {
              lastBackendText = latest.text
              backendStableCount = 0
            }
            return true
          }
        } catch {
          // Best-effort backend snapshot fallback while stream/DOM continues.
        }
        return false
      }
      while (!signal.aborted && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150))
        if (signal.aborted) break
        let snap: {
          count: number
          articleCount: number
          text: string
          generating: boolean
          imageGenerating: boolean
          liveImages: Array<{ key: string; src: string }>
          url: string
        } | undefined
        try {
          snap = await host.executeInView<{
          count: number
          articleCount: number
          text: string
          generating: boolean
          imageGenerating: boolean
          liveImages: Array<{ key: string; src: string }>
          url: string
        }>(
          viewKey,
          `(() => {
            const beforeArticleCount = ${JSON.stringify(beforeArticleCount)};
            const beforeCount = ${JSON.stringify(beforeCount)};
            const isVisible = node => {
              if (!node) return false;
              const r = node.getBoundingClientRect();
              const st = getComputedStyle(node);
              return (r.width > 0 && r.height > 0) && st.visibility !== 'hidden' && st.display !== 'none';
            };
            const isInsideTurn = node => Boolean(
              node && node.closest('article[data-testid^="conversation-turn-"], section[data-turn], [data-message-author-role], [data-turn]')
            );
            const rawArticles = document.querySelectorAll('article[data-testid^="conversation-turn-"]');
            const articles = rawArticles.length > 0 ? [...rawArticles] : [...document.querySelectorAll('section[data-turn]')];
            const primary = document.querySelectorAll('article[data-testid^="conversation-turn-"] [data-message-author-role="assistant"], section[data-turn="assistant"] [data-message-author-role="assistant"]');
            const byRole = primary.length > 0 ? primary : document.querySelectorAll('[data-message-author-role="assistant"]');
            const turns = byRole.length > 0 ? byRole : document.querySelectorAll('section[data-turn="assistant"], [data-turn="assistant"]');
            const last = turns[turns.length - 1];
            const hasNewTurnContainer = turns.length > beforeCount || articles.length > beforeArticleCount;
            const lastArticle = articles.length > beforeArticleCount ? articles[articles.length - 1] : null;
            const scope = last?.closest('article, section[data-turn]') || lastArticle || last;
            const mds = last ? [...last.querySelectorAll('.markdown')] : [];
            const turnText = mds.length > 0
              ? mds.map((m) => (m.innerText || '').trim()).filter(Boolean).join('\\n\\n').trim()
              : (last?.innerText || '').trim();
            const stopVisible = [...document.querySelectorAll('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]')]
              .some((b) => isVisible(b) && !isInsideTurn(b));
            const scopeText = hasNewTurnContainer ? (scope?.innerText || '').trim() : '';
            const imageGenShimmer = Boolean(
              hasNewTurnContainer && scope && (
                scope.querySelector(
                  '[data-testid*="image-gen" i], [data-testid*="image" i] canvas, [data-testid*="image" i] [class*="shimmer" i], [data-testid*="image-gen" i] [class*="shimmer" i], [class*="image-gen" i], [aria-label*="Creating image" i], [aria-label*="Generating image" i], [aria-label*="正在创建图片"], [aria-label*="正在生成图片"]'
                ) ||
                /(?:^|\\n)\\s*(?:Creating|Generating)\\s+(?:an?\\s+)?image|正在(?:创建|生成)(?:您|你)?(?:的)?(?:图片|图像)/i.test(scopeText.slice(0, 240))
              )
            );
            const liveImages = [];
            if (scope && hasNewTurnContainer) {
              const imgNodes = scope.querySelectorAll('[data-testid*="image"] img, img[src*="backend-api/estuary"], img[src^="data:image"], img[src^="blob:"], img');
              const seenSrc = new Set();
              for (const img of imgNodes) {
                const rawSrc = (img.currentSrc || img.src || '').trim();
                if (!rawSrc || seenSrc.has(rawSrc)) continue;
                if (img.closest('[class*="avatar" i], [class*="favicon" i], [class*="icon" i]')) continue;
                const rect = img.getBoundingClientRect();
                const nw = img.naturalWidth || rect.width || 0;
                const nh = img.naturalHeight || rect.height || 0;
                if (nw < 96 || nh < 96) continue;
                seenSrc.add(rawSrc);
                const frameKey = rawSrc + '@' + Math.round(nw) + 'x' + Math.round(nh);
                if (rawSrc.startsWith('blob:')) {
                  if (img.complete && img.naturalWidth >= 96 && img.__aexusLastBlobKey !== frameKey) {
                    try {
                      const canvas = document.createElement('canvas');
                      const maxDim = 768;
                      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
                      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
                      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
                      const ctx = canvas.getContext('2d');
                      if (ctx) {
                        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                        const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
                        img.__aexusLastBlobKey = frameKey;
                        img.__aexusLastBlobData = dataUrl;
                      }
                    } catch {}
                  }
                  if (img.__aexusLastBlobData) {
                    liveImages.push({ key: frameKey, src: img.__aexusLastBlobData });
                  }
                } else if (/^https?:\\/\\//i.test(rawSrc) || rawSrc.startsWith('data:image/')) {
                  liveImages.push({ key: frameKey, src: rawSrc });
                }
              }
              const canvasNodes = scope.querySelectorAll('[data-testid*="image" i] canvas, [data-testid*="image-gen" i] canvas, [class*="image-gen" i] canvas');
              for (const cvs of canvasNodes) {
                const rect = cvs.getBoundingClientRect();
                const cw = cvs.width || rect.width || 0;
                const ch = cvs.height || rect.height || 0;
                if (cw < 96 || ch < 96 || rect.width < 48 || rect.height < 48) continue;
                try {
                  const tick = Math.floor(Date.now() / 600);
                  if (cvs.__aexusLastCanvasTick !== tick) {
                    const dataUrl = cvs.toDataURL('image/jpeg', 0.82);
                    if (dataUrl && dataUrl.length > 256 && dataUrl !== cvs.__aexusLastCanvasData) {
                      cvs.__aexusLastCanvasTick = tick;
                      cvs.__aexusLastCanvasData = dataUrl;
                      cvs.__aexusLastCanvasKey = 'canvas:' + Math.round(cw) + 'x' + Math.round(ch) + ':' + dataUrl.length + ':' + dataUrl.slice(-24);
                    }
                  }
                  if (cvs.__aexusLastCanvasData && cvs.__aexusLastCanvasKey) {
                    liveImages.push({ key: cvs.__aexusLastCanvasKey, src: cvs.__aexusLastCanvasData });
                  }
                } catch {}
              }
            }
            return {
              count: turns.length,
              articleCount: articles.length,
              text: turnText,
              generating: stopVisible,
              imageGenerating: imageGenShimmer,
              liveImages: liveImages.slice(0, 4),
              url: location.href,
            };
          })()`,
        )
          consecutivePollErrors = 0
        } catch (pollErr) {
          consecutivePollErrors += 1
          if (hasAnyOutput() && sawExplicitDone) break
          if (consecutivePollErrors >= 3) {
            throw pollErr
          }
          await new Promise((r) => setTimeout(r, 400))
          continue
        }
        if (snap?.url && snap.url !== targetUrl) {
          sink.onUrl(snap.url)
          const parsedCid = extractChatGptConversationId(snap.url)
          if (parsedCid) activeCid = parsedCid
        }

        // Authoritative backend recovery for Extra High / MCP tool runs (which often stream via WebSocket)
        if (
          activeCid &&
          Date.now() - lastBackendPollAt >= 3_000 &&
          (!hasAnyOutput() || streamFinished || !snap?.generating || Date.now() - pollStartedAt >= 8_000)
        ) {
          const gotBackend = await tryBackendSync()
          if (gotBackend && !snap?.generating && !snap?.imageGenerating && (backendStableCount >= 1 || streamFinished)) {
            break
          }
        }

        const curSinkLen = sink.getTextLength()
        if (curSinkLen > lastSinkLen) {
          lastSinkLen = curSinkLen
          quietTicks = 0
        }

        if (snap?.imageGenerating) {
          if (!imageGenStartedAt) imageGenStartedAt = Date.now()
          const estProgress = Math.min(84, Math.max(10, Math.round(((Date.now() - imageGenStartedAt) / 22_000) * 80)))
          sink.onImageGen?.({ status: hasLiveImage ? 'partial' : 'generating', progress: estProgress })
          quietTicks = 0
        }

        if (snap?.liveImages?.length) {
          hasLiveImage = true
          for (const frame of snap.liveImages) {
            liveDomImages.add(frame.src)
            if (!seenLiveFrameKeys.has(frame.key)) {
              seenLiveFrameKeys.add(frame.key)
              quietTicks = 0
              sink.onLiveDomImage?.(frame.src, Boolean(snap.generating || snap.imageGenerating))
            }
          }
        }

        // Only exit immediately on SSE completion when ChatGPT's page has also stopped generating
        // (prevents premature truncation if a short POST finished before a follow-up stream or WS frame).
        if (sawExplicitDone && receivedStreamChunks && hasAnyOutput() && !snap?.generating && !snap?.imageGenerating) {
          break
        }

        const hasNewDomReply =
          Boolean(snap?.text) &&
          (snap.count > beforeCount || (beforeCount > 0 && snap.text !== beforeLastText))
        const domHasMoreThanStream =
          hasNewDomReply &&
          streamFinished &&
          snap.text.length > curSinkLen + 16
        if (((!receivedStreamChunks || !sink.hasText()) && hasNewDomReply || domHasMoreThanStream) && snap.text !== lastObserved) {
          lastObserved = snap.text
          quietTicks = 0
          sink.onText(snap.text)
        } else if (hasAnyOutput() && !snap?.generating && !snap?.imageGenerating) {
          quietTicks += 1
          if ((streamFinished && quietTicks >= 2) || quietTicks >= 4) break
        } else if (
          !hasAnyOutput() &&
          (
            (!snap?.generating &&
              !snap?.imageGenerating &&
              ((streamFinishedAt > 0 && Date.now() - streamFinishedAt > (isHeavyTurn ? 45_000 : 8_000)) || Date.now() > noActivityDeadline)) ||
            Date.now() > noOutputGeneratingDeadline
          )
        ) {
          if (await tryBackendSync()) {
            break
          }
          throw new Error('ChatGPT did not start generating a reply (timed out). Please try again or check the web view.')
        }
      }
      if (signal.aborted) throw new Error('Stopped by user')
      // Capture any rendered generated images & clickable interactive buttons (approvals / research plan / choices)
      const [interactiveActions, domImageUrls] = await Promise.all([
        detectInteractiveButtonsInNativeView(host, viewKey, {
          turnSelectors: CHATGPT_TURN_SELECTORS,
          extraContainerSelectors: [
            '[data-testid*="research" i]',
            '[role="dialog"][aria-label*="permission" i]',
            '[role="dialog"][aria-label*="approve" i]',
            '[class*="tool-approval" i]',
          ],
        }),
        host
          .executeInView<string[]>(
            viewKey,
            `(() => {
              const beforeArticleCount = ${JSON.stringify(beforeArticleCount)};
              const articles = [...document.querySelectorAll('article[data-testid^="conversation-turn-"]')];
              const primary = document.querySelectorAll('article[data-testid^="conversation-turn-"] [data-message-author-role="assistant"]');
              const turns = primary.length > 0 ? primary : document.querySelectorAll('[data-message-author-role="assistant"], [data-turn="assistant"]');
              const last = turns[turns.length - 1];
              const lastArticle = articles.length > beforeArticleCount ? articles[articles.length - 1] : null;
              const scope = last?.closest('article') || lastArticle || last;
              if (!scope) return [];
              const urls = [];
              for (const img of scope.querySelectorAll('[data-testid*="image"] img, img[src*="backend-api/estuary"], img[src^="data:image"], img[src^="blob:"], img')) {
                const src = (img.currentSrc || img.src || '').trim();
                if (!src) continue;
                if (img.closest('[class*="avatar" i], [class*="favicon" i], [class*="icon" i]')) continue;
                const nw = img.naturalWidth || img.getBoundingClientRect().width || 0;
                const nh = img.naturalHeight || img.getBoundingClientRect().height || 0;
                if (nw < 120 || nh < 120) continue;
                if (src.startsWith('blob:')) {
                  try {
                    const canvas = document.createElement('canvas');
                    canvas.width = img.naturalWidth || Math.round(nw);
                    canvas.height = img.naturalHeight || Math.round(nh);
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                      const dataUrl = canvas.toDataURL('image/png');
                      if (dataUrl && !urls.includes(dataUrl)) urls.push(dataUrl);
                    }
                  } catch {}
                } else if ((/^https?:\\/\\//i.test(src) || src.startsWith('data:image/')) && !urls.includes(src)) {
                  urls.push(src);
                }
              }
              return urls.slice(0, 6);
            })()`,
          )
          .catch(() => []),
      ])
      const finalImageUrls = domImageUrls?.length ? domImageUrls : [...liveDomImages]
      if (!hasAnyOutput() && finalImageUrls.length === 0) {
        throw new Error('ChatGPT returned no reply. Check sign-in status and try again.')
      }
      return {
        confirmedMentions,
        interactiveActions: interactiveActions ?? [],
        imageUrls: finalImageUrls,
      }
    } finally {
      removeTap()
    }
  }

  async confirmResearch(
    host: NativeWebHost,
    opts: { characterId: string; sessionUrl?: string | null; signal: AbortSignal },
    callbacks: NativeSendCallbacks,
  ): Promise<{ confirmed: boolean; result?: NativeSendResult; error?: string }> {
    return this.triggerInteractiveAction(
      host,
      {
        characterId: opts.characterId,
        sessionUrl: opts.sessionUrl,
        action: { id: 'confirm_research', label: 'Start research', nativeLabel: '开始研究', kind: 'confirm_research' },
        signal: opts.signal,
      },
      callbacks,
    ).then((res) => ({
      confirmed: res.triggered,
      ...(res.result ? { result: res.result } : {}),
      ...(res.error ? { error: res.error } : {}),
    }))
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
    const targetUrl = opts.sessionUrl || `${CHATGPT_ORIGIN}/`
    let currentHref = ''
    try {
      currentHref = (await host.executeInView<string>(viewKey, 'location.href')) || ''
    } catch {
      currentHref = ''
    }
    if (!currentHref || (extractChatGptConversationId(targetUrl) && extractChatGptConversationId(currentHref) !== extractChatGptConversationId(targetUrl))) {
      await host.ensureView(viewKey, 'chatgpt', targetUrl)
    }

    const candidates =
      opts.action.kind === 'confirm_research'
        ? [opts.action.nativeLabel || opts.action.label, '开始研究', 'Start research', 'Start', '开始']
        : [opts.action.nativeLabel || opts.action.label]
    let clicked = false
    await acquireVendorSendSlot('chatgpt', opts.signal)
    for (const label of candidates) {
      if (!label) continue
      clicked = await clickInteractiveButtonInNativeView(host, viewKey, label, {
        turnSelectors: CHATGPT_TURN_SELECTORS,
        extraContainerSelectors: ['[data-testid*="research" i]', '[role="dialog"]'],
      })
      if (clicked) break
    }
    if (!clicked) {
      return { triggered: false, error: `Button "${opts.action.label}" not found on the ChatGPT page.` }
    }

    const tracker = createMetricsTracker('chatgpt-action', `${CHATGPT_BACKEND}/conversation`)
    let fullText = ''
    let activeUrl = targetUrl
    const deadline = Date.now() + (opts.action.kind === 'confirm_research' ? 900_000 : 180_000)
    let quietTicks = 0
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300))
      const snap = await host
        .executeInView<{ text: string; generating: boolean; url: string }>(
          viewKey,
          `(() => {
            const isVis = (n) => n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
            const turns = document.querySelectorAll('article[data-testid^="conversation-turn-"] [data-message-author-role="assistant"], [data-message-author-role="assistant"]');
            const last = turns[turns.length - 1];
            const md = last?.querySelector('.markdown') || last;
            const stopVis = Array.from(document.querySelectorAll('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]')).some(isVis);
            return { text: (md?.innerText || '').trim(), generating: stopVis, url: location.href };
          })()`,
        )
        .catch(() => null)
      if (!snap) {
        quietTicks += 1
        if (quietTicks >= 4) break
        continue
      }
      if (snap.url) activeUrl = snap.url
      if (snap.text && snap.text !== fullText) {
        tracker.markChunk()
        const delta = computeDelta(fullText, snap.text)
        fullText = snap.text
        quietTicks = 0
        callbacks.onChunk(delta, fullText, {
          ...(opts.action.kind === 'confirm_research' ? { researchState: { stage: 'researching', canConfirm: false } } : {}),
        })
      } else if (fullText && !snap.generating) {
        quietTicks += 1
        if (quietTicks >= 4) break
      }
    }

    const nextActions = await detectInteractiveButtonsInNativeView(host, viewKey, {
      turnSelectors: CHATGPT_TURN_SELECTORS,
    }).catch(() => [])

    return {
      triggered: true,
      result: {
        fullText,
        currentUrl: activeUrl,
        ...(extractChatGptConversationId(activeUrl) ? { remoteConversationId: extractChatGptConversationId(activeUrl) } : {}),
        ...(opts.action.kind === 'confirm_research' ? { researchState: { stage: 'completed', canConfirm: false } } : {}),
        ...(nextActions.length ? { interactiveActions: nextActions } : {}),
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
    const conversationId = opts.remoteConversationId || extractChatGptConversationId(opts.sessionUrl)
    const session = await this.resolveSession(host)
    if (session && conversationId) {
      await host
        .fetchInSession('chatgpt', `${CHATGPT_BACKEND}/stop_conversation`, {
          method: 'POST',
          headers: this.authHeaders(session, { 'content-type': 'application/json' }),
          body: JSON.stringify({ conversation_id: conversationId }),
          timeoutMs: 5000,
        })
        .catch(() => {})
    }
  }

  getProtocolDiagnostics(host: NativeWebHost | null): NativeProtocolDiagnostics {
    return {
      providerId: 'chatgpt',
      transport: 'native_webview',
      available: Boolean(host?.isAvailable()),
      ...(this.lastMetrics ? { lastMetrics: this.lastMetrics } : {}),
      ...(this.lastUpdatedAt ? { lastUpdatedAt: this.lastUpdatedAt } : {}),
      activeStreams: this.activeStreams,
    }
  }
}
