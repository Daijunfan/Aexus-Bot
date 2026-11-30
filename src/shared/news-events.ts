import { CHANNEL_PLATFORM_NAMES, CHANNEL_PLUGINS, type ChannelPlugin, type ChannelSocialPlugin } from './channels.ts'
import type { ScheduleEvent, ScheduleRule, ScheduledJob } from './scheduler'

export type NewsCountBy = 'total' | 'channel' | 'platform' | 'source'
export type NewsDedupeBy = 'post' | 'title'
export type NewsMatchMode = 'any' | 'all' | 'pool'

export const NEWS_COUNT_BY_VALUES = ['total', 'channel', 'platform', 'source'] as const
export const NEWS_DEDUPE_BY_VALUES = ['post', 'title'] as const
export const NEWS_MATCH_MODES = ['any', 'all', 'pool'] as const
export const NEWS_EVENT_PLATFORMS: readonly ChannelPlugin[] = [...CHANNEL_PLUGINS, 'employee', 'process']
export const NEWS_MAX_BRANCHES = 8
export const NEWS_MAX_MIN_COUNT = 500
export const NEWS_MAX_KEYWORDS = 32
export const NEWS_MAX_AUTHORS = 64
export const NEWS_MAX_CHANNELS = 100
export const NEWS_MAX_SOURCES = 200

export type NewsEventCondition = {
  /** Optional label shown in live radar UI and run summaries (1-80 chars). */
  label?: string
  /** Specific channel IDs to match (OR within list). */
  channelIds?: string[]
  /** Specific platforms to match (OR within list). */
  platforms?: ChannelPlugin[]
  /** Specific subscription source IDs to match (OR within list). */
  sourceIds?: string[]
  /** Author names, handles or locators (OR within list, case-insensitive, leading @ optional). */
  authors?: string[]
  /** Post title/body must contain AT LEAST ONE keyword (case-insensitive). */
  keywordsAny?: string[]
  /** Post title/body must contain ALL keywords (case-insensitive). */
  keywordsAll?: string[]
  /** Post title/body must NOT contain any excluded keyword (case-insensitive). */
  excludeKeywords?: string[]
  /** Match only posts with (true) or without (false) images/media. */
  hasMedia?: boolean
  /** Match only posts with (true) or without (false) external HTTP(S) links. */
  hasLinks?: boolean
  /** Accumulate at least N matching new posts in each bucket before waking the employee (1..500, default 1). */
  minCount?: number
  /** Bucket dimension for counting arrivals: total (default), channel, platform, or source. */
  countBy?: NewsCountBy
  /** Optional smart flush deadline in seconds (0..86400); wakes with >=1 waiting post once oldest post ages past this window. */
  maxWaitSeconds?: number
  /** Deduplication mode inside a bucket: post (default, by post ID) or title (collapse reposts sharing the same normalized title). */
  dedupeBy?: NewsDedupeBy
}

export type NewsArrivalFact = {
  id: string
  channelId: string
  channelName?: string
  sourceId: string
  sourceName: string
  sourceLocator?: string
  sourceTargetId?: string
  plugin: ChannelPlugin
  authorName?: string
  authorUrl?: string
  title: string
  body: string
  url?: string
  hasMedia: boolean
  hasLinks: boolean
  publishedAt: number
  receivedAt: number
}

export type NewsMatchedBucket = {
  branchIndex: number
  branchLabel?: string
  bucketKey: string
  bucketLabel: string
  dedupeKey: string
}

export type EventBucketProgress = {
  key: string
  label: string
  count: number
  target: number
  branchIndex: number
  branchLabel?: string
  oldestAt?: string
  maxWaitSeconds?: number
  ready: boolean
}

export type EventProgressSummary = {
  pendingTotal: number
  matchMode: NewsMatchMode
  buckets: EventBucketProgress[]
  cooldownRemainingSeconds: number
  nextFlushAt: string | null
}

export type ReadyNewsBatch = {
  events: ScheduleEvent[]
  remaining: ScheduleEvent[]
  summary: string
  matchedBuckets: string[]
}

export const NEWS_CONDITION_FIELDS = [
  'label',
  'channelIds',
  'platforms',
  'sourceIds',
  'authors',
  'keywordsAny',
  'keywordsAll',
  'excludeKeywords',
  'hasMedia',
  'hasLinks',
  'minCount',
  'countBy',
  'maxWaitSeconds',
  'dedupeBy',
] as const

export const NEWS_EVENT_RULE_FIELDS = [
  ...NEWS_CONDITION_FIELDS,
  'matchMode',
  'branches',
] as const

function platformLabel(plugin: string, isZh = false): string {
  if ((CHANNEL_PLUGINS as readonly string[]).includes(plugin)) {
    return CHANNEL_PLATFORM_NAMES[plugin as ChannelSocialPlugin]
  }
  if (plugin === 'employee') return isZh ? '员工发布' : 'Employee'
  if (plugin === 'process') return isZh ? '外部采集' : 'Process'
  return plugin
}

