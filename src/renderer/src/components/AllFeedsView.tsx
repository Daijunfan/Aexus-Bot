import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link2, Paperclip, RefreshCw, Sparkles } from 'lucide-react'
import {
  CHANNEL_PLATFORM_NAMES,
  CHANNEL_PLUGINS,
  CONVERGED_CHANNEL_ID,
  isChannelSocialPlugin,
  type ChannelConvergedTimeline,
  type ChannelConvergedTimelineEntry,
  type ChannelPost,
  type ChannelPostPage,
  type ChannelPulseSummary,
  type ChannelSocialPlugin,
  type ChannelView,
} from '../../../shared/channels'
import type { Store } from '../../../shared/types'
import { api } from '../api'
import { interfaceLanguage, useI18n } from '../i18n'
import { recordHubHistoryLocation } from '../navigation/hubActivityStore'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { saveChatSnippetToMission } from '../chat/saveToMission'
import { useChannelKeyboardTriage } from '../chat/useChannelKeyboardTriage'
import { useMessengerActions } from './useMessenger'
import { ChannelNewsCard } from './ChannelNewsCard'
import { TodaysPulseCard } from './TodaysPulseCard'
import { Icon } from './Icon'

export type AllFeedsViewProps = {
  channels: readonly ChannelView[]
  store: Store
  onBack?: () => void
  onOpenChannel?: (channelId: string, sourceId?: string) => void
}

