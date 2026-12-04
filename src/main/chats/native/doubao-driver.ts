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

const DOUBAO_ORIGIN = 'https://www.doubao.com'
const DOUBAO_CHAT_URL = `${DOUBAO_ORIGIN}/chat/`
const DOUBAO_AUTH_REQUIRED_MSG = 'Doubao sign-in required. Sign in inside the app first.'

const DOUBAO_INPUT_SELECTORS = [
  'textarea[data-testid="chat_input_input"]',
  'div.tiptap.ProseMirror[contenteditable="true"]',
  'textarea[placeholder*="发消息"]',
  'textarea',
]

const DOUBAO_SEND_SELECTORS = [
  'button[data-testid="chat_input_send_button"]:not([disabled])',
  'button[aria-label="发送"]:not([disabled])',
  'button#flow-end-msg-send:not([disabled])',
]

const DOUBAO_STOP_SELECTORS = [
  'button[data-testid="chat_input_stop_button"]',
  'button[data-testid="chat_input_local_break_button"]',
  'button[aria-label*="停止生成"]',
  'button[aria-label*="停止"]',
]

const DOUBAO_STREAMING_SELECTORS = [
  '[data-testid="receive_message"][data-status="streaming"]',
  '[data-testid="receive_message"][data-is-streaming="true"]',
  '[data-testid="receive_message"] [class*="typing"]',
  '[data-streaming="true"]',
]

const DOUBAO_RESPONSE_SELECTORS = [
  '[data-testid="receive_message"] [data-testid="message_text_content"]',
  '[data-testid="receive_message"] .markdown-body',
  '[class*="message-block-container"] .markdown-body',
]

const DOUBAO_USER_SELECTORS = [
  '[data-testid="send_message"] [data-testid="message_text_content"]',
  '[data-testid="send_message"]',
]

const DOUBAO_UPLOAD_TRIGGERS = [
  'button[data-testid="upload_file_button"]',
  'button[aria-label*="上传"]',
]

const DOUBAO_DEFAULT_MODELS: ChatProviderModelOption[] = [
  { id: 'fast', name: 'Fast', description: 'Fast everyday responses', selected: true },
  { id: 'think', name: 'Think', description: 'Deep step-by-step reasoning', selected: false },
  { id: 'auto', name: 'Auto', description: 'Adaptive thinking depth', selected: false },
]

const DOUBAO_TOOLS = [
  { id: 'think', name: 'Deep Think', icon: 'brain' },
  { id: 'web_search', name: 'Web Search', icon: 'globe' },
  { id: 'deep_research', name: 'Deep Research', icon: 'doc.text.magnifyingglass', inMenu: true },
  { id: 'image', name: 'Image Gen', icon: 'photo', inMenu: true },
  { id: 'code', name: 'Code Mode', icon: 'chevron.left.forwardslash.chevron.right', inMenu: true },
] as const

const DOUBAO_TOOL_LABELS: Record<string, readonly string[]> = {
  think: ['深度思考', '思考模式', '思考'],
  web_search: ['联网搜索', '搜索'],
  deep_research: ['深度研究', '深入研究', 'Deep Research'],
  image: ['图像生成', '生成图片', 'AI生图'],
  code: ['编程', '代码'],
}

function extractDoubaoConversationId(url?: string | null): string | undefined {
  if (!url) return undefined
  const m = url.match(/\/chat\/(\d{6,30})/)
  return m?.[1]
}

function buildDoubaoUrl(conversationId?: string): string {
  return conversationId ? `${DOUBAO_ORIGIN}/chat/${encodeURIComponent(conversationId)}` : DOUBAO_CHAT_URL
}

/**
 * Parse a single Doubao SSE event payload (`/samantha/chat/completion` or `/chat/completion`).
 * Handles both Samantha v1 (`event_type: 2001/2002/2003`, `event_data` JSON string) and direct patch_op payloads.
 */