function uniqueStringArray(
  raw: unknown,
  field: string,
  maxItems: number,
  maxLength: number,
  normalize?: (value: string) => string,
): string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw) || raw.length > maxItems) {
    throw new Error(`${field} must be an array of up to ${maxItems} nonempty strings`)
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > maxLength) {
      throw new Error(`${field} items must be nonempty strings of 1–${maxLength} characters`)
    }
    const clean = item.trim()
    const key = normalize ? normalize(clean) : clean
    if (!key) continue
    if (!seen.has(key)) {
      seen.add(key)
      out.push(normalize ? key : clean)
    }
  }
  return out.length ? out : undefined
}

export function normalizeAuthorToken(value: string): string {
  let clean = value.trim().toLowerCase()
  clean = clean.replace(/^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|t\.me|telegram\.me|youtube\.com|reddit\.com|zhihu\.com|linkedin\.com)\//i, '')
  clean = clean.replace(/^(?:s\/|people\/|company\/|in\/|channel\/|user\/|c\/)/i, '')
  clean = clean.replace(/^@+/, '').replace(/\/+$/, '')
  return clean
}

export function normalizeNewsTitleKey(title: string, body = ''): string {
  const raw = (title || body.slice(0, 120)).trim().toLowerCase()
  if (!raw) return ''
  return raw
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim()
    .slice(0, 120)
}

export function validateNewsCondition(
  raw: Record<string, any>,
  options: { allowChannelIds?: boolean; allowedCountBy?: readonly NewsCountBy[] } = {},
): NewsEventCondition {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('News event condition must be an object')
  }
  const allowChannelIds = options.allowChannelIds !== false
  const allowedCountBy = options.allowedCountBy ?? NEWS_COUNT_BY_VALUES
  const out: NewsEventCondition = {}

  if (raw.label !== undefined) {
    if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.trim().length > 80) {
      throw new Error('News condition label must contain 1–80 characters')
    }
    out.label = raw.label.trim()
  }

  if (raw.channelIds !== undefined) {
    if (!allowChannelIds) throw new Error('channelIds is only supported on news.arrived event rules')
    const ids = uniqueStringArray(raw.channelIds, 'channelIds', NEWS_MAX_CHANNELS, 128)
    if (ids) out.channelIds = ids
  }

  if (raw.platforms !== undefined) {
    if (!Array.isArray(raw.platforms) || raw.platforms.length > NEWS_EVENT_PLATFORMS.length) {
      throw new Error('platforms must be an array of supported channel platforms')
    }
    const seen = new Set<ChannelPlugin>()
    const list: ChannelPlugin[] = []
    for (const p of raw.platforms) {
      if (typeof p !== 'string' || !NEWS_EVENT_PLATFORMS.includes(p as ChannelPlugin)) {
        throw new Error(`Unsupported news platform: ${String(p)}`)
      }
      if (!seen.has(p as ChannelPlugin)) {
        seen.add(p as ChannelPlugin)
        list.push(p as ChannelPlugin)
      }
    }
    if (list.length) out.platforms = list
  }

  if (raw.sourceIds !== undefined) {
    const ids = uniqueStringArray(raw.sourceIds, 'sourceIds', NEWS_MAX_SOURCES, 160)
    if (ids) out.sourceIds = ids
  }

  if (raw.authors !== undefined) {
    const authors = uniqueStringArray(raw.authors, 'authors', NEWS_MAX_AUTHORS, 120)
    if (authors) out.authors = authors
  }

  for (const field of ['keywordsAny', 'keywordsAll', 'excludeKeywords'] as const) {
    if (raw[field] !== undefined) {
      const words = uniqueStringArray(raw[field], field, NEWS_MAX_KEYWORDS, 200, (s) => s.toLowerCase())
      if (words) out[field] = words
    }
  }

  if (raw.hasMedia !== undefined) {
    if (typeof raw.hasMedia !== 'boolean') throw new Error('hasMedia must be boolean')
    out.hasMedia = raw.hasMedia
  }

  if (raw.hasLinks !== undefined) {
    if (typeof raw.hasLinks !== 'boolean') throw new Error('hasLinks must be boolean')
    out.hasLinks = raw.hasLinks
  }

  if (raw.minCount !== undefined) {
    if (!Number.isInteger(raw.minCount) || raw.minCount < 1 || raw.minCount > NEWS_MAX_MIN_COUNT) {
      throw new Error(`minCount must be an integer 1–${NEWS_MAX_MIN_COUNT}`)
    }
    if (raw.minCount > 1) out.minCount = raw.minCount
  }

  if (raw.countBy !== undefined) {
    if (typeof raw.countBy !== 'string' || !(allowedCountBy as readonly string[]).includes(raw.countBy)) {
      throw new Error(`countBy must be one of: ${allowedCountBy.join(', ')}`)
    }
    if (raw.countBy !== 'total') out.countBy = raw.countBy as NewsCountBy
  }

  if (raw.maxWaitSeconds !== undefined) {
    if (!Number.isInteger(raw.maxWaitSeconds) || raw.maxWaitSeconds < 0 || raw.maxWaitSeconds > 86400) {
      throw new Error('maxWaitSeconds must be an integer 0–86400')
    }
    if (raw.maxWaitSeconds > 0) out.maxWaitSeconds = raw.maxWaitSeconds
  }

  if (raw.dedupeBy !== undefined) {
    if (typeof raw.dedupeBy !== 'string' || !(NEWS_DEDUPE_BY_VALUES as readonly string[]).includes(raw.dedupeBy)) {
      throw new Error('dedupeBy must be post or title')
    }
    if (raw.dedupeBy !== 'post') out.dedupeBy = raw.dedupeBy as NewsDedupeBy
  }

  return out
}

