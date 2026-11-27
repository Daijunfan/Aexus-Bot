import { normalizeQuoteText, QUOTE_LIMIT, type MessageQuote } from '../../../shared/message-quotes'
import { api } from '../api'
import { interfaceLanguage } from '../i18n'
import { recordHubHistoryLocation } from '../navigation/hubActivityStore'
import { primeHubEntityPreview } from '../navigation/hubRouter'
import { emitAmbientFeedback } from './ambientFeedback'
import { sliceUtf16Safe } from './utf16Safe'

export { sliceUtf16Safe }

export const CHAT_TARGET_JUMP_KEY = 'aexus.chatTargetJump'
export const CHAT_TARGET_JUMP_EVENT = 'aexus:jump-chat-message'

const READER_TARGET_JUMP_KEY = 'aexus.readerTargetJump'
const READER_TARGET_JUMP_EVENT = 'aexus:jump-reader-document'

export type StudyMindMapColor = 'blue' | 'purple' | 'yellow' | 'green' | 'orange'

export type ChatTargetJumpDetail = {
  conversation: string
  messageId?: string
  quote?: MessageQuote
}

export type ChatJumpNavigatorOptions = {
  conversation?: string
  fallback?: boolean
  isActive?: () => boolean
}

type RegisteredChatNavigator = {
  navigate: (target: ChatTargetJumpDetail) => void | Promise<unknown>
  conversation?: string
  fallback: boolean
  isActive?: () => boolean
}

export type SaveSnippetToStudyMindMapOptions = {
  text: string
  quoteOffset?: number
  title?: string
  sourceTitle: string
  authorName: string
  conversation?: string
  messageId?: string
  channelId?: string
  channelPostId?: string
  url?: string
  color?: StudyMindMapColor
  tags?: string[]
}

export type SaveSnippetToStudyMindMapResult = {
  setId: string
  cardId: string
  title: string
}

type StudySetSummaryCandidate = {
  id: string
  title?: string
  revision?: number
  deletedAt?: string | number | null
}

type StudyMutationResponse = {
  id?: string
  setId?: string
  revision?: number
  studySet?: { id?: string; revision?: number }
  card?: { id?: string; note?: string }
  cardId?: string
  lastInsertedCard?: { id?: string; note?: string } | string | null
  cards?: Array<{ id?: string; note?: string }>
}

const INBOX_MATCH_TOKENS = ['对话与情报摘录', 'chat & channel highlights']
const TRACE_FLASH_TTL_MS = 15_000
const DEFAULT_TRACE_FLASH_MS = 2_300

let pendingTraceFlash: { conversation: string; messageId: string; expiresAt: number } | null = null
const activeNavigators = new Map<symbol, RegisteredChatNavigator>()
const activeTraceCleanups = new WeakMap<HTMLElement, () => void>()
let globalBridgeBound = false
let mindMapSaveTail: Promise<unknown> = Promise.resolve()

function enqueueMindMapSave<T>(task: () => Promise<T>): Promise<T> {
  const next = mindMapSaveTail.catch(() => {}).then(task)
  mindMapSaveTail = next.catch(() => {})
  return next
}

function isValidMessageQuote(value: unknown): value is MessageQuote {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.text === 'string' &&
    candidate.text.length > 0 &&
    typeof candidate.offset === 'number' &&
    Number.isFinite(candidate.offset) &&
    candidate.offset >= 0
  )
}