export function parseDoubaoSsePayload(
  rawData: string,
  state: {
    text: string
    thinking: string
    conversationId?: string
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
  let outer: Record<string, any>
  try {
    outer = JSON.parse(trimmed)
  } catch {
    return { textDelta: '', thinkingDelta: '' }
  }

  let payload: Record<string, any> = outer
  if (typeof outer.event_data === 'string' && outer.event_data.trim().startsWith('{')) {
    try {
      payload = JSON.parse(outer.event_data)
    } catch {
      payload = outer
    }
  } else if (outer.event_data && typeof outer.event_data === 'object') {
    payload = outer.event_data
  }

  if (outer.event_type === 2003 || payload.is_finish === true || payload.finish === true || outer.type === 'finish') {
    state.done = true
  }

  const cid =
    payload.conversation_id ||
    payload.message?.conversation_id ||
    outer.conversation_id
  if (typeof cid === 'string' && /^\d{6,30}$/.test(cid)) {
    state.conversationId = cid
  }

  let textDelta = ''
  let thinkingDelta = ''

  const absorbText = (chunk: string, isReplace = false) => {
    if (!chunk) return
    if (isReplace) {
      if (chunk.length > state.text.length && chunk.startsWith(state.text)) {
        const d = chunk.slice(state.text.length)
        state.text = chunk
        textDelta += d
      } else if (chunk.length > state.text.length) {
        state.text = chunk
        textDelta = chunk
      }
    } else {
      state.text += chunk
      textDelta += chunk
    }
  }

  const absorbThinking = (chunk: string) => {
    if (!chunk) return
    state.thinking += chunk
    thinkingDelta += chunk
  }

  const absorbCitations = (items: unknown) => {
    if (!Array.isArray(items)) return
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const url = String((item as any).url || (item as any).link || (item as any).sitename_url || '').trim()
      if (!/^https?:\/\//i.test(url) || state.citations.has(url)) continue
      let domain: string | undefined
      try {
        domain = new URL(url).hostname
      } catch {
        // ignore
      }
      state.citations.set(url, {
        title: String((item as any).title || (item as any).site_name || domain || url).trim(),
        url,
        snippet: typeof (item as any).summary === 'string' ? (item as any).summary : undefined,
        domain,
      })
    }
  }

  const absorbImageUrls = (obj: unknown) => {
    if (!obj || typeof obj !== 'object') return
    const rec = obj as Record<string, any>
    for (const key of ['image_ori', 'image_ori_raw', 'image_thumb', 'image_preview']) {
      const url = rec[key]?.url
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        state.imageUrls.add(url)
        return
      }
    }
    if (Array.isArray(rec.data)) {
      for (const item of rec.data) absorbImageUrls(item)
    }
    if (Array.isArray(rec.creations)) {
      for (const item of rec.creations) absorbImageUrls(item?.image || item)
    }
  }

  const absorbContentObj = (contentObj: Record<string, any>) => {
    if (typeof contentObj.text === 'string' && contentObj.text) {
      absorbText(contentObj.text)
    }
    if (typeof contentObj.thinking === 'string' && contentObj.thinking) {
      absorbThinking(contentObj.thinking)
    }
    if (typeof contentObj.thought === 'string' && contentObj.thought) {
      absorbThinking(contentObj.thought)
    }
    if (Array.isArray(contentObj.blocks)) {
      for (const block of contentObj.blocks) {
        if (!block || typeof block !== 'object') continue
        const content = block.content || {}
        if (block.block_type === 10000 || block.block_type === 'text' || content.text_block?.text) {
          absorbText(String(content.text_block?.text || content.text || ''))
        } else if (block.block_type === 10040 || content.thinking_block?.text) {
          absorbThinking(String(content.thinking_block?.text || content.text || ''))
        } else if (content.search_query_result_block?.results) {
          absorbCitations(content.search_query_result_block.results)
        } else if (content.creation_block) {
          absorbImageUrls(content.creation_block)
        }
      }
    }
    if (contentObj.search_query_result_block?.results) {
      absorbCitations(contentObj.search_query_result_block.results)
    }
    if (Array.isArray(contentObj.results)) {
      absorbCitations(contentObj.results)
    }
    absorbImageUrls(contentObj)
  }

  // Case 1: payload.message.content (Samantha v1)
  const msg = payload.message
  if (msg && typeof msg === 'object') {
    const contentType = Number(msg.content_type)
    const rawContent = msg.content
    if (typeof rawContent === 'string' && rawContent.trim()) {
      if (rawContent.trim().startsWith('{')) {
        try {
          const parsedContent = JSON.parse(rawContent) as Record<string, any>
          if (contentType === 2001 || contentType === 2074 || contentType === 10000 || !contentType) {
            absorbContentObj(parsedContent)
          } else if (contentType === 2075 || contentType === 2008) {
            // Search / tool result block
            absorbContentObj(parsedContent)
          } else {
            absorbContentObj(parsedContent)
          }
        } catch {
          if (contentType === 2001 || !contentType) absorbText(rawContent)
        }
      } else if (contentType === 2001 || !contentType) {
        absorbText(rawContent)
      }
    } else if (rawContent && typeof rawContent === 'object') {
      absorbContentObj(rawContent)
    }
  }

  // Case 2: patch_op stream (Doubao v2 incremental patches)
  if (Array.isArray(payload.patch_op)) {
    for (const op of payload.patch_op) {
      if (!op || typeof op !== 'object') continue
      const val = op.patch_value
      if (!val || typeof val !== 'object') continue
      if (typeof val.text_block?.text === 'string' && val.text_block.text) {
        absorbText(val.text_block.text)
      }
      if (typeof val.thinking_block?.text === 'string' && val.thinking_block.text) {
        absorbThinking(val.thinking_block.text)
      }
      if (Array.isArray(val.content_block)) {
        for (const blk of val.content_block) {
          if (!blk || typeof blk !== 'object') continue
          let c: Record<string, any> = {}
          if (typeof blk.content === 'string' && blk.content.trim().startsWith('{')) {
            try {
              c = JSON.parse(blk.content) as Record<string, any>
            } catch {
              absorbText(blk.content)
            }
          } else if (blk.content && typeof blk.content === 'object') {
            c = blk.content as Record<string, any>
          }
          if (typeof c.text_block?.text === 'string' && c.text_block.text) absorbText(c.text_block.text)
          else if (typeof c.text === 'string' && c.text) absorbText(c.text)
          if (typeof c.thinking_block?.text === 'string' && c.thinking_block.text) absorbThinking(c.thinking_block.text)
          if (c.search_query_result_block?.results) absorbCitations(c.search_query_result_block.results)
          if (c.creation_block) absorbImageUrls(c.creation_block)
        }
      }
    }
  }

  // Case 3: direct delta fields
  if (typeof payload.delta === 'string' && payload.delta) absorbText(payload.delta)
  if (typeof payload.text === 'string' && payload.text && !msg) absorbText(payload.text)

  return { textDelta, thinkingDelta }
}