export function validateNewsEventFields(
  value: Record<string, any>,
  eventType: 'channel.posted' | 'news.arrived',
): Record<string, any> {
  const isNewsArrived = eventType === 'news.arrived'
  const out: Record<string, any> = {}

  if (value.matchMode !== undefined) {
    if (!isNewsArrived) throw new Error('matchMode is only supported for news.arrived events')
    if (typeof value.matchMode !== 'string' || !(NEWS_MATCH_MODES as readonly string[]).includes(value.matchMode)) {
      throw new Error('matchMode must be any, all, or pool')
    }
    out.matchMode = value.matchMode as NewsMatchMode
  }

  if (value.branches !== undefined) {
    if (!isNewsArrived) throw new Error('branches is only supported for news.arrived events')
    if (!Array.isArray(value.branches) || !value.branches.length || value.branches.length > NEWS_MAX_BRANCHES) {
      throw new Error(`branches must contain 1–${NEWS_MAX_BRANCHES} news conditions`)
    }
    if ((out.matchMode === 'all' || out.matchMode === 'pool') && value.branches.length < 2) {
      throw new Error(`matchMode "${out.matchMode}" requires at least 2 branches`)
    }
    const allowedTop = out.matchMode === 'pool'
      ? new Set(['label', 'minCount', 'countBy', 'maxWaitSeconds', 'dedupeBy'])
      : new Set(['maxWaitSeconds'])
    const forbiddenTop = NEWS_CONDITION_FIELDS.filter(
      (f) => !allowedTop.has(f) && value[f] !== undefined,
    )
    if (forbiddenTop.length) {
      throw new Error(`Do not combine branches with top-level filter field: ${forbiddenTop[0]}`)
    }
    out.branches = value.branches.map((branch: any) => {
      if (!branch || typeof branch !== 'object' || Array.isArray(branch)) {
        throw new Error('Each branch must be a news condition object')
      }
      for (const k of Object.keys(branch)) {
        if (!(NEWS_CONDITION_FIELDS as readonly string[]).includes(k) && branch[k] !== undefined) {
          throw new Error('Unknown news branch field: ' + k)
        }
      }
      return validateNewsCondition(branch, { allowChannelIds: true })
    })
    if (out.matchMode === 'pool') {
      const poolTop = validateNewsCondition(
        {
          label: value.label,
          minCount: value.minCount,
          countBy: value.countBy,
          maxWaitSeconds: value.maxWaitSeconds,
          dedupeBy: value.dedupeBy,
        },
        { allowChannelIds: false },
      )
      Object.assign(out, poolTop)
    } else if (value.maxWaitSeconds !== undefined) {
      if (!Number.isInteger(value.maxWaitSeconds) || value.maxWaitSeconds < 0 || value.maxWaitSeconds > 86400) {
        throw new Error('maxWaitSeconds must be an integer 0–86400')
      }
      if (value.maxWaitSeconds > 0) out.maxWaitSeconds = value.maxWaitSeconds
    }
    return out
  }

  if (out.matchMode === 'all' || out.matchMode === 'pool') {
    throw new Error(`matchMode "${out.matchMode}" requires at least 2 branches`)
  }

  const cond = validateNewsCondition(value, {
    allowChannelIds: isNewsArrived,
    allowedCountBy: isNewsArrived ? NEWS_COUNT_BY_VALUES : (['total', 'source'] as const),
  })
  return { ...cond, ...(out.matchMode && out.matchMode !== 'any' ? { matchMode: out.matchMode } : {}) }
}