export function normalizeChatTargetJump(raw: unknown): ChatTargetJumpDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>

  const directConv = typeof record.conversation === 'string' ? record.conversation.trim() : ''
  const channelId = typeof record.channelId === 'string' ? record.channelId.trim() : ''
  const groupId = typeof record.groupId === 'string' ? record.groupId.trim() : ''
  const employeeId = typeof record.employeeId === 'string' ? record.employeeId.trim() : ''
  const conversation =
    directConv ||
    (channelId ? `channel:${channelId}` : '') ||
    (groupId ? `group:${groupId}` : '') ||
    (employeeId ? `employee:${employeeId}` : '')

  const messageId =
    (typeof record.messageId === 'string' && record.messageId.trim()) ||
    (typeof record.id === 'string' && record.id.trim()) ||
    (typeof record.channelPostId === 'string' && record.channelPostId.trim()) ||
    (typeof record.postId === 'string' && record.postId.trim()) ||
    ''

  if (!conversation) return null
  const rawQuoteOffset =
    typeof record.quoteOffset === 'number' &&
    Number.isFinite(record.quoteOffset) &&
    record.quoteOffset >= 0 &&
    Math.floor(record.quoteOffset) <= 1_000_000
      ? Math.floor(record.quoteOffset)
      : 0
  const quote = isValidMessageQuote(record.quote)
    ? record.quote
    : typeof record.quote === 'string' && normalizeQuoteText(record.quote)
      ? { text: sliceUtf16Safe(normalizeQuoteText(record.quote), 0, QUOTE_LIMIT), offset: rawQuoteOffset }
      : undefined
  return {
    conversation,
    ...(messageId ? { messageId } : {}),
    ...(quote ? { quote } : {}),
  }
}

export function peekPendingChatTargetJump(): ChatTargetJumpDetail | null {
  if (typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(CHAT_TARGET_JUMP_KEY)
    if (!raw) return null
    return normalizeChatTargetJump(JSON.parse(raw))
  } catch {
    return null
  }
}

export function consumePendingChatTargetJump(onlyForConversation?: string): ChatTargetJumpDetail | null {
  if (typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(CHAT_TARGET_JUMP_KEY)
    if (!raw) return null
    const parsed = normalizeChatTargetJump(JSON.parse(raw))
    if (!parsed) {
      sessionStorage.removeItem(CHAT_TARGET_JUMP_KEY)
      return null
    }
    if (onlyForConversation && parsed.conversation !== onlyForConversation) {
      return null
    }
    sessionStorage.removeItem(CHAT_TARGET_JUMP_KEY)
    return parsed
  } catch {
    return null
  }
}

export function markPendingTraceFlash(conversation: string, messageId?: string): void {
  if (!conversation || !messageId) return
  pendingTraceFlash = {
    conversation,
    messageId,
    expiresAt: Date.now() + TRACE_FLASH_TTL_MS,
  }
}

export function hasPendingTraceFlash(conversation: string, messageId?: string): boolean {
  if (!conversation || !messageId || !pendingTraceFlash) return false
  if (Date.now() > pendingTraceFlash.expiresAt) {
    pendingTraceFlash = null
    return false
  }
  return pendingTraceFlash.conversation === conversation && pendingTraceFlash.messageId === messageId
}

export function consumePendingTraceFlash(conversation: string, messageId?: string): boolean {
  if (!hasPendingTraceFlash(conversation, messageId)) return false
  pendingTraceFlash = null
  return true
}

export function triggerTraceFlashOnElement(
  target: HTMLElement | null | undefined,
  durationMs = DEFAULT_TRACE_FLASH_MS,
): () => void {
  if (!target) return () => {}
  const host = target.matches('[data-chat-item]')
    ? target
    : target.closest<HTMLElement>('[data-chat-item]') ?? target

  const prevCleanup = activeTraceCleanups.get(host)
  if (prevCleanup) prevCleanup()

  host.dataset.traceFlash = 'true'
  // Restart CSS animation on repeat triggers via Web Animations API without synchronous layout reflow!
  try {
    if (typeof host.getAnimations === 'function') {
      for (const anim of host.getAnimations()) {
        if ((anim as CSSAnimation).animationName === 'trace-flash-halo') {
          anim.currentTime = 0
          anim.play()
        }
      }
    }
  } catch {
    /* non-browser or reduced-motion environment */
  }

  let cleaned = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    if (activeTraceCleanups.get(host) === cleanup) {
      activeTraceCleanups.delete(host)
    }
    if (timer !== undefined) clearTimeout(timer)
    host.removeEventListener('animationend', onAnimationEnd)
    if (host.isConnected) {
      delete host.dataset.traceFlash
    }
  }

  const onAnimationEnd = (event: AnimationEvent) => {
    if (event.animationName === 'trace-flash-halo' || event.target === host) {
      cleanup()
    }
  }

  activeTraceCleanups.set(host, cleanup)
  host.addEventListener('animationend', onAnimationEnd)
  timer = setTimeout(cleanup, durationMs)
  return cleanup
}

