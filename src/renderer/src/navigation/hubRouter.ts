import type { ChannelPost } from '../../../shared/channels'
import type { MessageQuote } from '../../../shared/message-quotes'
import {
  formatHubEntityUri,
  hubEntityDomain,
  hubEntityKey,
  hubEntitySummaryLabel,
  isHubEntityUri,
  parseHubEntityUri,
  type HubEntityRef,
  type HubNavigationIntent,
  type HubSplitState,
  type HubViewDomain,
} from '../../../shared/hub-entity'
import { api } from '../api'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { interfaceLanguage } from '../i18n'
import {
  closeHubQuickPeek,
  closeHubSplit,
  consumeHubRouteTarget,
  dispatchHubRouteIntent,
  getHubQuickPeek,
  getHubRouteTarget,
  getHubSplitOrigin,
  getHubSplitState,
  HubNavigationStore,
  openHubQuickPeek,
  openHubSplit,
  pinHubSplit,
  recordHubHistoryLocation,
  setHubSplitWidth,
  subscribeHubRouteTargets,
  subscribeHubSplitState,
  useHubQuickPeek,
  useHubRouteTarget,
  useHubSplitState,
  type HubNavigationOrigin,
  type HubQuickPeekRequest,
  type OpenHubSplitOptions,
} from './hubActivityStore'

type MessengerReferencePreview = {
  id?: string
  role?: string
  text?: string
  conversation?: string
  conversationTitle?: string
  authorName?: string
  quote?: MessageQuote
}

export {
  formatHubEntityUri,
  hubEntityDomain,
  hubEntityKey,
  hubEntitySummaryLabel,
  isHubEntityUri,
  parseHubEntityUri,
  type HubEntityRef,
  type HubNavigationIntent,
  type HubSplitState,
  type HubViewDomain,
  // Deterministic reactive navigation store & hooks
  HubNavigationStore,
  useHubRouteTarget,
  consumeHubRouteTarget,
  getHubRouteTarget,
  dispatchHubRouteIntent,
  subscribeHubRouteTargets,
  useHubSplitState,
  getHubSplitState,
  getHubSplitOrigin,
  openHubSplit,
  pinHubSplit,
  closeHubSplit,
  setHubSplitWidth,
  subscribeHubSplitState,
  // Backward-compatible Quick Peek wrappers
  openHubQuickPeek,
  closeHubQuickPeek,
  getHubQuickPeek,
  useHubQuickPeek,
  type HubNavigationOrigin,
  type HubQuickPeekRequest,
  type OpenHubSplitOptions,
}

export const HUB_OPEN_ENTITY_EVENT = 'aexus:open-hub-entity'

export type HubEntityPreview = {
  title: string
  subtitle?: string
  excerpt?: string
  body?: string
  url?: string
  meta?: string
  authorName?: string
  publishedAt?: number | string
  saved?: boolean
  tags?: string[]
  channelPost?: ChannelPost
  domain?: HubViewDomain
  fetchedAt: number
}

export type OpenHubEntityOptions = {
  mode?: 'jump' | 'peek'
  openSplit?: boolean
  pinned?: boolean
  widthRatio?: number
  sourceDomain?: HubViewDomain
  highlightQuote?: string
  recordHistory?: boolean
  origin?: HubNavigationOrigin
}

export type HubOpenEntityEventDetail = {
  ref?: HubEntityRef
  uri?: string
  mode?: 'jump' | 'peek'
  openSplit?: boolean
  origin?: OpenHubEntityOptions['origin']
}

const PREVIEW_CACHE_LIMIT = 48
const PREVIEW_TTL_MS = 25_000
const previewCache = new Map<string, HubEntityPreview>()
const inflightPreviews = new Map<string, Promise<HubEntityPreview>>()
let globalEntityListenerBound = false

function trimText(value: unknown, maxLen = 6000): string {
  if (typeof value !== 'string') return ''
  const normalized = value.replace(/\r\n?/g, '\n').trim()
  return normalized.length > maxLen ? `${normalized.slice(0, maxLen - 1)}…` : normalized
}

function summarizeExcerpt(value: string, maxLen = 420): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean
}

