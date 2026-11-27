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
import { readerCall } from './library-reader'
import { queryLibrarySearchIndexFast, type FastLibraryIndexHit } from './library/search'
import { messengerRequest } from './messenger'
import { notebookCall } from './mission-notebook'

export type HubSearchChannelEntry = {
  id: string
  name: string
  kind?: string
  postCount?: number
  unreadCount?: number
  updatedAt?: number
}

export type HubSearchNotebookHit = {
  id: string
  title?: string
  excerpt?: string
  database?: boolean
  kind?: string
  updatedAt?: number
  createdAt?: number
  trashedAt?: number | null
}

export type HubSearchReaderHit = {
  kind?: string
  setId?: string
  cardId?: string
  documentId?: string
  title?: string
  subtitle?: string
  snippet?: string
  updatedAt?: number
}

export type HubSearchDeps = {
  authorize?: () => void
  searchMessages?: (query: string, limit: number) => Promise<MessengerMessage[]>
  listChannels?: () => Promise<HubSearchChannelEntry[]> | HubSearchChannelEntry[]
  searchLibraryIndex?: (query: string, limit: number) => Promise<FastLibraryIndexHit[]> | FastLibraryIndexHit[]
  searchReader?: (query: string, limit: number) => Promise<HubSearchReaderHit[]>
  searchNotebook?: (query: string, limit: number) => Promise<HubSearchNotebookHit[]>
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

async function defaultSearchReader(query: string, limit: number): Promise<HubSearchReaderHit[]> {
  try {
    if (query) {
      const res = (await readerCall('library.search', { query, limit })) as { hits?: HubSearchReaderHit[] }
      return Array.isArray(res?.hits) ? res.hits : []
    }
    const studies = (await readerCall('study.list', {})) as {
      sets?: Array<{ id?: string; title?: string; description?: string; updatedAt?: number; deletedAt?: number | null }>
      studySets?: Array<{ id?: string; title?: string; description?: string; updatedAt?: number; deletedAt?: number | null }>
    }
    const list = studies?.sets ?? studies?.studySets ?? []
    return list
      .filter((s) => !s?.deletedAt && s?.id)
      .slice(0, limit)
      .map((s) => ({
        kind: 'study-set',
        setId: s.id,
        title: s.title || 'Study Set',
        subtitle: 'Aexus Study',
        snippet: s.description || undefined,
        updatedAt: s.updatedAt,
      }))
  } catch {
    return []
  }
}

async function defaultSearchNotebook(query: string, limit: number): Promise<HubSearchNotebookHit[]> {
  try {
    if (query) {
      const found = (await notebookCall('search', { query, limit })) as HubSearchNotebookHit[] | undefined
      return Array.isArray(found) ? found.filter((p) => !p?.trashedAt && p?.id) : []
    }
    const ws = (await notebookCall('workspace.get', {})) as { pages?: HubSearchNotebookHit[] } | undefined
    return Array.isArray(ws?.pages)
      ? ws.pages.filter((p) => !p?.trashedAt && p?.id).slice(0, limit)
      : []
  } catch {
    return []
  }
}

function scopeIncludes(scope: HubSearchScope, target: Exclude<HubSearchScope, 'all'>): boolean {
  return scope === 'all' || scope === target
}

/**
 * Unified cross-domain omni-search for `⌘K` (`hub.search`).
 * Concurrently queries message/channel search, SQLite WAL library index + study reader,
 * and Mission notebook lightweight index, returning ranked `HubSearchItem[]` with `entityRef`.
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
  const searchReader = deps?.searchReader ?? defaultSearchReader
  const searchNotebook = deps?.searchNotebook ?? defaultSearchNotebook

  const wantMessages = scopeIncludes(scope, 'messages')
  const wantChannels = scopeIncludes(scope, 'channels')
  const wantLibrary = scopeIncludes(scope, 'library')
  const wantMission = scopeIncludes(scope, 'mission')

  const [messagesRes, channelsRes, libraryIdxRes, readerRes, notebookRes] = await Promise.all([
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
    wantLibrary
      ? withSoftTimeout(searchReader(query, perDomainLimit), [] as HubSearchReaderHit[])
      : Promise.resolve([] as HubSearchReaderHit[]),
    wantMission
      ? withSoftTimeout(searchNotebook(query, perDomainLimit), [] as HubSearchNotebookHit[])
      : Promise.resolve([] as HubSearchNotebookHit[]),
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
      entityRef: hit.canOpenInReader
        ? {
            kind: 'reader',
            assetPath: hit.assetNodeId,
            title: hit.title,
          }
        : {
            kind: 'library',
            section: 'files',
            folderId: hit.assetNodeId,
            title: hit.title,
          },
    })
  }

  // 4. Study Reader cards / documents / study sets
  for (const hit of readerRes) {
    if (hit.kind === 'card' && hit.cardId) {
      const title = hit.title || 'Study Card'
      pushUnique({
        id: `reader-card:${hit.cardId}`,
        scope: 'library',
        title,
        subtitle: `Aexus Study Card · ${hit.subtitle || 'Study Set'}`,
        snippet: hit.snippet,
        updatedAt: hit.updatedAt,
        score: scoreTextMatch(title, needle, 88),
        entityRef: {
          kind: 'reader',
          studySetId: hit.setId,
          cardId: hit.cardId,
          title,
        },
      })
    } else if (hit.kind === 'study-set' && hit.setId) {
      const title = hit.title || 'Study Set'
      pushUnique({
        id: `reader-study:${hit.setId}`,
        scope: 'library',
        title,
        subtitle: hit.subtitle || 'Aexus Study',
        snippet: hit.snippet,
        updatedAt: hit.updatedAt,
        score: scoreTextMatch(title, needle, 82),
        entityRef: {
          kind: 'reader',
          studySetId: hit.setId,
          title,
        },
      })
    } else if (hit.documentId) {
      const title = hit.title || 'Study Document'
      pushUnique({
        id: `reader-doc:${hit.documentId}`,
        scope: 'library',
        title,
        subtitle: `Aexus Study · ${hit.subtitle || 'Document'}`,
        snippet: hit.snippet,
        updatedAt: hit.updatedAt,
        score: scoreTextMatch(title, needle, 86),
        entityRef: {
          kind: 'reader',
          documentId: hit.documentId,
          title,
        },
      })
    }
  }

  // 5. Mission Notebook pages
  for (const page of notebookRes) {
    const title = String(page.title ?? 'Untitled')
    pushUnique({
      id: `mission:${page.id}`,
      scope: 'mission',
      title,
      subtitle: page.database || page.kind === 'database' ? 'Mission · Database' : 'Mission · Page',
      snippet: typeof page.excerpt === 'string' && page.excerpt ? page.excerpt : undefined,
      updatedAt: page.updatedAt ?? page.createdAt,
      score: scoreTextMatch(title, needle, page.excerpt ? 82 : 76),
      entityRef: {
        kind: 'mission',
        pageId: page.id,
        title,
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
