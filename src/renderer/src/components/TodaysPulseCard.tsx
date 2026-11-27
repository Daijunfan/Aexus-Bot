import { memo, useCallback, useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, Flame, NotebookPen, Radio, Sparkles } from 'lucide-react'
import {
  CHANNEL_PLATFORM_NAMES,
  CHANNEL_PLUGINS,
  type ChannelConvergedTimelineEntry,
  type ChannelPulseSummary,
  type ChannelSocialPlugin,
} from '../../../shared/channels'
import type { HubPostSynthesis } from '../../../shared/hub-agent'
import { employeeReady, type StoredSession } from '../../../shared/types'
import { interfaceLanguage, useI18n } from '../i18n'
import { dispatchHubAgent } from './HubBotDispatcher'
import { pushEntityToMission } from '../chat/saveToMission'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { ProvenancePill } from './ProvenancePill'

export type TodaysPulseCardProps = {
  pulse: ChannelPulseSummary
  entries: readonly ChannelConvergedTimelineEntry[]
  sessions: readonly StoredSession[]
  activeTopic?: string | null
  onSelectTopic?: (topic: string | null) => void
  onSelectPlugin?: (plugin: ChannelSocialPlugin) => void
}

/**
 * Collapsible editorial "Today's Pulse" intelligence summary card at the top of All Feeds.
 * Displays 24h platform volume, multi-source hot topics, and a 1-click inline Secretary Daily Brief.
 */
