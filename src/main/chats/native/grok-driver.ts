import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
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
  ChatReplyDocument,
  ChatsResearchState,
  ChatToolCall,
  ChatToolState,
} from '../../../shared/chats'
import { normalizeConnectorKey } from '../../../shared/chats-capabilities'
import { computeDelta } from '../adapters/base'
import type { NativeAuthStatus, NativeWebHost } from '../native-host'
import {
  createMetricsTracker,
  createNdjsonParser,
  extractDomain,
  resolveRequestedConnectors,
  stageNativeGeneratedImage,
  stageNativeGeneratedImageData,
  stripRequestedConnectorMentions,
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

const GROK_ORIGIN = 'https://grok.com'
const GROK_REST = `${GROK_ORIGIN}/rest`
const GROK_INPUT_SELECTORS = [
  'div.ProseMirror[contenteditable="true"]',
  'div.tiptap.ProseMirror[contenteditable="true"]',
  'textarea[aria-label*="Ask Grok" i]',
  'textarea',
] as const
const GROK_TURN_SELECTORS = [
  '[data-testid="assistant-message"]',
  '.response-content-markdown',
] as const

const DEFAULT_GROK_MODELS: ChatProviderModelOption[] = [
  { id: 'grok-3', name: 'Auto', description: 'Automatic model routing', selected: true },
  { id: 'grok-3-fast', name: 'Fast', description: 'Fast everyday responses', selected: false },
  { id: 'grok-3-reasoning', name: 'Expert', description: 'Deep reasoning & complex tasks', selected: false },
  { id: 'grok-3-heavy', name: 'Heavy', description: 'Maximum capability', selected: false },
]

const DEFAULT_GROK_EFFORTS: ChatProviderEffortOption[] = [
  { id: 'auto', name: 'Standard', description: 'Balanced response speed', selected: true },
  { id: 'think', name: 'Think', description: 'Step-by-step Grok reasoning', selected: false },
  { id: 'deep_search', name: 'DeepSearch', description: 'Multi-step web search & synthesis', selected: false },
  { id: 'deeper_search', name: 'DeeperSearch', description: 'Extended deep web investigation', selected: false },
]

const GROK_AUTH_REQUIRED_MSG = 'Grok sign-in required. Sign in inside the app first.'

const DEFAULT_GROK_TOOLS: ChatToolState[] = [
  { id: 'think', name: 'Think', icon: 'brain', active: false, inMenu: true },
  { id: 'deep_research', name: 'DeepSearch', icon: 'doc.text.magnifyingglass', active: false, inMenu: true },
  { id: 'image', name: 'Image Gen', icon: 'photo', active: false, inMenu: true },
  { id: 'temp_chat', name: 'Temp Chat', icon: 'eye.slash', active: false },
]

function extractGrokConversationId(url?: string | null): string | undefined {
  if (!url) return undefined
  const match = /\/c\/([a-zA-Z0-9_-]{8,})/.exec(url)
  return match?.[1]
}

function buildGrokUrl(conversationId?: string): string {
  return conversationId ? `${GROK_ORIGIN}/c/${conversationId}` : `${GROK_ORIGIN}/`
}

function grokHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    origin: GROK_ORIGIN,
    referer: `${GROK_ORIGIN}/`,
    accept: 'application/json',
    ...extra,
  }
}

const CLOUDFLARE_CHALLENGE_BODY_RE =
  /Just a moment|Performing security verification|cf-browser-verification|challenges\.cloudflare\.com/i
const GROK_CHALLENGE_MESSAGE =
  'Grok security verification required. Click "Verify in App" to complete it in the Aexus Bot web tab.'

export function isCloudflareChallengeResponse(
  status: number,
  headers?: Record<string, string>,
  body?: string,
): boolean {
  if (status !== 403 && status !== 503) return false
  if (headers) {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'cf-mitigated' && /challenge/i.test(String(v || ''))) {
        return true
      }
    }
  }
  if (typeof body === 'string' && CLOUDFLARE_CHALLENGE_BODY_RE.test(body)) {
    return true
  }
  return false
}

function createGrokChallengeError(): Error & { code: string; status: number } {
  return Object.assign(new Error(`NATIVE_CHALLENGE_REQUIRED: ${GROK_CHALLENGE_MESSAGE}`), {
    code: 'NATIVE_CHALLENGE_REQUIRED',
    status: 403,
  })
}

export class GrokNativeDriver implements NativeProviderDriver {
  readonly providerId = 'grok' as const
  private readonly modelIdByName = new Map<string, string>(
    DEFAULT_GROK_MODELS.flatMap((m) => [
      [m.name.toLowerCase(), m.id],
      [m.id.toLowerCase(), m.id],
    ]),
  )
  private readonly remoteConnectorIds = new Map<string, string>()
  private lastMetrics: ChatProtocolMetrics | undefined
  private lastUpdatedAt: string | undefined
  private lastChallengeAt = 0
  private cachedModels: { at: number; models: ChatProviderModelOption[] } | null = null
  private activeStreams = 0
  private readonly activeStops = new Map<string, () => Promise<void>>()
  private readonly documentDownloadUrls = new Map<string, string>()

  private viewKey(characterId?: string): string {
    return characterId ? `grok:${characterId}` : 'grok:pool'
  }

  clearAuthCache(): void {
    // Grok native auth relies on live partition cookies; clear any cached remote mappings so fresh auth re-discovers cleanly.
    this.remoteConnectorIds.clear()
    this.lastChallengeAt = 0
  }

  private markChallenge(): void {
    this.lastChallengeAt = Date.now()
  }

  private clearChallenge(): void {
    this.lastChallengeAt = 0
  }

  hasRecentChallenge(): boolean {
    return this.lastChallengeAt > 0 && Date.now() - this.lastChallengeAt < 5 * 60_000
  }

  private resolveModelId(requested?: string): string {
    const clean = String(requested || '').trim()
    if (!clean || clean.toLowerCase() === 'auto') return 'grok-3'
    const mapped = this.modelIdByName.get(clean.toLowerCase())
    if (mapped) return mapped
    return clean
  }

  async checkAuth(host: NativeWebHost, opts?: { force?: boolean }): Promise<NativeAuthStatus> {
    if (!opts?.force && this.hasRecentChallenge()) {
      // If the user just completed Cloudflare verification in-app, a fresh cf_clearance cookie appears in Electron.
      // Only then bypass the cached challenge and re-verify live; otherwise report challenge_required immediately.
      let hasClearance = false
      try {
        const cookies = await host.getCookies('grok', `${GROK_ORIGIN}/`)
        hasClearance = cookies.some((c) => c.name === 'cf_clearance' && Boolean(c.value))
      } catch {
        hasClearance = false
      }
      if (!hasClearance) {
        return {
          providerId: 'grok',
          authenticated: false,
          state: 'challenge_required',
          url: `${GROK_ORIGIN}/`,
          checkedAt: new Date().toISOString(),
          detail: GROK_CHALLENGE_MESSAGE,
        }
      }
    }
    try {
      const res = await host.fetchInSession('grok', `${GROK_REST}/user-settings`, {
        method: 'GET',
        headers: grokHeaders(),
        timeoutMs: 8000,
      })
      if (res.ok) {
        this.clearChallenge()
        let label: string | undefined
        try {
          const parsed = JSON.parse(res.bodyText || '{}') as Record<string, any>
          label = parsed?.email || parsed?.username || parsed?.handle || undefined
        } catch {
          // ignore
        }
        return {
          providerId: 'grok',
          authenticated: true,
          state: 'ready',
          ...(label ? { accountLabel: String(label) } : {}),
          url: `${GROK_ORIGIN}/`,
          checkedAt: new Date().toISOString(),
          detail: label ? `${label} signed in` : 'Grok native session signed in',
        }
      }
      if (isCloudflareChallengeResponse(res.status, res.headers, res.bodyText)) {
        this.markChallenge()
        return {
          providerId: 'grok',
          authenticated: false,
          state: 'challenge_required',
          url: `${GROK_ORIGIN}/`,
          checkedAt: new Date().toISOString(),
          detail: GROK_CHALLENGE_MESSAGE,
        }
      }
      if (res.status === 401 || res.status === 403) {
        return {
          providerId: 'grok',
          authenticated: false,
          state: 'login_required',
          url: `${GROK_ORIGIN}/`,
          checkedAt: new Date().toISOString(),
          detail: GROK_AUTH_REQUIRED_MSG,
        }
      }
    } catch {
      // Fall through to cookie/host auth check.
    }
    return host.getAuthStatus('grok')
  }

