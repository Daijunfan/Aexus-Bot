/**
 * Zero-dependency cross-view entity reference & `aexus://` deep-link protocol.
 * Unifies Bots (`messages` / `chat`), Library (`library` / `reader`), and Mission (`plan` / `mission`)
 * with 0 runtime imports so `test/architecture-boundaries-test.mjs` stays strictly cycle-free.
 */

export type HubEntityRef =
  | {
      kind: 'chat'
      conversation: string
      messageId?: string
      channelId?: string
      sourceId?: string
      quote?: string
      quoteOffset?: number
      title?: string
    }
  | {
      kind: 'reader'
      documentId?: string
      studySetId?: string
      cardId?: string
      assetPath?: string
      page?: number
      quote?: string
      openCoRead?: boolean
      title?: string
    }
  | {
      kind: 'library'
      section?: 'overview' | 'files' | 'search' | 'reader' | 'hosts' | 'saved-clips'
      folderId?: string
      hostId?: string
      query?: string
      title?: string
    }
  | {
      kind: 'mission'
      pageId?: string
      blockId?: string
      scheduleId?: string
      missionId?: string
      title?: string
    }

export type HubViewDomain = 'bots' | 'library' | 'mission'

export type HubNavigationIntent = {
  intentId: number
  domain: HubViewDomain
  entityRef: HubEntityRef
  highlightQuote?: string
  openSplit?: boolean
  timestamp: number
}

export type HubSplitState = {
  open: boolean
  pinned: boolean
  widthRatio: number
  ref: HubEntityRef | null
  sourceDomain?: HubViewDomain
}

/** Truncates UTF-16 strings without splitting surrogate pairs and replaces lone surrogates so encodeURIComponent never throws URIError. */
function sliceWellFormed(raw: string, maxUnits: number): string {
  let out = raw
  if (out.length > maxUnits) {
    let end = maxUnits
    if (end > 0) {
      const prev = out.charCodeAt(end - 1)
      if (prev >= 0xd800 && prev <= 0xdbff) end -= 1
    }
    out = out.slice(0, end)
  }
  if (typeof (out as string & { toWellFormed?: () => string }).toWellFormed === 'function') {
    return (out as string & { toWellFormed: () => string }).toWellFormed()
  }
  return out.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
}

function cleanStr(value: unknown, maxLen = 400): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim()
  if (!trimmed) return undefined
  return sliceWellFormed(trimmed, maxLen)
}

function cleanPositiveInt(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  if (!Number.isFinite(n) || n < 0) return undefined
  return Math.floor(n)
}

export function isHubEntityUri(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  return /^(aexus:\/\/|mission:\/\/page\/|mininotion:\/\/page\/)/i.test(trimmed)
}

function escapeMarkdownUriParens(uri: string): string {
  return uri.replace(/\(/g, '%28').replace(/\)/g, '%29')
}