export function ruleNewsConditions(rule: ScheduleRule): {
  matchMode: NewsMatchMode
  branches: NewsEventCondition[]
  maxWaitSeconds?: number
  poolConfig?: Pick<NewsEventCondition, 'label' | 'minCount' | 'countBy' | 'maxWaitSeconds' | 'dedupeBy'>
} | null {
  if (rule.kind !== 'event') return null
  if (rule.event === 'channel.posted') {
    return {
      matchMode: 'any',
      branches: [
        {
          ...(rule.label ? { label: rule.label } : {}),
          ...(rule.channelId ? { channelIds: [rule.channelId] } : {}),
          ...(rule.platforms ? { platforms: rule.platforms } : {}),
          ...(rule.sourceIds ? { sourceIds: rule.sourceIds } : {}),
          ...(rule.authors ? { authors: rule.authors } : {}),
          ...(rule.keywordsAny ? { keywordsAny: rule.keywordsAny } : {}),
          ...(rule.keywordsAll ? { keywordsAll: rule.keywordsAll } : {}),
          ...(rule.excludeKeywords ? { excludeKeywords: rule.excludeKeywords } : {}),
          ...(rule.hasMedia !== undefined ? { hasMedia: rule.hasMedia } : {}),
          ...(rule.hasLinks !== undefined ? { hasLinks: rule.hasLinks } : {}),
          ...(rule.minCount !== undefined ? { minCount: rule.minCount } : {}),
          ...(rule.countBy ? { countBy: rule.countBy } : {}),
          ...(rule.maxWaitSeconds !== undefined ? { maxWaitSeconds: rule.maxWaitSeconds } : {}),
          ...(rule.dedupeBy ? { dedupeBy: rule.dedupeBy } : {}),
        },
      ],
    }
  }
  if (rule.event === 'news.arrived') {
    if (rule.branches?.length) {
      const matchMode = rule.matchMode ?? 'any'
      return {
        matchMode,
        branches: rule.branches,
        ...(rule.maxWaitSeconds ? { maxWaitSeconds: rule.maxWaitSeconds } : {}),
        ...(matchMode === 'pool'
          ? {
              poolConfig: {
                ...(rule.label ? { label: rule.label } : {}),
                ...(rule.minCount !== undefined ? { minCount: rule.minCount } : {}),
                ...(rule.countBy ? { countBy: rule.countBy } : {}),
                ...(rule.maxWaitSeconds ? { maxWaitSeconds: rule.maxWaitSeconds } : {}),
                ...(rule.dedupeBy ? { dedupeBy: rule.dedupeBy } : {}),
              },
            }
          : {}),
      }
    }
    return {
      matchMode: rule.matchMode ?? 'any',
      branches: [
        {
          ...(rule.label ? { label: rule.label } : {}),
          ...(rule.channelIds ? { channelIds: rule.channelIds } : {}),
          ...(rule.platforms ? { platforms: rule.platforms } : {}),
          ...(rule.sourceIds ? { sourceIds: rule.sourceIds } : {}),
          ...(rule.authors ? { authors: rule.authors } : {}),
          ...(rule.keywordsAny ? { keywordsAny: rule.keywordsAny } : {}),
          ...(rule.keywordsAll ? { keywordsAll: rule.keywordsAll } : {}),
          ...(rule.excludeKeywords ? { excludeKeywords: rule.excludeKeywords } : {}),
          ...(rule.hasMedia !== undefined ? { hasMedia: rule.hasMedia } : {}),
          ...(rule.hasLinks !== undefined ? { hasLinks: rule.hasLinks } : {}),
          ...(rule.minCount !== undefined ? { minCount: rule.minCount } : {}),
          ...(rule.countBy ? { countBy: rule.countBy } : {}),
          ...(rule.maxWaitSeconds !== undefined ? { maxWaitSeconds: rule.maxWaitSeconds } : {}),
          ...(rule.dedupeBy ? { dedupeBy: rule.dedupeBy } : {}),
        },
      ],
    }
  }
  return null
}

export function ruleReferencedChannelIds(rule: ScheduleRule): string[] {
  if (rule.kind !== 'event') return []
  const ids = new Set<string>()
  if (rule.channelId) ids.add(rule.channelId)
  if (rule.channelIds) for (const id of rule.channelIds) ids.add(id)
  if (rule.branches) {
    for (const branch of rule.branches) {
      if (branch.channelIds) for (const id of branch.channelIds) ids.add(id)
    }
  }
  return [...ids]
}

export function ruleReferencedSourceIds(rule: ScheduleRule): string[] {
  if (rule.kind !== 'event') return []
  const ids = new Set<string>()
  if (rule.sourceIds) for (const id of rule.sourceIds) ids.add(id)
  if (rule.branches) {
    for (const branch of rule.branches) {
      if (branch.sourceIds) for (const id of branch.sourceIds) ids.add(id)
    }
  }
  return [...ids]
}

export function isNewsEventRule(rule: ScheduleRule): boolean {
  return rule.kind === 'event' && (rule.event === 'news.arrived' || rule.event === 'channel.posted')
}

export function ruleHasBatchingOrFilters(rule: ScheduleRule): boolean {
  if (rule.kind !== 'event') return false
  if (rule.event === 'news.arrived') return true
  if (rule.event !== 'channel.posted') return false
  return Boolean(
    (rule.minCount && rule.minCount > 1) ||
      (rule.countBy && rule.countBy !== 'total') ||
      (rule.maxWaitSeconds && rule.maxWaitSeconds > 0) ||
      (rule.dedupeBy && rule.dedupeBy !== 'post') ||
      rule.platforms?.length ||
      rule.sourceIds?.length ||
      rule.authors?.length ||
      rule.keywordsAny?.length ||
      rule.keywordsAll?.length ||
      rule.excludeKeywords?.length ||
      rule.hasMedia !== undefined ||
      rule.hasLinks !== undefined,
  )
}