export function primeHubEntityPreview(ref: HubEntityRef, preview: Omit<HubEntityPreview, 'fetchedAt'>): void {
  const key = hubEntityKey(ref)
  if (previewCache.has(key)) previewCache.delete(key)
  else if (previewCache.size >= PREVIEW_CACHE_LIMIT) {
    const oldest = previewCache.keys().next().value
    if (oldest !== undefined) previewCache.delete(oldest)
  }
  previewCache.set(key, {
    ...preview,
    domain: preview.domain ?? hubEntityDomain(ref),
    fetchedAt: Date.now(),
  })
}

export function invalidateHubEntityPreview(ref: HubEntityRef): void {
  previewCache.delete(hubEntityKey(ref))
}

export function peekCachedHubEntityPreview(ref: HubEntityRef): HubEntityPreview | null {
  const key = hubEntityKey(ref)
  const hit = previewCache.get(key)
  if (!hit) return null
  if (Date.now() - hit.fetchedAt > PREVIEW_TTL_MS) {
    previewCache.delete(key)
    return null
  }
  return hit
}

async function loadHubEntityPreviewUncached(ref: HubEntityRef): Promise<HubEntityPreview> {
  const isZh = interfaceLanguage() === 'zh-CN'
  const fallbackTitle = hubEntitySummaryLabel(ref, isZh)
  const domain = hubEntityDomain(ref)

  if (ref.kind === 'chat') {
    const sep = ref.conversation.indexOf(':')
    const prefix = sep > 0 ? ref.conversation.slice(0, sep) : 'employee'
    const rawId = sep > 0 ? ref.conversation.slice(sep + 1) : ref.conversation

    if (prefix === 'channel' && ref.messageId && !ref.messageId.startsWith('cm_')) {
      const post = await api.call<ChannelPost>('channel.post', { id: ref.messageId }).catch(() => null)
      if (post) {
        const body = trimText(post.body, 8000)
        const title = trimText(post.title, 240) || summarizeExcerpt(body, 96) || fallbackTitle
        const subtitleParts = [post.sourceName, post.plugin ? post.plugin.toUpperCase() : ''].filter(Boolean)
        return {
          title,
          subtitle: subtitleParts.join(' · ') || (isZh ? '情报频道原帖' : 'Channel Post'),
          excerpt: summarizeExcerpt(body || title, 420),
          body: body || title,
          url: post.url,
          authorName: post.authorName || post.sourceName,
          publishedAt: post.publishedAt,
          saved: Boolean(post.saved),
          channelPost: post,
          domain,
          fetchedAt: Date.now(),
        }
      }
    }

    if (ref.messageId) {
      const reply = await api
        .call<MessengerReferencePreview>('messenger.reference', {
          conversation: ref.conversation,
          id: ref.messageId,
          ...(ref.quote ? { quote: { text: ref.quote, offset: ref.quoteOffset ?? 0 } } : {}),
          textOnly: true,
        })
        .catch(() => null)
      if (reply) {
        const body = trimText(reply.text, 6000)
        const convTitle = trimText(reply.conversationTitle, 160)
        const author = trimText(reply.authorName, 120)
        return {
          title: convTitle || ref.title || fallbackTitle,
          subtitle:
            author ||
            (prefix === 'channel'
              ? isZh
                ? '频道消息'
                : 'Channel Message'
              : prefix === 'group'
                ? isZh
                  ? '协作组讨论'
                  : 'Group Thread'
                : isZh
                  ? 'Bot 会话消息'
                  : 'Bot Message'),
          excerpt: summarizeExcerpt(reply.quote?.text || body, 420),
          body: body || trimText(reply.quote?.text, 2000),
          authorName: author || undefined,
          domain,
          fetchedAt: Date.now(),
        }
      }
    }

    if (prefix === 'employee' && rawId) {
      const transcript = await api
        .call<{ items?: Array<{ role?: string; text?: string; content?: string }> }>('session.transcript', {
          id: rawId,
          limit: 6,
          thinking: false,
        })
        .catch(() => null)
      const items = Array.isArray(transcript?.items) ? transcript.items : []
      const latestText = [...items]
        .reverse()
        .map((it) => trimText(it?.text ?? it?.content, 3600))
        .find((t) => t.length > 0)
      if (latestText) {
        return {
          title: ref.title || fallbackTitle,
          subtitle: isZh ? '最近会话输出' : 'Latest Bot Output',
          excerpt: summarizeExcerpt(latestText, 420),
          body: latestText,
          domain,
          fetchedAt: Date.now(),
        }
      }
    }

    const quoteFallback = trimText(ref.quote, 2000)
    return {
      title: fallbackTitle,
      subtitle:
        prefix === 'channel'
          ? isZh
            ? '情报频道'
            : 'Channel'
          : prefix === 'group'
            ? isZh
              ? '协作组会话'
              : 'Group Chat'
            : isZh
              ? 'Bot 会话'
              : 'Bot Session',
      excerpt: quoteFallback || undefined,
      body: quoteFallback || undefined,
      domain,
      fetchedAt: Date.now(),
    }
  }

  if (ref.kind === 'mission') {
    if (ref.pageId) {
      const pageRes = await api
        .call<{
          pageId?: string
          title?: string
          blockCount?: number
          markdown?: string
        }>('notebook.call', {
          method: 'page.read-markdown',
          params: { pageId: ref.pageId },
        })
        .catch(() => null)
      if (pageRes) {
        const md = trimText(pageRes.markdown, 8000)
        const title = trimText(pageRes.title, 200) || fallbackTitle
        const countMeta =
          typeof pageRes.blockCount === 'number'
            ? isZh
              ? `${pageRes.blockCount} 个内容块`
              : `${pageRes.blockCount} blocks`
            : undefined
        return {
          title,
          subtitle: isZh ? 'Mission 议题手记' : 'Mission Issue Page',
          meta: countMeta,
          excerpt: summarizeExcerpt(md, 420),
          body: md,
          domain,
          fetchedAt: Date.now(),
        }
      }
    }
    return {
      title: fallbackTitle,
      subtitle: isZh ? 'Mission 空间' : 'Mission Workspace',
      domain,
      fetchedAt: Date.now(),
    }
  }

  if (ref.kind === 'reader') {
    if (ref.studySetId) {
      const setRes = await api
        .call<{
          id?: string
          title?: string
          cards?: Array<{
            id?: string
            title?: string
            text?: string
            note?: string
            tags?: string[]
            trace?: { url?: string; author?: string; page?: number }
          }>
        }>('reader.call', {
          method: 'study.get',
          params: { setId: ref.studySetId },
        })
        .catch(() => null)
      if (setRes) {
        const cards = Array.isArray(setRes.cards) ? setRes.cards : []
        const matchedCard = ref.cardId ? cards.find((c) => c?.id === ref.cardId) : undefined
        if (matchedCard) {
          const cardText = trimText(matchedCard.text, 6000)
          const cardNote = trimText(matchedCard.note, 2400)
          const combined = [cardText, cardNote].filter(Boolean).join('\n\n')
          return {
            title: trimText(matchedCard.title, 200) || fallbackTitle,
            subtitle: trimText(setRes.title, 160) || (isZh ? '精读脑图卡片' : 'Study MindMap Card'),
            excerpt: summarizeExcerpt(cardText || cardNote, 420),
            body: combined,
            url: matchedCard.trace?.url,
            authorName: matchedCard.trace?.author,
            tags: Array.isArray(matchedCard.tags) ? matchedCard.tags.slice(0, 8) : undefined,
            domain,
            fetchedAt: Date.now(),
          }
        }
        const topTitles = cards
          .slice(0, 5)
          .map((c) => trimText(c?.title || c?.text, 120))
          .filter(Boolean)
          .map((line) => `• ${line}`)
          .join('\n')
        return {
          title: trimText(setRes.title, 200) || fallbackTitle,
          subtitle: isZh ? 'Library 精读脑图集' : 'Library Study Set',
          meta: isZh ? `${cards.length} 张摘录卡片` : `${cards.length} study cards`,
          excerpt: summarizeExcerpt(topTitles, 420),
          body: topTitles,
          domain,
          fetchedAt: Date.now(),
        }
      }
    }

    if (ref.documentId) {
      const docRes = await api
        .call<{
          id?: string
          title?: string
          pageCount?: number
          format?: string
          author?: string
        }>('reader.call', {
          method: 'document.get',
          params: { id: ref.documentId },
        })
        .catch(() => null)
      const flowRes =
        docRes?.format && docRes.format !== 'pdf'
          ? await api
              .call<{ text?: string }>('reader.call', {
                method: 'document.content',
                params: { id: ref.documentId, section: 0 },
              })
              .catch(() => null)
          : null
      const quoteBody = trimText(ref.quote, 3000)
      const flowBody = trimText(flowRes?.text, 4000)
      const body = quoteBody || flowBody
      const pageLabel = ref.page ? `P.${ref.page}` : docRes?.pageCount ? `${docRes.pageCount}p` : ''
      return {
        title: trimText(docRes?.title, 200) || fallbackTitle,
        subtitle: [isZh ? 'Library 精读文献' : 'Study Document', pageLabel].filter(Boolean).join(' · '),
        authorName: trimText(docRes?.author, 120) || undefined,
        excerpt: summarizeExcerpt(body, 420) || undefined,
        body: body || undefined,
        domain,
        fetchedAt: Date.now(),
      }
    }

    const quoteBody = trimText(ref.quote, 2000)
    return {
      title: fallbackTitle,
      subtitle: isZh ? 'Library 精读视图' : 'Library Study Reader',
      excerpt: quoteBody || undefined,
      body: quoteBody || undefined,
      domain,
      fetchedAt: Date.now(),
    }
  }

  if (ref.section === 'saved-clips') {
    const saved = await api
      .call<{ posts?: ChannelPost[] }>('channel.posts', { saved: true, limit: 8 })
      .catch(() => null)
    const posts = Array.isArray(saved?.posts) ? saved.posts : []
    const clipSummary = posts
      .map((p) => {
        const t = trimText(p.title || p.body, 110)
        return t ? `• ${t}` : ''
      })
      .filter(Boolean)
      .join('\n')
    return {
      title: fallbackTitle,
      subtitle: isZh ? 'Library · 已收藏情报' : 'Library · Saved Clips',
      meta: isZh ? `${posts.length} 条收藏情报` : `${posts.length} saved clips`,
      excerpt: summarizeExcerpt(clipSummary, 420) || undefined,
      body: clipSummary || undefined,
      domain,
      fetchedAt: Date.now(),
    }
  }

  return {
    title: fallbackTitle,
    subtitle: isZh ? 'Library · 知识馆藏' : 'Library · Knowledge Shelf',
    excerpt: ref.query
      ? isZh
        ? `检索词：${ref.query}`
        : `Search query: ${ref.query}`
      : undefined,
    domain,
    fetchedAt: Date.now(),
  }
}

