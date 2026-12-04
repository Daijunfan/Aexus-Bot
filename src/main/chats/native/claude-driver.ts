import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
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
import { resolveStagedAttachment } from '../attachments'
import { getChatsConfig } from '../config'
import type { NativeAuthStatus, NativeWebHost } from '../native-host'
import {
  createMetricsTracker,
  createSseParser,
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
  applyToolsInNativeView,
  buildStaticToolList,
  clickInteractiveButtonInNativeView,
  clickStopInNativeView,
  createWakeSignal,
  detectInteractiveButtonsInNativeView,
  selectModelInNativeView,
  snapshotNativeViewResponse,
  submitPromptInNativeView,
  uploadAttachmentsInNativeView,
  waitForNativeSelector,
} from './webview-helper'
import { beginVendorSendSlot, withProviderSend } from '../provider-send'

const CLAUDE_ORIGIN = 'https://claude.ai'
const CLAUDE_AUTH_REQUIRED_MSG = 'Claude sign-in required. Sign in inside the app first.'

const CLAUDE_DEFAULT_MODELS: ChatProviderModelOption[] = [
  { id: 'claude-opus-4-5-20251101', name: 'Claude Opus 4.5', description: 'Most capable model for deep reasoning & code', selected: true },
  { id: 'claude-sonnet-4-5-20250929', name: 'Claude Sonnet 4.5', description: 'Balanced intelligence & speed', selected: false },
  { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5', description: 'Fastest everyday model', selected: false },
]

const CLAUDE_TOOLS = [
  { id: 'think', name: 'Deep Think', icon: 'brain' },
  { id: 'web_search', name: 'Web Search', icon: 'globe' },
  { id: 'deep_research', name: 'Deep Research', icon: 'doc.text.magnifyingglass', inMenu: true },
  { id: 'canvas', name: 'Canvas', icon: 'rectangle.and.pencil.and.ellipsis', inMenu: true },
] as const

const CLAUDE_INPUT_SELECTORS = [
  'div.ProseMirror[contenteditable="true"]',
  'fieldset div[contenteditable="true"]',
]
const CLAUDE_SEND_SELECTORS = [
  'button[aria-label="Send Message"]:not([disabled])',
  'button[aria-label="Send message"]:not([disabled])',
]
const CLAUDE_STOP_SELECTORS = [
  'button[aria-label="Stop Response"]',
  'button[aria-label="Stop response"]',
  'button[data-testid="stop-button"]',
]
const CLAUDE_STREAMING_SELECTORS = ['[data-is-streaming="true"]', '[data-streaming="true"]']
const CLAUDE_RESPONSE_SELECTORS = ['.font-claude-response', '.font-claude-message', '[data-testid="chat-message-text"]']

function isCloudflareChallenge(status: number, headers: Record<string, string>, bodyText: string): boolean {
  const mitigated = Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'cf-mitigated')?.[1]
  if (mitigated && /challenge/i.test(mitigated)) return true
  return status === 403 && /just a moment|cf-challenge|challenge-platform|turnstile/i.test(bodyText || '')
}

function extractClaudeConversationId(url?: string | null): string | undefined {
  if (!url) return undefined
  const m = url.match(/\/chat\/([a-f0-9-]{8,64})/i)
  return m?.[1]
}

function buildClaudeUrl(conversationId?: string): string {
  return conversationId ? `${CLAUDE_ORIGIN}/chat/${encodeURIComponent(conversationId)}` : `${CLAUDE_ORIGIN}/new`
}

/**
 * Parse a single Claude.ai `/completion` SSE JSON event (`content_block_delta`, `completion`, `message_stop`, etc.).
 */