export function openConversationByKey(conversation: string): Promise<unknown> {
  const sep = conversation.indexOf(':')
  if (sep <= 0) return Promise.resolve()
  const kind = conversation.slice(0, sep)
  const rawId = conversation.slice(sep + 1)
  if (!rawId) return Promise.resolve()
  return api
    .call('view.open', {
      kind: 'messages',
      ...(kind === 'group' ? { chatId: rawId } : kind === 'channel' ? { channelId: rawId } : { employee: rawId }),
    })
    .catch(() => {})
}

function openConversationViewFallback(target: ChatTargetJumpDetail): void {
  const sep = target.conversation.indexOf(':')
  if (sep <= 0) return
  const rawId = target.conversation.slice(sep + 1)
  if (!rawId) return
  try {
    sessionStorage.setItem(CHAT_TARGET_JUMP_KEY, JSON.stringify(target))
  } catch {
    /* ignore restricted storage */
  }
  void openConversationByKey(target.conversation)
}

function pickChatJumpNavigator(target: ChatTargetJumpDetail): RegisteredChatNavigator | undefined {
  const entries = [...activeNavigators.values()].reverse()
  const isEntryActive = (entry: RegisteredChatNavigator) => (entry.isActive ? entry.isActive() : true)
  return (
    entries.find((e) => !e.fallback && e.conversation === target.conversation && isEntryActive(e)) ??
    entries.find((e) => !e.fallback && isEntryActive(e)) ??
    entries.find((e) => !e.fallback && e.conversation === target.conversation) ??
    entries.find((e) => !e.fallback) ??
    entries.find((e) => e.fallback && isEntryActive(e)) ??
    entries.find((e) => e.fallback)
  )
}

export function ensureGlobalChatTargetJumpListener(): void {
  if (globalBridgeBound || typeof window === 'undefined') return
  globalBridgeBound = true
  window.addEventListener(CHAT_TARGET_JUMP_EVENT, (event: Event) => {
    const custom = event as CustomEvent<unknown>
    const target = normalizeChatTargetJump(custom.detail) ?? peekPendingChatTargetJump()
    if (!target) return
    if (target.messageId) {
      markPendingTraceFlash(target.conversation, target.messageId)
    }

    const picked = pickChatJumpNavigator(target)
    if (picked) {
      try {
        sessionStorage.removeItem(CHAT_TARGET_JUMP_KEY)
      } catch {}
      void Promise.resolve(picked.navigate(target)).catch(() => {})
      return
    }
    openConversationViewFallback(target)
  })
}

export function registerChatJumpNavigator(
  id: symbol,
  navigate: (target: ChatTargetJumpDetail) => void | Promise<unknown>,
  options?: ChatJumpNavigatorOptions,
): () => void {
  ensureGlobalChatTargetJumpListener()
  activeNavigators.set(id, {
    navigate,
    conversation: options?.conversation,
    fallback: Boolean(options?.fallback),
    isActive: options?.isActive,
  })
  return () => {
    activeNavigators.delete(id)
  }
}

ensureGlobalChatTargetJumpListener()

