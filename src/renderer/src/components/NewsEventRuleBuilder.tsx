import { useMemo, useState } from 'react'
import {
  CHANNEL_PLATFORM_NAMES,
  CHANNEL_PLUGINS,
  type ChannelPlugin,
  type ChannelRecord,
  type ChannelSource,
} from '../../../shared/channels'
import {
  NEWS_MAX_BRANCHES,
  computeEventProgress,
  describeNewsEventRule,
  ruleNewsConditions,
  type NewsCountBy,
  type NewsDedupeBy,
  type NewsEventCondition,
  type NewsMatchMode,
} from '../../../shared/news-events'
import type { ScheduleRule, ScheduledJob } from '../../../shared/scheduler'
import { interfaceLocale } from '../i18n'
import { Icon } from './Icon'
import '../styles/news-event-builder.css'

export type NewsConditionDraft = {
  label: string
  channelIds: string[]
  platforms: ChannelPlugin[]
  sourceIds: string[]
  authorsText: string
  keywordsAnyText: string
  keywordsAllText: string
  excludeKeywordsText: string
  hasMedia: 'any' | 'yes' | 'no'
  hasLinks: 'any' | 'yes' | 'no'
  minCount: string
  countBy: NewsCountBy
  maxWaitSeconds: string
  dedupeBy: NewsDedupeBy
}

export type NewsEventRuleDraft = {
  multiBranch: boolean
  matchMode: NewsMatchMode
  globalMaxWaitSeconds: string
  branches: NewsConditionDraft[]
}

export function emptyNewsConditionDraft(overrides: Partial<NewsConditionDraft> = {}): NewsConditionDraft {
  return {
    label: '',
    channelIds: [],
    platforms: [],
    sourceIds: [],
    authorsText: '',
    keywordsAnyText: '',
    keywordsAllText: '',
    excludeKeywordsText: '',
    hasMedia: 'any',
    hasLinks: 'any',
    minCount: '1',
    countBy: 'total',
    maxWaitSeconds: '',
    dedupeBy: 'post',
    ...overrides,
  }
}

export function conditionToDraft(cond?: NewsEventCondition | null): NewsConditionDraft {
  if (!cond) return emptyNewsConditionDraft()
  return {
    label: cond.label ?? '',
    channelIds: cond.channelIds ? [...cond.channelIds] : [],
    platforms: cond.platforms ? [...cond.platforms] : [],
    sourceIds: cond.sourceIds ? [...cond.sourceIds] : [],
    authorsText: cond.authors?.join(', ') ?? '',
    keywordsAnyText: cond.keywordsAny?.join(', ') ?? '',
    keywordsAllText: cond.keywordsAll?.join(', ') ?? '',
    excludeKeywordsText: cond.excludeKeywords?.join(', ') ?? '',
    hasMedia: cond.hasMedia === true ? 'yes' : cond.hasMedia === false ? 'no' : 'any',
    hasLinks: cond.hasLinks === true ? 'yes' : cond.hasLinks === false ? 'no' : 'any',
    minCount: String(cond.minCount ?? 1),
    countBy: cond.countBy ?? 'total',
    maxWaitSeconds: cond.maxWaitSeconds ? String(cond.maxWaitSeconds) : '',
    dedupeBy: cond.dedupeBy ?? 'post',
  }
}

export function ruleToNewsDraft(rule?: ScheduleRule | null): NewsEventRuleDraft {
  if (!rule || rule.kind !== 'event') {
    return {
      multiBranch: false,
      matchMode: 'any',
      globalMaxWaitSeconds: '',
      branches: [emptyNewsConditionDraft()],
    }
  }
  const normalized = ruleNewsConditions(rule)
  if (!normalized || !normalized.branches.length) {
    return {
      multiBranch: false,
      matchMode: 'any',
      globalMaxWaitSeconds: '',
      branches: [emptyNewsConditionDraft()],
    }
  }
  const isMulti = Boolean(rule.event === 'news.arrived' && (rule.branches?.length || rule.matchMode === 'all'))
  return {
    multiBranch: isMulti,
    matchMode: normalized.matchMode,
    globalMaxWaitSeconds: normalized.maxWaitSeconds ? String(normalized.maxWaitSeconds) : '',
    branches: normalized.branches.map(conditionToDraft),
  }
}