export function parseClaudeSsePayload(
  rawData: string,
  state: {
    text: string
    thinking: string
    citations: Map<string, ChatCitation>
    done: boolean
  },
): { textDelta: string; thinkingDelta: string } {
  const trimmed = rawData.trim()
  if (!trimmed || trimmed === '[DONE]') {
    if (trimmed === '[DONE]') state.done = true
    return { textDelta: '', thinkingDelta: '' }
  }
  let ev: Record<string, any>
  try {
    ev = JSON.parse(trimmed)
  } catch {
    return { textDelta: '', thinkingDelta: '' }
  }

  let textDelta = ''
  let thinkingDelta = ''

  if (ev.type === 'message_stop' || ev.stop_reason) {
    state.done = true
  }

  // Legacy Claude web SSE format (`{ completion: "..." }`)
  if (typeof ev.completion === 'string' && ev.completion) {
    state.text += ev.completion
    textDelta += ev.completion
  }

  // Modern Anthropic Messages SSE (`content_block_delta`)
  if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta === 'object') {
    if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
      state.text += ev.delta.text
      textDelta += ev.delta.text
    } else if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
      state.thinking += ev.delta.thinking
      thinkingDelta += ev.delta.thinking
    } else if (ev.delta.type === 'citation_delta' && ev.delta.citation?.url) {
      const url = String(ev.delta.citation.url).trim()
      if (/^https?:\/\//i.test(url) && !state.citations.has(url)) {
        state.citations.set(url, {
          title: String(ev.delta.citation.title || url).trim(),
          url,
        })
      }
    }
  }

  return { textDelta, thinkingDelta }
}

/**
 * Native REST + SSE protocol driver for Claude (`https://claude.ai/`).
 * Uses official `/api/organizations`, `/chat_conversations`, `/completion` SSE (with true `parent_message_uuid`
 * branching for regenerate/edit), `/stop_response`, and `/convert_document`, with honest Cloudflare challenge
 * detection (never bypassing anti-bot gates) and WebView stream fallback when browser-bound.
 */
export class ClaudeNativeDriver implements NativeProviderDriver {
  readonly providerId = 'claude' as const
  private lastMetrics: ChatProtocolMetrics | undefined
  private lastUpdatedAt: string | undefined
  private activeStreams = 0
  private cachedOrgId: string | null = null
  private challengeDetectedAt = 0

  private viewKey(characterId?: string): string {
    return characterId ? `claude:${characterId}` : 'claude:default'
  }

  hasRecentChallenge(): boolean {
    return this.challengeDetectedAt > 0 && Date.now() - this.challengeDetectedAt < 10 * 60_000
  }

