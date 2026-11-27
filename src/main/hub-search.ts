import { performance } from 'node:perf_hooks'
import type {
  HubSearchItem,
  HubSearchQuery,
  HubSearchResult,
  HubSearchScope,
} from '../shared/hub-agent'
import type { MessengerMessage, MessengerResults } from '../shared/messenger'
import { plainMessagePreview } from '../shared/messenger'
import { requireAppAdministrator } from './authorization'
import { channelRequest } from './channels'
import { queryLibrarySearchIndexFast, type FastLibraryIndexHit } from './library/search'
import { messengerRequest } from './messenger'

export type HubSearchChannelEntry = {
  id: string
  name: string
  kind?: string
  postCount?: number
  unreadCount?: number
  updatedAt?: number
}

export type HubSearchDeps = {
  authorize?: () => void
  searchMessages?: (query: string, limit: number) => Promise<MessengerMessage[]>
  listChannels?: () => Promise<HubSearchChannelEntry[]> | HubSearchChannelEntry[]
  searchLibraryIndex?: (query: string, limit: number) => Promise<FastLibraryIndexHit[]> | FastLibraryIndexHit[]
}

const DEFAULT_LIMIT = 36
const MAX_LIMIT = 80
const SUBQUERY_TIMEOUT_MS = 180

function withSoftTimeout<T>(task: Promise<T>, fallback: T, timeoutMs = SUBQUERY_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    task.catch(() => fallback),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), timeoutMs)
      timer.unref?.()
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function scoreTextMatch(title: string, needle: string, baseScore: number): number {
  if (!needle) return baseScore
  const lower = title.toLowerCase()
  if (lower === needle) return baseScore + 35
  if (lower.startsWith(needle)) return baseScore + 22
  if (lower.includes(needle)) return baseScore + 12
  return baseScore
}

function defaultSearchMessages(query: string, limit: number): Promise<MessengerMessage[]> {
  return Promise.resolve(
    messengerRequest('messenger.search', { query, limit }) as Promise<MessengerResults> | MessengerResults,
  )
    .then((res) => (Array.isArray(res?.messages) ? res.messages : []))
    .catch(() => [])
}

function defaultListChannels(): HubSearchChannelEntry[] {
  try {
    const raw = channelRequest('channel.list', {}) as HubSearchChannelEntry[] | undefined
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function scopeIncludes(scope: HubSearchScope, target: Exclude<HubSearchScope, 'all'>): boolean {
  return scope === 'all' || scope === target
}

/**
 * Unified cross-domain omni-search for `⌘K` (`hub.search`).
 * Concurrently queries message/channel search and SQLite WAL library index,
 * returning ranked `HubSearchItem[]` with `entityRef`.
 */
export async function runHubSearch(
  deps: HubSearchDeps | undefined,
  rawQuery: HubSearchQuery,
): Promise<HubSearchResult> {
  const startedAt = performance.now()
  if (deps?.authorize) {
    deps.authorize()
  } else {
    requireAppAdministrator()
  }

  const query = String(rawQuery?.query ?? '').trim()
  const needle = query.toLowerCase()
  const scope: HubSearchScope = rawQuery?.scope ?? 'all'
  const limit = Math.max(1, Math.min(MAX_LIMIT, Number(rawQuery?.limit ?? DEFAULT_LIMIT) || DEFAULT_LIMIT))
  const perDomainLimit = Math.max(8, Math.min(30, Math.ceil(limit * 0.75)))

  const searchMessages = deps?.searchMessages ?? defaultSearchMessages
  const listChannels = deps?.listChannels ?? defaultListChannels
  const searchLibraryIndex = deps?.searchLibraryIndex ?? queryLibrarySearchIndexFast

  const wantMessages = scopeIncludes(scope, 'messages')
  const wantChannels = scopeIncludes(scope, 'channels')
  const wantLibrary = scopeIncludes(scope, 'library')

  const [messagesRes, channelsRes, libraryIdxRes] = await Promise.all([
    wantMessages || wantChannels
      ? withSoftTimeout(
          query ? searchMessages(query, perDomainLimit) : Promise.resolve([]),
          [] as MessengerMessage[],
        )
      : Promise.resolve([] as MessengerMessage[]),
    wantChannels
      ? withSoftTimeout(Promise.resolve().then(() => listChannels()), [] as HubSearchChannelEntry[])
      : Promise.resolve([] as HubSearchChannelEntry[]),
    wantLibrary
      ? withSoftTimeout(
          Promise.resolve().then(() => searchLibraryIndex(query, perDomainLimit)),
          [] as FastLibraryIndexHit[],
        )
      : Promise.resolve([] as FastLibraryIndexHit[]),
  ])

  const items: HubSearchItem[] = []
  const seenIds = new Set<string>()
  const pushUnique = (item: HubSearchItem) => {
    if (seenIds.has(item.id)) return
    seenIds.add(item.id)
    items.push(item)
  }

  // 1. Messages & Channel posts from messenger.search
  for (const msg of messagesRes) {
    const isChannel = msg.conversation.startsWith('channel:')
    const itemScope: Exclude<HubSearchScope, 'all'> = isChannel ? 'channels' : 'messages'
    if (!scopeIncludes(scope, itemScope)) continue
    const preview =
      plainMessagePreview(msg.text || '') || msg.news?.title || msg.files?.[0]?.name || 'Message'
    const title = preview.length > 100 ? `${preview.slice(0, 99)}…` : preview
    const channelId = isChannel ? msg.conversation.slice('channel:'.length) : undefined
    pushUnique({
      id: `msg:${msg.conversation}:${msg.id}`,
      scope: itemScope,
      title,
      subtitle: [msg.conversationTitle, msg.author].filter(Boolean).join(' · ') || undefined,
      snippet: msg.news?.title && msg.news.title !== title ? msg.news.title : undefined,
      updatedAt: msg.createdAt ?? undefined,
      score: scoreTextMatch(title, needle, isChannel ? 86 : 84),
      entityRef: {
        kind: 'chat',
        conversation: msg.conversation,
        messageId: msg.id,
        ...(channelId ? { channelId } : {}),
        title: msg.conversationTitle || title,
      },
    })
  }

  // 2. Channels directory (instant match by channel name / kind)
  for (const ch of channelsRes) {
    if (!ch?.id || !ch?.name) continue
    const hay = `${ch.name} ${ch.kind ?? ''}`.toLowerCase()
    if (needle && !hay.includes(needle)) continue
    pushUnique({
      id: `channel:${ch.id}`,
      scope: 'channels',
      title: ch.name,
      subtitle: ch.kind ? `Channel · ${ch.kind}` : 'Channel',
      updatedAt: ch.updatedAt,
      score: scoreTextMatch(ch.name, needle, 78),
      entityRef: {
        kind: 'chat',
        conversation: `channel:${ch.id}`,
        channelId: ch.id,
        title: ch.name,
      },
    })
  }

  // 3. Library SQLite WAL index hits
  for (const hit of libraryIdxRes) {
    pushUnique({
      id: `lib:${hit.id}`,
      scope: 'library',
      title: hit.title,
      subtitle: hit.subtitle,
      snippet: hit.snippet,
      updatedAt: hit.modifiedAt,
      score: hit.score,
      entityRef: {
        kind: 'library',
        section: 'files',
        folderId: hit.assetNodeId,
        title: hit.title,
      },
    })
  }

  items.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))

  const tookMs = Math.max(0, Math.round((performance.now() - startedAt) * 100) / 100)
  return {
    query,
    items: items.slice(0, limit),
    tookMs,
  }
}