  async getMetaAndModels(
    host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; fresh?: boolean },
  ): Promise<NativeMetaAndModels> {
    if (opts?.fresh) this.cachedModels = null
    const useCache = !opts?.fresh && this.cachedModels && Date.now() - this.cachedModels.at < 60_000
    let models: ChatProviderModelOption[] = useCache
      ? this.cachedModels!.models.map((m) => ({ ...m }))
      : DEFAULT_GROK_MODELS.map((m) => ({ ...m }))
    if (!useCache && (!this.hasRecentChallenge() || opts?.fresh)) {
      try {
        const res = await host.fetchInSession('grok', `${GROK_REST}/models`, {
          method: 'GET',
          headers: grokHeaders(),
          timeoutMs: 8000,
        })
        if (isCloudflareChallengeResponse(res.status, res.headers, res.bodyText)) {
          this.markChallenge()
          if (opts?.fresh) throw createGrokChallengeError()
        }
        if (res.ok) {
          this.clearChallenge()
          const data = JSON.parse(res.bodyText || '{}') as {
            models?: Array<{ modelId?: string; id?: string; name?: string; displayName?: string; description?: string }>
          }
          const live = (data.models ?? [])
            .map((item, idx) => {
              const id = String(item.modelId || item.id || item.name || '').trim()
              const name = String(item.displayName || item.name || id).trim()
              if (!id || !name) return null
              this.modelIdByName.set(name.toLowerCase(), id)
              this.modelIdByName.set(id.toLowerCase(), id)
              return {
                id,
                name,
                description: typeof item.description === 'string' ? item.description : '',
                selected: idx === 0,
              }
            })
            .filter((item): item is NonNullable<typeof item> => Boolean(item))
          if (live.length > 0) {
            models = live
            this.cachedModels = { at: Date.now(), models: live.map((m) => ({ ...m })) }
          }
        }
      } catch (err) {
        if ((err as any)?.code === 'NATIVE_CHALLENGE_REQUIRED') throw err
        // Use defaults when /rest/models is unavailable.
      }
    }

    const connectors = await this.getConnectors(host, {
      characterId: opts?.characterId,
      sessionUrl: opts?.sessionUrl,
      fresh: opts?.fresh,
    }).catch((err) => {
      if ((err as any)?.code === 'NATIVE_CHALLENGE_REQUIRED') throw err
      return []
    })

    return {
      providerId: 'grok',
      currentModel: models.find((m) => m.selected)?.name || models[0]?.name || 'Auto',
      models,
      currentEffort: 'Standard',
      efforts: DEFAULT_GROK_EFFORTS.map((e) => ({ ...e })),
      tools: DEFAULT_GROK_TOOLS.map((t) => ({ ...t })),
      toolsVerified: true,
      connectors,
      supportsUpload: true,
      supportsTempChat: true,
      currentUrl: opts?.sessionUrl || `${GROK_ORIGIN}/`,
    }
  }

  /**
   * Discover ALL Grok Connectors / MCP Plugins / Skills (first-class `djf-mac` & `djf-GPU`).
   * Normalizes by `displayName`/`name` so canonical `djf-mac`/`djf-GPU` are NEVER duplicated
   * by opaque remote UUIDs, while retaining remote server IDs in `remoteConnectorIds` for wire calls.
   */
  async getConnectors(
    host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; activeIds?: readonly string[]; fresh?: boolean },
  ): Promise<ChatConnectorItem[]> {
    const activeSet = new Set((opts?.activeIds ?? []).map((id) => normalizeConnectorKey(id).toLowerCase()))
    const discovered = new Map<string, ChatConnectorItem>()

    const registerItem = (raw: {
      remoteId?: string
      name?: string
      label?: string
      description?: string
      kind?: ChatConnectorItem['kind']
      available?: boolean
      aliases?: string[]
    }) => {
      const displayName = String(raw.label || raw.name || raw.remoteId || '').trim()
      if (!displayName) return
      // Normalize by human-readable name first (so opaque UUID `entry.id` merges onto canonical `djf-mac`/`djf-GPU`)
      const normId = normalizeConnectorKey(displayName)
      const key = normId.toLowerCase()
      if (raw.remoteId && raw.remoteId !== normId) {
        this.remoteConnectorIds.set(key, raw.remoteId)
      }
      const existing = discovered.get(key)
      discovered.set(key, {
        id: normId,
        name: existing?.name || displayName,
        label: existing?.label || displayName,
        description: raw.description || existing?.description,
        providerId: 'grok',
        kind: raw.kind || existing?.kind || 'mcp',
        enabled: activeSet.has(key) || (raw.remoteId ? activeSet.has(raw.remoteId.toLowerCase()) : false),
        available: raw.available !== undefined ? raw.available : (existing?.available ?? true),
        aliases: [...new Set([...(existing?.aliases ?? []), ...(raw.aliases ?? []), displayName, normId])],
        trigger: '@',
      })
    }

    // 1. Probe Grok's native connectors / MCP / tools REST endpoints (only surface genuinely connected/discovered entries).
    const endpoints = [
      `${GROK_REST}/connectors`,
      `${GROK_REST}/mcp/servers`,
      `${GROK_REST}/tools`,
      `${GROK_REST}/user-settings`,
    ]
    let probedConnectorEndpointOk = false
    for (const endpoint of endpoints) {
      try {
        const res = await host.fetchInSession('grok', endpoint, {
          method: 'GET',
          headers: grokHeaders(),
          timeoutMs: 6000,
        })
        if (isCloudflareChallengeResponse(res.status, res.headers, res.bodyText)) {
          this.markChallenge()
          break
        }
        if (!res.ok) continue
        this.clearChallenge()
        const data = JSON.parse(res.bodyText || '{}') as Record<string, any>
        const lists = [
          data.connectors,
          data.mcpServers,
          data.mcp_servers,
          data.plugins,
          data.tools,
          data.skills,
          data.connectedApps,
          data.userConnectors,
          Array.isArray(data) ? data : undefined,
        ]
        if (lists.some((l) => Array.isArray(l))) probedConnectorEndpointOk = true
        for (const list of lists) {
          if (!Array.isArray(list)) continue
          for (const entry of list) {
            const name = String(entry?.displayName || entry?.name || entry?.label || entry?.slug || entry?.id || '').trim()
            if (!name || /^(?:add connector|manage|settings)$/i.test(name)) continue
            registerItem({
              remoteId: typeof entry?.id === 'string' && entry.id.trim() ? entry.id.trim() : undefined,
              name,
              label: name,
              description: typeof entry?.description === 'string' ? entry.description.slice(0, 140) : undefined,
              kind: entry?.type === 'skill' ? 'plugin' : 'mcp',
              available: entry?.connected !== false && entry?.enabled !== false,
            })
          }
        }
      } catch (err) {
        if ((err as any)?.code === 'NATIVE_CHALLENGE_REQUIRED') throw err
        // Endpoint may not exist on all Grok accounts; continue cleanly.
      }
    }

    // 2. Also probe Grok's live attach -> Skills / Connectors menu via warm WebView (bypasses REST-only Cloudflare blocks or empty REST responses)
    if ((opts?.fresh || discovered.size === 0) && host.isAvailable()) {
      try {
        const viewKey = this.viewKey(opts?.characterId)
        await host.ensureView(viewKey, 'grok', opts?.sessionUrl || `${GROK_ORIGIN}/`)
        const liveChoices = await discoverComposerOptionsInNativeView(host, viewKey, {
          providerId: 'grok',
          inputSelectors: GROK_INPUT_SELECTORS,
          trigger: '@',
          query: '',
          includeGrokSkillsMenu: true,
        })
        for (const choice of liveChoices) {
          registerItem({
            name: choice.label,
            label: choice.label,
            description: choice.description,
            kind: choice.kind === 'skill' ? 'plugin' : 'mcp',
            available: true,
          })
        }
      } catch {
        // Non-fatal; return whatever REST endpoints discovered.
      }
    }

    return [...discovered.values()]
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
            (item.aliases ?? []).some((a) => a.toLowerCase().includes(term)),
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
    return DEFAULT_GROK_TOOLS.filter((tool) => !term || tool.name.toLowerCase().includes(term) || tool.id.includes(term)).map(
      (tool) => ({
        trigger: '/' as const,
        query: opts.query,
        label: tool.name,
        kind: 'tool' as const,
      }),
    )
  }

  async listConversations(
    host: NativeWebHost,
    opts?: { limit?: number; offset?: number; query?: string },
  ): Promise<ChatChromeConversation[]> {
    const pageSize = Math.min(100, Math.max(1, opts?.limit ?? 40))
    const res = await host.fetchInSession('grok', `${GROK_REST}/app-chat/conversations?pageSize=${pageSize}`, {
      method: 'GET',
      headers: grokHeaders(),
      timeoutMs: 10000,
    })
    if (isCloudflareChallengeResponse(res.status, res.headers, res.bodyText)) {
      this.markChallenge()
      throw createGrokChallengeError()
    }
    if (!res.ok) return []
    this.clearChallenge()
    const data = JSON.parse(res.bodyText || '{}') as {
      conversations?: Array<{ conversationId?: string; id?: string; title?: string }>
    }
    const term = (opts?.query || '').trim().toLowerCase()
    const list = (data.conversations ?? [])
      .map((item) => {
        const id = String(item.conversationId || item.id || '').trim()
        if (!id) return null
        return {
          id,
          title: String(item.title || 'Grok Conversation').trim(),
          url: buildGrokUrl(id),
        }
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .filter((item) => !term || item.title.toLowerCase().includes(term))
    const offset = Math.max(0, opts?.offset ?? 0)
    return list.slice(offset, offset + pageSize)
  }

  async readConversation(
    host: NativeWebHost,
    opts: { url?: string; remoteConversationId?: string; title?: string },
  ): Promise<NativeConversationHistory> {
    let conversationId = opts.remoteConversationId || extractGrokConversationId(opts.url)
    if (!conversationId && opts.title) {
      const list = await this.listConversations(host, { limit: 50, query: opts.title })
      const exact = list.find((c) => c.title.toLowerCase() === opts.title!.trim().toLowerCase()) ?? list[0]
      conversationId = exact?.id
    }
    if (!conversationId) {
      throw new Error('Provide a valid Grok conversation URL or title.')
    }

    const nodeRes = await host.fetchInSession(
      'grok',
      `${GROK_REST}/app-chat/conversations/${encodeURIComponent(conversationId)}/response-node?includeThreads=true`,
      { method: 'GET', headers: grokHeaders(), timeoutMs: 10000 },
    )
    if (isCloudflareChallengeResponse(nodeRes.status, nodeRes.headers, nodeRes.bodyText)) {
      this.markChallenge()
      throw createGrokChallengeError()
    }
    if (!nodeRes.ok) {
      throw new Error(`Failed to read Grok conversation nodes (HTTP ${nodeRes.status})`)
    }
    this.clearChallenge()
    const nodeData = JSON.parse(nodeRes.bodyText || '{}') as {
      responseNodes?: Array<{ responseId?: string }>
      title?: string
    }
    const responseIds = (nodeData.responseNodes ?? [])
      .map((n) => String(n?.responseId || '').trim())
      .filter(Boolean)

    let responses: any[] = []
    if (responseIds.length > 0) {
      const loadRes = await host.fetchInSession(
        'grok',
        `${GROK_REST}/app-chat/conversations/${encodeURIComponent(conversationId)}/load-responses`,
        {
          method: 'POST',
          headers: grokHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify({ responseIds }),
          timeoutMs: 12000,
        },
      )
      if (loadRes.ok) {
        const loaded = JSON.parse(loadRes.bodyText || '{}') as { responses?: any[] }
        responses = Array.isArray(loaded.responses) ? loaded.responses : []
      }
    }

    const messages: NativeConversationMessage[] = []
    let currentModel = ''
    for (const r of responses) {
      const sender = String(r?.sender || '').toLowerCase()
      const role: 'user' | 'assistant' = sender === 'human' || sender === 'user' ? 'user' : 'assistant'
      let text = String(r?.message || r?.text || '').trim()
      const rawImgs: unknown[] = Array.isArray(r?.generatedImageUrls) ? r.generatedImageUrls : []
      if (role === 'assistant' && rawImgs.length > 0) {
        const imgMd: string[] = []
        for (const rawImg of rawImgs.slice(0, 6)) {
          const imgStr = typeof rawImg === 'string' ? rawImg.trim() : ''
          if (!imgStr) continue
          const resolved = /^https?:\/\//i.test(imgStr)
            ? imgStr
            : imgStr.startsWith('/')
              ? `${GROK_ORIGIN}${imgStr}`
              : `https://assets.grok.com/${imgStr.replace(/^\/+/, '')}`
          const staged = await stageNativeGeneratedImage(host, 'grok', resolved, grokHeaders({ accept: 'image/*,*/*' }))
          if (staged) imgMd.push(`![image](${staged})`)
        }
        if (imgMd.length) text = `${text ? `${text}\n\n` : ''}${imgMd.join('\n\n')}`
      }
      if (!text) continue
      const thinkingText = typeof r?.thinkingTrace === 'string' && r.thinkingTrace.trim() ? r.thinkingTrace.trim() : undefined
      const citations: ChatCitation[] = []
      if (Array.isArray(r?.webSearchResults)) {
        for (const item of r.webSearchResults) {
          const url = String(item?.url || '').trim()
          if (!url) continue
          citations.push({
            title: String(item?.title || extractDomain(url) || url),
            url,
            domain: extractDomain(url),
            ...(item?.preview ? { snippet: String(item.preview).slice(0, 220) } : {}),
          })
        }
      }
      const documents: ChatReplyDocument[] = []
      const histDocs = Array.isArray(r?.fileAttachments) ? r.fileAttachments : []
      for (const art of histDocs) {
        const name = String(art?.fileName || art?.name || '').trim()
        const id = String(art?.fileId || art?.id || name).trim()
        if (name && id && !documents.some((d) => d.id === id)) {
          if (typeof art?.downloadUrl === 'string' && art.downloadUrl.startsWith('https://')) {
            this.documentDownloadUrls.set(`${conversationId}:${id}`, art.downloadUrl)
          }
          documents.push({ id, name })
        }
      }
      if (typeof r?.model === 'string' && r.model) currentModel = r.model
      const created = r?.createTime ? Math.floor(Date.parse(String(r.createTime)) / 1000) : undefined
      messages.push({
        role,
        text,
        ...(Number.isFinite(created) ? { created } : {}),
        ...(typeof r?.model === 'string' ? { modelId: r.model } : {}),
        ...(thinkingText ? { thinkingText } : {}),
        ...(citations.length ? { citations } : {}),
        ...(documents.length ? { documents } : {}),
      })
    }

    return {
      providerId: 'grok',
      title: String(nodeData.title || 'Grok Conversation'),
      url: buildGrokUrl(conversationId),
      remoteConversationId: conversationId,
      ...(currentModel ? { currentModel } : {}),
      messages,
    }
  }

  private async uploadAttachments(
    host: NativeWebHost,
    attachments: NativeSendRequest['attachments'],
  ): Promise<{ fileAttachmentIds: string[]; imageAttachmentIds: string[] }> {
    const fileAttachmentIds: string[] = []
    const imageAttachmentIds: string[] = []
    for (const item of attachments) {
      const buf = await fs.readFile(item.path)
      const res = await host.fetchInSession('grok', `${GROK_REST}/app-chat/upload-file`, {
        method: 'POST',
        headers: grokHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({
          fileName: item.name,
          fileMimeType: item.mimeType || 'application/octet-stream',
          content: buf.toString('base64'),
        }),
        timeoutMs: 25000,
      })
      if (isCloudflareChallengeResponse(res.status, res.headers, res.bodyText)) {
        this.markChallenge()
        throw createGrokChallengeError()
      }
      if (!res.ok) {
        throw new Error(`Grok attachment upload failed (HTTP ${res.status})`)
      }
      this.clearChallenge()
      const data = JSON.parse(res.bodyText || '{}') as { fileMetadataId?: string; id?: string }
      const id = String(data.fileMetadataId || data.id || '').trim()
      if (!id) throw new Error('Grok did not return an attachment ID.')
      if (item.isImage) imageAttachmentIds.push(id)
      else fileAttachmentIds.push(id)
    }
    return { fileAttachmentIds, imageAttachmentIds }
  }

  async sendPrompt(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
  ): Promise<NativeSendResult> {
    let activeConversationId = req.newChat
      ? undefined
      : req.remoteConversationId || extractGrokConversationId(req.sessionUrl)
    const endpoint = activeConversationId
      ? `${GROK_REST}/app-chat/conversations/${encodeURIComponent(activeConversationId)}/responses`
      : `${GROK_REST}/app-chat/conversations/new`

    const tracker = createMetricsTracker('grok-rest-ndjson', endpoint)
    this.activeStreams += 1
    const viewKey = this.viewKey(req.characterId)

    const requestedConnectors = resolveRequestedConnectors(req.prompt, req.connectors, req.composerSelections)
    const wireConnectorIds = requestedConnectors.map(
      (c) => this.remoteConnectorIds.get(c.toLowerCase()) || c,
    )
    const nativeGrokSkills = Array.isArray(req.composerSelections)
      ? req.composerSelections
          .filter((sel) => sel?.trigger === '@' && sel.kind === 'skill' && typeof sel.label === 'string' && sel.label.trim())
          .map((sel) => sel.label.trim())
      : []
    const hasComposerAtApps = Array.isArray(req.composerSelections)
      && req.composerSelections.some((sel) => sel?.trigger === '@' && sel.kind === 'app' && typeof sel.label === 'string' && sel.label.trim())
    const tools = applySlashSelectionsToTools(req.tools, req.composerSelections)
    const providerModeLower = String(req.providerMode || '').trim().toLowerCase()
    const isBuilderMode = providerModeLower === 'builder' || providerModeLower === 'build' || providerModeLower === 'grok_builder'
    const requiresOfficialView = isBuilderMode || nativeGrokSkills.length > 0 || hasComposerAtApps
    const effortLower = (req.effort || '').toLowerCase()
    const isThinking = tools.includes('think') || effortLower === 'think' || effortLower === 'high'
    const isDeepSearch =
      tools.includes('deep_research') || effortLower === 'deep_search' || effortLower === 'deepsearch'
    const isDeeperSearch = effortLower === 'deeper_search' || effortLower === 'deepersearch'
    const temporary = tools.includes('temp_chat')

    let fullText = ''
    let thinkingText = ''
    const toolCalls: ChatToolCall[] = []
    const citationMap = new Map<string, ChatCitation>()
    const replyDocuments: ChatReplyDocument[] = []
    const generatedImageUrls = new Set<string>()
    let researchState: ChatsResearchState | undefined = isDeepSearch || isDeeperSearch ? { stage: 'researching' } : undefined
    let usingViewFallback = false

    const abortController = new AbortController()
    const onParentAbort = () => abortController.abort(req.signal.reason)
    if (req.signal.aborted) abortController.abort(req.signal.reason)
    else req.signal.addEventListener('abort', onParentAbort, { once: true })

    this.activeStops.set(req.characterId, async () => {
      abortController.abort(new Error('Stopped by user'))
      if (usingViewFallback) {
        await host
          .executeInView(
            viewKey,
            `(() => {
              const btn = document.querySelector('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止"]');
              btn?.click();
            })()`,
          )
          .catch(() => {})
      }
    })

    try {
      let fileAttachmentIds: string[] = []
      let imageAttachmentIds: string[] = []
      let uploadHitFallback = false
      if (req.attachments.length > 0) {
        try {
          const uploaded = await this.uploadAttachments(host, req.attachments)
          fileAttachmentIds = uploaded.fileAttachmentIds
          imageAttachmentIds = uploaded.imageAttachmentIds
        } catch (err) {
          if ((err as any)?.code === 'NATIVE_CHALLENGE_REQUIRED') {
            tracker.setError('NATIVE_CHALLENGE_REQUIRED')
            throw err
          }
          const msg = (err as Error)?.message || ''
          if (/HTTP (?:400|403|429)\b/.test(msg)) {
            uploadHitFallback = true
          } else {
            throw err
          }
        }
      }

      const explicitImageGen = tools.includes('image')
      const payload: Record<string, any> = {
        temporary,
        modelName: this.resolveModelId(req.model),
        message: req.prompt,
        fileAttachments: fileAttachmentIds,
        imageAttachments: imageAttachmentIds,
        disableSearch: false,
        // Keep Grok's native auto image generation enabled by default; boost via toolOverrides when Image pill is explicitly ON.
        enableImageGeneration: true,
        returnImageBytes: false,
        enableImageStreaming: true,
        imageGenerationCount: 2,
        forceConcise: false,
        toolOverrides: {
          ...(explicitImageGen ? { imageGen: true } : {}),
          ...(wireConnectorIds.length ? { connectors: wireConnectorIds, mcpServers: wireConnectorIds } : {}),
        },
        enableSideBySide: false,
        sendFinalMetadata: true,
        isReasoning: isThinking,
        deepsearchPreset: isDeeperSearch ? 'deeper' : isDeepSearch ? 'default' : '',
        ...(wireConnectorIds.length ? { connectorIds: wireConnectorIds } : {}),
      }

      const streamingImagesById = new Map<string, { url: string; progress: number; prompt?: string }>()
      const stagedByRawUrl = new Map<string, string>()
      const stagingInFlight = new Map<string, Promise<string | null>>()
      let latestImageGen: ChatImageGenState | undefined
      let imageGenSeq = 0
      let lastPartialInlineSig = ''

      const resolveGrokImgUrl = (imgStr: string) =>
        /^https?:\/\//i.test(imgStr)
          ? imgStr
          : imgStr.startsWith('/')
            ? `${GROK_ORIGIN}${imgStr}`
            : `https://assets.grok.com/${imgStr.replace(/^\/+/, '')}`

      const emitGrokImageGen = (next: ChatImageGenState) => {
        if (
          latestImageGen &&
          latestImageGen.status === next.status &&
          latestImageGen.progress === next.progress &&
          latestImageGen.previewUrl === next.previewUrl &&
          latestImageGen.prompt === next.prompt
        ) {
          return
        }
        latestImageGen = next
        callbacks.onStatus('provider_creating_image', {
          ...(thinkingText ? { thinkingText } : {}),
          ...(researchState ? { researchState } : {}),
          imageGen: next,
        })
      }

      const stageGrokImgOnce = (resolvedUrl: string): Promise<string | null> => {
        const cached = stagedByRawUrl.get(resolvedUrl)
        if (cached) return Promise.resolve(cached)
        const inflight = stagingInFlight.get(resolvedUrl)
        if (inflight) return inflight
        const task = (
          !/^https?:\/\//i.test(resolvedUrl)
            ? Promise.resolve(stageNativeGeneratedImageData('grok', resolvedUrl))
            : stageNativeGeneratedImage(host, 'grok', resolvedUrl, grokHeaders({ accept: 'image/*,*/*' }))
        )
          .then((staged) => {
            if (staged) stagedByRawUrl.set(resolvedUrl, staged)
            return staged
          })
          .catch(() => null)
          .finally(() => {
            stagingInFlight.delete(resolvedUrl)
          })
        stagingInFlight.set(resolvedUrl, task)
        return task
      }

      const handleObject = (obj: Record<string, any>) => {
        const result = obj.result || obj
        const conv = result.conversation
        if (conv?.conversationId && conv.conversationId !== activeConversationId) {
          activeConversationId = String(conv.conversationId)
          callbacks.onConversationUrl?.(buildGrokUrl(activeConversationId), activeConversationId)
        }
        const resp = result.response || result
        if (!resp || typeof resp !== 'object') return

        // Tool / connector invocation events
        const toolEvent = resp.toolUsageCard || resp.toolCall || resp.mcpToolCall
        if (toolEvent && typeof toolEvent === 'object') {
          const toolId = String(toolEvent.toolUsageCardId || toolEvent.id || randomUUID())
          const rawName = String(toolEvent.toolName || toolEvent.name || toolEvent.connectorName || 'tool')
          const connectorId = normalizeConnectorKey(toolEvent.connectorName || toolEvent.serverName || rawName)
          const existing = toolCalls.find((t) => t.id === toolId)
          const status: ChatToolCall['status'] =
            toolEvent.error ? 'error' : toolEvent.output || toolEvent.result || toolEvent.completed ? 'done' : 'running'
          if (existing) {
            existing.status = status
            if (toolEvent.output || toolEvent.result) {
              existing.output = String(toolEvent.output || toolEvent.result).slice(0, 600)
            }
          } else {
            toolCalls.push({
              id: toolId,
              name: rawName,
              ...(connectorId === 'djf-mac' || connectorId === 'djf-GPU' ? { connectorId } : {}),
              status,
              ...(toolEvent.input || toolEvent.args
                ? { input: typeof toolEvent.input === 'string' ? toolEvent.input : JSON.stringify(toolEvent.input || toolEvent.args).slice(0, 400) }
                : {}),
              ...(toolEvent.output || toolEvent.result ? { output: String(toolEvent.output || toolEvent.result).slice(0, 600) } : {}),
            })
          }
          callbacks.onToolCall?.([...toolCalls])
        }

        // Parse cardAttachmentsJson (Grok structured search / artifact / connector cards)
        const cardsRaw = resp.cardAttachmentsJson || resp.modelResponse?.cardAttachmentsJson
        if (Array.isArray(cardsRaw)) {
          for (const rawCard of cardsRaw) {
            try {
              const card = typeof rawCard === 'string' ? JSON.parse(rawCard) : rawCard
              if (card?.fileName || card?.title && card?.downloadUrl) {
                const name = String(card.fileName || card.title).trim()
                const id = String(card.fileId || card.id || name).trim()
                if (typeof card.downloadUrl === 'string' && card.downloadUrl.startsWith('https://')) {
                  this.documentDownloadUrls.set(`${activeConversationId || ''}:${id}`, card.downloadUrl)
                }
                if (name && id && !replyDocuments.some((d) => d.id === id)) {
                  replyDocuments.push({ id, name })
                }
              }
            } catch {
              // Ignore malformed card JSON.
            }
          }
        }

        // Citations / web search results
        const webResults = resp.webSearchResults || resp.modelResponse?.webSearchResults
        if (Array.isArray(webResults)) {
          for (const item of webResults) {
            const url = String(item?.url || '').trim()
            if (!url) continue
            citationMap.set(url, {
              title: String(item?.title || extractDomain(url) || url),
              url,
              domain: extractDomain(url),
              ...(item?.preview ? { snippet: String(item.preview).slice(0, 220) } : {}),
            })
          }
          if (citationMap.size) callbacks.onCitations?.([...citationMap.values()])
        }

        // Generated images (progressive streaming frames + inline partial bytes + authoritative final URLs)
        const sig = resp.streamingImageGenerationResponse
        if (sig && typeof sig === 'object') {
          const imageId = String(sig.imageId || sig.id || 'grok-img-0')
          const rawProg = typeof sig.progress === 'number' && Number.isFinite(sig.progress) ? sig.progress : undefined
          const progress =
            rawProg !== undefined
              ? rawProg > 0 && rawProg <= 1
                ? Math.max(1, Math.min(100, Math.round(rawProg * 100)))
                : Math.max(0, Math.min(100, Math.round(rawProg)))
              : latestImageGen?.progress
          const promptHint = typeof sig.prompt === 'string' && sig.prompt.trim() ? sig.prompt.trim().slice(0, 240) : latestImageGen?.prompt
          const partialObj = sig.partialImage && typeof sig.partialImage === 'object' ? sig.partialImage : undefined
          const inlineB64 =
            (typeof sig.imageBytes === 'string' && sig.imageBytes.trim()) ||
            (typeof sig.b64_json === 'string' && sig.b64_json.trim()) ||
            (typeof sig.partialImage === 'string' && !/^https?:\/\//i.test(sig.partialImage.trim()) && sig.partialImage.trim()) ||
            (typeof partialObj?.imageBytes === 'string' && partialObj.imageBytes.trim()) ||
            (typeof partialObj?.b64_json === 'string' && partialObj.b64_json.trim()) ||
            (typeof partialObj?.data === 'string' && partialObj.data.trim()) ||
            ''
          const rawImgStr =
            (typeof sig.imageUrl === 'string' && sig.imageUrl.trim()) ||
            (typeof sig.partialImage === 'string' && /^https?:\/\//i.test(sig.partialImage.trim()) && sig.partialImage.trim()) ||
            (typeof partialObj?.url === 'string' && partialObj.url.trim()) ||
            (typeof partialObj?.imageUrl === 'string' && partialObj.imageUrl.trim()) ||
            ''

          let stagedInline: string | null = null
          if (inlineB64 && inlineB64.length >= 64) {
            const b64Sig = `${inlineB64.length}:${inlineB64.slice(0, 24)}:${inlineB64.slice(-24)}`
            if (b64Sig !== lastPartialInlineSig) {
              lastPartialInlineSig = b64Sig
              stagedInline = stageNativeGeneratedImageData('grok', inlineB64)
            } else {
              stagedInline = latestImageGen?.previewUrl ?? null
            }
            if (stagedInline) {
              if (!rawImgStr) stagedByRawUrl.set(inlineB64, stagedInline)
              streamingImagesById.set(imageId, {
                url: rawImgStr ? resolveGrokImgUrl(rawImgStr) : inlineB64,
                progress: progress ?? 50,
                prompt: promptHint,
              })
              emitGrokImageGen({
                status: 'partial',
                ...(progress !== undefined ? { progress } : { progress: Math.min(92, Math.max(25, (latestImageGen?.progress ?? 12) + 18)) }),
                previewUrl: stagedInline,
                ...(promptHint ? { prompt: promptHint } : {}),
              })
            }
          }

          if (rawImgStr) {
            const resolved = resolveGrokImgUrl(rawImgStr)
            streamingImagesById.set(imageId, { url: resolved, progress: progress ?? 50, prompt: promptHint })
            const cachedPreview = stagedByRawUrl.get(resolved)
            if (cachedPreview) {
              emitGrokImageGen({
                status: 'partial',
                ...(progress !== undefined ? { progress } : {}),
                previewUrl: cachedPreview,
                ...(promptHint ? { prompt: promptHint } : {}),
              })
            } else {
              if (!stagedInline) {
                emitGrokImageGen({
                  status: latestImageGen?.previewUrl ? 'partial' : 'generating',
                  ...(progress !== undefined ? { progress } : {}),
                  ...(latestImageGen?.previewUrl ? { previewUrl: latestImageGen.previewUrl } : {}),
                  ...(promptHint ? { prompt: promptHint } : {}),
                })
              }
              const mySeq = ++imageGenSeq
              void stageGrokImgOnce(resolved).then((staged) => {
                if (!staged) return
                if (mySeq >= imageGenSeq || !latestImageGen?.previewUrl) {
                  emitGrokImageGen({
                    status: 'partial',
                    progress: Math.max(progress ?? 0, latestImageGen?.progress ?? 0) || undefined,
                    previewUrl: staged,
                    ...(promptHint ? { prompt: promptHint } : {}),
                  })
                }
              })
            }
          } else if (!stagedInline) {
            emitGrokImageGen({
              status: latestImageGen?.previewUrl ? 'partial' : 'generating',
              progress: progress ?? latestImageGen?.progress ?? 8,
              ...(latestImageGen?.previewUrl ? { previewUrl: latestImageGen.previewUrl } : {}),
              ...(promptHint ? { prompt: promptHint } : {}),
            })
          }
        }

        const rawImages: unknown[] = [
          ...(Array.isArray(resp.generatedImageUrls) ? resp.generatedImageUrls : []),
          ...(Array.isArray(resp.modelResponse?.generatedImageUrls) ? resp.modelResponse.generatedImageUrls : []),
        ]
        for (const rawImg of rawImages) {
          const imgStr = typeof rawImg === 'string' ? rawImg.trim() : ''
          if (!imgStr) continue
          const resolved = resolveGrokImgUrl(imgStr)
          generatedImageUrls.add(resolved)
          void stageGrokImgOnce(resolved)
        }

        // Generated documents / artifacts
        const artifacts = resp.fileAttachments || resp.modelResponse?.fileAttachments || resp.artifacts
        if (Array.isArray(artifacts)) {
          for (const art of artifacts) {
            const name = String(art?.fileName || art?.name || '').trim()
            const id = String(art?.fileId || art?.id || name).trim()
            if (!name || !id) continue
            if (typeof art?.downloadUrl === 'string' && art.downloadUrl.startsWith('https://')) {
              this.documentDownloadUrls.set(`${activeConversationId || ''}:${id}`, art.downloadUrl)
            }
            if (!replyDocuments.some((d) => d.id === id)) {
              replyDocuments.push({ id, name })
            }
          }
        }

        // Token streaming (thinking vs answer)
        if (typeof resp.token === 'string' && resp.token.length > 0) {
          if (resp.isThinking) {
            thinkingText += resp.token
            callbacks.onStatus('thinking', {
              thinkingText,
              ...(researchState ? { researchState } : {}),
            })
          } else {
            tracker.markChunk()
            fullText += resp.token
            callbacks.onChunk(resp.token, fullText, {
              ...(thinkingText ? { thinkingText } : {}),
              ...(researchState ? { researchState } : {}),
              ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
              ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
            })
          }
        }

        // Final modelResponse payload (including thinkingTrace + authoritative final message)
        const finalThinking = resp.modelResponse?.thinkingTrace
        if (typeof finalThinking === 'string' && finalThinking.trim() && finalThinking.trim() !== thinkingText) {
          thinkingText = finalThinking.trim()
          callbacks.onStatus('thinking', {
            thinkingText,
            ...(researchState ? { researchState } : {}),
          })
        }
        const finalMsg = resp.modelResponse?.message
        if (typeof finalMsg === 'string' && finalMsg && finalMsg !== fullText) {
          const delta = computeDelta(fullText, finalMsg)
          tracker.markChunk()
          fullText = finalMsg
          callbacks.onChunk(delta, fullText, {
            ...(thinkingText ? { thinkingText } : {}),
            ...(researchState ? { researchState: { ...researchState, stage: 'completed', sourcesCount: citationMap.size || undefined } } : {}),
            ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
            ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
          })
        }
        if (resp.modelResponse && researchState) {
          researchState = { ...researchState, stage: 'completed', sourcesCount: citationMap.size || undefined }
        }
      }

      const parser = createNdjsonParser(handleObject)
      let rawErrorBody = ''
      callbacks.onStatus('waiting_reply')

      const meta = uploadHitFallback || requiresOfficialView
        ? {
            ok: false,
            status: 403,
            statusText: isBuilderMode
              ? 'Builder View Route'
              : nativeGrokSkills.length > 0
                ? 'Native Skill View Route'
                : 'Forbidden',
            url: endpoint,
            headers: {},
          }
        : await (async () => {
            const slot = await beginVendorSendSlot('grok', req.signal)
            try {
              return await host.streamFetchInSession(
                'grok',
                endpoint,
                {
                  method: 'POST',
                  headers: grokHeaders({
                    'content-type': 'application/json',
                    accept: 'application/x-ndjson, text/event-stream, application/json',
                  }),
                  body: JSON.stringify(payload),
                  timeoutMs: isDeepSearch || isDeeperSearch ? 900_000 : 180_000,
                  onResponseHeaders: () => slot.release(),
                },
                (chunk) => {
                  slot.release()
                  if (!fullText && rawErrorBody.length < 4096) {
                    rawErrorBody += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
                  }
                  parser.push(chunk)
                },
                abortController.signal,
              )
            } finally {
              slot.release()
            }
          })()
      parser.end()
      tracker.setStatus(meta.status)

      const hasGeneratedImage = () => generatedImageUrls.size > 0 || streamingImagesById.size > 0
      if (!meta.ok && !fullText && !hasGeneratedImage() && isCloudflareChallengeResponse(meta.status, meta.headers, rawErrorBody)) {
        this.markChallenge()
        tracker.setError('NATIVE_CHALLENGE_REQUIRED')
        this.lastMetrics = tracker.finish()
        this.lastUpdatedAt = new Date().toISOString()
        throw createGrokChallengeError()
      }
      if (meta.ok) {
        this.clearChallenge()
      }

      let viewTapStatus: number | undefined
      let interactiveActions: ChatInteractiveAction[] = []
      let nativeSelections: string[] = [...requestedConnectors, ...nativeGrokSkills]
      let viewDomImageUrls: string[] = []
      if (requiresOfficialView || (!meta.ok && !fullText && !hasGeneratedImage() && (meta.status === 403 || meta.status === 400 || meta.status === 429))) {
        // Fallback to genuine in-app WebContentsView official submission when Grok requires page runtime headers.
        usingViewFallback = true
        tracker.markFallback()
        const viewMeta = await this.sendViaOfficialView(
          host,
          viewKey,
          { ...req, tools },
          activeConversationId,
          requestedConnectors,
          abortController.signal,
          handleObject,
          {
            onText: (nextText) => {
              if (nextText && nextText !== fullText) {
                const delta = computeDelta(fullText, nextText)
                tracker.markChunk()
                fullText = nextText
                callbacks.onChunk(delta, fullText, {
                  ...(thinkingText ? { thinkingText } : {}),
                  ...(researchState ? { researchState } : {}),
                })
              }
            },
            onUrl: (url) => {
              const cid = extractGrokConversationId(url)
              if (cid) activeConversationId = cid
              callbacks.onConversationUrl?.(url, cid)
            },
            onStatus: (status) => {
              viewTapStatus = status
              tracker.setStatus(status)
            },
            onImageGen: (patch) => {
              emitGrokImageGen({
                status: patch.status ?? (latestImageGen?.previewUrl ? 'partial' : 'generating'),
                ...(patch.progress !== undefined ? { progress: patch.progress } : latestImageGen?.progress !== undefined ? { progress: latestImageGen.progress } : {}),
                ...(patch.previewUrl ? { previewUrl: patch.previewUrl } : latestImageGen?.previewUrl ? { previewUrl: latestImageGen.previewUrl } : {}),
                ...(patch.prompt ? { prompt: patch.prompt } : latestImageGen?.prompt ? { prompt: latestImageGen.prompt } : {}),
              })
            },
            onLiveDomImage: (src) => {
              const resolved = src.startsWith('data:image/') ? src : resolveGrokImgUrl(src)
              generatedImageUrls.add(resolved)
              void stageGrokImgOnce(resolved).then((staged) => {
                if (staged) {
                  emitGrokImageGen({
                    status: 'partial',
                    progress: Math.max(85, latestImageGen?.progress ?? 60),
                    previewUrl: staged,
                  })
                }
              })
            },
            hasText: () => fullText.length > 0,
            hasImage: () => hasGeneratedImage() || viewDomImageUrls.length > 0,
          },
        )
        if (viewMeta.interactiveActions.length) interactiveActions = viewMeta.interactiveActions
        if (viewMeta.confirmedMentions.length) nativeSelections = viewMeta.confirmedMentions
        if (viewMeta.imageUrls.length) {
          viewDomImageUrls = viewMeta.imageUrls
          for (const img of viewMeta.imageUrls) {
            generatedImageUrls.add(img.startsWith('data:image/') ? img : resolveGrokImgUrl(img))
          }
        }
      } else if (!meta.ok && !fullText && !hasGeneratedImage()) {
        if (meta.status === 401) {
          throw Object.assign(new Error(GROK_AUTH_REQUIRED_MSG), {
            code: 'NATIVE_AUTH_REQUIRED',
            status: 401,
          })
        }
        throw new Error(`Grok request failed (HTTP ${meta.status})`)
      }

      for (const tc of toolCalls) {
        if (tc.status === 'running') tc.status = 'done'
      }
      if (stagingInFlight.size > 0) {
        await Promise.allSettled([...stagingInFlight.values()])
      }
      const finalImageList =
        generatedImageUrls.size > 0
          ? [...generatedImageUrls]
          : [...streamingImagesById.values()].map((item) => item.url)
      if (finalImageList.length > 0) {
        const stagedMd: string[] = []
        let lastStaged: string | undefined
        for (const imgUrl of finalImageList) {
          const staged = stagedByRawUrl.get(imgUrl) ?? (await stageGrokImgOnce(imgUrl))
          if (staged && !fullText.includes(staged)) {
            stagedMd.push(`![image](${staged})`)
            lastStaged = staged
          }
        }
        if (stagedMd.length) {
          const addition = `${fullText ? '\n\n' : ''}${stagedMd.join('\n\n')}`
          fullText += addition
          callbacks.onChunk(addition, fullText, {
            ...(thinkingText ? { thinkingText } : {}),
            ...(researchState ? { researchState } : {}),
            ...(lastStaged ? { imageGen: { status: 'done', progress: 100, previewUrl: lastStaged } } : {}),
            ...(toolCalls.length ? { toolCalls: [...toolCalls] } : {}),
            ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
          })
        }
      }
      if (usingViewFallback && viewTapStatus === undefined && fullText) {
        tracker.setStatus(200)
      }
      const metrics = tracker.finish()
      if (usingViewFallback) {
        metrics.endpoint = 'webview-ndjson'
      }
      this.lastMetrics = metrics
      this.lastUpdatedAt = new Date().toISOString()

      return {
        fullText,
        currentUrl: buildGrokUrl(activeConversationId),
        ...(activeConversationId ? { remoteConversationId: activeConversationId } : {}),
        ...(thinkingText ? { thinkingText } : {}),
        ...(researchState ? { researchState } : {}),
        ...(interactiveActions.length ? { interactiveActions } : {}),
        ...(nativeSelections.length ? { nativeSelections } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(citationMap.size ? { citations: [...citationMap.values()] } : {}),
        ...(replyDocuments.length ? { replyDocuments } : {}),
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
    connectors: string[],
    signal: AbortSignal,
    onNdjsonObj: (obj: Record<string, any>) => void,
    sink: {
      onText: (text: string) => void
      onUrl: (url: string) => void
      onStatus?: (status: number) => void
      onImageGen?: (patch: Partial<ChatImageGenState>) => void
      onLiveDomImage?: (src: string) => void
      hasText: () => boolean
      hasImage?: () => boolean
    },
  ): Promise<{ confirmedMentions: string[]; interactiveActions: ChatInteractiveAction[]; imageUrls: string[] }> {
    const targetUrl = buildGrokUrl(conversationId)
    await host.ensureView(viewKey, 'grok', targetUrl)

    let streamFinished = false
    let receivedStreamChunks = false
    let activeChunkReqId: string | undefined
    const tapParser = createNdjsonParser((obj) => {
      receivedStreamChunks = true
      onNdjsonObj(obj)
    })

    const removeTap = await host.installNetworkTap(
      viewKey,
      { urlPatterns: ['/rest/app-chat/conversations/new', '/responses'], methods: ['POST'] },
      (ev) => {
        const piece = ev.chunk || ev.bodySnippet
        if (ev.kind === 'response' && ev.status) {
          sink.onStatus?.(ev.status)
        } else if (ev.kind === 'chunk' && typeof piece === 'string' && piece) {
          if (ev.requestId) activeChunkReqId = ev.requestId
          streamFinished = false
          tapParser.push(piece)
        } else if (ev.kind === 'finished' || ev.kind === 'failed' || ev.kind === 'error') {
          if (activeChunkReqId) {
            if (ev.requestId && ev.requestId !== activeChunkReqId) return
          } else if (ev.requestId && !ev.requestId.startsWith('ft_') && !ev.requestId.startsWith('xhr_')) {
            return
          }
          tapParser.end()
          streamFinished = true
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
      const prepared = await host.executeInView<{
        ok: boolean
        challengeRequired?: boolean
        error?: string
        url?: string
        beforeCount?: number
        beforeImgCount?: number
        finalPrompt?: string
      }>(
        viewKey,
        `(async () => {
          const prompt = ${JSON.stringify(req.prompt)};
          const wantModel = ${JSON.stringify(req.model || '')};
          const wantEffort = ${JSON.stringify(req.effort || '')};
          const wantBuilder = ${JSON.stringify(/^(?:builder|build|grok_builder)$/i.test(String(req.providerMode || '').trim()))};
          const wantTools = ${JSON.stringify(req.tools ?? [])};
          const connectors = ${JSON.stringify(connectors)};
          const nativeSkills = ${JSON.stringify(
            Array.isArray(req.composerSelections)
              ? req.composerSelections
                  .filter((sel) => sel?.trigger === '@' && sel.kind === 'skill' && typeof sel.label === 'string' && sel.label.trim())
                  .map((sel) => sel.label.trim())
              : [],
          )};
          const files = ${JSON.stringify(stagedFiles)};
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const isVisible = node => {
            if (!node) return false;
            const r = node.getBoundingClientRect();
            const st = getComputedStyle(node);
            return (r.width > 0 && r.height > 0) && st.visibility !== 'hidden' && st.display !== 'none';
          };
          const isNavExcluded = node => Boolean(node?.closest?.('nav, aside, [role="navigation"]'));
          const isCloudflareChallenge = () => {
            const title = document.title || '';
            const body = (document.body?.innerText || '').slice(0, 2000);
            return /Just a moment|Attention Required|Security Verification|Cloudflare/i.test(title) ||
              /Just a moment|Performing security verification|cf-browser-verification|challenges\\.cloudflare\\.com/i.test(body);
          };
          if (isCloudflareChallenge()) {
            return { ok: false, challengeRequired: true, error: ${JSON.stringify(GROK_CHALLENGE_MESSAGE)} };
          }
          const findInput = () => {
            for (const sel of [
              'div.ProseMirror[contenteditable="true"]',
              'div.tiptap.ProseMirror[contenteditable="true"]',
              'textarea[aria-label*="Ask Grok" i]',
              'textarea',
            ]) {
              const node = document.querySelector(sel);
              if (isVisible(node)) return node;
            }
            return null;
          };
          let el = findInput();
          for (let i = 0; !el && i < 40; i++) {
            if (isCloudflareChallenge()) {
              return { ok: false, challengeRequired: true, error: ${JSON.stringify(GROK_CHALLENGE_MESSAGE)} };
            }
            await sleep(150);
            el = findInput();
          }
          if (!el) return { ok: false, error: 'Grok input is not ready. Check sign-in status in the web view.' };

          // Apply Temp Chat, Model, Effort (Think / DeepSearch / DeeperSearch), and Image mode in official Grok composer
          try {
            const composerScope = el.closest('form, [class*="query-bar" i], [class*="composer" i]') || document;
            const isBtnActive = (b) =>
              b.getAttribute('aria-pressed') === 'true' ||
              b.getAttribute('aria-checked') === 'true' ||
              b.getAttribute('data-state') === 'on' ||
              /\\b(?:active|selected|checked)\\b|bg-button-filled/i.test(String(b.className || ''));

            // 0. Grok Chat vs Build / Builder mode switch (grok.com mode selector)
            if (wantBuilder) {
              const builderRe = /^(?:build|builder|grok\\s*build|build\\s*mode|构建|构建模式)$/i;
              const isModeActive = (n) =>
                Boolean(
                  n &&
                    (isBtnActive(n) ||
                      n.getAttribute('aria-selected') === 'true' ||
                      /selected|active|checked/i.test(String(n.className || ''))),
                );
              const findBuilderBtn = () =>
                [...document.querySelectorAll('button, [role="tab"], [role="radio"], [role="menuitem"], [role="menuitemradio"], a')].find((b) => {
                  if (!isVisible(b)) return false;
                  const txt = ((b.innerText || b.textContent || b.getAttribute('aria-label') || '').trim());
                  return txt.length > 0 && txt.length <= 28 && builderRe.test(txt);
                });
              let buildBtn = findBuilderBtn();
              if (!buildBtn) {
                const modeTrigger = [...document.querySelectorAll('button[aria-haspopup="menu"], button[aria-label*="Mode" i], button[data-testid*="mode" i]')]
                  .find((b) => isVisible(b) && !isNavExcluded(b));
                if (modeTrigger) {
                  modeTrigger.click();
                  await sleep(220);
                  buildBtn = findBuilderBtn();
                }
              }
              if (buildBtn) {
                if (!isModeActive(buildBtn)) {
                  buildBtn.click();
                  await sleep(320);
                }
              } else {
                return { ok: false, error: 'Grok Builder Mode was not detected on grok.com for this account; message was not sent. Check account access in the web view.' };
              }
            }

            // 1. Temp / Private Chat toggle
            const wantTemp = wantTools.includes('temp_chat');
            const tempBtn = [...document.querySelectorAll('button, [role="button"]')].find((b) => {
              if (!isVisible(b) || isNavExcluded(b)) return false;
              const lbl = ((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')).toLowerCase();
              return /private\\s*chat|temporary\\s*chat|ghost\\s*mode|无痕对话|临时对话|隐私对话/.test(lbl);
            });
            if (tempBtn && isBtnActive(tempBtn) !== wantTemp) {
              tempBtn.click();
              await sleep(200);
            }

            // 2. Model selector (Auto / Fast / Expert / Heavy / custom model)
            if (wantModel) {
              const normM = wantModel.trim().toLowerCase();
              const modelTokens =
                normM === 'grok-3' || normM === 'auto' || normM === '自动'
                  ? ['auto', '自动', 'grok 3']
                  : normM === 'grok-3-fast' || normM === 'fast'
                    ? ['fast', '快速']
                    : normM === 'grok-3-reasoning' || normM === 'expert'
                      ? ['expert', '专家']
                      : normM === 'grok-3-heavy' || normM === 'heavy'
                        ? ['heavy', '重型']
                        : [normM];
              const modelBtn = [...composerScope.querySelectorAll('button[aria-haspopup="menu"], button[aria-label*="Model" i], button[data-testid*="model" i]')]
                .concat([...document.querySelectorAll('header button[aria-haspopup="menu"]')])
                .find((b) => {
                  if (!isVisible(b) || isNavExcluded(b)) return false;
                  const txt = ((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || '')).toLowerCase();
                  return /grok|auto|fast|expert|heavy|model|模型/.test(txt) && !/attach|upload|voice|send|submit/i.test(txt);
                });
              const curModelTxt = (modelBtn?.innerText || '').trim().toLowerCase();
              if (modelBtn && !modelTokens.some((tok) => curModelTxt === tok || curModelTxt.startsWith(tok + '\\n'))) {
                modelBtn.click();
                await sleep(220);
                const opts = [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], [data-radix-popper-content-wrapper] button')]
                  .filter((n) => isVisible(n) && !isNavExcluded(n));
                const hit = opts.find((n) => {
                  const firstLine = (n.innerText || n.getAttribute('aria-label') || '').split('\\n')[0].trim().toLowerCase();
                  return modelTokens.some((tok) => firstLine === tok || firstLine.includes(tok));
                });
                if (hit) {
                  hit.click();
                  await sleep(200);
                } else {
                  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                  await sleep(80);
                }
              }
            }

            // 3. Effort / Reasoning / Search modes (Think, DeepSearch, DeeperSearch)
            const effLow = wantEffort.trim().toLowerCase();
            const wantDeeper = effLow === 'deeper_search' || effLow === 'deepersearch';
            const wantDeep = wantDeeper || effLow === 'deep_search' || effLow === 'deepsearch' || wantTools.includes('deep_research');
            const wantThink = !wantDeep && (effLow === 'think' || effLow === 'high' || wantTools.includes('think'));
            const toggleComposerPill = async (re, wantOn) => {
              const btn = [...composerScope.querySelectorAll('button, [role="button"]')].find((b) => {
                if (!isVisible(b) || isNavExcluded(b)) return false;
                const txt = ((b.innerText || b.getAttribute('aria-label') || '').trim());
                return txt.length > 0 && txt.length <= 28 && re.test(txt);
              });
              if (btn && isBtnActive(btn) !== wantOn) {
                btn.click();
                await sleep(180);
                return true;
              }
              return false;
            };
            await toggleComposerPill(/^(?:think|思考)$/i, wantThink);
            await toggleComposerPill(/^(?:deep\\s*search|deeper\\s*search|深度搜索|更深搜索)$/i, wantDeep);
            if (wantDeeper) {
              const deeperOpt = [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], button')]
                .find((b) => isVisible(b) && !isNavExcluded(b) && /deeper\\s*search|更深搜索/i.test(b.innerText || b.getAttribute('aria-label') || ''));
              if (deeperOpt && !isBtnActive(deeperOpt)) {
                deeperOpt.click();
                await sleep(180);
              }
            }
            if (wantTools.includes('image')) {
              await toggleComposerPill(/^(?:create\\s*images?|image|生成图片|生图)$/i, true);
            }
          } catch {
            // Non-fatal: continue submission even if Grok toolbar layout changed.
          }

          el = findInput() || el;
          // Use the EXACT same selector as snap.count below so Turn 2+ never hangs!
          const beforeCount = document.querySelectorAll('[data-testid="assistant-message"] .response-content-markdown, .response-content-markdown').length;
          const beforeImgCount = document.querySelectorAll('[data-testid="assistant-message"] img, img[src*="assets.grok.com"], img[src*="imagine-public"]').length;

          if (files.length > 0) {
            const dt = new DataTransfer();
            for (const f of files) {
              const bin = atob(f.base64);
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              dt.items.add(new File([bytes], f.name, { type: f.mimeType }));
            }
            const fileInput = document.querySelector('input[type="file"]');
            if (fileInput) {
              fileInput.files = dt.files;
              fileInput.dispatchEvent(new Event('change', { bubbles: true }));
              await sleep(600);
            }
          }

          // Attempt to toggle requested Connectors/Plugins via Grok's attach -> Connectors / MCP submenu
          let activatedViaMenu = new Set();
          if (connectors.length > 0) {
            const attachBtn = document.querySelector('button[data-testid="attach-button"], button[aria-label*="Attach" i], button[aria-label*="Add files" i], button[aria-label*="Connector" i]');
            if (attachBtn && isVisible(attachBtn)) {
              attachBtn.click();
              await sleep(240);
              let items = [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="option"], [data-radix-popper-content-wrapper] button, button')].filter(isVisible);
              const subEntry = items.find((node) => {
                const txt = (node.innerText || node.getAttribute('aria-label') || '').trim().split('\\n')[0] || '';
                return /^(?:connectors?|connected\\s*apps?|mcp|apps?|plugins?|tools?|连接器|插件|应用|工具)$/i.test(txt);
              });
              if (subEntry) {
                subEntry.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, composed: true }));
                subEntry.click();
                await sleep(260);
                items = [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="option"], [data-radix-popper-content-wrapper] button, button')].filter(isVisible);
              }
              for (const target of connectors) {
                const needle = target.toLowerCase().replace(/[-_\\s]+/g, '');
                const match = items.find(node => {
                  const txt = (node.innerText || node.getAttribute('aria-label') || '').trim().toLowerCase().replace(/[-_\\s]+/g, '');
                  return txt && (txt === needle || txt.includes(needle));
                });
                if (match) {
                  if (match.getAttribute('aria-checked') !== 'true') match.click();
                  activatedViaMenu.add(target);
                  await sleep(140);
                }
              }
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              await sleep(80);
            }
          }

          // Attempt to attach Grok's cloud-native Skills via Attach -> Skills menu
          if (nativeSkills.length > 0) {
            for (const targetSkill of nativeSkills) {
              const attachBtn = document.querySelector('button[data-testid="attach-button"], button[aria-label*="Attach" i], button[aria-label*="Add files" i]');
              if (!attachBtn) break;
              attachBtn.click();
              await sleep(220);
              const menuNodes = [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="option"], button')].filter(isVisible);
              const skillsEntry = menuNodes.find((node) => {
                const txt = (node.innerText || node.getAttribute('aria-label') || '').trim();
                return /^(?:skills?|技能)$/i.test(txt) || /\\bskills?\\b/i.test(txt);
              });
              if (skillsEntry) {
                skillsEntry.click();
                await sleep(240);
              }
              const skillNodes = [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="option"], button')].filter(isVisible);
              const wantKey = targetSkill.toLowerCase().replace(/\\s+/g, ' ').trim();
              const exactSkill = skillNodes.find((node) => {
                const txt = (node.innerText || node.getAttribute('aria-label') || '').trim().toLowerCase().replace(/\\s+/g, ' ');
                const firstLine = txt.split('\\n')[0]?.trim() || txt;
                return firstLine === wantKey || txt === wantKey;
              }) || skillNodes.find((node) => {
                const txt = (node.innerText || node.getAttribute('aria-label') || '').trim().toLowerCase().replace(/\\s+/g, ' ');
                return txt.includes(wantKey);
              });
              if (exactSkill) {
                exactSkill.click();
                await sleep(160);
              } else {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                await sleep(80);
              }
            }
          }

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
          return { ok: true, url: location.href, beforeCount, beforeImgCount, activatedViaMenu: [...activatedViaMenu] };
        })()`,
      )
      if (!prepared?.ok) {
        if (prepared?.challengeRequired) {
          this.markChallenge()
          throw createGrokChallengeError()
        }
        throw new Error(prepared?.error || 'Failed to prepare Grok in-app session.')
      }

      const grokInputSelector = 'div.ProseMirror[contenteditable="true"], div.tiptap.ProseMirror[contenteditable="true"], textarea[aria-label*="Ask Grok" i], textarea'
      const activatedViaMenu = new Set<string>(
        ((prepared as { activatedViaMenu?: string[] }).activatedViaMenu ?? []).filter(Boolean),
      )
      const pickedViaAt: string[] = []
      const pendingAtConnectors = connectors.filter((c) => !activatedViaMenu.has(c))

      if (pendingAtConnectors.length > 0 && typeof host.replaceFocusedTextInView === 'function') {
        const tryClickGrokMention = async (label: string): Promise<boolean> =>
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
                const sel = '[role="option"], [role="menuitem"], [role="menuitemradio"], [cmdk-item], [data-radix-popper-content-wrapper] button, [data-testid*="mention"] button, [class*="mention"] button, [class*="suggestion"] button';
                for (let i = 0; i < 8; i++) {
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
                    await sleep(180);
                    return true;
                  }
                  await sleep(90);
                }
                return false;
              })()`,
            ),
          )

        const removeTrailingGrokDraft = async (suffix: string): Promise<boolean> =>
          Boolean(
            await host
              .executeInView<boolean>(
                viewKey,
                `(() => {
                  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                  const el = document.querySelector(${JSON.stringify(grokInputSelector)});
                  if (!el) return false;
                  const suffix = ${JSON.stringify(suffix)};
                  if (!el.isContentEditable && typeof el.value === 'string') {
                    const trimmed = el.value.trimEnd();
                    if (trimmed.toLowerCase().endsWith(suffix.toLowerCase())) {
                      el.value = trimmed.slice(0, trimmed.length - suffix.length).trimEnd();
                      el.dispatchEvent(new Event('input', { bubbles: true }));
                      return true;
                    }
                    return false;
                  }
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

        for (const label of pendingAtConnectors) {
          const append = pickedViaAt.length > 0
          await host.replaceFocusedTextInView(viewKey, append ? ' @' : '@', grokInputSelector, { append })
          await new Promise((r) => setTimeout(r, 180))
          await host.replaceFocusedTextInView(viewKey, label, grokInputSelector, { append: true })
          let picked = await tryClickGrokMention(label)
          let lastToken = `@${label}`
          if (!picked && /[-_]/.test(label)) {
            const prefix = label.split(/[-_]/)[0] || label
            if (append) {
              await removeTrailingGrokDraft(`@${label}`)
              await host.replaceFocusedTextInView(viewKey, ` @${prefix}`, grokInputSelector, { append: true })
            } else {
              await host.replaceFocusedTextInView(viewKey, `@${prefix}`, grokInputSelector)
            }
            lastToken = `@${prefix}`
            picked = await tryClickGrokMention(label)
          }
          if (picked) {
            pickedViaAt.push(label)
          } else {
            if (typeof host.pressKeyInView === 'function') {
              await host.pressKeyInView(viewKey, 'Escape', grokInputSelector).catch(() => {})
            }
            if (append) {
              await removeTrailingGrokDraft(lastToken)
            } else {
              await host.replaceFocusedTextInView(viewKey, '', grokInputSelector)
            }
          }
        }
      }

      const confirmedMentions = [...new Set([...activatedViaMenu, ...pickedViaAt])]
      const strippedBody = stripRequestedConnectorMentions(req.prompt, confirmedMentions)
      const unconfirmedMentions = connectors
        .filter((c) => !confirmedMentions.includes(c) && !strippedBody.toLowerCase().includes(`@${c.toLowerCase()}`))
        .map((c) => `@${c}`)
        .join(' ')
      const finalPrompt = unconfirmedMentions ? `${unconfirmedMentions} ${strippedBody}`.trim() : strippedBody
      const hasBoundMentions = pickedViaAt.length > 0

      if (typeof host.replaceFocusedTextInView === 'function') {
        if (hasBoundMentions) {
          await host.replaceFocusedTextInView(viewKey, ` ${finalPrompt}`, grokInputSelector, { append: true })
        } else {
          await host.replaceFocusedTextInView(viewKey, finalPrompt, grokInputSelector)
        }
      }

      const grokViewSlot = await beginVendorSendSlot('grok', req.signal, { maxHoldMs: 4500 })
      let submitted: { ok: boolean; error?: string; url?: string } | undefined
      try {
        submitted = await host.executeInView<{ ok: boolean; error?: string; url?: string }>(
        viewKey,
        `(async () => {
          const finalPrompt = ${JSON.stringify(finalPrompt)};
          const hasBoundMentions = ${JSON.stringify(hasBoundMentions)};
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const norm = s => String(s || '').replace(/\\s+/g, ' ').trim();
          const isVisible = node => {
            if (!node) return false;
            const r = node.getBoundingClientRect();
            const st = getComputedStyle(node);
            return (r.width > 0 && r.height > 0) && st.visibility !== 'hidden' && st.display !== 'none';
          };
          const findInput = () => {
            for (const sel of [
              'div.ProseMirror[contenteditable="true"]',
              'div.tiptap.ProseMirror[contenteditable="true"]',
              'textarea[aria-label*="Ask Grok" i]',
              'textarea',
            ]) {
              const node = document.querySelector(sel);
              if (isVisible(node)) return node;
            }
            return null;
          };
          const el = findInput();
          if (!el) return { ok: false, error: 'Grok input was unmounted. Please try again.' };
          const getText = () => (el.isContentEditable ? (el.innerText || el.textContent || '') : (el.value || '')).trim();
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

          const expected = norm(finalPrompt);
          const matchesTarget = (actual) => {
            const a = norm(actual);
            if (!expected) return true;
            if (a === expected || a.includes(expected)) return true;
            if (expected.length > 140) {
              const head = expected.slice(0, 48);
              const tail = expected.slice(-48);
              if (head && tail && a.includes(head) && a.includes(tail)) return true;
            }
            return false;
          };
          if (expected && !hasBoundMentions && !matchesTarget(getText())) {
            if (!el.isContentEditable) {
              const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
              if (setter) setter.call(el, finalPrompt);
              else el.value = finalPrompt;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              await sleep(60);
            } else {
              selectAllInEl();
              document.execCommand('selectAll', false);
              document.execCommand('delete', false);
              if (norm(getText()).length > 0) {
                const emptyP = document.createElement('p');
                emptyP.appendChild(document.createElement('br'));
                el.replaceChildren(emptyP);
                el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
                await sleep(60);
              }
              selectAllInEl();
              try {
                const dt = new DataTransfer();
                dt.setData('text/plain', finalPrompt);
                el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
                await sleep(90);
              } catch {}
              if (!matchesTarget(getText())) {
                selectAllInEl();
                document.execCommand('selectAll', false);
                document.execCommand('delete', false);
                document.execCommand('insertText', false, finalPrompt);
                await sleep(70);
              }
              if (!matchesTarget(getText())) {
                const nodes = finalPrompt.split(/\\r?\\n/).map(line => {
                  const p = document.createElement('p');
                  if (line) p.textContent = line;
                  else p.appendChild(document.createElement('br'));
                  return p;
                });
                el.replaceChildren(...nodes);
                el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: finalPrompt }));
                await sleep(90);
              }
            }
          }
          if (expected && !hasBoundMentions && !matchesTarget(getText())) {
            return { ok: false, error: 'Grok input verification failed; send aborted.' };
          }

          const sendSelector = [
            'form button[type="submit"]:not([disabled])',
            'button[type="submit"]:not([disabled])',
            'button[aria-label*="Submit" i]:not([disabled])',
            'button[aria-label*="Send" i]:not([disabled])',
            'button[aria-label*="发送" i]:not([disabled])',
          ].join(', ');
          const findSendButton = () => {
            const candidates = [...document.querySelectorAll(sendSelector)];
            return candidates.find(b => {
              if (!isVisible(b) || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
              const label = [b.getAttribute('aria-label') || '', b.getAttribute('data-testid') || '', b.innerText || ''].join(' ');
              return !/(?:stop|停止|attach|upload|上传|voice|语音)/i.test(label);
            }) || null;
          };

          let btn = null;
          const pollDeadline = Date.now() + 2500;
          while (!btn && Date.now() < pollDeadline) {
            btn = findSendButton();
            if (btn) break;
            await sleep(80);
          }
          if (!btn) return { ok: false, error: 'Grok send button is not ready.' };
          btn.click();
          return { ok: true, url: location.href };
        })()`,
        )
      } finally {
        grokViewSlot.release()
      }
      if (!submitted?.ok) {
        throw new Error(submitted?.error || 'Grok in-app submission failed.')
      }
      this.clearChallenge()
      const beforeCount = prepared.beforeCount ?? 0
      const beforeImgCount = prepared.beforeImgCount ?? 0

      const deadline = Date.now() + 180_000
      let quietTicks = 0
      let lastObserved = ''
      let imageGenStartedAt = 0
      const capturedDomImages = new Set<string>()
      const seenDomFrameKeys = new Set<string>()
      while (!signal.aborted && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150))
        const snap = await host.executeInView<{
          count: number
          text: string
          generating: boolean
          imageGenerating: boolean
          liveImages: Array<{ key: string; src: string }>
          url: string
        }>(
          viewKey,
          `(async () => {
            const beforeCount = ${JSON.stringify(beforeCount)};
            const beforeImgCount = ${JSON.stringify(beforeImgCount)};
            const isVisible = node => {
              if (!node) return false;
              const r = node.getBoundingClientRect();
              const st = getComputedStyle(node);
              return (r.width > 0 && r.height > 0) && st.visibility !== 'hidden' && st.display !== 'none';
            };
            const nodes = document.querySelectorAll('[data-testid="assistant-message"] .response-content-markdown, .response-content-markdown');
            const last = nodes[nodes.length - 1];
            const msgTurns = document.querySelectorAll('[data-testid="assistant-message"]');
            const lastTurn = msgTurns[msgTurns.length - 1] || last?.closest('[data-testid="assistant-message"], article') || last;
            const stopVisible = [...document.querySelectorAll('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]')].some(isVisible);
            const imageGenerating = Boolean(
              lastTurn?.querySelector('[data-testid*="image-gen" i], [class*="image-gen" i], [class*="generating-image" i], [aria-label*="Generating image" i]')
            );
            const liveImages = [];
            const allImgs = Array.from(document.querySelectorAll('[data-testid="assistant-message"] img, img[src*="assets.grok.com"], img[src*="imagine-public"]'));
            const candidateImgs = lastTurn && nodes.length > beforeCount
              ? Array.from(lastTurn.querySelectorAll('img'))
              : allImgs.length > beforeImgCount
                ? allImgs.slice(beforeImgCount)
                : [];
            const seenSrc = new Set();
            for (const img of candidateImgs) {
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
                  let dataUrl = '';
                  try {
                    const canvas = document.createElement('canvas');
                    const maxDim = 1024;
                    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
                    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
                    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                      dataUrl = canvas.toDataURL('image/png');
                    }
                  } catch {}
                  if (!dataUrl) {
                    try {
                      const resp = await fetch(rawSrc);
                      if (resp.ok) {
                        const blob = await resp.blob();
                        dataUrl = await new Promise((resolve) => {
                          const fr = new FileReader();
                          fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
                          fr.onerror = () => resolve('');
                          fr.readAsDataURL(blob);
                        });
                      }
                    } catch {}
                  }
                  if (dataUrl && dataUrl.startsWith('data:image/')) {
                    img.__aexusLastBlobKey = frameKey;
                    img.__aexusLastBlobData = dataUrl;
                  }
                }
                if (img.__aexusLastBlobData) {
                  liveImages.push({ key: frameKey, src: img.__aexusLastBlobData });
                }
              } else if (/^https?:\\/\\//i.test(rawSrc) || rawSrc.startsWith('data:image/')) {
                liveImages.push({ key: frameKey, src: rawSrc });
              }
            }
            return {
              count: nodes.length,
              text: (last?.innerText || '').trim(),
              generating: stopVisible,
              imageGenerating,
              liveImages: liveImages.slice(0, 6),
              url: location.href,
            };
          })()`,
        )
        if (snap?.url && snap.url !== targetUrl) sink.onUrl(snap.url)
        if (snap?.imageGenerating) {
          if (!imageGenStartedAt) imageGenStartedAt = Date.now()
          const estProgress = Math.min(82, Math.max(10, Math.round(((Date.now() - imageGenStartedAt) / 18_000) * 80)))
          sink.onImageGen?.({ status: capturedDomImages.size > 0 ? 'partial' : 'generating', progress: estProgress })
          quietTicks = 0
        }
        if (snap?.liveImages?.length) {
          for (const frame of snap.liveImages) {
            capturedDomImages.add(frame.src)
            if (!seenDomFrameKeys.has(frame.key)) {
              seenDomFrameKeys.add(frame.key)
              quietTicks = 0
              sink.onLiveDomImage?.(frame.src)
            }
          }
        }
        const hasAnyOutput = Boolean(lastObserved || sink.hasText() || sink.hasImage?.() || capturedDomImages.size > 0)
        if (streamFinished && receivedStreamChunks && hasAnyOutput && !snap?.generating && !snap?.imageGenerating) {
          break
        }
        if ((!receivedStreamChunks || !sink.hasText()) && snap && snap.count > beforeCount && snap.text && snap.text !== lastObserved) {
          lastObserved = snap.text
          quietTicks = 0
          sink.onText(snap.text)
        } else if (hasAnyOutput && !snap?.generating && !snap?.imageGenerating) {
          quietTicks += 1
          if (streamFinished || quietTicks >= 3) break
        }
      }
      if (signal.aborted) throw new Error('Stopped by user')
      if (!lastObserved && !sink.hasText() && !sink.hasImage?.() && capturedDomImages.size === 0) {
        throw new Error('Grok returned no reply. Check sign-in status and try again.')
      }
      const interactiveActions = await detectInteractiveButtonsInNativeView(host, viewKey, {
        turnSelectors: GROK_TURN_SELECTORS,
      }).catch(() => [])
      return {
        confirmedMentions,
        interactiveActions,
        imageUrls: [...capturedDomImages],
      }
    } finally {
      removeTap()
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
    const targetUrl = opts.sessionUrl || `${GROK_ORIGIN}/`
    await host.ensureView(viewKey, 'grok', targetUrl)
    await acquireVendorSendSlot('grok', opts.signal)
    const clicked = await clickInteractiveButtonInNativeView(host, viewKey, opts.action.nativeLabel || opts.action.label, {
      turnSelectors: GROK_TURN_SELECTORS,
    })
    if (!clicked) {
      return { triggered: false, error: `Button "${opts.action.label}" not found on the Grok page.` }
    }
    const tracker = createMetricsTracker('grok-action', `${GROK_REST}/app-chat`)
    let fullText = ''
    let activeUrl = targetUrl
    const deadline = Date.now() + 180_000
    let quietTicks = 0
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300))
      const snap = await host
        .executeInView<{ text: string; generating: boolean; url: string }>(
          viewKey,
          `(() => {
            const isVis = (n) => n && n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden';
            const nodes = document.querySelectorAll('[data-testid="assistant-message"] .response-content-markdown, .response-content-markdown');
            const last = nodes[nodes.length - 1];
            const stopVis = Array.from(document.querySelectorAll('button[data-testid="stop-button"], button[aria-label*="Stop" i], button[aria-label*="停止" i]')).some(isVis);
            return { text: (last?.innerText || '').trim(), generating: stopVis, url: location.href };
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
        callbacks.onChunk(delta, fullText)
      } else if (fullText && !snap.generating) {
        quietTicks += 1
        if (quietTicks >= 4) break
      }
    }
    const nextActions = await detectInteractiveButtonsInNativeView(host, viewKey, {
      turnSelectors: GROK_TURN_SELECTORS,
    }).catch(() => [])
    return {
      triggered: true,
      result: {
        fullText,
        currentUrl: activeUrl,
        ...(extractGrokConversationId(activeUrl) ? { remoteConversationId: extractGrokConversationId(activeUrl) } : {}),
        ...(nextActions.length ? { interactiveActions: nextActions } : {}),
        protocolMetrics: tracker.finish(),
      },
    }
  }

  async stop(
    _host: NativeWebHost,
    opts: { characterId: string; sessionUrl?: string | null; remoteConversationId?: string },
  ): Promise<void> {
    const fn = this.activeStops.get(opts.characterId)
    if (fn) await fn().catch(() => {})
  }

  async fetchReplyDocument(
    host: NativeWebHost,
    opts: { url: string; fileId: string; name: string; prompt?: string },
  ): Promise<{ name: string; dataBase64: string } | null> {
    const convId = extractGrokConversationId(opts.url) || ''
    const directUrl = this.documentDownloadUrls.get(`${convId}:${opts.fileId}`)
    if (directUrl) {
      // Use fetchBinaryInSession (raw Uint8Array) when available so PDF/DOCX/XLSX/PPTX bytes >= 0x80 are never corrupted!
      if (typeof host.fetchBinaryInSession === 'function') {
        const binRes = await host.fetchBinaryInSession('grok', directUrl, {
          method: 'GET',
          headers: grokHeaders({ accept: '*/*' }),
          timeoutMs: 25000,
        })
        if (binRes.ok && binRes.data.byteLength > 0) {
          return {
            name: opts.name,
            dataBase64: Buffer.from(binRes.data).toString('base64'),
          }
        }
      }
      // Fallback: stream raw Uint8Array chunks
      const chunks: Buffer[] = []
      const meta = await host.streamFetchInSession(
        'grok',
        directUrl,
        {
          method: 'GET',
          headers: grokHeaders({ accept: '*/*' }),
          timeoutMs: 25000,
        },
        (chunk) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : Buffer.from(chunk))
        },
      )
      if (meta.ok && chunks.length > 0) {
        return {
          name: opts.name,
          dataBase64: Buffer.concat(chunks).toString('base64'),
        }
      }
    }
    return null
  }

  getProtocolDiagnostics(host: NativeWebHost | null): NativeProtocolDiagnostics {
    return {
      providerId: 'grok',
      transport: 'native_webview',
      available: Boolean(host?.isAvailable()),
      ...(this.lastMetrics ? { lastMetrics: this.lastMetrics } : {}),
      ...(this.lastUpdatedAt ? { lastUpdatedAt: this.lastUpdatedAt } : {}),
      activeStreams: this.activeStreams,
    }
  }
}