function splitList(text: string): string[] {
  return text
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export function draftToNewsCondition(
  draft: NewsConditionDraft,
  options: { allowChannelIds?: boolean } = {},
): NewsEventCondition {
  const out: NewsEventCondition = {}
  if (draft.label.trim()) out.label = draft.label.trim()
  if (options.allowChannelIds !== false && draft.channelIds.length) out.channelIds = [...draft.channelIds]
  if (draft.platforms.length) out.platforms = [...draft.platforms]
  if (draft.sourceIds.length) out.sourceIds = [...draft.sourceIds]
  const authors = splitList(draft.authorsText)
  if (authors.length) out.authors = authors
  const kwAny = splitList(draft.keywordsAnyText)
  if (kwAny.length) out.keywordsAny = kwAny
  const kwAll = splitList(draft.keywordsAllText)
  if (kwAll.length) out.keywordsAll = kwAll
  const kwEx = splitList(draft.excludeKeywordsText)
  if (kwEx.length) out.excludeKeywords = kwEx
  if (draft.hasMedia !== 'any') out.hasMedia = draft.hasMedia === 'yes'
  if (draft.hasLinks !== 'any') out.hasLinks = draft.hasLinks === 'yes'
  const minCountRaw = draft.minCount.trim()
  if (minCountRaw) {
    const minCount = Number(minCountRaw)
    if (minCount !== 1) out.minCount = minCount as number
  } else {
    out.minCount = NaN as number
  }
  if (draft.countBy && draft.countBy !== 'total') out.countBy = draft.countBy
  const maxWaitRaw = draft.maxWaitSeconds.trim()
  if (maxWaitRaw) {
    const maxWait = Number(maxWaitRaw)
    if (maxWait !== 0) out.maxWaitSeconds = maxWait as number
  }
  if (draft.dedupeBy && draft.dedupeBy !== 'post') out.dedupeBy = draft.dedupeBy
  return out
}

export function pruneNewsDraftAccess(
  draft: NewsEventRuleDraft,
  allowedChannelIds: Set<string>,
  allowedSourceIds: Set<string>,
): NewsEventRuleDraft {
  return {
    ...draft,
    branches: draft.branches.map((branch) => ({
      ...branch,
      channelIds: branch.channelIds.filter((id) => allowedChannelIds.has(id)),
      sourceIds: branch.sourceIds.filter((id) => allowedSourceIds.has(id)),
    })),
  }
}

export function buildNewsEventRulePayload(
  eventType: 'news.arrived' | 'channel.posted',
  draft: NewsEventRuleDraft,
  cooldownSeconds: number,
  singleChannelId?: string,
): Record<string, any> {
  if (eventType === 'channel.posted') {
    const cond = draftToNewsCondition(draft.branches[0] ?? emptyNewsConditionDraft(), { allowChannelIds: false })
    if (cond.countBy && cond.countBy !== 'total' && cond.countBy !== 'source') {
      delete cond.countBy
    }
    return {
      kind: 'event',
      event: 'channel.posted',
      channelId: singleChannelId ?? '',
      cooldownSeconds,
      ...cond,
    }
  }
  if (draft.multiBranch) {
    const maxWaitRaw = draft.globalMaxWaitSeconds.trim()
    const maxWait = maxWaitRaw ? Number(maxWaitRaw) : 0
    return {
      kind: 'event',
      event: 'news.arrived',
      matchMode: draft.matchMode,
      branches: draft.branches.map((b) => draftToNewsCondition(b, { allowChannelIds: true })),
      ...(maxWaitRaw && maxWait !== 0 ? { maxWaitSeconds: maxWait } : {}),
      cooldownSeconds,
    }
  }
  const single = draftToNewsCondition(draft.branches[0] ?? emptyNewsConditionDraft(), { allowChannelIds: true })
  return {
    kind: 'event',
    event: 'news.arrived',
    cooldownSeconds,
    ...single,
  }
}

type Props = {
  eventType: 'news.arrived' | 'channel.posted'
  draft: NewsEventRuleDraft
  onChange: (next: NewsEventRuleDraft) => void
  onSuggestCooldown?: (seconds: string) => void
  channels: ChannelRecord[]
  sources: ChannelSource[]
  singleChannelId?: string
  job?: ScheduledJob
}

export function NewsEventRuleBuilder({
  eventType,
  draft,
  onChange,
  onSuggestCooldown,
  channels,
  sources,
  singleChannelId,
  job,
}: Props) {
  const isZh = interfaceLocale().startsWith('zh')
  const lt = (en: string, zh: string) => (isZh ? zh : en)
  const isMultiCapable = eventType === 'news.arrived'
  const [expandedSources, setExpandedSources] = useState<Record<number, boolean>>({})

  const channelNames = useMemo(
    () => Object.fromEntries(channels.map((c) => [c.id, c.name])),
    [channels],
  )
  const sourceNames = useMemo(
    () => Object.fromEntries(sources.map((s) => [s.id, s.name])),
    [sources],
  )

  const previewRule = useMemo(
    () => buildNewsEventRulePayload(eventType, draft, 60, singleChannelId) as ScheduleRule,
    [eventType, draft, singleChannelId],
  )
  const naturalSummary = useMemo(
    () => describeNewsEventRule(previewRule, { isZh, channelNames, sourceNames }),
    [previewRule, isZh, channelNames, sourceNames],
  )

  const liveProgress = useMemo(() => (job ? computeEventProgress(job) : null), [job])

  const updateBranch = (index: number, patch: Partial<NewsConditionDraft>) => {
    const nextBranches = draft.branches.map((branch, idx) => (idx === index ? { ...branch, ...patch } : branch))
    onChange({ ...draft, branches: nextBranches })
  }

  const toggleItem = <T extends string>(list: T[], value: T): T[] =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value]

  const applyPreset = (presetId: string) => {
    if (presetId === 'global-count') {
      onChange({
        multiBranch: false,
        matchMode: 'any',
        globalMaxWaitSeconds: '',
        branches: [emptyNewsConditionDraft({ minCount: '10', countBy: 'total', dedupeBy: 'title' })],
      })
      onSuggestCooldown?.('60')
    } else if (presetId === 'per-channel') {
      onChange({
        multiBranch: false,
        matchMode: 'any',
        globalMaxWaitSeconds: '',
        branches: [emptyNewsConditionDraft({ minCount: '5', countBy: 'channel' })],
      })
      onSuggestCooldown?.('30')
    } else if (presetId === 'author-realtime') {
      const firstSource = sources[0]
      onChange({
        multiBranch: false,
        matchMode: 'any',
        globalMaxWaitSeconds: '',
        branches: [
          emptyNewsConditionDraft({
            platforms: firstSource ? [firstSource.plugin] : ['x'],
            sourceIds: firstSource ? [firstSource.id] : [],
            minCount: '1',
            countBy: 'source',
          }),
        ],
      })
      onSuggestCooldown?.('0')
    } else if (presetId === 'keyword-alert') {
      onChange({
        multiBranch: false,
        matchMode: 'any',
        globalMaxWaitSeconds: '',
        branches: [
          emptyNewsConditionDraft({
            keywordsAnyText: isZh ? '突破, 发布, 融资, 开源' : 'breaking, launch, release, open-source',
            minCount: '1',
            countBy: 'total',
          }),
        ],
      })
      onSuggestCooldown?.('30')
    } else if (presetId === 'radar-or') {
      const firstSource = sources[0]
      onChange({
        multiBranch: true,
        matchMode: 'any',
        globalMaxWaitSeconds: '',
        branches: [
          emptyNewsConditionDraft({
            label: lt('VIP Author Instant Push', '核心博主秒推'),
            platforms: firstSource ? [firstSource.plugin] : ['x'],
            sourceIds: firstSource ? [firstSource.id] : [],
            minCount: '1',
            countBy: 'source',
          }),
          emptyNewsConditionDraft({
            label: lt('Per-Channel Batch Digest', '单频道满额汇总'),
            minCount: '10',
            countBy: 'channel',
            maxWaitSeconds: '1800',
          }),
        ],
      })
      onSuggestCooldown?.('15')
    } else if (presetId === 'resonance-and') {
      onChange({
        multiBranch: true,
        matchMode: 'all',
        globalMaxWaitSeconds: '3600',
        branches: [
          emptyNewsConditionDraft({
            label: lt('X Signal', 'X 平台信号'),
            platforms: ['x'],
            minCount: '2',
            countBy: 'platform',
          }),
          emptyNewsConditionDraft({
            label: lt('Telegram Confirmation', 'Telegram 交叉印证'),
            platforms: ['telegram'],
            minCount: '2',
            countBy: 'platform',
          }),
        ],
      })
      onSuggestCooldown?.('60')
    }
  }

  const visibleBranches = draft.multiBranch && isMultiCapable ? draft.branches : [draft.branches[0] ?? emptyNewsConditionDraft()]

  return (
    <div className="news-event-builder" data-news-event-builder="true">
      {isMultiCapable && (
        <div className="news-event-presets">
          <span className="news-event-section-label">
            {lt('Quick real-time event templates', '爆款事件驱动场景（一键套用）')}
          </span>
          <div className="news-event-preset-grid">
            <button type="button" className="news-event-preset-btn" data-news-preset="global-count" onClick={() => applyPreset('global-count')}>
              <strong>{lt('Global Total +N', '全库累计满 N 条')}</strong>
              <small>{lt('Wake every 10 new posts across all feeds', '全网每新增 10 条汇总唤醒')}</small>
            </button>
            <button type="button" className="news-event-preset-btn" data-news-preset="per-channel" onClick={() => applyPreset('per-channel')}>
              <strong>{lt('Per-Channel +N', '每频道满 N 条独立触发')}</strong>
              <small>{lt('Each channel counts independently', '各频道互不干扰，满 5 条即推')}</small>
            </button>
            <button type="button" className="news-event-preset-btn" data-news-preset="author-realtime" onClick={() => applyPreset('author-realtime')}>
              <strong>{lt('Platform + Author Push', '指定平台/博主秒推')}</strong>
              <small>{lt('Wake instantly when a VIP posts', '关注的大 V 一发文立刻唤醒')}</small>
            </button>
            <button type="button" className="news-event-preset-btn" data-news-preset="keyword-alert" onClick={() => applyPreset('keyword-alert')}>
              <strong>{lt('Breaking Keywords', '突发关键词警报')}</strong>
              <small>{lt('Filter noise, wake on key topics', '精准降噪，命中关键词即触发')}</small>
            </button>
            <button type="button" className="news-event-preset-btn" data-news-preset="radar-or" onClick={() => applyPreset('radar-or')}>
              <strong>{lt('Multi-Branch Radar (OR)', '复合情报雷达 (OR)')}</strong>
              <small>{lt('VIP 1 post OR channel 10 posts', '大V秒推 或 单频道满10条')}</small>
            </button>
            <button type="button" className="news-event-preset-btn" data-news-preset="resonance-and" onClick={() => applyPreset('resonance-and')}>
              <strong>{lt('Cross-Source Resonance (AND)', '跨平台舆情共振 (AND)')}</strong>
              <small>{lt('X + Telegram both surge together', '双平台同时起量才唤醒研判')}</small>
            </button>
          </div>
        </div>
      )}

      {isMultiCapable && (
        <div className="news-event-mode-bar">
          <div className="news-event-segmented" role="group" aria-label={lt('Rule complexity mode', '规则编排模式')}>
            <button
              type="button"
              data-news-mode="single"
              aria-pressed={!draft.multiBranch}
              onClick={() => onChange({ ...draft, multiBranch: false, matchMode: 'any', branches: [draft.branches[0] ?? emptyNewsConditionDraft()] })}
            >
              {lt('Single condition', '单条件规则')}
            </button>
            <button
              type="button"
              data-news-mode="multi-any"
              aria-pressed={draft.multiBranch && draft.matchMode === 'any'}
              onClick={() =>
                onChange({
                  ...draft,
                  multiBranch: true,
                  matchMode: 'any',
                  branches:
                    draft.branches.length >= 2
                      ? draft.branches
                      : [draft.branches[0] ?? emptyNewsConditionDraft(), emptyNewsConditionDraft()],
                })
              }
            >
              {lt('Multi-branch (OR)', '多分支满足其一 (OR)')}
            </button>
            <button
              type="button"
              data-news-mode="multi-all"
              aria-pressed={draft.multiBranch && draft.matchMode === 'all'}
              onClick={() =>
                onChange({
                  ...draft,
                  multiBranch: true,
                  matchMode: 'all',
                  branches:
                    draft.branches.length >= 2
                      ? draft.branches
                      : [draft.branches[0] ?? emptyNewsConditionDraft(), emptyNewsConditionDraft()],
                })
              }
            >
              {lt('Resonance (AND)', '跨源共振全满足 (AND)')}
            </button>
          </div>
          {draft.multiBranch && draft.matchMode === 'all' && (
            <label className="news-event-field" style={{ maxWidth: 200 }}>
              <span>{lt('Resonance flush window (sec)', '共振最长等待兜底 (秒)')}</span>
              <input
                type="number"
                min={0}
                max={86400}
                placeholder={lt('0 = strict AND', '0 = 严格等待全部达标')}
                value={draft.globalMaxWaitSeconds}
                onChange={(e) => onChange({ ...draft, globalMaxWaitSeconds: e.target.value })}
              />
            </label>
          )}
        </div>
      )}

      <div className="news-event-branch-list">
        {visibleBranches.map((branch, idx) => {
          const matchingSources = sources.filter((src) => {
            if (singleChannelId && src.channelId !== singleChannelId) return false
            if (branch.channelIds.length && !branch.channelIds.includes(src.channelId)) return false
            if (branch.platforms.length && !branch.platforms.includes(src.plugin)) return false
            return src.plugin !== 'employee'
          })

          return (
            <div key={idx} className="news-event-branch-card" data-news-branch={idx}>
              {draft.multiBranch && isMultiCapable && (
                <div className="news-event-branch-head">
                  <span className="news-event-branch-index">
                    {draft.matchMode === 'all' ? `AND #${idx + 1}` : `OR #${idx + 1}`}
                  </span>
                  <input
                    className="news-event-branch-label-input"
                    aria-label={lt('Branch label', '分支名称')}
                    maxLength={80}
                    placeholder={lt('Branch label (e.g. VIP Author Push)', '分支名称（如：X 核心大V秒推）')}
                    value={branch.label}
                    onChange={(e) => updateBranch(idx, { label: e.target.value })}
                  />
                  {draft.branches.length > (draft.matchMode === 'all' ? 2 : 1) && (
                    <button
                      type="button"
                      className="news-event-chip"
                      aria-label={lt('Remove branch', '移除此分支')}
                      onClick={() =>
                        onChange({
                          ...draft,
                          branches: draft.branches.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      <Icon name="close" />
                    </button>
                  )}
                </div>
              )}

              <div className="news-event-grid-3">
                <label className="news-event-field">
                  <span>{lt('Trigger every N new posts', '新增满 N 条触发')}</span>
                  <input
                    data-news-min-count={idx}
                    aria-label={lt('Trigger every N new posts', '新增满 N 条触发')}
                    type="number"
                    min={1}
                    max={500}
                    value={branch.minCount}
                    onChange={(e) => updateBranch(idx, { minCount: e.target.value })}
                  />
                </label>

                <label className="news-event-field">
                  <span>{lt('Count dimension', '计数维度')}</span>
                  <select
                    data-news-count-by={idx}
                    aria-label={lt('Count dimension', '计数维度')}
                    value={branch.countBy}
                    onChange={(e) => updateBranch(idx, { countBy: e.target.value as NewsCountBy })}
                  >
                    <option value="total">{lt('Global sum (all matched)', '总数合并计数')}</option>
                    {isMultiCapable && (
                      <option value="channel">{lt('Per channel independently', '每个频道独立计数')}</option>
                    )}
                    {isMultiCapable && (
                      <option value="platform">{lt('Per platform independently', '每个平台独立计数')}</option>
                    )}
                    <option value="source">{lt('Per author / source independently', '每个博主独立计数')}</option>
                  </select>
                </label>

                <label className="news-event-field">
                  <span>{lt('Max wait flush (sec, optional)', '超时兜底唤醒 (秒，可选)')}</span>
                  <input
                    data-news-max-wait={idx}
                    aria-label={lt('Max wait flush seconds', '超时兜底唤醒秒数')}
                    type="number"
                    min={0}
                    max={86400}
                    placeholder={lt('0 = wait for N', '0 = 严格满 N 条')}
                    value={branch.maxWaitSeconds}
                    onChange={(e) => updateBranch(idx, { maxWaitSeconds: e.target.value })}
                  />
                </label>
              </div>

              {isMultiCapable && (
                <div className="news-event-chip-group">
                  <span className="news-event-section-label">
                    {lt('Platforms (empty = all platforms)', '监听平台（不选 = 全部平台）')}
                  </span>
                  <div className="news-event-chips">
                    {CHANNEL_PLUGINS.map((plugin) => (
                      <button
                        key={plugin}
                        type="button"
                        className="news-event-chip"
                        data-news-platform={plugin}
                        aria-pressed={branch.platforms.includes(plugin)}
                        onClick={() => updateBranch(idx, { platforms: toggleItem(branch.platforms, plugin) })}
                      >
                        {CHANNEL_PLATFORM_NAMES[plugin]}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {isMultiCapable && channels.length > 0 && (
                <div className="news-event-chip-group">
                  <span className="news-event-section-label">
                    {lt('Channels (empty = all authorized channels)', '监听频道（不选 = 全部已授权频道）')}
                  </span>
                  <div className="news-event-chips">
                    {channels.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        className="news-event-chip"
                        data-news-channel={ch.id}
                        aria-pressed={branch.channelIds.includes(ch.id)}
                        onClick={() => updateBranch(idx, { channelIds: toggleItem(branch.channelIds, ch.id) })}
                      >
                        {ch.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {matchingSources.length > 0 && (
                <div className="news-event-chip-group">
                  <span className="news-event-section-label">
                    {lt('Followed authors / sources (optional)', '指定订阅源 / 博主（可选）')}
                  </span>
                  <div className="news-event-chips">
                    {(expandedSources[idx] ? matchingSources : matchingSources.slice(0, 24)).map((src) => (
                      <button
                        key={src.id}
                        type="button"
                        className="news-event-chip"
                        data-news-source={src.id}
                        aria-pressed={branch.sourceIds.includes(src.id)}
                        title={`${CHANNEL_PLATFORM_NAMES[src.plugin as keyof typeof CHANNEL_PLATFORM_NAMES] ?? src.plugin} · ${src.locator}`}
                        onClick={() => updateBranch(idx, { sourceIds: toggleItem(branch.sourceIds, src.id) })}
                      >
                        <span>{src.name}</span>
                      </button>
                    ))}
                    {matchingSources.length > 24 && (
                      <button
                        type="button"
                        className="news-event-chip"
                        onClick={() => setExpandedSources((prev) => ({ ...prev, [idx]: !prev[idx] }))}
                      >
                        {expandedSources[idx]
                          ? lt('Show fewer', '收起')
                          : lt(`+${matchingSources.length - 24} more`, `展开其余 ${matchingSources.length - 24} 个`)}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="news-event-grid-2">
                <label className="news-event-field">
                  <span>{lt('Author names / @handles (comma-separated)', '博主名 / @Handle（逗号分隔，支持模糊匹配）')}</span>
                  <input
                    data-news-authors={idx}
                    aria-label={lt('Author names or handles', '博主名或 Handle')}
                    placeholder="@karpathy, Sam Altman, OpenAI"
                    value={branch.authorsText}
                    onChange={(e) => updateBranch(idx, { authorsText: e.target.value })}
                  />
                </label>

                <label className="news-event-field">
                  <span>{lt('Deduplication mode', '跨源去重策略')}</span>
                  <select
                    data-news-dedupe-by={idx}
                    aria-label={lt('Deduplication mode', '跨源去重策略')}
                    value={branch.dedupeBy}
                    onChange={(e) => updateBranch(idx, { dedupeBy: e.target.value as NewsDedupeBy })}
                  >
                    <option value="post">{lt('By unique post ID (default)', '按帖子 ID 去重（默认）')}</option>
                    <option value="title">{lt('By headline (collapse cross-channel reposts)', '按标题跨频道去重（防转载重复计数）')}</option>
                  </select>
                </label>
              </div>

              <div className="news-event-grid-3">
                <label className="news-event-field">
                  <span>{lt('Match ANY keyword', '包含任一关键词')}</span>
                  <input
                    data-news-keywords-any={idx}
                    aria-label={lt('Match any keyword', '包含任一关键词')}
                    placeholder={lt('GPT-5, Blackwell, AI', '算力, 财报, DeepSeek')}
                    value={branch.keywordsAnyText}
                    onChange={(e) => updateBranch(idx, { keywordsAnyText: e.target.value })}
                  />
                </label>
                <label className="news-event-field">
                  <span>{lt('Must match ALL keywords', '必须同时包含')}</span>
                  <input
                    data-news-keywords-all={idx}
                    aria-label={lt('Must match all keywords', '必须同时包含')}
                    placeholder={lt('NVIDIA, earnings', '英伟达, 业绩')}
                    value={branch.keywordsAllText}
                    onChange={(e) => updateBranch(idx, { keywordsAllText: e.target.value })}
                  />
                </label>
                <label className="news-event-field">
                  <span>{lt('Exclude keywords', '排除噪音词')}</span>
                  <input
                    data-news-exclude-keywords={idx}
                    aria-label={lt('Exclude keywords', '排除噪音词')}
                    placeholder={lt('ad, giveaway', '广告, 抽奖, 转发')}
                    value={branch.excludeKeywordsText}
                    onChange={(e) => updateBranch(idx, { excludeKeywordsText: e.target.value })}
                  />
                </label>
              </div>

              <div className="news-event-grid-2">
                <label className="news-event-field">
                  <span>{lt('Images / media filter', '图片 / 媒体过滤')}</span>
                  <select
                    aria-label={lt('Images or media filter', '图片或媒体过滤')}
                    value={branch.hasMedia}
                    onChange={(e) => updateBranch(idx, { hasMedia: e.target.value as 'any' | 'yes' | 'no' })}
                  >
                    <option value="any">{lt('Any (with or without media)', '不限（有无图片皆可）')}</option>
                    <option value="yes">{lt('Only posts with media', '仅匹配含图片/媒体')}</option>
                    <option value="no">{lt('Only text-only posts (no media)', '仅匹配纯文本（无图片）')}</option>
                  </select>
                </label>
                <label className="news-event-field">
                  <span>{lt('External links filter', '外部链接过滤')}</span>
                  <select
                    aria-label={lt('External links filter', '外部链接过滤')}
                    value={branch.hasLinks}
                    onChange={(e) => updateBranch(idx, { hasLinks: e.target.value as 'any' | 'yes' | 'no' })}
                  >
                    <option value="any">{lt('Any (with or without links)', '不限（有无链接皆可）')}</option>
                    <option value="yes">{lt('Only posts with links', '仅匹配含外部链接')}</option>
                    <option value="no">{lt('Only posts without links', '仅匹配无链接内容')}</option>
                  </select>
                </label>
              </div>
            </div>
          )
        })}
      </div>

      {draft.multiBranch && isMultiCapable && draft.branches.length < NEWS_MAX_BRANCHES && (
        <button
          type="button"
          className="news-event-add-branch"
          data-news-add-branch="true"
          onClick={() => onChange({ ...draft, branches: [...draft.branches, emptyNewsConditionDraft()] })}
        >
          <Icon name="add" />
          <span>{lt('Add condition branch', '添加子条件分支')}</span>
        </button>
      )}

      <div className="news-event-summary-banner" data-news-rule-summary="true">
        <Icon name="radio-tower" />
        <div>
          <strong>{lt('Trigger logic:', '实时触发语义：')}</strong> {naturalSummary}
        </div>
      </div>

      {liveProgress && liveProgress.buckets.length > 0 && (
        <div className="news-event-progress-box" data-news-live-progress="true">
          <div className="news-event-progress-head">
            <strong>{lt('Live accumulation buffer', '实时事件积攒进度')}</strong>
            <small>
              {liveProgress.cooldownRemainingSeconds > 0
                ? lt(`Cooldown ${liveProgress.cooldownRemainingSeconds}s`, `冷却剩余 ${liveProgress.cooldownRemainingSeconds}s`)
                : lt(`${liveProgress.pendingTotal} buffered`, `当前待触发 ${liveProgress.pendingTotal} 条`)}
            </small>
          </div>
          {liveProgress.buckets.map((bucket) => {
            const pct = Math.min(100, Math.round((bucket.count / Math.max(1, bucket.target)) * 100))
            return (
              <div key={bucket.key} className="news-event-bucket-row">
                <div className="news-event-bucket-meta">
                  <span>{bucket.branchLabel ? `${bucket.branchLabel} · ${bucket.label}` : bucket.label}</span>
                  <strong>
                    {bucket.count} / {bucket.target}
                    {bucket.ready ? ` ✓` : ''}
                  </strong>
                </div>
                <div className="news-event-bucket-bar">
                  <div className="news-event-bucket-fill" data-ready={bucket.ready ? 'true' : undefined} style={{ width: `${pct}%` }} />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