function buildClientFallbackPulse(entries: readonly ChannelConvergedTimelineEntry[]): ChannelPulseSummary {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000
  const recent = entries.filter((e) => e.publishedAt >= cutoff)
  const byPlugin: Partial<Record<ChannelSocialPlugin, number>> = {}
  const topicMap = new Map<string, { count: number; plugins: Set<ChannelSocialPlugin>; postIds: string[] }>()

  for (const entry of recent) {
    if (isChannelSocialPlugin(entry.plugin)) {
      byPlugin[entry.plugin] = (byPlugin[entry.plugin] ?? 0) + 1
    }
    const text = `${entry.title || ''} ${entry.body || ''}`
    const matches = text.match(/#([A-Za-z0-9_\u4e00-\u9fa5-]{2,24})/g) ?? []
    const tokens = new Set<string>(matches.map((m) => m.slice(1)))
    if (tokens.size === 0 && entry.title) {
      const words = entry.title
        .split(/[\s,.;:!?()[\]{}「」【】、，。：；]+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 4 && !/^(https?|this|that|with|from|into|about|have|will|your)$/i.test(w))
      for (const w of words.slice(0, 2)) tokens.add(w)
    }
    for (const token of tokens) {
      const key = token.trim()
      if (!key) continue
      let rec = topicMap.get(key)
      if (!rec) {
        rec = { count: 0, plugins: new Set(), postIds: [] }
        topicMap.set(key, rec)
      }
      rec.count += 1
      if (isChannelSocialPlugin(entry.plugin)) rec.plugins.add(entry.plugin)
      if (rec.postIds.length < 10) rec.postIds.push(entry.id)
    }
  }

  const hotTopics = [...topicMap.entries()]
    .map(([topic, data]) => ({
      topic,
      count: data.count,
      plugins: [...data.plugins],
      postIds: data.postIds,
      multiSource: data.plugins.size >= 2,
    }))
    .filter((t) => t.count >= 2 || t.multiSource)
    .sort((a, b) => Number(b.multiSource) - Number(a.multiSource) || b.count - a.count)
    .slice(0, 10)

  return {
    windowHours: 24,
    totalPosts24h: recent.length,
    byPlugin,
    hotTopics,
  }
}

export const AllFeedsView = memo(function AllFeedsView({
  channels,
  store,
  onBack,
  onOpenChannel,
}: AllFeedsViewProps) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const sectionRef = useRef<HTMLElement>(null)
  const feedRef = useRef<HTMLDivElement>(null)
  const messengerActions = useMessengerActions()

  const [unreadOnly, setUnreadOnly] = useState(false)
  const [selectedPlugins, setSelectedPlugins] = useState<ChannelSocialPlugin[]>([])
  const [hasAttachments, setHasAttachments] = useState(false)
  const [topicFilter, setTopicFilter] = useState<string | null>(null)
  const [clipUrl, setClipUrl] = useState('')
  const [clipping, setClipping] = useState(false)

  const [entries, setEntries] = useState<ChannelConvergedTimelineEntry[]>([])
  const [pulse, setPulse] = useState<ChannelPulseSummary>({
    windowHours: 24,
    totalPosts24h: 0,
    byPlugin: {},
    hotTopics: [],
  })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadTimeline = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      // 1. Prefer unified backend `channel.convergedTimeline`
      const res = await api.call<ChannelConvergedTimeline>('channel.convergedTimeline', {
        limit: 80,
        ...(unreadOnly ? { unreadOnly: true } : {}),
        ...(selectedPlugins.length ? { plugins: selectedPlugins } : {}),
        ...(hasAttachments ? { hasAttachments: true } : {}),
      })
      if (res && Array.isArray(res.entries)) {
        setEntries(res.entries)
        setPulse(res.pulse ?? buildClientFallbackPulse(res.entries))
        setLoading(false)
        return
      }
    } catch {
      // Backend RPC may not be merged yet; fall back cleanly to client-side aggregation.
    }

    try {
      const targetChannels = channels.slice(0, 14)
      const pages = await Promise.all(
        targetChannels.map(async (ch) => {
          const page = await api
            .call<ChannelPostPage>('channel.posts', { id: ch.id, limit: 25 })
            .catch(() => ({ posts: [], nextCursor: null, total: 0 }))
          return { ch, posts: page.posts ?? [] }
        }),
      )
      const merged: ChannelConvergedTimelineEntry[] = []
      for (const { ch, posts } of pages) {
        const unreadCutoff = ch.unreadCount ?? 0
        posts.forEach((post, idx) => {
          merged.push({
            ...post,
            channelName: ch.name,
            unread: idx < unreadCutoff,
          })
        })
      }
      merged.sort((a, b) => b.publishedAt - a.publishedAt || a.id.localeCompare(b.id))
      const computedPulse = buildClientFallbackPulse(merged)
      const filtered = merged.filter((entry) => {
        if (unreadOnly && !entry.unread) return false
        if (selectedPlugins.length > 0 && !selectedPlugins.includes(entry.plugin as ChannelSocialPlugin)) return false
        if (hasAttachments && !(entry.media.length > 0 || (entry.files?.length ?? 0) > 0)) return false
        return true
      })
      setEntries(filtered)
      setPulse(computedPulse)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [channels, unreadOnly, selectedPlugins, hasAttachments])

  useEffect(() => {
    void loadTimeline()
  }, [loadTimeline])

  useEffect(() => {
    const off = api.onEvent((event) => {
      if (event.channel === 'channel:changed') {
        void loadTimeline()
      }
    })
    return off
  }, [loadTimeline])

  useEffect(() => {
    recordHubHistoryLocation({
      kind: 'chat',
      conversation: 'channel:' + CONVERGED_CHANNEL_ID,
      channelId: CONVERGED_CHANNEL_ID,
      title: isZh ? '汇合流 · All Feeds' : 'All Feeds',
    })
  }, [isZh])

  const displayedEntries = useMemo(() => {
    if (!topicFilter) return entries
    const needle = topicFilter.toLowerCase()
    return entries.filter((entry) => `${entry.title} ${entry.body}`.toLowerCase().includes(needle))
  }, [entries, topicFilter])

  const handleChanged = useCallback((id: string, next: ChannelPost | null) => {
    setEntries((prev) =>
      next === null
        ? prev.filter((item) => item.id !== id)
        : prev.map((item) => (item.id === id ? { ...item, ...next } : item)),
    )
  }, [])

  useChannelKeyboardTriage({
    feedRef,
    sectionRef,
    channelId: CONVERGED_CHANNEL_ID,
    channelName: isZh ? '汇合流' : 'All Feeds',
    posts: displayedEntries,
    sessions: store.sessions,
    enabled: true,
    onChanged: handleChanged,
    prepareReply: messengerActions?.prepareReply,
  })

  const togglePlugin = useCallback((plugin: ChannelSocialPlugin) => {
    setSelectedPlugins((prev) =>
      prev.includes(plugin) ? prev.filter((p) => p !== plugin) : [...prev, plugin],
    )
  }, [])

  const handleClipUrl = useCallback(async () => {
    const trimmed = clipUrl.trim()
    if (!trimmed || clipping) return
    const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    setClipping(true)
    try {
      let clipped = false
      try {
        await api.call('reader.call', {
          method: 'web.import',
          params: { url: normalizedUrl, folder: '.' },
        })
        clipped = true
      } catch {
        // Fallback if reader web.import is unavailable: save directly to Mission Today
        await saveChatSnippetToMission({
          sourceTitle: isZh ? 'URL 网页剪藏' : 'Clipped URL',
          authorName: 'URL Clipper',
          text: normalizedUrl,
          url: normalizedUrl,
        })
        clipped = true
      }
      if (clipped) {
        setClipUrl('')
        emitAmbientFeedback({
          icon: 'link-external',
          tone: 'success',
          label: isZh ? '已剪藏 URL 至汇合站' : 'Clipped URL into Hub',
          detail: normalizedUrl,
        })
        void loadTimeline()
      }
    } catch (err) {
      emitAmbientFeedback({
        source: 'error',
        tone: 'error',
        icon: 'warning',
        label: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setClipping(false)
    }
  }, [clipUrl, clipping, isZh, loadTimeline])

  return (
    <section
      ref={sectionRef}
      className="message-conversation channel-conversation all-feeds-view"
      data-channel-triage-root="true"
      data-channel-id={CONVERGED_CHANNEL_ID}
      aria-label={isZh ? '汇合流 All Feeds' : 'Converged All Feeds'}
      style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
    >
      <div className="channel-reader-header" style={{ position: 'relative', flex: 'none' }}>
        <header className="message-thread-header" style={{ gap: 10 }}>
          {onBack && (
            <button className="message-back" aria-label={isZh ? '返回会话列表' : 'Back'} onClick={onBack}>
              <Icon name="arrow-left" />
            </button>
          )}
          <div className="message-person channel-person" style={{ minWidth: 0 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 34,
                height: 34,
                borderRadius: 10,
                background: 'color-mix(in srgb, var(--accent, #3b82f6) 14%, transparent)',
                color: 'var(--accent, #3b82f6)',
                flex: 'none',
              }}
            >
              <Sparkles size={17} />
            </span>
            <span>
              <strong>{isZh ? '汇合流 · All Feeds' : 'All Feeds'}</strong>
              <small className="channel-header-subtitle">
                <span>{isZh ? `${channels.length} 个订阅频道` : `${channels.length} channels`}</span>
                <b>·</b>
                <span>{isZh ? `${displayedEntries.length} 条动态` : `${displayedEntries.length} items`}</span>
                <b>·</b>
                <span>{isZh ? 'J/K 浏览 · B 问 Bot · L 入精读 · M 入议题' : 'J/K Nav · B Bot · L Study · M Records'}</span>
              </small>
            </span>
          </div>

          {/* URL Clipper input in Feeds Header */}
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void handleClipUrl()
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginLeft: 'auto',
              background: 'color-mix(in srgb, var(--surface-subtle, rgba(148,163,184,0.12)) 100%, transparent)',
              border: '1px solid color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.24)) 100%, transparent)',
              borderRadius: 999,
              padding: '3px 4px 3px 10px',
            }}
          >
            <Link2 size={13} style={{ opacity: 0.65, flex: 'none' }} />
            <input
              type="url"
              value={clipUrl}
              onChange={(event) => setClipUrl(event.target.value)}
              placeholder={isZh ? '粘贴 URL 剪藏入库…' : 'Clip URL to hub…'}
              aria-label={isZh ? '剪藏网址' : 'Clip URL'}
              style={{
                width: 170,
                border: 'none',
                background: 'transparent',
                color: 'inherit',
                fontSize: 12,
                outline: 'none',
              }}
            />
            <button
              type="submit"
              disabled={clipping || !clipUrl.trim()}
              data-all-feeds-clip-btn="true"
              style={{
                border: 'none',
                borderRadius: 999,
                padding: '3px 10px',
                fontSize: 11.5,
                fontWeight: 600,
                background: 'var(--accent, #3b82f6)',
                color: '#fff',
                cursor: clipping ? 'wait' : 'pointer',
                opacity: !clipUrl.trim() ? 0.5 : 1,
              }}
            >
              {isZh ? (clipping ? '剪藏中…' : '剪藏') : clipping ? 'Clipping…' : 'Clip'}
            </button>
          </form>

          <button
            type="button"
            aria-label={isZh ? '刷新汇合流' : 'Refresh feeds'}
            title={isZh ? '刷新汇合流' : 'Refresh feeds'}
            disabled={loading}
            onClick={() => void loadTimeline()}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: 30,
              height: 30,
              borderRadius: 8,
              border: 'none',
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer',
            }}
          >
            <RefreshCw size={15} className={loading ? 'spin' : undefined} />
          </button>
        </header>

        {/* Converged Filter Bar */}
        <div
          className="all-feeds-filter-bar"
          role="toolbar"
          aria-label={isZh ? '汇合流筛选' : 'All Feeds filters'}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 16px',
            flexWrap: 'wrap',
            borderBottom: '1px solid color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.2)) 100%, transparent)',
          }}
        >
          <button
            type="button"
            data-feed-filter="all"
            aria-pressed={!unreadOnly && selectedPlugins.length === 0 && !hasAttachments && !topicFilter}
            onClick={() => {
              setUnreadOnly(false)
              setSelectedPlugins([])
              setHasAttachments(false)
              setTopicFilter(null)
            }}
            style={filterPillStyle(!unreadOnly && selectedPlugins.length === 0 && !hasAttachments && !topicFilter)}
          >
            {isZh ? '全部' : 'All'}
          </button>
          <button
            type="button"
            data-feed-filter="unread"
            aria-pressed={unreadOnly}
            onClick={() => setUnreadOnly((v) => !v)}
            style={filterPillStyle(unreadOnly)}
          >
            {isZh ? '未读' : 'Unread'}
          </button>
          <span style={{ width: 1, height: 14, background: 'color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.3)) 100%, transparent)' }} />
          {CHANNEL_PLUGINS.map((plugin) => {
            const active = selectedPlugins.includes(plugin)
            return (
              <button
                key={plugin}
                type="button"
                data-feed-platform={plugin}
                aria-pressed={active}
                onClick={() => togglePlugin(plugin)}
                style={filterPillStyle(active)}
              >
                {CHANNEL_PLATFORM_NAMES[plugin]}
              </button>
            )
          })}
          <span style={{ width: 1, height: 14, background: 'color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.3)) 100%, transparent)' }} />
          <button
            type="button"
            data-feed-filter="attachments"
            aria-pressed={hasAttachments}
            onClick={() => setHasAttachments((v) => !v)}
            style={filterPillStyle(hasAttachments)}
          >
            <Paperclip size={12} />
            <span>{isZh ? '含附件/图片' : 'Has Attachments'}</span>
          </button>
          {topicFilter && (
            <button
              type="button"
              onClick={() => setTopicFilter(null)}
              style={filterPillStyle(true)}
            >
              #{topicFilter} ×
            </button>
          )}
        </div>
      </div>

      {/* Main Editorial Stream */}
      <div
        ref={feedRef}
        className="channel-feed channel-timeline"
        tabIndex={0}
        aria-label={isZh ? '汇合流内容列表' : 'Converged feed stream'}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          padding: '16px 20px 40px',
          maxWidth: 860,
          width: '100%',
          margin: '0 auto',
        }}
      >
        <TodaysPulseCard
          pulse={pulse}
          entries={entries}
          sessions={store.sessions}
          activeTopic={topicFilter}
          onSelectTopic={setTopicFilter}
          onSelectPlugin={(plugin) => setSelectedPlugins([plugin])}
        />

        {error && (
          <p className="channel-inline-error" role="alert">
            {error}
          </p>
        )}

        {!loading && displayedEntries.length === 0 && (
          <div className="channel-feed-empty hub-empty-state" style={{ padding: '40px 20px', textAlign: 'center' }}>
            <h2>{isZh ? '当前筛选下暂无情报动态' : 'No feed posts match your filters'}</h2>
            <p>{isZh ? '尝试切换平台筛选或粘贴任意 URL 剪藏入库。' : 'Try clearing a filter or clipping a URL above.'}</p>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {displayedEntries.map((entry) => (
            <div key={entry.id} className="channel-news-item" data-chat-item={entry.id} data-post-time={entry.publishedAt}>
              <ChannelNewsCard
                post={entry}
                channelName={entry.channelName}
                unread={entry.unread}
                synthesis={entry.synthesis}
                sessions={store.sessions}
                onAuthor={(sourceId) => onOpenChannel?.(entry.channelId, sourceId)}
                onReveal={() => onOpenChannel?.(entry.channelId)}
                onChanged={(updated) => handleChanged(entry.id, updated)}
              />
            </div>
          ))}
        </div>
      </div>
    </section>
  )
})

function filterPillStyle(active: boolean): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '4px 10px',
    borderRadius: 999,
    border: active
      ? '1px solid var(--accent, #3b82f6)'
      : '1px solid color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.24)) 100%, transparent)',
    background: active ? 'color-mix(in srgb, var(--accent, #3b82f6) 14%, transparent)' : 'transparent',
    color: active ? 'var(--accent, #3b82f6)' : 'inherit',
    fontSize: 12,
    fontWeight: active ? 600 : 500,
    cursor: 'pointer',
  }
}

export default AllFeedsView