export function matchesNewsCondition(
  condition: NewsEventCondition,
  fact: NewsArrivalFact,
  canonicalizeChannelId: (id: string) => string = (id) => id,
): boolean {
  if (condition.channelIds?.length) {
    const factChannel = canonicalizeChannelId(fact.channelId)
    if (!condition.channelIds.some((id) => canonicalizeChannelId(id) === factChannel)) return false
  }
  if (condition.platforms?.length && !condition.platforms.includes(fact.plugin)) return false
  if (condition.sourceIds?.length && !condition.sourceIds.includes(fact.sourceId)) return false

  if (condition.authors?.length) {
    const candidates = [
      fact.authorName,
      fact.sourceName,
      fact.sourceLocator,
      fact.sourceTargetId,
      fact.authorUrl,
    ]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .flatMap((v) => {
        const lower = v.trim().toLowerCase()
        const norm = normalizeAuthorToken(v)
        return norm && norm !== lower ? [lower, norm] : [lower]
      })
    const matchedAuthor = condition.authors.some((needle) => {
      const lower = needle.trim().toLowerCase()
      const norm = normalizeAuthorToken(needle)
      return candidates.some((cand) => cand === lower || (norm && (cand === norm || cand.includes(norm))))
    })
    if (!matchedAuthor) return false
  }

  if (condition.hasMedia !== undefined && fact.hasMedia !== condition.hasMedia) return false
  if (condition.hasLinks !== undefined && fact.hasLinks !== condition.hasLinks) return false

  if (
    condition.keywordsAny?.length ||
    condition.keywordsAll?.length ||
    condition.excludeKeywords?.length
  ) {
    const haystack = `${fact.title}\n${fact.body}\n${fact.authorName ?? ''}\n${fact.sourceName}`.toLowerCase()
    if (condition.excludeKeywords?.length && condition.excludeKeywords.some((kw) => haystack.includes(kw))) {
      return false
    }
    if (condition.keywordsAll?.length && !condition.keywordsAll.every((kw) => haystack.includes(kw))) {
      return false
    }
    if (condition.keywordsAny?.length && !condition.keywordsAny.some((kw) => haystack.includes(kw))) {
      return false
    }
  }

  return true
}

function buildBucketDescriptor(
  branchIndex: number,
  condition: NewsEventCondition,
  fact: NewsArrivalFact,
): { bucketKey: string; bucketLabel: string; dedupeKey: string } {
  const countBy: NewsCountBy = condition.countBy ?? 'total'
  let bucketKey = `b${branchIndex}:total`
  let bucketLabel = condition.label || 'All matched news'
  if (countBy === 'channel') {
    bucketKey = `b${branchIndex}:channel:${fact.channelId}`
    bucketLabel = fact.channelName || fact.channelId
  } else if (countBy === 'platform') {
    bucketKey = `b${branchIndex}:platform:${fact.plugin}`
    bucketLabel = platformLabel(fact.plugin)
  } else if (countBy === 'source') {
    bucketKey = `b${branchIndex}:source:${fact.sourceId}`
    bucketLabel = fact.authorName || fact.sourceName || fact.sourceId
  }
  const titleKey = condition.dedupeBy === 'title' ? normalizeNewsTitleKey(fact.title, fact.body) : ''
  const dedupeKey = titleKey ? `title:${titleKey}` : `post:${fact.id}`
  return { bucketKey, bucketLabel, dedupeKey }
}

export function matchNewsRule(
  rule: ScheduleRule,
  fact: NewsArrivalFact,
  canonicalizeChannelId: (id: string) => string = (id) => id,
): NewsMatchedBucket[] {
  const normalized = ruleNewsConditions(rule)
  if (!normalized) return []
  if (normalized.matchMode === 'pool') {
    const matched = normalized.branches.some((cond) => matchesNewsCondition(cond, fact, canonicalizeChannelId))
    if (!matched) return []
    const poolCond: NewsEventCondition = {
      label: normalized.poolConfig?.label || 'Combined news pool',
      countBy: normalized.poolConfig?.countBy ?? 'total',
      dedupeBy: normalized.poolConfig?.dedupeBy ?? 'post',
    }
    const desc = buildBucketDescriptor(0, poolCond, fact)
    return [
      {
        branchIndex: 0,
        ...(poolCond.label ? { branchLabel: poolCond.label } : {}),
        bucketKey: 'pool:' + desc.bucketKey.slice(desc.bucketKey.indexOf(':') + 1),
        bucketLabel: desc.bucketLabel,
        dedupeKey: desc.dedupeKey,
      },
    ]
  }
  const matches: NewsMatchedBucket[] = []
  for (let i = 0; i < normalized.branches.length; i++) {
    const cond = normalized.branches[i]
    if (!matchesNewsCondition(cond, fact, canonicalizeChannelId)) continue
    const desc = buildBucketDescriptor(i, cond, fact)
    matches.push({
      branchIndex: i,
      ...(cond.label ? { branchLabel: cond.label } : {}),
      ...desc,
    })
  }
  return matches
}

/** Bound pending news events fairly by evicting oldest entries from the largest bucket first so quiet resonance branches are never starved. */
export function prunePendingEventsFairly(
  pendingEvents: ScheduleEvent[],
  maxPending: number,
  rule: ScheduleRule,
): ScheduleEvent[] {
  if (pendingEvents.length <= maxPending) return pendingEvents
  const list = [...pendingEvents]
  while (list.length > maxPending) {
    const counts = new Map<string, number>()
    for (const ev of list) {
      for (const b of extractEventBuckets(ev, rule)) {
        counts.set(b.bucketKey, (counts.get(b.bucketKey) ?? 0) + 1)
      }
    }
    let largestKey = ''
    let largestCount = -1
    for (const [k, c] of counts) {
      if (c > largestCount) {
        largestCount = c
        largestKey = k
      }
    }
    const dropIdx = largestKey
      ? list.findIndex((ev) => extractEventBuckets(ev, rule).some((b) => b.bucketKey === largestKey))
      : 0
    list.splice(dropIdx >= 0 ? dropIdx : 0, 1)
  }
  return list
}

