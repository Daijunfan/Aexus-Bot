import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChannelSource, ChannelView } from '../../../shared/channels'
import type { PlanQuery, PlanRow } from '../../../shared/plan'
import type { ScheduledJob } from '../../../shared/scheduler'
import type { AvatarKind } from '../../../shared/office'
import type { Store } from '../../../shared/types'
import {
  computeEventProgress,
  describeNewsEventRule,
  isNewsEventRule,
  ruleNewsConditions,
} from '../../../shared/news-events'
import { api } from '../api'
import { interfaceLocale, useI18n } from '../i18n'
import { EmployeePortrait } from './EmployeePortrait'
import { Icon } from './Icon'
import { MessageWorkspace } from './MessageWorkspace'
import { HubTaskRuleModal, type HubTaskRuleEventPreset } from './HubTaskRuleModal'
import { emptyNewsConditionDraft } from './NewsEventRuleBuilder'
import '../styles/news-event-builder.css'

export function ChannelEventTriggersDialog({
  channel,
  store,
  selectedSource,
  initialWatchAuthor,
  onClose,
}: {
  channel: ChannelView
  store: Store
  selectedSource?: { id: string; name: string; platform: ChannelSource['plugin']; locator: string }
  initialWatchAuthor?: boolean
  onClose: () => void
}) {
  useI18n()
  const isZh = interfaceLocale().startsWith('zh')
  const lt = (en: string, zh: string) => (isZh ? zh : en)

  const [rows, setRows] = useState<PlanRow[]>([])
  const [channels, setChannels] = useState<ChannelView[]>([])
  const [sources, setSources] = useState<ChannelSource[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ job?: ScheduledJob; preset?: HubTaskRuleEventPreset } | null>(null)
  const seq = useRef(0)

  const defaultEmployeeId = useMemo(() => {
    const people = store.sessions.filter((s) => !s.deleting)
    const secretary = people.find((s) => s.managementRole === 'secretary')
    const reader = people.find((s) => (channel.readerIds ?? channel.adminIds).includes(s.id))
    return reader?.id ?? secretary?.id ?? people[0]?.id ?? ''
  }, [store.sessions, channel.readerIds, channel.adminIds])

  const buildAuthorPreset = (src: { id: string; name: string; platform: ChannelSource['plugin']; locator: string }): HubTaskRuleEventPreset => ({
    name: lt(`Watch ${src.name}`, `实时监听博主 · ${src.name}`).slice(0, 160),
    employeeId: defaultEmployeeId,
    prompt: lt(
      `Read the newly published post from ${src.name} (${src.locator}) via authorized channel APIs, analyze its key signal, and deliver a concise real-time alert.`,
      `请通过已授权频道 API 读取博主 ${src.name}（${src.locator}）刚刚发布的最新动态，提炼核心情报与影响，并第一时间向我推送简报。`,
    ),
    eventType: 'news.arrived',
    cooldownSeconds: 0,
    newsDraft: {
      multiBranch: false,
      matchMode: 'any',
      globalMaxWaitSeconds: '',
      branches: [
        emptyNewsConditionDraft({
          platforms: [src.platform],
          sourceIds: [src.id],
          authorsText: src.name,
          minCount: '1',
          countBy: 'source',
        }),
      ],
    },
  })

  const buildChannelCountPreset = (count: number): HubTaskRuleEventPreset => ({
    name: lt(`${channel.name} · Every ${count} posts`, `${channel.name} · 每满 ${count} 条实时汇总`).slice(0, 160),
    employeeId: defaultEmployeeId,
    prompt: lt(
      `Read the ${count} newly arrived posts in channel "${channel.name}" via authorized channel APIs, deduplicate topics, and deliver a concise real-time briefing.`,
      `频道「${channel.name}」刚新增满 ${count} 条新资讯，请通过已授权频道 API 读取这批触发的新闻，去重归类并输出结构化实时快讯简报。`,
    ),
    eventType: 'news.arrived',
    cooldownSeconds: 30,
    newsDraft: {
      multiBranch: false,
      matchMode: 'any',
      globalMaxWaitSeconds: '',
      branches: [
        emptyNewsConditionDraft({
          channelIds: [channel.id],
          minCount: String(count),
          countBy: 'channel',
        }),
      ],
    },
  })

  const buildGlobalCountPreset = (count: number): HubTaskRuleEventPreset => ({
    name: lt(`All News · Every ${count} posts`, `全库新闻 · 每新增 ${count} 条实时推送`).slice(0, 160),
    employeeId: defaultEmployeeId,
    prompt: lt(
      `The global news stream accumulated ${count} new posts. Read the referenced posts through authorized channel APIs and deliver a real-time executive digest.`,
      `全库新闻流刚刚累计新增满 ${count} 条快讯，请通过已授权频道 API 读取这些新到达的文章，提炼高价值重点并第一时间向我汇报。`,
    ),
    eventType: 'news.arrived',
    cooldownSeconds: 60,
    newsDraft: {
      multiBranch: false,
      matchMode: 'any',
      globalMaxWaitSeconds: '',
      branches: [
        emptyNewsConditionDraft({
          minCount: String(count),
          countBy: 'total',
          dedupeBy: 'title',
        }),
      ],
    },
  })

  const openedInitial = useRef(false)
  useEffect(() => {
    if (initialWatchAuthor && selectedSource && !openedInitial.current) {
      openedInitial.current = true
      setEditing({ preset: buildAuthorPreset(selectedSource) })
    }
  }, [initialWatchAuthor, selectedSource])

  const load = async () => {
    const version = ++seq.current
    try {
      const [planData, chList, srcList] = await Promise.all([
        api.call<PlanQuery>('plan.query', { limit: 300 }),
        api.call<ChannelView[]>('channel.list'),
        api.call<ChannelSource[]>('channel.sources', { includeDisabled: true }),
      ])
      if (version !== seq.current) return
      setRows(planData.rows)
      setChannels(chList)
      setSources(srcList)
      setError('')
    } catch (cause) {
      if (version === seq.current) setError((cause as Error).message)
    } finally {
      if (version === seq.current) setLoading(false)
    }
  }

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    void load()
    const off = api.onEvent((event) => {
      if (['schedule:changed', 'schedule:run', 'channel:changed'].includes(event.channel) && !timer) {
        timer = setTimeout(() => {
          timer = undefined
          void load()
        }, 120)
      }
    })
    return () => {
      seq.current++
      off()
      if (timer) clearTimeout(timer)
    }
  }, [channel.id])

  const channelNames = useMemo(() => Object.fromEntries(channels.map((c) => [c.id, c.name])), [channels])
  const sourceNames = useMemo(() => Object.fromEntries(sources.map((s) => [s.id, s.name])), [sources])
  const channelSourcesList = useMemo(
    () => sources.filter((s) => s.channelId === channel.id),
    [sources, channel.id],
  )
  const channelSourceIds = useMemo(
    () => new Set(channelSourcesList.map((s) => s.id)),
    [channelSourcesList],
  )
  const channelPlatforms = useMemo(() => {
    const set = new Set<string>(channelSourcesList.map((s) => s.plugin))
    if (channel.kind !== 'custom') set.add(channel.kind)
    return set
  }, [channelSourcesList, channel.kind])

  const relevantWatchers = useMemo(() => {
    return rows.filter((row) => {
      if (row.mission || !isNewsEventRule(row.rule)) return false
      const normalized = ruleNewsConditions(row.rule)
      if (!normalized) return false
      return normalized.branches.some((branch) => {
        if (branch.channelIds?.includes(channel.id)) return true
        if (branch.sourceIds?.some((id) => channelSourceIds.has(id))) return true
        if (!branch.channelIds?.length && !branch.sourceIds?.length) {
          return !branch.platforms?.length || branch.platforms.some((p) => channelPlatforms.has(p))
        }
        return false
      })
    })
  }, [rows, channel.id, channelSourceIds, channelPlatforms])

  const openEdit = async (id: string) => {
    setBusyId(id)
    try {
      const fullJob = await api.call<ScheduledJob>('schedule.get', { id })
      setEditing({ job: fullJob })
      setError('')
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusyId(null)
    }
  }

  const toggleEnabled = async (row: PlanRow) => {
    setBusyId(row.id)
    try {
      await api.call(row.enabled ? 'schedule.pause' : 'schedule.resume', {
        id: row.id,
        expectedRevision: row.revision ?? 0,
      })
      await load()
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <MessageWorkspace
      className="channel-triggers-workspace"
      title={lt('Real-Time Event Triggers', '实时新闻事件触发器')}
      subtitle={selectedSource ? `${channel.name} · ${selectedSource.name}` : channel.name}
      icon="radio-tower"
      closeLabel={lt('Close event triggers', '关闭事件触发器')}
      onClose={onClose}
      footer={
        <>
          <span className="message-workspace-footer-note">
            {lt(
              'Event triggers wake employees in real time as matching posts arrive, without bookmarking unsaved articles.',
              '匹配新闻到达时毫秒级自动唤醒对应员工，采用内存级临时阅读授权，不污染收藏夹。',
            )}
          </span>
          <button type="button" onClick={onClose}>
            {lt('Done', '完成')}
          </button>
        </>
      }
    >
      <div className="channel-triggers-dialog" data-channel-triggers-dialog="true">
        <div className="channel-triggers-hero">
          <div className="channel-triggers-hero-copy">
            <strong>{lt('Event-Driven Intelligence Radar', '实时新闻事件雷达')}</strong>
            <small>
              {lt(
                'Wake employees when global news adds N posts, each channel reaches N posts, a specific author publishes, or multiple platforms resonate.',
                '支持全库总数新增 N 条、各频道独立满 N 条、特定平台/博主发帖秒推、关键词警报及多分支 OR / AND 共振唤醒。',
              )}
            </small>
          </div>
          <button
            type="button"
            className="primary"
            data-trigger-create-custom="true"
            onClick={() =>
              setEditing({
                preset: selectedSource ? buildAuthorPreset(selectedSource) : buildChannelCountPreset(5),
              })
            }
          >
            <Icon name="add" />
            <span>{lt('New Event Rule', '新建实时规则')}</span>
          </button>
        </div>

        <div className="channel-triggers-quick-row">
          <button
            type="button"
            className="channel-triggers-quick-btn"
            data-trigger-quick="channel-5"
            onClick={() => setEditing({ preset: buildChannelCountPreset(5) })}
          >
            <Icon name="radio-tower" />
            <span>{lt(`This channel +5 posts`, `本频道每满 5 条唤醒`)}</span>
          </button>
          <button
            type="button"
            className="channel-triggers-quick-btn"
            data-trigger-quick="global-10"
            onClick={() => setEditing({ preset: buildGlobalCountPreset(10) })}
          >
            <Icon name="globe" />
            <span>{lt('Global news +10 posts', '全库新闻每满 10 条唤醒')}</span>
          </button>
          {selectedSource && (
            <button
              type="button"
              className="channel-triggers-quick-btn"
              data-trigger-quick="selected-author"
              onClick={() => setEditing({ preset: buildAuthorPreset(selectedSource) })}
            >
              <Icon name="person" />
              <span>{lt(`Watch ${selectedSource.name} instantly`, `秒级监听「${selectedSource.name}」`)}</span>
            </button>
          )}
        </div>

        {error && (
          <p className="channel-inline-error" role="alert">
            {error}
          </p>
        )}

        {loading && <p role="status">{lt('Loading event triggers…', '正在加载实时触发规则…')}</p>}

        {!loading && !relevantWatchers.length && (
          <div className="channel-plan-empty" role="status">
            <Icon name="radio-tower" />
            <div>
              <strong>{lt('No real-time event triggers yet', '尚未配置实时新闻触发器')}</strong>
              <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--fg-dim)' }}>
                {lt(
                  'Pick a quick template above to wake an employee automatically as soon as new posts arrive.',
                  '点击上方快捷模板，即可配置按条数、按频道、按博主或跨平台共振的实时唤醒规则。',
                )}
              </p>
            </div>
          </div>
        )}

        <div className="channel-triggers-list">
          {relevantWatchers.map((row) => {
            const progress = row.eventProgress ?? computeEventProgress(row)
            const summary = describeNewsEventRule(row.rule, { isZh, channelNames, sourceNames })
            return (
              <article key={row.id} className="channel-trigger-card" data-channel-trigger-row={row.id}>
                <div className="channel-trigger-card-head">
                  <div className="channel-trigger-card-title">
                    {row.employee && (
                      <EmployeePortrait
                        employeeId={row.employee.id}
                        avatar={(row.employee.avatar as AvatarKind | undefined) ?? 'robot'}
                        color={row.employee.color}
                      />
                    )}
                    <strong>{row.name}</strong>
                    <span className={'plan-status state-' + row.status}>{row.status}</span>
                  </div>
                  <div className="channel-trigger-card-actions">
                    <button
                      type="button"
                      disabled={busyId === row.id}
                      onClick={() => void toggleEnabled(row)}
                    >
                      {row.enabled ? lt('Pause', '暂停') : lt('Resume', '恢复')}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === row.id}
                      onClick={() => void openEdit(row.id)}
                    >
                      {lt('Edit', '编辑')}
                    </button>
                  </div>
                </div>

                <div className="channel-trigger-rule-desc">{summary}</div>

                {progress && progress.buckets.length > 0 && (
                  <div className="news-event-progress-box">
                    <div className="news-event-progress-head">
                      <strong>{lt('Live progress', '实时积攒进度')}</strong>
                      <small>
                        {progress.cooldownRemainingSeconds > 0
                          ? lt(`Cooldown ${progress.cooldownRemainingSeconds}s`, `冷却 ${progress.cooldownRemainingSeconds}s`)
                          : lt(`${progress.pendingTotal} buffered`, `已积攒 ${progress.pendingTotal} 条`)}
                      </small>
                    </div>
                    {progress.buckets.slice(0, 6).map((b) => {
                      const pct = Math.min(100, Math.round((b.count / Math.max(1, b.target)) * 100))
                      return (
                        <div key={b.key} className="news-event-bucket-row">
                          <div className="news-event-bucket-meta">
                            <span>{b.branchLabel ? `${b.branchLabel} · ${b.label}` : b.label}</span>
                            <strong>
                              {b.count} / {b.target}
                              {b.ready ? ' ✓' : ''}
                            </strong>
                          </div>
                          <div className="news-event-bucket-bar">
                            <div className="news-event-bucket-fill" data-ready={b.ready ? 'true' : undefined} style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {row.lastRun?.triggerSummary && (
                  <small style={{ color: 'var(--fg-dim)', fontSize: 11.5 }}>
                    {lt('Last trigger:', '上次触发：')} {row.lastRun.triggerSummary}
                  </small>
                )}
              </article>
            )
          })}
        </div>
      </div>

      {editing && (
        <HubTaskRuleModal
          key={editing.job ? `${editing.job.id}:${editing.job.revision}` : `new:${editing.preset?.name ?? 'custom'}`}
          job={editing.job}
          eventPreset={editing.preset}
          initialMode="event"
          store={store}
          timezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null)
            void load()
          }}
          onReload={(next) => setEditing({ job: next })}
          onConversation={(empId) => {
            setEditing(null)
            onClose()
            void api.call('view.open', { kind: 'conversation', employee: empId })
          }}
        />
      )}
    </MessageWorkspace>
  )
}