function deriveCardTitle(snippet: string, explicitTitle: string | undefined, sourceTitle: string, authorName: string): string {
  const cleanedExplicit = explicitTitle?.replace(/\s+/g, ' ').trim()
  if (cleanedExplicit) {
    return cleanedExplicit.length > 180 ? `${sliceUtf16Safe(cleanedExplicit, 0, 179)}…` : sliceUtf16Safe(cleanedExplicit, 0, 180)
  }
  const firstMeaningful = snippet
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/, '')
        .replace(/[`*_~]+/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .find((line) => line.length > 0)

  if (firstMeaningful) {
    return firstMeaningful.length > 76 ? `${sliceUtf16Safe(firstMeaningful, 0, 75)}…` : sliceUtf16Safe(firstMeaningful, 0, 76)
  }
  const fallback = `${sourceTitle} · ${authorName}`.replace(/\s+/g, ' ').trim() || 'Chat Highlight'
  return sliceUtf16Safe(fallback, 0, 180)
}

function sanitizeCardTags(rawTags: string[] | undefined, opts: SaveSnippetToStudyMindMapOptions): string[] {
  const base =
    rawTags && rawTags.length > 0
      ? rawTags
      : [
          opts.channelId || opts.channelPostId || opts.conversation?.startsWith('channel:')
            ? 'channel'
            : opts.conversation?.startsWith('group:')
              ? 'group-chat'
              : 'chat',
          opts.sourceTitle,
        ]
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of base) {
    if (typeof entry !== 'string') continue
    const clean = sliceUtf16Safe(entry.replace(/\s+/g, ' ').trim(), 0, 60)
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= 30) break
  }
  return out
}

function formatProvenanceNote(opts: SaveSnippetToStudyMindMapOptions, isZh: boolean): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
  const lines: string[] = [
    isZh ? `来源会话：${opts.sourceTitle}` : `Source: ${opts.sourceTitle}`,
    isZh ? `发言作者：${opts.authorName}` : `Author: ${opts.authorName}`,
    isZh ? `摘录时间：${stamp}` : `Captured: ${stamp}`,
  ]
  const anchorConversation = opts.conversation || (opts.channelId ? `channel:${opts.channelId}` : '')
  const anchorId = opts.messageId || opts.channelPostId || ''
  if (anchorConversation && anchorId) {
    lines.push(isZh ? `双向溯源锚点：${anchorConversation}#${anchorId}` : `Trace Anchor: ${anchorConversation}#${anchorId}`)
  }
  if (opts.url?.trim()) {
    lines.push(isZh ? `原始链接：${opts.url.trim()}` : `Original URL: ${opts.url.trim()}`)
  }
  return sliceUtf16Safe(lines.join('\n'), 0, 19_500)
}

export function buildConversationTraceUrl(input: {
  conversation: string
  conversationTitle?: string
  messageId?: string
  quoteOffset?: number
}): string {
  const params = new URLSearchParams()
  if (input.conversationTitle?.trim()) params.set('title', input.conversationTitle.trim())
  if (input.messageId?.trim()) params.set('msg', input.messageId.trim())
  if (
    typeof input.quoteOffset === 'number' &&
    Number.isFinite(input.quoteOffset) &&
    input.quoteOffset >= 0 &&
    Math.floor(input.quoteOffset) <= 1_000_000
  ) {
    params.set('offset', String(Math.floor(input.quoteOffset)))
  }
  const qs = params.toString()
  return `aexus://chat/${encodeURIComponent(input.conversation.trim())}${qs ? `?${qs}` : ''}`
}

const SAFE_TRACE_URL_RE = /^(?:https?:\/\/|aexus:\/\/)[^\s]*$/i

export function sanitizeTraceUrl(raw?: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || !/^(?:https?:\/\/|aexus:\/\/)/i.test(trimmed)) return undefined
  let candidate = trimmed
  if (/\s/.test(candidate)) {
    try {
      candidate = encodeURI(candidate)
    } catch {
      candidate = candidate.replace(/\s+/g, '%20')
    }
  }
  if (/^(?:https?:\/\/|aexus:\/\/)$/i.test(candidate)) return undefined
  if (candidate.length > 2048 || Array.from(candidate).length > 2048) return undefined
  return SAFE_TRACE_URL_RE.test(candidate) ? candidate : undefined
}

function matchesHighlightInbox(title: string | undefined): boolean {
  if (!title) return false
  const lower = title.toLowerCase()
  return INBOX_MATCH_TOKENS.some((token) => lower.includes(token))
}

/**
 * One-click excerpt & provenance bridge: pins any Private / Group / Channel message or highlighted snippet
 * directly onto an Aexus Study MindMap tree with full-duplex jump-back metadata.
 */