export function extractEventBuckets(event: ScheduleEvent, fallbackRule?: ScheduleRule): NewsMatchedBucket[] {
  if (Array.isArray(event.matchedBuckets) && event.matchedBuckets.length) {
    return event.matchedBuckets
  }
  // Backward-compatible fallback for legacy persisted channel.posted pendingEvents without matchedBuckets.
  const countBy = (fallbackRule?.kind === 'event' ? fallbackRule.countBy : undefined) ?? 'total'
  if (countBy === 'channel' && event.channelId) {
    return [{ branchIndex: 0, bucketKey: `b0:channel:${event.channelId}`, bucketLabel: event.channelId, dedupeKey: `post:${event.id}` }]
  }
  if (countBy === 'source' && event.sourceId) {
    return [{ branchIndex: 0, bucketKey: `b0:source:${event.sourceId}`, bucketLabel: event.authorName || event.sourceId, dedupeKey: `post:${event.id}` }]
  }
  if (countBy === 'platform' && event.platform) {
    return [{ branchIndex: 0, bucketKey: `b0:platform:${event.platform}`, bucketLabel: platformLabel(event.platform), dedupeKey: `post:${event.id}` }]
  }
  return [{ branchIndex: 0, bucketKey: 'b0:total', bucketLabel: 'All matched news', dedupeKey: `post:${event.id}` }]
}

export function filterNewBucketsAgainstPending(
  pendingEvents: ScheduleEvent[],
  candidateBuckets: NewsMatchedBucket[],
  rule: ScheduleRule,
): NewsMatchedBucket[] {
  if (!candidateBuckets.length) return []
  const seenByBucket = new Map<string, Set<string>>()
  for (const existing of pendingEvents) {
    for (const bucket of extractEventBuckets(existing, rule)) {
      let set = seenByBucket.get(bucket.bucketKey)
      if (!set) {
        set = new Set()
        seenByBucket.set(bucket.bucketKey, set)
      }
      set.add(bucket.dedupeKey)
    }
  }
  return candidateBuckets.filter((bucket) => {
    const set = seenByBucket.get(bucket.bucketKey)
    return !set || !set.has(bucket.dedupeKey)
  })
}

type BucketState = {
  branchIndex: number
  branchLabel?: string
  bucketKey: string
  bucketLabel: string
  target: number
  maxWaitSeconds?: number
  events: ScheduleEvent[]
  oldestMs: number
  ready: boolean
  reason: 'threshold' | 'maxWait' | null
}

function collectBucketStates(
  pendingEvents: ScheduleEvent[],
  rule: ScheduleRule,
  now: number,
): { matchMode: NewsMatchMode; branches: NewsEventCondition[]; buckets: BucketState[]; globalMaxWaitSeconds?: number } {
  const normalized = ruleNewsConditions(rule)
  if (!normalized) return { matchMode: 'any', branches: [], buckets: [] }
  const map = new Map<string, BucketState>()
  for (const event of pendingEvents) {
    const receivedMs = typeof event.receivedAt === 'number' && Number.isFinite(event.receivedAt) ? event.receivedAt : now
    for (const b of extractEventBuckets(event, rule)) {
      const isPool = normalized.matchMode === 'pool'
      const cond = isPool ? normalized.poolConfig : normalized.branches[b.branchIndex]
      if (!isPool && !cond) continue
      let state = map.get(b.bucketKey)
      if (!state) {
        state = {
          branchIndex: b.branchIndex,
          branchLabel: b.branchLabel ?? cond?.label,
          bucketKey: b.bucketKey,
          bucketLabel: b.bucketLabel,
          target: cond?.minCount ?? 1,
          maxWaitSeconds: cond?.maxWaitSeconds,
          events: [],
          oldestMs: receivedMs,
          ready: false,
          reason: null,
        }
        map.set(b.bucketKey, state)
      }
      state.events.push(event)
      if (receivedMs < state.oldestMs) state.oldestMs = receivedMs
    }
  }
  for (const state of map.values()) {
    if (state.events.length >= state.target) {
      state.ready = true
      state.reason = 'threshold'
    } else if (state.maxWaitSeconds && state.maxWaitSeconds > 0 && now - state.oldestMs >= state.maxWaitSeconds * 1000) {
      state.ready = true
      state.reason = 'maxWait'
    }
  }
  return {
    matchMode: normalized.matchMode,
    branches: normalized.branches,
    buckets: [...map.values()],
    globalMaxWaitSeconds: normalized.maxWaitSeconds,
  }
}