/**
 * Native Electron WebContentsView + wire SSE stream driver for 豆包 Doubao (`https://www.doubao.com/chat/`).
 * Uses Doubao's live `webmssdk` inside the isolated `persist:chats-doubao` partition so every signed
 * `/samantha/chat/completion` & `/chat/completion` request authenticates natively while streaming wire SSE live.
 */
export class DoubaoNativeDriver implements NativeProviderDriver {
  readonly providerId = 'doubao' as const
  private lastMetrics: ChatProtocolMetrics | undefined
  private lastUpdatedAt: string | undefined
  private activeStreams = 0

  private viewKey(characterId?: string): string {
    return characterId ? `doubao:${characterId}` : 'doubao:default'
  }

  async checkAuth(host: NativeWebHost): Promise<NativeAuthStatus> {
    const base = await host.getAuthStatus('doubao')
    if (base.authenticated) {
      return { ...base, detail: 'Doubao native session signed in' }
    }
    return base
  }

  async getMetaAndModels(
    host: NativeWebHost,
    opts?: { characterId?: string; sessionUrl?: string | null; fresh?: boolean },
  ): Promise<NativeMetaAndModels> {
    let currentModel = 'Fast'
    const models = DOUBAO_DEFAULT_MODELS.map((m) => ({ ...m }))
    if (opts?.fresh) {
      try {
        const key = this.viewKey(opts.characterId)
        await host.ensureView(key, 'doubao', opts.sessionUrl || DOUBAO_CHAT_URL)
        const modeText = await host
          .executeInView<string>(
            key,
            `(() => {
              const btn = document.querySelector('button[data-testid="chat_input_action_model"], button[data-testid="chat_input_action_mode"]');
              return btn ? (btn.innerText || '').trim() : '';
            })()`,
          )
          .catch(() => '')
        if (modeText) {
          if (/思考|think/i.test(modeText)) currentModel = 'Think'
          else if (/自动|auto/i.test(modeText)) currentModel = 'Auto'
          else if (/快速|fast/i.test(modeText)) currentModel = 'Fast'
          else currentModel = modeText
        }
      } catch {
        // Keep defaults
      }
    }
    return {
      providerId: 'doubao',
      currentModel,
      models: models.map((m) => ({ ...m, selected: m.name === currentModel })),
      tools: buildStaticToolList(DOUBAO_TOOLS),
      toolsVerified: true,
      connectors: [],
      supportsUpload: true,
      supportsTempChat: false,
      currentUrl: opts?.sessionUrl || DOUBAO_CHAT_URL,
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
    const items: ChatComposerChoice[] = DOUBAO_TOOLS.map((t) => ({
      trigger: '/',
      query: opts.query,
      label: t.name,
      description: `Doubao · ${t.name}`,
      kind: 'tool',
    }))
    return q ? items.filter((i) => i.label.toLowerCase().includes(q) || (i.description || '').toLowerCase().includes(q)) : items
  }

  async listConversations(
    host: NativeWebHost,
    opts?: { limit?: number; offset?: number; query?: string },
  ): Promise<ChatChromeConversation[]> {
    const key = this.viewKey('history')
    await host.ensureView(key, 'doubao', DOUBAO_CHAT_URL)
    await waitForNativeSelector(host, key, ['[data-testid*="conversation-list"] a[href*="/chat/"]', 'a[href*="/chat/"]'], 10_000)
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await new Promise((r) => setTimeout(r, 700))
      const items = await listConversationsFromNativeView(host, key, {
        selectors: ['[data-testid*="conversation-list"] a[href*="/chat/"]', 'a[href*="/chat/"]'],
        hrefPattern: '/chat/\\d+',
        limit: opts?.limit,
        offset: opts?.offset,
        query: opts?.query,
      })
      if (items.length > 0) return items
    }
    return []
  }