export async function fetchHubEntityPreview(
  ref: HubEntityRef,
  options?: { force?: boolean },
): Promise<HubEntityPreview> {
  if (!options?.force) {
    const cached = peekCachedHubEntityPreview(ref)
    if (cached && (cached.body || cached.excerpt)) {
      return cached
    }
  }
  const key = hubEntityKey(ref)
  const existing = inflightPreviews.get(key)
  if (existing) return existing

  const task = loadHubEntityPreviewUncached(ref)
    .then((resolved) => {
      const cachedSeed = previewCache.get(key)
      const merged: Omit<HubEntityPreview, 'fetchedAt'> = {
        ...cachedSeed,
        ...resolved,
        title: resolved.title || cachedSeed?.title || hubEntitySummaryLabel(ref, interfaceLanguage() === 'zh-CN'),
        excerpt: resolved.excerpt || cachedSeed?.excerpt,
        body: resolved.body || cachedSeed?.body || cachedSeed?.excerpt,
        url: resolved.url || cachedSeed?.url,
      }
      primeHubEntityPreview(ref, merged)
      return previewCache.get(key)!
    })
    .finally(() => {
      inflightPreviews.delete(key)
    })

  inflightPreviews.set(key, task)
  return task
}

export function prefetchHubEntityPreview(ref: HubEntityRef): void {
  const cached = peekCachedHubEntityPreview(ref)
  if (cached && (cached.body || cached.excerpt)) return
  void fetchHubEntityPreview(ref).catch(() => {})
}