  private claudeHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Accept: 'application/json, text/event-stream',
      Origin: CLAUDE_ORIGIN,
      Referer: `${CLAUDE_ORIGIN}/`,
      ...extra,
    }
  }

  private async resolveOrgId(host: NativeWebHost): Promise<{ orgId: string | null; challenge?: boolean; label?: string }> {
    if (this.cachedOrgId) return { orgId: this.cachedOrgId }
    const res = await host.fetchInSession('claude', `${CLAUDE_ORIGIN}/api/organizations`, {
      method: 'GET',
      headers: this.claudeHeaders(),
      timeoutMs: 8000,
    })
    if (isCloudflareChallenge(res.status, res.headers, res.bodyText)) {
      this.challengeDetectedAt = Date.now()
      return { orgId: null, challenge: true }
    }
    if (!res.ok) return { orgId: null }
    this.challengeDetectedAt = 0
    try {
      const orgs = JSON.parse(res.bodyText || '[]') as Array<{ uuid?: string; name?: string }>
      const first = Array.isArray(orgs) ? orgs.find((o) => o?.uuid) : undefined
      if (first?.uuid) {
        this.cachedOrgId = first.uuid
        return { orgId: first.uuid, label: first.name }
      }
    } catch {
      // ignore
    }
    return { orgId: null }
  }

  async checkAuth(host: NativeWebHost, opts?: { force?: boolean }): Promise<NativeAuthStatus> {
    const checkedAt = new Date().toISOString()
    if (opts?.force) {
      this.cachedOrgId = null
      const org = await this.resolveOrgId(host)
      if (org.challenge) {
        return {
          providerId: 'claude',
          authenticated: false,
          state: 'challenge_required',
          url: `${CLAUDE_ORIGIN}/new`,
          checkedAt,
          detail: 'Claude security verification required. Click "Verify in App" to complete it.',
        }
      }
      if (org.orgId) {
        return {
          providerId: 'claude',
          authenticated: true,
          state: 'ready',
          ...(org.label ? { accountLabel: org.label } : {}),
          url: `${CLAUDE_ORIGIN}/new`,
          checkedAt,
          detail: org.label ? `${org.label} signed in` : 'Claude native session signed in',
        }
      }
      return {
        providerId: 'claude',
        authenticated: false,
        state: 'login_required',
        url: `${CLAUDE_ORIGIN}/login`,
        checkedAt,
        detail: CLAUDE_AUTH_REQUIRED_MSG,
      }
    }
    if (this.hasRecentChallenge()) {
      return {
        providerId: 'claude',
        authenticated: false,
        state: 'challenge_required',
        url: `${CLAUDE_ORIGIN}/new`,
        checkedAt,
        detail: 'Claude security verification required. Click "Verify in App" to complete it.',
      }
    }
    const base = await host.getAuthStatus('claude')
    return base.authenticated ? { ...base, detail: 'Claude native session signed in' } : base
  }

  async getMetaAndModels(
    _host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; fresh?: boolean },
  ): Promise<NativeMetaAndModels> {
    return {
      providerId: 'claude',
      currentModel: CLAUDE_DEFAULT_MODELS[0].name,
      models: CLAUDE_DEFAULT_MODELS.map((m) => ({ ...m })),
      tools: buildStaticToolList(CLAUDE_TOOLS),
      toolsVerified: true,
      connectors: [],
      supportsUpload: true,
      supportsTempChat: false,
      currentUrl: opts?.sessionUrl || `${CLAUDE_ORIGIN}/new`,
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
    const items: ChatComposerChoice[] = CLAUDE_TOOLS.map((t) => ({
      trigger: '/',
      query: opts.query,
      label: t.name,
      description: `Claude · ${t.name}`,
      kind: 'tool',
    }))
    return q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items
  }

  async listConversations(
    host: NativeWebHost,
    opts?: { limit?: number; offset?: number; query?: string },
  ): Promise<ChatChromeConversation[]> {
    const org = await this.resolveOrgId(host)
    if (org.challenge) {
      throw Object.assign(
        new Error('NATIVE_CHALLENGE_REQUIRED: Claude security verification required. Click "Verify in App" to complete it and retry.'),
        {
          code: 'NATIVE_CHALLENGE_REQUIRED',
          status: 403,
        },
      )
    }
    if (!org.orgId) return []
    const res = await host.fetchInSession(
      'claude',
      `${CLAUDE_ORIGIN}/api/organizations/${encodeURIComponent(org.orgId)}/chat_conversations`,
      { method: 'GET', headers: this.claudeHeaders(), timeoutMs: 10_000 },
    )
    if (!res.ok) return []
    let rows: Array<Record<string, any>> = []
    try {
      const parsed = JSON.parse(res.bodyText || '[]')
      if (Array.isArray(parsed)) rows = parsed
    } catch {
      return []
    }
    const q = (opts?.query || '').trim().toLowerCase()
    const filtered = q ? rows.filter((r) => String(r.name || '').toLowerCase().includes(q)) : rows
    const offset = Math.max(0, opts?.offset ?? 0)
    const limit = Math.max(1, Math.min(opts?.limit ?? 40, 100))
    return filtered.slice(offset, offset + limit).map((r) => ({
      id: String(r.uuid),
      title: String(r.name || 'Claude Chat'),
      url: buildClaudeUrl(String(r.uuid)),
      active: false,
      updatedAt: typeof r.updated_at === 'string' ? r.updated_at : undefined,
    }))
  }

  async readConversation(
    host: NativeWebHost,
    opts: { url?: string; remoteConversationId?: string; title?: string },
  ): Promise<NativeConversationHistory> {
    const cid = opts.remoteConversationId || extractClaudeConversationId(opts.url)
    const org = await this.resolveOrgId(host)
    if (!cid || !org.orgId) {
      return {
        providerId: 'claude',
        title: opts.title || 'Claude Chat',
        url: opts.url || buildClaudeUrl(cid),
        remoteConversationId: cid,
        messages: [],
      }
    }
    const res = await host.fetchInSession(
      'claude',
      `${CLAUDE_ORIGIN}/api/organizations/${encodeURIComponent(org.orgId)}/chat_conversations/${encodeURIComponent(cid)}?tree=True`,
      { method: 'GET', headers: this.claudeHeaders(), timeoutMs: 10_000 },
    )
    if (!res.ok) {
      throw new Error(`Failed to read Claude conversation (HTTP ${res.status})`)
    }
    const data = JSON.parse(res.bodyText || '{}') as {
      name?: string
      model?: string
      chat_messages?: Array<{
        uuid?: string
        sender?: string
        text?: string
        content?: Array<{ type?: string; text?: string; thinking?: string }>
        created_at?: string
      }>
    }
    const messages: NativeConversationMessage[] = (data.chat_messages ?? []).map((m) => {
      const textParts = Array.isArray(m.content)
        ? m.content.filter((b) => b.type === 'text' && b.text).map((b) => b.text!)
        : []
      const thinkParts = Array.isArray(m.content)
        ? m.content.filter((b) => b.type === 'thinking' && b.thinking).map((b) => b.thinking!)
        : []
      return {
        role: m.sender === 'human' ? 'user' : 'assistant',
        text: textParts.join('\n') || m.text || '',
        created: m.created_at ? Date.parse(m.created_at) : undefined,
        ...(thinkParts.length > 0 ? { thinkingText: thinkParts.join('\n') } : {}),
      }
    })
    return {
      providerId: 'claude',
      title: data.name || opts.title || 'Claude Chat',
      url: buildClaudeUrl(cid),
      remoteConversationId: cid,
      currentModel: data.model,
      messages,
    }
  }

  private resolveModelSlug(requested?: string): string {
    const q = (requested || '').trim().toLowerCase()
    if (!q) return CLAUDE_DEFAULT_MODELS[0].id
    const match = CLAUDE_DEFAULT_MODELS.find(
      (m) => m.id.toLowerCase() === q || m.name.toLowerCase() === q || m.name.toLowerCase().includes(q),
    )
    if (match) return match.id
    if (/haiku/i.test(q)) return 'claude-haiku-4-5-20251001'
    if (/sonnet/i.test(q)) return 'claude-sonnet-4-5-20250929'
    return 'claude-opus-4-5-20251101'
  }

  async sendPrompt(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
  ): Promise<NativeSendResult> {
    const tracker = createMetricsTracker('claude-web-sse', '/api/organizations/completion')
    this.activeStreams += 1

    try {
      const org = await this.resolveOrgId(host)
      if (org.challenge) {
        throw Object.assign(
          new Error('NATIVE_CHALLENGE_REQUIRED: Claude security verification required. Click "Verify in App" to complete it and retry.'),
          {
            code: 'NATIVE_CHALLENGE_REQUIRED',
            status: 403,
          },
        )
      }
      if (!org.orgId) {
        throw Object.assign(new Error(CLAUDE_AUTH_REQUIRED_MSG), {
          code: 'NATIVE_AUTH_REQUIRED',
          status: 401,
        })
      }

      let conversationId = req.newChat ? undefined : req.remoteConversationId || extractClaudeConversationId(req.sessionUrl)
      let parentMessageUuid: string | undefined

      // Resolve in-place branch parent UUID if editing or regenerating on an existing conversation
      if (conversationId && req.branchAction) {
        const treeRes = await host.fetchInSession(
          'claude',
          `${CLAUDE_ORIGIN}/api/organizations/${encodeURIComponent(org.orgId)}/chat_conversations/${encodeURIComponent(conversationId)}?tree=True`,
          { method: 'GET', headers: this.claudeHeaders(), timeoutMs: 8000 },
        )
        if (treeRes.ok) {
          const tree = JSON.parse(treeRes.bodyText || '{}') as {
            chat_messages?: Array<{ uuid?: string; parent_message_uuid?: string; sender?: string; text?: string }>
          }
          const msgs = tree.chat_messages ?? []
          const humanMsgs = msgs.filter((m) => m.sender === 'human')
          const idx =
            typeof req.sourceRoundIndex === 'number' && req.sourceRoundIndex >= 0 && req.sourceRoundIndex < humanMsgs.length
              ? req.sourceRoundIndex
              : humanMsgs.length - 1
          const targetHuman =
            (req.sourcePrompt ? humanMsgs.find((m) => (m.text || '').trim() === req.sourcePrompt?.trim()) : undefined) ??
            humanMsgs[idx]
          if (targetHuman) {
            parentMessageUuid =
              req.branchAction === 'regenerate' ? targetHuman.uuid : targetHuman.parent_message_uuid || undefined
          }
        }
      }

      if (!conversationId) {
        callbacks.onStatus('Preparing…')
        const newUuid = randomUUID()
        const createRes = await host.fetchInSession(
          'claude',
          `${CLAUDE_ORIGIN}/api/organizations/${encodeURIComponent(org.orgId)}/chat_conversations`,
          {
            method: 'POST',
            headers: this.claudeHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ uuid: newUuid, name: '' }),
            timeoutMs: 10_000,
          },
        )
        if (isCloudflareChallenge(createRes.status, createRes.headers, createRes.bodyText)) {
          this.challengeDetectedAt = Date.now()
          throw Object.assign(
            new Error('NATIVE_CHALLENGE_REQUIRED: Claude security verification required. Click "Verify in App" to complete it and retry.'),
            {
              code: 'NATIVE_CHALLENGE_REQUIRED',
              status: 403,
            },
          )
        }
        if (!createRes.ok) {
          throw new Error(`Failed to create Claude conversation (HTTP ${createRes.status})`)
        }
        conversationId = newUuid
      }

      const currentUrl = buildClaudeUrl(conversationId)
      callbacks.onConversationUrl?.(currentUrl, conversationId)

      const requestedTools = applySlashSelectionsToTools(req.tools, req.composerSelections)
      const hasBinaryAttachment = req.attachments.some(
        (att) => !/^text\/|json|xml|javascript|typescript|markdown/i.test(att.mimeType || ''),
      )
      const needsWebViewForTools = requestedTools.some((t) =>
        ['think', 'web_search', 'deep_research', 'canvas'].includes(t.toLowerCase()),
      )
      if ((hasBinaryAttachment || needsWebViewForTools) && host.isAvailable()) {
        tracker.markFallback()
        return await this.sendViaWebViewFallback(host, req, callbacks, tracker, currentUrl, conversationId)
      }

      // Convert text attachments inline for Claude completion payload
      const claudeAttachments: Array<Record<string, unknown>> = []
      if (req.attachments.length > 0) {
        const cfg = getChatsConfig()
        for (const att of req.attachments) {
          try {
            const filePath = att.path || resolveStagedAttachment(att.storedName, cfg.attachmentsDir).fullPath
            const buf = await fs.readFile(filePath)
            const isText = /^text\/|json|xml|javascript|typescript|markdown/i.test(att.mimeType || '')
            if (isText) {
              claudeAttachments.push({
                file_name: att.name || path.basename(filePath),
                file_size: buf.length,
                file_type: att.mimeType || 'text/plain',
                extracted_content: buf.toString('utf8').slice(0, 120_000),
              })
            }
          } catch {
            // ignore
          }
        }
      }

      const streamState = {
        text: '',
        thinking: '',
        citations: new Map<string, ChatCitation>(),
        done: false,
      }

      const sseParser = createSseParser((data) => {
        const { textDelta, thinkingDelta } = parseClaudeSsePayload(data, streamState)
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
      })

      callbacks.onStatus('Sending message…')
      const bodyPayload: Record<string, unknown> = {
        prompt: req.prompt,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
        attachments: claudeAttachments,
        files: [],
        model: this.resolveModelSlug(req.model),
        rendering_mode: 'messages',
      }
      if (parentMessageUuid) bodyPayload.parent_message_uuid = parentMessageUuid

      const slot = await beginVendorSendSlot('claude', req.signal)
      let meta: Awaited<ReturnType<NativeWebHost['streamFetchInSession']>>
      try {
        meta = await host.streamFetchInSession(
          'claude',
          `${CLAUDE_ORIGIN}/api/organizations/${encodeURIComponent(org.orgId)}/chat_conversations/${encodeURIComponent(conversationId)}/completion`,
          {
            method: 'POST',
            headers: this.claudeHeaders({
              'Content-Type': 'application/json',
              Accept: 'text/event-stream',
            }),
            body: JSON.stringify(bodyPayload),
            timeoutMs: 180_000,
            onResponseHeaders: () => slot.release(),
          },
          (chunk) => {
            slot.release()
            sseParser.push(chunk)
          },
          req.signal,
        )
      } finally {
        slot.release()
      }
      sseParser.end()
      tracker.setStatus(meta.status)

      if (meta.status === 403 && !streamState.text.trim()) {
        // Check if Cloudflare challenge vs browser-bound context; try WebView submit ONLY if not challenged
        const check = await this.checkAuth(host, { force: true })
        if (check.state === 'challenge_required') {
          throw Object.assign(
            new Error('NATIVE_CHALLENGE_REQUIRED: Claude security verification required. Click "Verify in App" to complete it and retry.'),
            {
              code: 'NATIVE_CHALLENGE_REQUIRED',
              status: 403,
            },
          )
        }
        tracker.markFallback()
        return await this.sendViaWebViewFallback(host, req, callbacks, tracker, currentUrl, conversationId)
      }

      if (!meta.ok && !streamState.text.trim()) {
        throw new Error(`Claude request failed (HTTP ${meta.status})`)
      }

      const citations = streamState.citations.size > 0 ? [...streamState.citations.values()] : undefined
      const metrics = tracker.finish()
      this.lastMetrics = metrics
      this.lastUpdatedAt = new Date().toISOString()

      return {
        fullText: streamState.text.trim(),
        currentUrl,
        remoteConversationId: conversationId,
        ...(streamState.thinking ? { thinkingText: streamState.thinking } : {}),
        ...(citations ? { citations } : {}),
        protocolMetrics: metrics,
      }
    } catch (err) {
      tracker.setError(err instanceof Error ? err.message : String(err))
      this.lastMetrics = tracker.finish()
      this.lastUpdatedAt = new Date().toISOString()
      throw err
    } finally {
      this.activeStreams = Math.max(0, this.activeStreams - 1)
    }
  }

  private async sendViaWebViewFallback(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
    tracker: ReturnType<typeof createMetricsTracker>,
    targetUrl: string,
    conversationId?: string,
  ): Promise<NativeSendResult> {
    const key = this.viewKey(req.characterId)
    await host.ensureView(key, 'claude', targetUrl)
    const ready = await waitForNativeSelector(host, key, CLAUDE_INPUT_SELECTORS, 15_000)
    if (!ready) throw new Error('Claude web view is not ready. Sign in or complete verification inside the app first.')
    const beforeSnap = await snapshotNativeViewResponse(host, key, {
      responseSelectors: CLAUDE_RESPONSE_SELECTORS,
      streamingSelectors: CLAUDE_STREAMING_SELECTORS,
      stopSelectors: CLAUDE_STOP_SELECTORS,
    })
    if (req.model) {
      const slug = this.resolveModelSlug(req.model)
      const matched = CLAUDE_DEFAULT_MODELS.find((m) => m.id === slug)
      const aliases: string[] = [req.model]
      if (matched) aliases.push(matched.name)
      if (/opus/i.test(`${req.model} ${slug}`)) aliases.push('Opus 4.5', 'Opus')
      else if (/sonnet/i.test(`${req.model} ${slug}`)) aliases.push('Sonnet 4.5', 'Sonnet')
      else if (/haiku/i.test(`${req.model} ${slug}`)) aliases.push('Haiku 4.5', 'Haiku')
      await selectModelInNativeView(host, key, req.model, {
        triggerSelectors: [
          'button[data-testid="model-selector-dropdown"]',
          'button[data-testid*="model" i]',
          'button[aria-label*="model" i]',
          'fieldset button[aria-haspopup="menu"]',
          'form button[aria-haspopup="menu"]',
        ],
        labelAliases: aliases,
      })
    }
    await applyToolsInNativeView(
      host,
      key,
      applySlashSelectionsToTools(req.tools, req.composerSelections),
      {
        think: ['Extended thinking', '深度思考'],
        web_search: ['Web search', '联网搜索'],
        deep_research: ['Research', 'Deep Research', '深度研究'],
        canvas: ['Artifacts', 'Canvas'],
      },
      {
        inputSelectors: CLAUDE_INPUT_SELECTORS,
        menuTriggerSelectors: [
          'button[data-testid="input-menu-plus"]',
          'button[data-testid*="plus" i]',
          'button[aria-label*="Open menu" i]',
          'button[aria-label*="Tools" i]',
          'fieldset button[aria-haspopup="menu"]',
        ],
      },
    )
    if (req.attachments.length > 0) {
      await uploadAttachmentsInNativeView(host, key, req.attachments, ['button[data-testid="file-upload-button"]'])
    }
    const streamState = { text: '', thinking: '', citations: new Map<string, ChatCitation>(), done: false }
    let lastWireChunkAt = 0
    const wake = createWakeSignal()
    const sseParser = createSseParser((data) => {
      const { textDelta } = parseClaudeSsePayload(data, streamState)
      if (textDelta) {
        lastWireChunkAt = Date.now()
        tracker.markChunk()
        callbacks.onChunk(textDelta, streamState.text, streamState.thinking ? { thinkingText: streamState.thinking } : undefined)
      }
      if (streamState.done) wake.wake()
    })
    const disposeTap = await host.installNetworkTap(key, { urlPatterns: ['/completion'] }, (ev) => {
      if (ev.kind === 'chunk' && ev.chunk) {
        lastWireChunkAt = Date.now()
        sseParser.push(ev.chunk)
      }
      if (ev.kind === 'finished') {
        sseParser.end()
        wake.wake()
      }
    })
    try {
      await withProviderSend(
        'claude',
        () =>
          submitPromptInNativeView(host, key, req.prompt, {
            inputSelectors: CLAUDE_INPUT_SELECTORS,
            sendSelectors: CLAUDE_SEND_SELECTORS,
            submitMode: 'button_or_enter',
          }),
        req.signal,
      )
      const deadline = Date.now() + 180_000
      let lastDom = ''
      let stable = 0
      while (Date.now() < deadline) {
        if (req.signal.aborted) {
          await clickStopInNativeView(host, key, CLAUDE_STOP_SELECTORS)
          throw new Error('Stopped by user')
        }
        if (streamState.done && streamState.text.trim()) break
        if (streamState.text.length > 0 && Date.now() - lastWireChunkAt < 2_500) {
          await wake.wait(350, req.signal)
          continue
        }
        const snap = await snapshotNativeViewResponse(host, key, {
          responseSelectors: CLAUDE_RESPONSE_SELECTORS,
          streamingSelectors: CLAUDE_STREAMING_SELECTORS,
          stopSelectors: CLAUDE_STOP_SELECTORS,
        })
        const isNew = snap.count > beforeSnap.count || (snap.text && snap.text !== beforeSnap.text)
        if (!streamState.text && isNew && snap.text !== lastDom) {
          const delta = snap.text.startsWith(lastDom) ? snap.text.slice(lastDom.length) : snap.text
          lastDom = snap.text
          callbacks.onChunk(delta, snap.text)
          stable = 0
        } else if (!snap.streaming && (streamState.text.trim() || lastDom.trim())) {
          stable += 1
          if (stable >= 3) break
        }
        await wake.wait(280, req.signal)
      }
      let fullText = streamState.text.trim() || lastDom.trim()
      const finalSnap = await snapshotNativeViewResponse(host, key, {
        responseSelectors: CLAUDE_RESPONSE_SELECTORS,
        streamingSelectors: CLAUDE_STREAMING_SELECTORS,
        stopSelectors: CLAUDE_STOP_SELECTORS,
      })
      if (finalSnap.imageUrls.length > 0) {
        fullText = await appendStagedNativeImages(host, 'claude', fullText, finalSnap.imageUrls)
      }
      if (!fullText) throw new Error('Claude returned an empty reply.')
      const interactiveActions = await detectInteractiveButtonsInNativeView(host, key, {
        turnSelectors: CLAUDE_RESPONSE_SELECTORS,
      }).catch(() => [])
      const metrics = tracker.finish()
      this.lastMetrics = metrics
      this.lastUpdatedAt = new Date().toISOString()
      return {
        fullText,
        currentUrl: targetUrl,
        remoteConversationId: conversationId,
        ...(streamState.thinking ? { thinkingText: streamState.thinking } : {}),
        ...(interactiveActions.length ? { interactiveActions } : {}),
        protocolMetrics: metrics,
      }
    } finally {
      disposeTap()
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
    const targetUrl = opts.sessionUrl || `${CLAUDE_ORIGIN}/new`
    await host.ensureView(viewKey, 'claude', targetUrl)
    const beforeSnap = await snapshotNativeViewResponse(host, viewKey, {
      responseSelectors: CLAUDE_RESPONSE_SELECTORS,
      streamingSelectors: CLAUDE_STREAMING_SELECTORS,
      stopSelectors: CLAUDE_STOP_SELECTORS,
    })
    const clicked = await withProviderSend(
      'claude',
      () =>
        clickInteractiveButtonInNativeView(host, viewKey, opts.action.nativeLabel || opts.action.label, {
          turnSelectors: CLAUDE_RESPONSE_SELECTORS,
        }),
      opts.signal,
    )
    if (!clicked) {
      return { triggered: false, error: `Button "${opts.action.label}" not found on the Claude page.` }
    }
    const tracker = createMetricsTracker('claude-action', '/completion')
    let fullText = ''
    let activeUrl = targetUrl
    const deadline = Date.now() + 180_000
    let quietTicks = 0
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300))
      const snap = await snapshotNativeViewResponse(host, viewKey, {
        responseSelectors: CLAUDE_RESPONSE_SELECTORS,
        streamingSelectors: CLAUDE_STREAMING_SELECTORS,
        stopSelectors: CLAUDE_STOP_SELECTORS,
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
        ...(extractClaudeConversationId(activeUrl) ? { remoteConversationId: extractClaudeConversationId(activeUrl) } : {}),
        protocolMetrics: tracker.finish(),
      },
    }
  }

  async stop(
    host: NativeWebHost,
    opts: { characterId: string; sessionUrl?: string | null; remoteConversationId?: string },
  ): Promise<void> {
    const cid = opts.remoteConversationId || extractClaudeConversationId(opts.sessionUrl)
    const org = await this.resolveOrgId(host).catch(() => ({ orgId: null }))
    if (org.orgId && cid) {
      await host
        .fetchInSession(
          'claude',
          `${CLAUDE_ORIGIN}/api/organizations/${encodeURIComponent(org.orgId)}/chat_conversations/${encodeURIComponent(cid)}/stop_response`,
          { method: 'POST', headers: this.claudeHeaders(), timeoutMs: 5000 },
        )
        .catch(() => undefined)
    }
    await clickStopInNativeView(host, this.viewKey(opts.characterId), CLAUDE_STOP_SELECTORS)
  }

  getProtocolDiagnostics(host: NativeWebHost | null): NativeProtocolDiagnostics {
    return {
      providerId: 'claude',
      transport: 'native_webview',
      available: Boolean(host?.isAvailable()),
      lastMetrics: this.lastMetrics,
      lastUpdatedAt: this.lastUpdatedAt,
      activeStreams: this.activeStreams,
    }
  }
}