export const TodaysPulseCard = memo(function TodaysPulseCard({
  pulse,
  entries,
  sessions,
  activeTopic,
  onSelectTopic,
  onSelectPlugin,
}: TodaysPulseCardProps) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const [collapsed, setCollapsed] = useState(false)
  const [brief, setBrief] = useState<HubPostSynthesis | null>(null)
  const [briefBusy, setBriefBusy] = useState(false)
  const [missionPageId, setMissionPageId] = useState<string | null>(null)

  const secretary = useMemo(() => {
    const ready = sessions.filter((s) => !s.deleting && employeeReady(s))
    return ready.find((s) => s.managementRole === 'secretary') ?? ready[0]
  }, [sessions])

  const platformCounts = useMemo(
    () =>
      CHANNEL_PLUGINS.map((plugin) => ({
        plugin,
        label: CHANNEL_PLATFORM_NAMES[plugin],
        count: pulse.byPlugin[plugin] ?? 0,
      })).filter((row) => row.count > 0),
    [pulse.byPlugin],
  )

  const runDailyBrief = useCallback(async () => {
    if (briefBusy) return
    if (!secretary) {
      emitAmbientFeedback({
        source: 'error',
        tone: 'error',
        icon: 'warning',
        label: isZh ? '暂无就绪的秘书或 Bot，无法生成今日简报' : 'No ready Secretary or Bot available',
      })
      return
    }
    setBriefBusy(true)
    setMissionPageId(null)
    setCollapsed(false)

    const topItems = entries.slice(0, 15).map((entry, idx) => {
      const platform = CHANNEL_PLATFORM_NAMES[entry.plugin as ChannelSocialPlugin] ?? entry.plugin
      const title = entry.title?.trim() || entry.body.slice(0, 80).replace(/\s+/g, ' ')
      return `${idx + 1}. [${platform} · ${entry.channelName || entry.sourceName}] ${title}`
    })
    const hotTopicLines = pulse.hotTopics
      .slice(0, 6)
      .map((t) => `- ${t.topic} (${t.count}${t.multiSource ? ' · Multi-Source' : ''})`)
      .join('\n')

    const digestContext = [
      isZh
        ? `过去 ${pulse.windowHours} 小时共汇聚 ${pulse.totalPosts24h} 条情报。`
        : `${pulse.totalPosts24h} posts aggregated over the past ${pulse.windowHours}h.`,
      hotTopicLines ? (isZh ? `高频热点：\n${hotTopicLines}` : `Hot topics:\n${hotTopicLines}`) : '',
      topItems.length ? (isZh ? `最新代表性条目：\n${topItems.join('\n')}` : `Recent highlights:\n${topItems.join('\n')}`) : '',
    ]
      .filter(Boolean)
      .join('\n\n')

    try {
      await dispatchHubAgent(
        {
          source: {
            kind: 'text-selection',
            title: isZh ? '今日汇合情报简报' : 'Today Converged Feeds Brief',
            text: digestContext,
            excerpt: digestContext.slice(0, 420),
          },
          writeBack: 'inline-card',
          employeeId: secretary.id,
          preset: 'custom',
          prompt: isZh
            ? '请作为情报秘书，基于以下过去 24 小时多平台汇合情报，生成一份高信噪比的「今日结构化简报」：1）跨源共识信号（2-3条）；2）值得深读的重点动态；3）建议今天推进的 1-2 个行动议题。'
            : 'As Intelligence Secretary, synthesize these 24h multi-platform feeds into a crisp structured Daily Brief: 1) Multi-source signals, 2) Key developments to read deeply, 3) 1-2 recommended actions for today.',
        },
        {
          sessions,
          onUpdate: (next) => setBrief(next),
        },
      )
    } finally {
      setBriefBusy(false)
    }
  }, [briefBusy, secretary, entries, pulse, sessions, isZh])

  const pushBriefToMission = useCallback(async () => {
    if (!brief?.summaryMd.trim()) return
    const pageId = await pushEntityToMission({
      title: isZh ? '秘书每日情报简报 · Today Pulse' : 'Secretary Daily Brief · Today Pulse',
      authorName: brief.employeeName || secretary?.title || 'Secretary',
      snippet: brief.summaryMd.trim(),
      sourceRef: {
        kind: 'chat',
        conversation: 'channel:__converged__',
        title: isZh ? '汇合流 · All Feeds' : 'All Feeds',
      },
    })
    setMissionPageId(pageId)
  }, [brief, secretary, isZh])

  return (
    <section
      className="hub-todays-pulse-card"
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-label={isZh ? '今日脉搏概览' : "Today's Pulse"}
      style={{
        borderRadius: 14,
        border: '1px solid color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.26)) 100%, transparent)',
        background: 'color-mix(in srgb, var(--surface-elevated, rgba(248,250,252,0.75)) 90%, transparent)',
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        padding: collapsed ? '10px 14px' : '14px 16px',
        marginBottom: 14,
      }}
    >
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Radio size={15} style={{ color: 'var(--accent, #3b82f6)' }} />
          <strong style={{ fontSize: 13.5, fontWeight: 600 }}>
            {isZh ? "今日脉搏 · Today's Pulse" : "Today's Pulse"}
          </strong>
          <span
            style={{
              fontSize: 11.5,
              padding: '2px 8px',
              borderRadius: 999,
              background: 'color-mix(in srgb, var(--accent, #3b82f6) 12%, transparent)',
              color: 'var(--accent, #3b82f6)',
              fontWeight: 600,
            }}
          >
            {isZh ? `24h · ${pulse.totalPosts24h} 条` : `24h · ${pulse.totalPosts24h} posts`}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            data-pulse-action="daily-brief"
            disabled={briefBusy || !secretary}
            onClick={() => void runDailyBrief()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 10px',
              borderRadius: 999,
              border: '1px solid color-mix(in srgb, var(--accent, #3b82f6) 40%, transparent)',
              background: 'color-mix(in srgb, var(--accent, #3b82f6) 14%, transparent)',
              color: 'var(--accent, #3b82f6)',
              fontSize: 12,
              fontWeight: 600,
              cursor: briefBusy ? 'wait' : 'pointer',
            }}
          >
            <Sparkles size={13} />
            <span>{isZh ? (briefBusy ? '生成简报中…' : '秘书每日简报') : briefBusy ? 'Generating…' : 'Secretary Daily Brief'}</span>
          </button>
          <button
            type="button"
            aria-label={collapsed ? (isZh ? '展开今日脉搏' : "Expand Today's Pulse") : isZh ? '收起今日脉搏' : "Collapse Today's Pulse"}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((v) => !v)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 26,
              height: 26,
              borderRadius: 8,
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              opacity: 0.7,
              cursor: 'pointer',
            }}
          >
            {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>
      </header>

      {!collapsed && (
        <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {/* 24h Platform Volume */}
          {platformCounts.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              {platformCounts.map((item) => (
                <button
                  key={item.plugin}
                  type="button"
                  onClick={() => onSelectPlugin?.(item.plugin)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '3px 9px',
                    borderRadius: 999,
                    border: '1px solid color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.24)) 100%, transparent)',
                    background: 'transparent',
                    color: 'inherit',
                    fontSize: 11.5,
                    cursor: 'pointer',
                  }}
                >
                  <span>{item.label}</span>
                  <b style={{ fontWeight: 600, opacity: 0.8 }}>{item.count}</b>
                </button>
              ))}
            </div>
          )}

          {/* Hot Topics & Multi-Source Signals */}
          {pulse.hotTopics.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, opacity: 0.7 }}>
                <Flame size={12} />
                {isZh ? '热点信号：' : 'Hot Topics:'}
              </span>
              {pulse.hotTopics.slice(0, 8).map((topic) => {
                const isSelected = activeTopic === topic.topic
                return (
                  <button
                    key={topic.topic}
                    type="button"
                    data-multi-source={topic.multiSource ? 'true' : undefined}
                    onClick={() => onSelectTopic?.(isSelected ? null : topic.topic)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '3px 9px',
                      borderRadius: 999,
                      border: isSelected
                        ? '1px solid var(--accent, #3b82f6)'
                        : topic.multiSource
                          ? '1px solid rgba(245, 158, 11, 0.45)'
                          : '1px solid color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.24)) 100%, transparent)',
                      background: isSelected
                        ? 'color-mix(in srgb, var(--accent, #3b82f6) 15%, transparent)'
                        : topic.multiSource
                          ? 'rgba(245, 158, 11, 0.1)'
                          : 'transparent',
                      color: 'inherit',
                      fontSize: 11.5,
                      cursor: 'pointer',
                    }}
                  >
                    <span>#{topic.topic}</span>
                    <span style={{ opacity: 0.65 }}>{topic.count}</span>
                    {topic.multiSource && (
                      <span
                        className="multi-source-signal-badge"
                        style={{
                          fontSize: 10,
                          fontWeight: 600,
                          padding: '1px 5px',
                          borderRadius: 999,
                          background: 'rgba(245, 158, 11, 0.2)',
                          color: '#d97706',
                        }}
                      >
                        Multi-Source Signal
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {/* Inline Streaming Secretary Daily Brief */}
          {brief && (
            <div
              className="hub-pulse-daily-brief"
              data-status={brief.status}
              style={{
                borderRadius: 11,
                border: '1px solid rgba(148, 163, 184, 0.22)',
                background: 'rgba(15, 23, 42, 0.92)',
                color: '#e2e8f0',
                padding: '10px 12px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, fontSize: 12 }}>
                <strong style={{ color: '#93c5fd', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Sparkles size={13} />
                  {brief.employeeName || 'Secretary'} · {isZh ? '今日结构化简报' : 'Daily Brief'}
                </strong>
                {brief.status === 'streaming' && (
                  <span style={{ fontSize: 11, color: '#34d399' }}>{isZh ? '实时生成中…' : 'Streaming…'}</span>
                )}
              </div>
              <div style={{ fontSize: 12.5, lineHeight: 1.6, whiteSpace: 'pre-wrap', maxHeight: 280, overflowY: 'auto' }}>
                {brief.summaryMd || (isZh ? '正在汇总过去 24 小时的跨源信号…' : 'Synthesizing 24h cross-platform signals…')}
              </div>
              {brief.status === 'done' && (
                <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
                  {missionPageId ? (
                    <ProvenancePill
                      compact
                      entity={{ kind: 'mission', pageId: missionPageId }}
                      label={isZh ? '已写入今日 Mission 手记' : 'Saved to Mission Today'}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => void pushBriefToMission()}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '4px 9px',
                        borderRadius: 7,
                        border: '1px solid rgba(148, 163, 184, 0.25)',
                        background: 'rgba(30, 41, 59, 0.9)',
                        color: '#e2e8f0',
                        fontSize: 11.5,
                        cursor: 'pointer',
                      }}
                    >
                      <NotebookPen size={12} />
                      <span>{isZh ? '写入今日 Mission 手记' : 'Save to Mission Today'}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
})

export default TodaysPulseCard