export function selectReadyNewsBatch(
  job: Pick<ScheduledJob, 'rule' | 'pendingEvents'>,
  now = Date.now(),
  maxBatchSize = 100,
): ReadyNewsBatch | null {
  const pending = job.pendingEvents ?? []
  if (!pending.length) return null
  const { matchMode, branches, buckets, globalMaxWaitSeconds } = collectBucketStates(pending, job.rule, now)
  if (!branches.length || !buckets.length) return null

  if (matchMode === 'all') {
    // AND resonance: EVERY branch must have at least one ready bucket (or all branches have >=1 post and global maxWaitSeconds expired).
    const chosenByBranch: BucketState[] = []
    let allHaveAtLeastOne = true
    let oldestAcrossBranches = Infinity
    for (let i = 0; i < branches.length; i++) {
      const branchBuckets = buckets.filter((b) => b.branchIndex === i)
      const readyBucket = branchBuckets
        .filter((b) => b.ready)
        .sort((a, b) => a.oldestMs - b.oldestMs)[0]
      if (readyBucket) {
        chosenByBranch.push(readyBucket)
        if (readyBucket.oldestMs < oldestAcrossBranches) oldestAcrossBranches = readyBucket.oldestMs
      } else {
        const largest = branchBuckets.sort((a, b) => b.events.length - a.events.length || a.oldestMs - b.oldestMs)[0]
        if (!largest || !largest.events.length) {
          allHaveAtLeastOne = false
          break
        }
        chosenByBranch.push(largest)
        if (largest.oldestMs < oldestAcrossBranches) oldestAcrossBranches = largest.oldestMs
      }
    }
    if (!allHaveAtLeastOne || chosenByBranch.length !== branches.length) return null
    const allReady = chosenByBranch.every((b) => b.ready)
    const timedOut =
      !allReady &&
      Boolean(globalMaxWaitSeconds && globalMaxWaitSeconds > 0 && now - oldestAcrossBranches >= globalMaxWaitSeconds * 1000)
    if (!allReady && !timedOut) return null

    // Fair-share selection across all resonance branches so a high-volume branch never crowds out other branches at maxBatchSize.
    const selectedIdSet = new Set<string>()
    const selected: ScheduleEvent[] = []
    const cursors = chosenByBranch.map(() => 0)
    let progressed = true
    while (selected.length < maxBatchSize && progressed) {
      progressed = false
      for (let i = 0; i < chosenByBranch.length && selected.length < maxBatchSize; i++) {
        const list = chosenByBranch[i].events
        while (cursors[i] < list.length && selectedIdSet.has(list[cursors[i]].id)) {
          cursors[i]++
        }
        if (cursors[i] < list.length) {
          const ev = list[cursors[i]++]
          selectedIdSet.add(ev.id)
          selected.push(ev)
          progressed = true
        }
      }
    }
    // Preserve original arrival order for the selected batch.
    const orderedSelected = pending.filter((ev) => selectedIdSet.has(ev.id))
    const remaining = pending.filter((ev) => !selectedIdSet.has(ev.id))
    const parts = chosenByBranch.map((b) => `${b.branchLabel || b.bucketLabel} (${b.events.length}/${b.target})`)
    return {
      events: orderedSelected,
      remaining,
      summary: `Cross-source resonance matched: ${parts.join(' AND ')}`,
      matchedBuckets: chosenByBranch.map((b) => b.bucketKey),
    }
  }

  // Single-condition or OR ('any'): pick the earliest ready bucket (preferring threshold-met over maxWait, then oldest waiting).
  const readyBuckets = buckets
    .filter((b) => b.ready)
    .sort((a, b) => {
      if (a.reason !== b.reason) return a.reason === 'threshold' ? -1 : 1
      return a.oldestMs - b.oldestMs
    })
  if (!readyBuckets.length) return null

  const winner = readyBuckets[0]
  const winnerSlice = winner.events.slice(0, maxBatchSize)
  const winnerIdSet = new Set(winnerSlice.map((ev) => ev.id))
  const remaining = pending.filter((ev) => !winnerIdSet.has(ev.id))
  const label = winner.branchLabel ? `${winner.branchLabel} · ${winner.bucketLabel}` : winner.bucketLabel
  const reasonText =
    winner.reason === 'maxWait'
      ? `${label} flushed ${winnerSlice.length} post(s) after ${winner.maxWaitSeconds}s wait`
      : `${label} reached ${winnerSlice.length}/${winner.target} new post(s)`

  return {
    events: winnerSlice,
    remaining,
    summary: reasonText,
    matchedBuckets: [winner.bucketKey],
  }
}

export function computeEventProgress(
  job: Pick<ScheduledJob, 'rule' | 'pendingEvents' | 'eventClaims'>,
  now = Date.now(),
): EventProgressSummary | null {
  if (job.rule.kind !== 'event') return null
  const lastClaim = job.eventClaims?.at(-1)
  const cooldownMs = Math.max(0, (job.rule.cooldownSeconds ?? 0) * 1000)
  const cooldownRemainingMs = lastClaim ? Math.max(0, Date.parse(lastClaim.at) + cooldownMs - now) : 0
  const pending = job.pendingEvents ?? []

  if (!isNewsEventRule(job.rule)) {
    return {
      pendingTotal: pending.length,
      matchMode: 'any',
      buckets: pending.length
        ? [
            {
              key: 'default',
              label: job.rule.event,
              count: pending.length,
              target: 1,
              branchIndex: 0,
              ready: true,
            },
          ]
        : [],
      cooldownRemainingSeconds: Math.ceil(cooldownRemainingMs / 1000),
      nextFlushAt: null,
    }
  }

  const { matchMode, branches, buckets, globalMaxWaitSeconds } = collectBucketStates(pending, job.rule, now)
  const outBuckets: EventBucketProgress[] = buckets.map((b) => ({
    key: b.bucketKey,
    label: b.bucketLabel,
    count: b.events.length,
    target: b.target,
    branchIndex: b.branchIndex,
    ...(b.branchLabel ? { branchLabel: b.branchLabel } : {}),
    oldestAt: new Date(b.oldestMs).toISOString(),
    ...(b.maxWaitSeconds ? { maxWaitSeconds: b.maxWaitSeconds } : {}),
    ready: b.ready,
  }))

  // Ensure every configured branch is visible in progress even when 0 posts have arrived yet.
  for (let i = 0; i < branches.length; i++) {
    if (!outBuckets.some((b) => b.branchIndex === i)) {
      const cond = branches[i]
      outBuckets.push({
        key: `b${i}:idle`,
        label: cond.label || (cond.countBy === 'channel' ? 'Per channel' : cond.countBy === 'platform' ? 'Per platform' : cond.countBy === 'source' ? 'Per author' : 'Matched news'),
        count: 0,
        target: cond.minCount ?? 1,
        branchIndex: i,
        ...(cond.label ? { branchLabel: cond.label } : {}),
        ...(cond.maxWaitSeconds ? { maxWaitSeconds: cond.maxWaitSeconds } : {}),
        ready: false,
      })
    }
  }

  let earliestFlushMs = Infinity
  for (const b of buckets) {
    const wait = b.maxWaitSeconds ?? (matchMode === 'all' ? globalMaxWaitSeconds : undefined)
    if (wait && wait > 0 && b.events.length > 0 && !b.ready) {
      const flushAt = b.oldestMs + wait * 1000
      if (flushAt < earliestFlushMs) earliestFlushMs = flushAt
    }
  }

  return {
    pendingTotal: pending.length,
    matchMode,
    buckets: outBuckets,
    cooldownRemainingSeconds: Math.ceil(cooldownRemainingMs / 1000),
    nextFlushAt: Number.isFinite(earliestFlushMs) ? new Date(earliestFlushMs).toISOString() : null,
  }
}