export function formatHubEntityUri(ref: HubEntityRef): string {
  const params = new URLSearchParams()
  const cleanTitle = cleanStr(ref.title, 180)
  if (cleanTitle) params.set('title', cleanTitle)

  if (ref.kind === 'chat') {
    const cleanChannel = cleanStr(ref.channelId, 160)
    const conv = cleanStr(ref.conversation, 200) || (cleanChannel ? `channel:${cleanChannel}` : '')
    const pathPart = encodeURIComponent(conv || 'inbox')
    const cleanMsg = cleanStr(ref.messageId, 160)
    const cleanSrc = cleanStr(ref.sourceId, 160)
    const cleanQuote = cleanStr(ref.quote, 240)
    if (cleanMsg) params.set('msg', cleanMsg)
    if (cleanChannel) params.set('channel', cleanChannel)
    if (cleanSrc) params.set('source', cleanSrc)
    if (cleanQuote) params.set('quote', cleanQuote)
    if (typeof ref.quoteOffset === 'number' && Number.isFinite(ref.quoteOffset) && ref.quoteOffset >= 0) {
      params.set('offset', String(Math.floor(ref.quoteOffset)))
    }
    const qs = params.toString()
    return escapeMarkdownUriParens(`aexus://chat/${pathPart}${qs ? `?${qs}` : ''}`)
  }

  if (ref.kind === 'reader') {
    const cleanDoc = cleanStr(ref.documentId, 160)
    const cleanSet = cleanStr(ref.studySetId, 160)
    const cleanCard = cleanStr(ref.cardId, 160)
    const cleanPath = cleanStr(ref.assetPath, 400)
    const cleanQuote = cleanStr(ref.quote, 240)
    const primary = cleanDoc || (cleanSet ? 'set' : cleanCard ? 'card' : cleanPath ? 'file' : 'doc')
    if (cleanDoc) params.set('doc', cleanDoc)
    if (cleanSet) params.set('set', cleanSet)
    if (cleanCard) params.set('card', cleanCard)
    if (cleanPath) params.set('path', cleanPath)
    if (typeof ref.page === 'number' && Number.isFinite(ref.page) && ref.page >= 1) {
      params.set('page', String(Math.floor(ref.page)))
    }
    if (cleanQuote) params.set('quote', cleanQuote)
    if (ref.openCoRead) params.set('coread', '1')
    const qs = params.toString()
    return escapeMarkdownUriParens(`aexus://reader/${encodeURIComponent(primary)}${qs ? `?${qs}` : ''}`)
  }

  if (ref.kind === 'library') {
    const sec = ref.section || 'files'
    const cleanFolder = cleanStr(ref.folderId, 240)
    const cleanHost = cleanStr(ref.hostId, 160)
    const cleanQuery = cleanStr(ref.query, 160)
    if (cleanFolder) params.set('folder', cleanFolder)
    if (cleanHost) params.set('host', cleanHost)
    if (cleanQuery) params.set('q', cleanQuery)
    const qs = params.toString()
    return escapeMarkdownUriParens(`aexus://library/${encodeURIComponent(sec)}${qs ? `?${qs}` : ''}`)
  }

  const cleanPage = cleanStr(ref.pageId, 160)
  const cleanBlock = cleanStr(ref.blockId, 160)
  const cleanSchedule = cleanStr(ref.scheduleId, 160)
  const cleanMission = cleanStr(ref.missionId, 160)
  const pagePart = cleanPage || (cleanMission ? 'mission' : cleanSchedule ? 'schedule' : 'home')
  if (cleanPage) params.set('page', cleanPage)
  if (cleanBlock) params.set('block', cleanBlock)
  if (cleanSchedule) params.set('schedule', cleanSchedule)
  if (cleanMission) params.set('mission', cleanMission)
  const qs = params.toString()
  return escapeMarkdownUriParens(`aexus://mission/${encodeURIComponent(pagePart)}${qs ? `?${qs}` : ''}`)
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

const READER_PLACEHOLDER_SEGS = new Set(['doc', 'set', 'card', 'file'])
const MISSION_PLACEHOLDER_SEGS = new Set(['home', 'schedule', 'mission'])

export function parseHubEntityUri(raw: unknown): HubEntityRef | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null

  const legacyPageMatch = /^(?:mission|mininotion):\/\/page\/([^?#]+)(?:\?[^#]*)?(?:#(.+))?$/i.exec(trimmed)
  if (legacyPageMatch) {
    const pageId = cleanStr(safeDecode(legacyPageMatch[1]), 160)
    if (!pageId) return null
    const blockId = legacyPageMatch[2] ? cleanStr(safeDecode(legacyPageMatch[2]), 160) : undefined
    return {
      kind: 'mission',
      pageId,
      ...(blockId ? { blockId } : {}),
    }
  }

  if (!/^aexus:\/\//i.test(trimmed)) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  const host = parsed.hostname.toLowerCase()
  const rawPath = parsed.pathname.replace(/^\/+|\/+$/g, '')
  const firstSeg = rawPath ? safeDecode(rawPath.split('/')[0]) : ''
  const sp = parsed.searchParams
  const hashFrag = parsed.hash ? safeDecode(parsed.hash.slice(1)) : ''
  const title = cleanStr(sp.get('title'), 180)

  if (host === 'chat' || host === 'messages') {
    const channelParam = cleanStr(sp.get('channel') ?? sp.get('channelId'), 160)
    const empParam = cleanStr(sp.get('employee') ?? sp.get('employeeId'), 160)
    const groupParam = cleanStr(sp.get('chat') ?? sp.get('chatId') ?? sp.get('groupId'), 160)
    let pathConv = cleanStr(firstSeg, 200) || ''
    if (pathConv === 'inbox') pathConv = ''
    else if ((pathConv === 'channel' || pathConv === 'employee' || pathConv === 'group') && rawPath.includes('/')) {
      const rest = cleanStr(safeDecode(rawPath.split('/').slice(1).join('/')), 180)
      pathConv = rest ? `${pathConv}:${rest}` : ''
    } else if (pathConv === 'channel' || pathConv === 'employee' || pathConv === 'group') {
      pathConv = ''
    }
    const conversation =
      cleanStr(sp.get('conversation'), 200) ||
      pathConv ||
      (channelParam ? `channel:${channelParam}` : '') ||
      (groupParam ? `group:${groupParam}` : '') ||
      (empParam ? `employee:${empParam}` : '') ||
      (firstSeg === 'inbox' ? 'inbox' : '')

    const messageId =
      cleanStr(sp.get('msg') ?? sp.get('messageId') ?? sp.get('post') ?? sp.get('postId'), 160) ||
      cleanStr(hashFrag, 160)
    const sourceId = cleanStr(sp.get('source') ?? sp.get('sourceId'), 160)
    const quote = cleanStr(sp.get('quote'), 300)
    const quoteOffset = cleanPositiveInt(sp.get('offset') ?? sp.get('quoteOffset'))
    const channelId =
      channelParam || (conversation.startsWith('channel:') ? conversation.slice('channel:'.length) : undefined)

    if (!conversation) return null
    return {
      kind: 'chat',
      conversation,
      ...(messageId ? { messageId } : {}),
      ...(channelId ? { channelId } : {}),
      ...(sourceId ? { sourceId } : {}),
      ...(quote ? { quote } : {}),
      ...(quoteOffset !== undefined ? { quoteOffset } : {}),
      ...(title ? { title } : {}),
    }
  }

  if (
    host === 'reader' ||
    (host === 'library' && (sp.has('doc') || sp.has('set') || sp.has('card') || sp.has('path') || sp.has('assetPath')))
  ) {
    const studySetId = cleanStr(sp.get('set') ?? sp.get('studySetId'), 160)
    const cardId = cleanStr(sp.get('card') ?? sp.get('cardId'), 160) || cleanStr(hashFrag, 160)
    const assetPath = cleanStr(sp.get('path') ?? sp.get('assetPath'), 400)
    const canInferDocFromPath =
      host === 'reader' &&
      Boolean(firstSeg) &&
      !READER_PLACEHOLDER_SEGS.has(firstSeg) &&
      !studySetId &&
      !cardId &&
      !assetPath
    const documentId =
      cleanStr(sp.get('doc') ?? sp.get('documentId'), 160) ||
      (canInferDocFromPath ? cleanStr(firstSeg, 160) : undefined)
    const pageRaw = cleanPositiveInt(sp.get('page'))
    const page = pageRaw && pageRaw >= 1 ? pageRaw : undefined
    const quote = cleanStr(sp.get('quote'), 300)
    const openCoRead = sp.get('coread') === '1' || sp.get('coread') === 'true'
    if (!documentId && !studySetId && !cardId && !assetPath) return null
    return {
      kind: 'reader',
      ...(documentId ? { documentId } : {}),
      ...(studySetId ? { studySetId } : {}),
      ...(cardId ? { cardId } : {}),
      ...(assetPath ? { assetPath } : {}),
      ...(page ? { page } : {}),
      ...(quote ? { quote } : {}),
      ...(openCoRead ? { openCoRead: true } : {}),
      ...(title ? { title } : {}),
    }
  }

  if (host === 'library') {
    const allowedSections = new Set(['overview', 'files', 'search', 'reader', 'hosts', 'saved-clips'])
    const secCandidate = cleanStr(sp.get('section') ?? firstSeg, 40)
    const section = secCandidate && allowedSections.has(secCandidate)
      ? (secCandidate as Extract<HubEntityRef, { kind: 'library' }>['section'])
      : undefined
    const folderId = cleanStr(sp.get('folder') ?? sp.get('folderId'), 240)
    const hostId = cleanStr(sp.get('host') ?? sp.get('hostId'), 160)
    const query = cleanStr(sp.get('q') ?? sp.get('query'), 200)
    return {
      kind: 'library',
      ...(section ? { section } : {}),
      ...(folderId ? { folderId } : {}),
      ...(hostId ? { hostId } : {}),
      ...(query ? { query } : {}),
      ...(title ? { title } : {}),
    }
  }

  if (host === 'mission' || host === 'plan') {
    const scheduleId = cleanStr(sp.get('schedule') ?? sp.get('scheduleId'), 160)
    const missionId = cleanStr(sp.get('mission') ?? sp.get('missionId'), 160)
    let pageFromPath: string | undefined
    if (firstSeg === 'page' && rawPath.includes('/')) {
      pageFromPath = cleanStr(safeDecode(rawPath.split('/').slice(1).join('/')), 160)
    } else if (
      firstSeg &&
      !MISSION_PLACEHOLDER_SEGS.has(firstSeg) &&
      !scheduleId &&
      !missionId
    ) {
      pageFromPath = cleanStr(firstSeg, 160)
    }
    const pageId = cleanStr(sp.get('page') ?? sp.get('pageId'), 160) || pageFromPath
    const blockId = cleanStr(sp.get('block') ?? sp.get('blockId'), 160) || cleanStr(hashFrag, 160)
    if (!pageId && !scheduleId && !missionId && firstSeg !== 'home') return null
    return {
      kind: 'mission',
      ...(pageId ? { pageId } : {}),
      ...(blockId ? { blockId } : {}),
      ...(scheduleId ? { scheduleId } : {}),
      ...(missionId ? { missionId } : {}),
      ...(title ? { title } : {}),
    }
  }

  return null
}

export function hubEntityDomain(ref: HubEntityRef): HubViewDomain {
  if (ref.kind === 'chat') return 'bots'
  if (ref.kind === 'reader' || ref.kind === 'library') return 'library'
  return 'mission'
}

export function hubEntityKey(ref: HubEntityRef): string {
  if (ref.kind === 'chat') {
    return `chat:${ref.conversation}:${ref.sourceId ?? ''}:${ref.messageId ?? ''}`
  }
  if (ref.kind === 'reader') {
    return `reader:${ref.studySetId ?? ''}:${ref.documentId ?? ref.assetPath ?? ''}:${ref.cardId ?? ''}:${ref.page ?? ''}`
  }
  if (ref.kind === 'library') {
    return `library:${ref.section ?? 'files'}:${ref.folderId ?? ''}:${ref.hostId ?? ''}:${ref.query ?? ''}`
  }
  return `mission:${ref.pageId ?? ''}:${ref.blockId ?? ''}:${ref.scheduleId ?? ''}:${ref.missionId ?? ''}`
}

export function hubEntitySummaryLabel(ref: HubEntityRef, isZh = false): string {
  if (ref.title) {
    if (ref.kind === 'reader' && ref.page) {
      return `${ref.title} · P.${ref.page}`
    }
    return ref.title
  }
  if (ref.kind === 'chat') {
    if (ref.conversation.startsWith('channel:')) return isZh ? '频道原帖' : 'Channel Post'
    if (ref.conversation.startsWith('group:')) return isZh ? '协作组消息' : 'Group Message'
    return isZh ? 'Bot 对话' : 'Bot Chat'
  }
  if (ref.kind === 'reader') {
    if (ref.assetPath && !ref.documentId && !ref.studySetId) {
      const tail = ref.assetPath.includes('|')
        ? safeDecode(ref.assetPath.slice(ref.assetPath.indexOf('|') + 1))
        : ref.assetPath
      const base = tail.split('/').pop() || tail
      if (base) return ref.page ? `${base} · P.${ref.page}` : base
    }
    return ref.page ? (isZh ? `精读文献 · P.${ref.page}` : `Study Doc · P.${ref.page}`) : isZh ? '精读文献' : 'Study Document'
  }
  if (ref.kind === 'library') {
    if (ref.section === 'saved-clips') return isZh ? '已收藏情报' : 'Saved Clips'
    return isZh ? '知识馆藏' : 'Library'
  }
  return isZh ? 'Mission 议题' : 'Mission Page'
}