export async function openHubEntity(ref: HubEntityRef, options?: OpenHubEntityOptions): Promise<void> {
  if (options?.mode === 'peek' || options?.openSplit) {
    prefetchHubEntityPreview(ref)
    openHubSplit(ref, {
      pinned: options.pinned,
      widthRatio: options.widthRatio,
      sourceDomain: options.sourceDomain,
      origin: options.origin,
    })
    return
  }

  // Only dismiss unpinned overlay split when jumping to a full view; preserve pinned co-reading split.
  if (!getHubSplitState().pinned) {
    closeHubSplit()
  }

  const isZh = interfaceLanguage() === 'zh-CN'
  const domain = hubEntityDomain(ref)

  // Publish deterministic reactive route intent before switching views so target views consume it
  // either immediately (if already mounted) or on mount without sessionStorage or window event races.
  dispatchHubRouteIntent(ref, {
    domain,
    highlightQuote: options?.highlightQuote,
    openSplit: false,
  })

  if (ref.kind === 'chat') {
    const isInbox = ref.conversation === 'inbox'
    const sep = ref.conversation.indexOf(':')
    const prefix = sep > 0 ? ref.conversation.slice(0, sep) : 'employee'
    const rawId = sep > 0 ? ref.conversation.slice(sep + 1) : ref.conversation
    await api
      .call('view.open', {
        kind: 'messages',
        ...(isInbox
          ? {}
          : prefix === 'channel'
            ? { channelId: rawId, ...(ref.sourceId ? { sourceId: ref.sourceId } : {}) }
            : prefix === 'group'
              ? { chatId: rawId }
              : { employee: rawId }),
      })
      .catch(() => {})
  } else if (ref.kind === 'reader') {
    const isAssetNode = Boolean(
      ref.assetPath && ref.assetPath.includes('|') && !ref.documentId && !ref.studySetId && !ref.cardId,
    )
    await api
      .call('view.open', {
        kind: 'library',
        librarySection: isAssetNode ? 'files' : 'reader',
        ...(ref.documentId ? { readerDocumentId: ref.documentId } : {}),
      })
      .catch(() => {})
  } else if (ref.kind === 'library') {
    const viewSection =
      ref.section === 'hosts'
        ? 'hosts'
        : ref.section === 'search' || ref.query
          ? 'search'
          : ref.section === 'reader'
            ? 'reader'
            : ref.section === 'overview'
              ? 'overview'
              : 'files'
    await api
      .call('view.open', {
        kind: 'library',
        librarySection: viewSection,
        ...(ref.hostId ? { libraryHostId: ref.hostId } : {}),
        ...(ref.query ? { libraryQuery: ref.query } : {}),
      })
      .catch(() => {})
  } else if (ref.kind === 'mission') {
    await api.call('view.open', { kind: 'plan' }).catch(() => {})
  }

  if (options?.recordHistory !== false) {
    recordHubHistoryLocation(ref)
  }

  if (options?.origin?.onReturn) {
    const returnFn = options.origin.onReturn
    emitAmbientFeedback({
      icon: 'arrow-left',
      tone: 'info',
      dedupeKey: 'hub-origin-return',
      label: hubEntitySummaryLabel(ref, isZh),
      durationMs: 6500,
      action: {
        label: isZh ? `← 返回 ${options.origin.label}` : `← Back to ${options.origin.label}`,
        onClick: returnFn,
      },
    })
  }
}

/** Alias kept for ergonomics and cross-track compatibility. */
export const navigateHubEntity = openHubEntity

export async function openHubEntityUri(uri: string, options?: OpenHubEntityOptions): Promise<boolean> {
  const parsed = parseHubEntityUri(uri)
  if (!parsed) return false
  await openHubEntity(parsed, options)
  return true
}

function ensureGlobalHubEntityEventListener(): void {
  if (globalEntityListenerBound || typeof window === 'undefined') return
  globalEntityListenerBound = true
  window.addEventListener(HUB_OPEN_ENTITY_EVENT, (event: Event) => {
    const detail = (event as CustomEvent<HubOpenEntityEventDetail | undefined>).detail
    if (!detail) return
    const targetRef = detail.ref ?? (detail.uri ? parseHubEntityUri(detail.uri) : null)
    if (!targetRef) return
    void openHubEntity(targetRef, {
      mode: detail.mode,
      openSplit: detail.openSplit,
      origin: detail.origin,
    })
  })
}

ensureGlobalHubEntityEventListener()