export function describeNewsCondition(
  cond: NewsEventCondition,
  options: {
    isZh?: boolean
    channelNames?: Record<string, string>
    sourceNames?: Record<string, string>
  } = {},
): string {
  const zh = Boolean(options.isZh)
  const parts: string[] = []
  if (cond.platforms?.length) {
    parts.push(cond.platforms.map((p) => platformLabel(p, zh)).join('/'))
  }
  if (cond.channelIds?.length) {
    const names = cond.channelIds.map((id) => options.channelNames?.[id] || id)
    parts.push(zh ? `频道「${names.join('、')}」` : `channel ${names.join(', ')}`)
  }
  if (cond.sourceIds?.length) {
    const names = cond.sourceIds.map((id) => options.sourceNames?.[id] || id)
    parts.push(zh ? `订阅源「${names.join('、')}」` : `source ${names.join(', ')}`)
  }
  if (cond.authors?.length) {
    parts.push(zh ? `博主 ${cond.authors.join(' / ')}` : `author ${cond.authors.join(' / ')}`)
  }
  if (!parts.length) {
    parts.push(zh ? '全部授权新闻' : 'all authorized news')
  }
  if (cond.keywordsAll?.length) {
    parts.push(zh ? `必含[${cond.keywordsAll.join('+')}]` : `all:[${cond.keywordsAll.join('+')}]`)
  }
  if (cond.keywordsAny?.length) {
    parts.push(zh ? `含关键词[${cond.keywordsAny.join('|')}]` : `any:[${cond.keywordsAny.join('|')}]`)
  }
  if (cond.excludeKeywords?.length) {
    parts.push(zh ? `排除[${cond.excludeKeywords.join(',')}]` : `not:[${cond.excludeKeywords.join(',')}]`)
  }
  if (cond.hasMedia === true) parts.push(zh ? '含图片' : 'with media')
  if (cond.hasLinks === true) parts.push(zh ? '含链接' : 'with links')

  const n = cond.minCount ?? 1
  const countBy = cond.countBy ?? 'total'
  let threshold: string
  if (countBy === 'channel') {
    threshold = zh ? `每频道新增满 ${n} 条` : `every ${n} new per channel`
  } else if (countBy === 'platform') {
    threshold = zh ? `每平台新增满 ${n} 条` : `every ${n} new per platform`
  } else if (countBy === 'source') {
    threshold = zh ? `每博主新增满 ${n} 条` : `every ${n} new per author`
  } else {
    threshold = n === 1 ? (zh ? '有新动态即刻唤醒' : 'on every new post') : zh ? `累计新增满 ${n} 条` : `every ${n} new posts`
  }
  if (cond.maxWaitSeconds && cond.maxWaitSeconds > 0 && n > 1) {
    threshold += zh ? `（或等待 ${cond.maxWaitSeconds}s 兜底）` : ` (or ${cond.maxWaitSeconds}s flush)`
  }
  if (cond.dedupeBy === 'title') {
    threshold += zh ? '·标题去重' : ' · title dedupe'
  }
  return cond.label ? `${cond.label}: ${parts.join(' · ')} · ${threshold}` : `${parts.join(' · ')} · ${threshold}`
}

export function describeNewsEventRule(
  rule: ScheduleRule,
  options: {
    isZh?: boolean
    channelNames?: Record<string, string>
    sourceNames?: Record<string, string>
  } = {},
): string {
  const zh = Boolean(options.isZh)
  const normalized = ruleNewsConditions(rule)
  if (!normalized) return ''
  const rendered = normalized.branches.map((branch) => describeNewsCondition(branch, options))
  if (rendered.length === 1) return rendered[0]
  const joiner = normalized.matchMode === 'all' ? (zh ? ' 且(共振) ' : ' AND ') : zh ? ' 或 ' : ' OR '
  return rendered.join(joiner)
}