export async function saveSnippetToStudyMindMap(
  opts: SaveSnippetToStudyMindMapOptions,
): Promise<SaveSnippetToStudyMindMapResult> {
  try {
    const trimmed = opts.text.trim()
    if (!trimmed) throw new Error('Empty snippet')

    return await enqueueMindMapSave(async () => {
      const isZh = interfaceLanguage() === 'zh-CN'
      const snippet = sliceUtf16Safe(trimmed, 0, 19_500)
      const sourceTitle = opts.sourceTitle.trim() || (isZh ? '对话摘录' : 'Conversation')
      const authorName = opts.authorName.trim() || (isZh ? '参与者' : 'Participant')
      const title = deriveCardTitle(snippet, opts.title, sourceTitle, authorName)
      const color: StudyMindMapColor =
        opts.color ?? (opts.channelId || opts.channelPostId || opts.conversation?.startsWith('channel:') ? 'purple' : 'blue')
      const tags = sanitizeCardTags(opts.tags, { ...opts, sourceTitle, authorName })
      const formattedProvenanceNote = formatProvenanceNote({ ...opts, sourceTitle, authorName }, isZh)

      // 1. Discover existing non-deleted Study Set or create the dedicated Highlights Inbox Study Set
      const listRes = await api.call<{
        sets?: StudySetSummaryCandidate[]
        studySets?: StudySetSummaryCandidate[]
      }>('reader.call', {
        method: 'study.list',
        params: {},
      })
      const rawSets = Array.isArray(listRes?.sets)
        ? listRes.sets
        : Array.isArray(listRes?.studySets)
          ? listRes.studySets
          : []
      const activeSets = rawSets.filter((item) => item && typeof item.id === 'string' && item.id && !item.deletedAt)
      const matchedInbox = activeSets.find((item) => matchesHighlightInbox(item.title))

      let setId = matchedInbox?.id ?? ''
      if (!setId) {
        const inboxTitle = isZh ? 'Inbox · 对话与情报摘录' : 'Inbox · Chat & Channel Highlights'
        const createdSet = await api.call<StudyMutationResponse>('reader.call', {
          method: 'study.create',
          params: { title: inboxTitle },
        })
        setId = String(createdSet?.id ?? createdSet?.setId ?? createdSet?.studySet?.id ?? '')
      }
      if (!setId) {
        throw new Error('Could not resolve target Study Set')
      }

      const latestSet = await api.call<StudyMutationResponse>('reader.call', {
        method: 'study.get',
        params: { setId },
      })
      const expectedRevision = Math.max(1, Number(latestSet?.revision ?? latestSet?.studySet?.revision ?? 1) || 1)

      // 2. Create MindMap note card with rich provenance trace (+ automatic schema fallback & double-insurance note write)
      const resolvedQuoteOffset =
        typeof opts.quoteOffset === 'number' &&
        Number.isFinite(opts.quoteOffset) &&
        opts.quoteOffset >= 0 &&
        Math.floor(opts.quoteOffset) <= 1_000_000
          ? Math.floor(opts.quoteOffset)
          : undefined
      const normalizedQuote = sliceUtf16Safe(normalizeQuoteText(snippet) || snippet, 0, QUOTE_LIMIT)
      const safeExplicitUrl = sanitizeTraceUrl(opts.url)
      const isChannelExcerpt = Boolean(opts.channelId || opts.channelPostId || opts.conversation?.startsWith('channel:'))
      const safeTraceUrl =
        safeExplicitUrl ??
        (!isChannelExcerpt && opts.conversation?.trim()
          ? sanitizeTraceUrl(
              buildConversationTraceUrl({
                conversation: opts.conversation,
                conversationTitle: sourceTitle,
                messageId: opts.messageId,
                quoteOffset: resolvedQuoteOffset,
              }),
            )
          : undefined)
      const trace = {
        ...(opts.conversation ? { conversation: opts.conversation, conversationTitle: sourceTitle } : {}),
        ...(opts.messageId ? { messageId: opts.messageId } : {}),
        ...(opts.channelId ? { channelId: opts.channelId } : {}),
        ...(opts.channelPostId ? { channelPostId: opts.channelPostId, channelName: sourceTitle } : {}),
        author: authorName,
        quote: normalizedQuote,
        ...(resolvedQuoteOffset !== undefined ? { quoteOffset: resolvedQuoteOffset } : {}),
        ...(safeTraceUrl ? { url: safeTraceUrl } : {}),
      }

      const buildCreateParams = (rev: number, includeNote: boolean) => ({
        setId,
        expectedRevision: rev,
        title,
        text: snippet,
        ...(includeNote ? { note: formattedProvenanceNote } : {}),
        color,
        tags,
        trace,
      })

      const createNoteWithFallback = async (rev: number): Promise<StudyMutationResponse> => {
        try {
          return await api.call<StudyMutationResponse>('reader.call', {
            method: 'study.note.create',
            params: buildCreateParams(rev, true),
          })
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          if (/Unknown parameter:\s*note/i.test(msg)) {
            return await api.call<StudyMutationResponse>('reader.call', {
              method: 'study.note.create',
              params: buildCreateParams(rev, false),
            })
          }
          throw error
        }
      }

      let createdRes: StudyMutationResponse
      try {
        createdRes = await createNoteWithFallback(expectedRevision)
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        if (/CONFLICT/i.test(msg)) {
          const refreshed = await api.call<StudyMutationResponse>('reader.call', {
            method: 'study.get',
            params: { setId },
          })
          const retryRev = Math.max(
            1,
            Number(refreshed?.revision ?? refreshed?.studySet?.revision ?? expectedRevision + 1) || 1,
          )
          createdRes = await createNoteWithFallback(retryRev)
        } else {
          throw error
        }
      }

      const cards = Array.isArray(createdRes?.cards) ? createdRes.cards : []
      const lastInserted =
        typeof createdRes?.lastInsertedCard === 'string'
          ? cards.find((c) => c?.id === createdRes.lastInsertedCard) ?? { id: createdRes.lastInsertedCard }
          : createdRes?.lastInsertedCard
      const resolvedCard = lastInserted ?? createdRes?.card ?? cards.at(-1)
      const cardId = String(resolvedCard?.id ?? createdRes?.cardId ?? '')
      const persistedCard = cardId ? cards.find((c) => c?.id === cardId) ?? resolvedCard : resolvedCard

      if (cardId && formattedProvenanceNote && !String(persistedCard?.note ?? '').trim()) {
        const updateRev = Math.max(
          1,
          Number(createdRes?.revision ?? createdRes?.studySet?.revision ?? expectedRevision + 1) ||
            expectedRevision + 1,
        )
        try {
          await api.call('reader.call', {
            method: 'study.card.update',
            params: {
              setId,
              expectedRevision: updateRev,
              cardId,
              note: formattedProvenanceNote,
            },
          })
        } catch {
          /* non-fatal if concurrent revision moved or lightweight mock omits card.update */
        }
      }

      primeHubEntityPreview(
        {
          kind: 'reader',
          studySetId: setId,
          ...(cardId ? { cardId } : {}),
          title,
        },
        {
          title,
          subtitle: sourceTitle,
          authorName,
          excerpt: sliceUtf16Safe(snippet.replace(/\s+/g, ' ').trim(), 0, 360),
          body: sliceUtf16Safe(snippet, 0, 4000),
          tags,
          url: safeExplicitUrl,
        },
      )

      // 3. Emit Dynamic-Island ambient feedback capsule with 1-click jump into Study MindMap
      emitAmbientFeedback({
        source: 'mindmap',
        icon: 'git-merge',
        tone: 'success',
        label: isZh ? '已摘录至精读脑图' : 'Pinned to Study MindMap',
        detail: sourceTitle,
        action: {
          label: isZh ? '打开脑图' : 'Open MindMap',
          onClick: () => {
            const jumpDetail = { studySetId: setId, ...(cardId ? { cardId } : {}) }
            try {
              sessionStorage.setItem(READER_TARGET_JUMP_KEY, JSON.stringify(jumpDetail))
            } catch {}
            void api
              .call('view.open', { kind: 'library', librarySection: 'reader' })
              .then(() => {
                window.dispatchEvent(new CustomEvent(READER_TARGET_JUMP_EVENT, { detail: jumpDetail }))
                recordHubHistoryLocation({
                  kind: 'reader',
                  studySetId: setId,
                  ...(cardId ? { cardId } : {}),
                  title,
                })
              })
              .catch(() => {})
          },
        },
      })

      return { setId, cardId, title }
    })
  } catch (error) {
    emitAmbientFeedback({
      source: 'error',
      dedupeKey: 'mindmap-save-error',
      tone: 'error',
      icon: 'warning',
      label: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}