  async readConversation(
    host: NativeWebHost,
    opts: { url?: string; remoteConversationId?: string; title?: string },
  ): Promise<NativeConversationHistory> {
    const cid = opts.remoteConversationId || extractDoubaoConversationId(opts.url)
    const targetUrl = opts.url || buildDoubaoUrl(cid)
    const key = this.viewKey('history')
    await host.ensureView(key, 'doubao', targetUrl)
    await host.navigateView(key, targetUrl).catch(() => undefined)
    await waitForNativeSelector(host, key, [...DOUBAO_RESPONSE_SELECTORS, ...DOUBAO_INPUT_SELECTORS], 12_000)
    await new Promise((r) => setTimeout(r, 800))
    const dom = await readConversationFromNativeView(host, key, {
      userSelectors: DOUBAO_USER_SELECTORS,
      assistantSelectors: DOUBAO_RESPONSE_SELECTORS,
    })
    return {
      providerId: 'doubao',
      title: dom.title || opts.title || 'Doubao Chat',
      url: dom.url || targetUrl,
      remoteConversationId: extractDoubaoConversationId(dom.url) || cid,
      messages: dom.messages,
    }
  }

  async sendPrompt(
    host: NativeWebHost,
    req: NativeSendRequest,
    callbacks: NativeSendCallbacks,
  ): Promise<NativeSendResult> {
    const tracker = createMetricsTracker('doubao-samantha-sse', '/samantha/chat/completion')
    const key = this.viewKey(req.characterId)
    this.activeStreams += 1

    let tapCleanup: (() => void) | undefined
    try {
      const targetUrl = req.newChat ? DOUBAO_CHAT_URL : req.sessionUrl || buildDoubaoUrl(req.remoteConversationId)
      callbacks.onStatus('Preparing Doubao…')
      await host.ensureView(key, 'doubao', targetUrl)
      const currentPageUrl = await host.executeInView<string>(key, 'location.href').catch(() => '')
      const onFreshHome = /^https:\/\/www\.doubao\.com\/chat\/?(?:\?.*)?$/i.test(currentPageUrl)
      const needsNav = req.newChat
        ? !onFreshHome
        : targetUrl !== DOUBAO_CHAT_URL && currentPageUrl !== targetUrl
      if (needsNav) {
        await host.navigateView(key, targetUrl).catch(() => undefined)
      }

      const ready = await waitForNativeSelector(host, key, DOUBAO_INPUT_SELECTORS, 15_000)
      if (!ready) {
        const auth = await host.getAuthStatus('doubao')
        if (!auth.authenticated) {
          throw Object.assign(new Error(DOUBAO_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
        }
        throw new Error('Doubao input is not ready. Please try again.')
      }

      const beforeSnap = await snapshotNativeViewResponse(host, key, {
        responseSelectors: DOUBAO_RESPONSE_SELECTORS,
        streamingSelectors: DOUBAO_STREAMING_SELECTORS,
        stopSelectors: DOUBAO_STOP_SELECTORS,
      })
      // If req.newChat was requested on home URL that still showed previous turns, reload cleanly.
      if (req.newChat && beforeSnap.count > 0) {
        await host.navigateView(key, DOUBAO_CHAT_URL).catch(() => undefined)
        await waitForNativeSelector(host, key, DOUBAO_INPUT_SELECTORS, 10_000)
      }

      // Apply requested model / mode (快速 / 思考 / 自动) via Doubao mode/model picker
      if (req.model) {
        const normM = req.model.trim().toLowerCase()
        const aliases =
          normM === 'fast' || normM === '快速'
            ? ['快速', 'fast']
            : normM === 'auto' || normM === '自动'
              ? ['自动', 'auto']
              : normM === 'think' || normM === '思考' || normM === '深度思考'
                ? ['思考', '深度思考', 'think']
                : [req.model]
        await selectModelInNativeView(host, key, req.model, {
          triggerSelectors: [
            'button[data-testid="chat_input_action_model"]',
            'button[data-testid="chat_input_action_mode"]',
            'button[data-testid*="model" i]',
            'button[data-testid*="mode" i]',
            'button[aria-label*="模型"]',
          ],
          labelAliases: aliases,
        })
      }

      // Apply requested tools
      const requestedTools = applySlashSelectionsToTools(req.tools, req.composerSelections)
      if ((req.model && /思考|think/i.test(req.model)) || req.effort === 'high' || req.effort === 'Deep Think') {
        if (!requestedTools.includes('think')) requestedTools.push('think')
      }
      await applyToolsInNativeView(host, key, requestedTools, DOUBAO_TOOL_LABELS, {
        inputSelectors: DOUBAO_INPUT_SELECTORS,
      })

      if (req.attachments.length > 0) {
        callbacks.onStatus('Uploading attachments…')
        await uploadAttachmentsInNativeView(host, key, req.attachments, DOUBAO_UPLOAD_TRIGGERS)
      }

      const streamState = {
        text: '',
        thinking: '',
        conversationId: req.remoteConversationId || extractDoubaoConversationId(targetUrl),
        citations: new Map<string, ChatCitation>(),
        imageUrls: new Set<string>(),
        done: false,
      }
      let wireMatched = false
      let wireFinished = false
      let wireRequestId: string | undefined
      let lastWireChunkAt = 0
      const wake = createWakeSignal()

      const sseParser = createSseParser((data) => {
        const { textDelta, thinkingDelta } = parseDoubaoSsePayload(data, streamState)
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
        if (streamState.conversationId) {
          callbacks.onConversationUrl?.(buildDoubaoUrl(streamState.conversationId), streamState.conversationId)
        }
        if (streamState.done) wake.wake()
      })

      tapCleanup = await host.installNetworkTap(
        key,
        { urlPatterns: ['/samantha/chat/completion', '/chat/completion', '/chat/async/chunk_stream'] },
        (ev) => {
          if (ev.kind === 'response') {
            wireMatched = true
            wireRequestId = ev.requestId
            if (typeof ev.status === 'number') tracker.setStatus(ev.status)
          } else if (ev.kind === 'chunk' && ev.chunk) {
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
        'doubao',
        () =>
          submitPromptInNativeView(host, key, req.prompt, {
            inputSelectors: DOUBAO_INPUT_SELECTORS,
            sendSelectors: DOUBAO_SEND_SELECTORS,
            submitMode: 'button_or_enter',
          }),
        req.signal,
      )
      if (!submit.ok) {
        throw new Error(`Doubao message submission failed: ${submit.reason || 'unknown'}`)
      }

      const submitDoneAt = Date.now()
      const deadline = submitDoneAt + 180_000
      let lastDomText = ''
      let stableTicks = 0
      let sawActivity = false
      let pollCount = 0

      while (Date.now() < deadline) {
        if (req.signal.aborted) {
          await clickStopInNativeView(host, key, DOUBAO_STOP_SELECTORS)
          throw new Error('Stopped by user')
        }

        if (wireFinished && streamState.done) {
          if (streamState.text.trim().startsWith('.')) {
            await new Promise((r) => setTimeout(r, 80))
          }
          break
        }

        // While wire SSE is actively delivering chunks, skip heavy DOM Markdown traversal
        // to save >90% renderer CPU and wake in 0ms the instant SSE finishes.
        if (streamState.text.length > 0 && Date.now() - lastWireChunkAt < 2_500) {
          sawActivity = true
          await wake.wait(350, req.signal)
          continue
        }

        const snap = await snapshotNativeViewResponse(host, key, {
          responseSelectors: DOUBAO_RESPONSE_SELECTORS,
          streamingSelectors: DOUBAO_STREAMING_SELECTORS,
          stopSelectors: DOUBAO_STOP_SELECTORS,
        })

        const urlCid = extractDoubaoConversationId(snap.url)
        if (urlCid && urlCid !== streamState.conversationId) {
          streamState.conversationId = urlCid
          callbacks.onConversationUrl?.(buildDoubaoUrl(urlCid), urlCid)
        }
        for (const imgUrl of snap.imageUrls) streamState.imageUrls.add(imgUrl)

        const isNewDomReply = snap.count > beforeSnap.count || (snap.text && snap.text !== beforeSnap.text)
        if (snap.streaming || isNewDomReply || wireMatched) sawActivity = true

        // If DOM text advances ahead of SSE text (e.g. compressed/patch frames), stream cleanly from DOM too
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
            throw Object.assign(new Error(DOUBAO_AUTH_REQUIRED_MSG), { code: 'NATIVE_AUTH_REQUIRED', status: 401 })
          }
          if (blocker.kind === 'challenge') {
            throw Object.assign(
              new Error('NATIVE_CHALLENGE_REQUIRED: Doubao security verification required. Click "Verify in App" to complete it and retry.'),
              { code: 'NATIVE_CHALLENGE_REQUIRED', status: 403 },
            )
          }
          if (Date.now() - submitDoneAt > 25_000 && !snap.streaming && !wireMatched) {
            throw new Error('Doubao did not respond. Check sign-in status and try again.')
          }
        }

        await wake.wait(280, req.signal)
      }

      const finalSnap = await snapshotNativeViewResponse(host, key, {
        responseSelectors: DOUBAO_RESPONSE_SELECTORS,
        streamingSelectors: DOUBAO_STREAMING_SELECTORS,
        stopSelectors: DOUBAO_STOP_SELECTORS,
      })
      for (const imgUrl of finalSnap.imageUrls) streamState.imageUrls.add(imgUrl)

      const isFinalDomFresh = finalSnap.count > beforeSnap.count || finalSnap.text !== beforeSnap.text
      const domBest = (isFinalDomFresh ? finalSnap.text.trim() : '') || lastDomText.trim()
      const sseBest = streamState.text.trim()
      let finalText =
        domBest && (domBest.length >= sseBest.length || (sseBest.startsWith('.') && /^\d+\./.test(domBest)))
          ? domBest
          : sseBest
      finalText = await appendStagedNativeImages(host, 'doubao', finalText, [...streamState.imageUrls])

      if (!finalText) {
        throw new Error('Doubao returned an empty reply. Check sign-in status and try again.')
      }

      const remoteConversationId =
        streamState.conversationId || extractDoubaoConversationId(finalSnap.url) || req.remoteConversationId
      const currentUrl = remoteConversationId ? buildDoubaoUrl(remoteConversationId) : finalSnap.url || DOUBAO_CHAT_URL
      const citations = streamState.citations.size > 0 ? [...streamState.citations.values()] : undefined
      await new Promise((r) => setTimeout(r, 60))
      const interactiveActions = await detectInteractiveButtonsInNativeView(host, key, {
        turnSelectors: DOUBAO_RESPONSE_SELECTORS,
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
    const targetUrl = opts.sessionUrl || DOUBAO_CHAT_URL
    await host.ensureView(viewKey, 'doubao', targetUrl)
    const beforeSnap = await snapshotNativeViewResponse(host, viewKey, {
      responseSelectors: DOUBAO_RESPONSE_SELECTORS,
      streamingSelectors: DOUBAO_STREAMING_SELECTORS,
      stopSelectors: DOUBAO_STOP_SELECTORS,
    })
    const clicked = await withProviderSend(
      'doubao',
      () =>
        clickInteractiveButtonInNativeView(host, viewKey, opts.action.nativeLabel || opts.action.label, {
          turnSelectors: DOUBAO_RESPONSE_SELECTORS,
        }),
      opts.signal,
    )
    if (!clicked) {
      return { triggered: false, error: `Button "${opts.action.label}" not found on the Doubao page.` }
    }
    const tracker = createMetricsTracker('doubao-action', '/samantha/chat/completion')
    let fullText = ''
    let activeUrl = targetUrl
    const deadline = Date.now() + 180_000
    let quietTicks = 0
    while (!opts.signal.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 300))
      const snap = await snapshotNativeViewResponse(host, viewKey, {
        responseSelectors: DOUBAO_RESPONSE_SELECTORS,
        streamingSelectors: DOUBAO_STREAMING_SELECTORS,
        stopSelectors: DOUBAO_STOP_SELECTORS,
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
        ...(extractDoubaoConversationId(activeUrl) ? { remoteConversationId: extractDoubaoConversationId(activeUrl) } : {}),
        protocolMetrics: tracker.finish(),
      },
    }
  }

  async stop(host: NativeWebHost, opts: { characterId: string }): Promise<void> {
    await clickStopInNativeView(host, this.viewKey(opts.characterId), DOUBAO_STOP_SELECTORS)
  }

  getProtocolDiagnostics(host: NativeWebHost | null): NativeProtocolDiagnostics {
    return {
      providerId: 'doubao',
      transport: 'native_webview',
      available: Boolean(host?.isAvailable()),
      lastMetrics: this.lastMetrics,
      lastUpdatedAt: this.lastUpdatedAt,
      activeStreams: this.activeStreams,
    }
  }
}
