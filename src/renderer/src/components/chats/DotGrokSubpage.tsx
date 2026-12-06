import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type ReactNode,
} from 'react'
import type { NativeBotSummary } from '../../../../shared/bot-management'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import { conversationKey, plainMessagePreview, type ConversationPreferences } from '../../../../shared/messenger'
import type { Session, Store } from '../../../../shared/types'
import { api } from '../../api'
import { useI18n, translate as uiText } from '../../i18n'
import { formatMessageClock, formatMessageDateTime } from '../../message-time'
import { botProviderLabel } from '../BotAvatar'
import {
  ConnectedBotsContext,
  NativeBotDirectoryContext,
  NativeBotManageContext,
  NativeBotRows,
  nativeBotKey,
  useNativeBotDirectory,
  type NativeBotManageOptions,
} from '../BotDirectory'
import { botIssueLabel } from '../BotIssueNotice'
import { AppSelect } from '../AppSelect'
import type { GroupDraft } from '../GroupConversationCore'
import { Icon } from '../Icon'
import { MessageMenu, messageContextAnchor } from '../MessageMenu'
import { useMessengerActions, useMessengerMeta, useMessengerUI } from '../useMessenger'
import { BotGroupAvatar } from './BotGroupAvatar'
import type { ChatsCategory } from './ChatsCategories'
import type { DotGrokSidebarBridge, DotGrokSidebarSnapshot } from './chatsUnifiedBridge'
import { DotGrokConversation } from './DotGrokConversation'

const BotWorkers = lazy(() =>
  import('../BotNativeManager').then((m) => ({ default: m.NativeBotManager })),
)
const BotConnectionDialog = lazy(() =>
  import('../BotWorkerParts').then((m) => ({ default: m.BotConnectionDialog })),
)
const BotAccessDialog = lazy(() =>
  import('../BotWorkerParts').then((m) => ({ default: m.BotAccessDialog })),
)
const BotBrowserLinkDialog = lazy(() =>
  import('../BotWorkerParts').then((m) => ({ default: m.BotBrowserLinkDialog })),
)

const EMPTY_PREFS: ConversationPreferences = {}
const EMPTY_NATIVE_BOTS: NativeBotSummary[] = []

type Props = {
  active: boolean
  viewActive?: boolean
  hideSidebar?: boolean
  bridgeRef?: MutableRefObject<DotGrokSidebarBridge | null>
  onSidebarSnapshot?: (snapshot: DotGrokSidebarSnapshot) => void
  onEnsureVisible?: () => void
  store: Store
  act: (cmd: string, args?: Record<string, unknown>, propagateError?: boolean) => Promise<any>
  chatId?: string
  groups: ChatGroupView[]
  sessions: Session[]
  groupDrafts: Record<string, GroupDraft>
  nativeWebViewAvailable?: boolean
  parentOverlayOpen?: boolean
  onRefreshCatalogs?: () => void
  onOpenEmployee?: (id: string) => void
  category?: ChatsCategory
  onShowAll: () => void
  onOrganize: (id: string) => void
  themeToggle?: ReactNode
}

const dateLabel = (value: number | null) => {
  if (!value) return ''
  const date = new Date(value)
  return date.toDateString() === new Date().toDateString()
    ? formatMessageClock(value)
    : `${date.getMonth() + 1}/${date.getDate()}`
}

export const DotGrokSubpage = memo(function DotGrokSubpage({
  active,
  viewActive,
  hideSidebar = false,
  bridgeRef,
  onSidebarSnapshot,
  onEnsureVisible,
  store,
  act,
  chatId,
  groups,
  sessions,
  groupDrafts,
  nativeWebViewAvailable = false,
  parentOverlayOpen = false,
  onRefreshCatalogs,
  onOpenEmployee,
  category,
  onShowAll,
  onOrganize,
  themeToggle,
}: Props) {
  const catalogActive = viewActive ?? active
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const actions = useMessengerActions()
  const meta = useMessengerMeta()
  const ui = useMessengerUI()
  const native = useNativeBotDirectory(catalogActive)
  const nativeBotItems = useMemo(() => native.catalog?.items ?? EMPTY_NATIVE_BOTS, [native.catalog?.items])
  const nativeRequests = useRef(new Map<string, Promise<{ id: string }>>())
  const nativeEpoch = useRef(0)

  const selectedGroupId = chatId
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState<'all' | 'dots' | 'grok'>('all')
  const [nativeOpening, setNativeOpening] = useState<{ key: string; epoch: number } | null>(null)
  const [nativeTarget, setNativeTarget] = useState<Pick<NativeBotSummary, 'provider' | 'nativeId'> | undefined>()
  const [nativeCreateKind, setNativeCreateKind] = useState<'private' | 'group' | undefined>()
  const [nativeInitialTab, setNativeInitialTab] = useState<'profile' | 'members' | 'actions' | undefined>()
  const [nativeInitialMembers, setNativeInitialMembers] = useState<string[] | undefined>()
  const [botsOpen, setBotsOpen] = useState(false)
  const [botAction, setBotAction] = useState<{ bot: ChatGroupView; mode: 'edit' | 'remove' } | null>(null)
  const [accessTarget, setAccessTarget] = useState<ChatGroupView | null>(null)
  const [linkTarget, setLinkTarget] = useState<ChatGroupView | 'new' | null>(null)
  const [context, setContext] = useState<(ReturnType<typeof messageContextAnchor> & { group: ChatGroupView; owner: HTMLElement | null }) | null>(null)
  const [error, setError] = useState('')
  const [liveStreams, setLiveStreams] = useState<Record<string, { state: 'working' | 'responding'; activeAgentId?: string }>>({})
  const [catalogTimedOut, setCatalogTimedOut] = useState(false)
  const [manualRefreshing, setManualRefreshing] = useState(false)
  const manualRefreshEpoch = useRef(0)

  // Enforce a <=3s timeout on initial bot.catalog check so unauthenticated users resolve in <3.8s.
  useEffect(() => {
    if (!active || native.catalog || !native.loading) {
      setCatalogTimedOut(false)
      return
    }
    const timer = window.setTimeout(() => setCatalogTimedOut(true), 3000)
    return () => window.clearTimeout(timer)
  }, [active, native.catalog, native.loading])

  const isCatalogLoading = (native.loading && !native.catalog && !catalogTimedOut) || manualRefreshing

  // Real-time sidebar live avatar animation + automatic directory sync on backend `bot:changed` events!
  useEffect(() => {
    if (!catalogActive) return
    return api.onEvent((event) => {
      if (event.channel === 'bot:changed') {
        onRefreshCatalogs?.()
        return
      }
      if (event.channel !== 'bot:stream') return
      const payload = event.payload as {
        botId?: string
        kind?: string
        status?: string
        activeAgentId?: string
      }
      if (!payload?.botId) return
      const botId = payload.botId
      const isActiveStatus =
        payload.kind === 'thinking' ||
        (payload.kind === 'status' &&
          (payload.status === 'thinking' ||
            payload.status === 'searching' ||
            payload.status === 'working' ||
            payload.status === 'streaming'))
      if (isActiveStatus) {
        setLiveStreams((prev) => ({
          ...prev,
          [botId]: {
            state: payload.status === 'streaming' ? 'responding' : 'working',
            activeAgentId: payload.activeAgentId ?? prev[botId]?.activeAgentId,
          },
        }))
      } else if (payload.kind === 'delta') {
        setLiveStreams((prev) => ({
          ...prev,
          [botId]: { state: 'responding', activeAgentId: payload.activeAgentId ?? prev[botId]?.activeAgentId },
        }))
      } else if (payload.kind === 'done' || payload.kind === 'error') {
        setLiveStreams((prev) => {
          if (!prev[botId]) return prev
          const next = { ...prev }
          delete next[botId]
          return next
        })
      }
    })
  }, [active, onRefreshCatalogs])

  const prevActiveRef = useRef(active)

  useEffect(() => () => { nativeEpoch.current++ }, [])
  useEffect(() => {
    nativeEpoch.current++
    setNativeOpening(null)
  }, [active, chatId])

  useEffect(() => {
    const wasActive = prevActiveRef.current
    prevActiveRef.current = active
    if (!active) {
      setBotsOpen(false)
      setBotAction(null)
      setAccessTarget(null)
      setLinkTarget(null)
      setContext(null)
      if (wasActive && actions && ui) {
        if (ui.forward) actions.setForward(null)
        if (ui.replyTarget) actions.setReplyTarget(null)
      }
    }
  }, [active, actions, ui?.forward, ui?.replyTarget])

  const botGroups = useMemo(() => groups.filter((group) => Boolean(group.bot)), [groups])

  const conversationsPrefs = meta?.state.conversations ?? {}
  const sortedBotGroups = useMemo(() => {
    return [...botGroups].sort((a, b) => {
      const keyA = conversationKey('group', a.id)
      const keyB = conversationKey('group', b.id)
      const pinDiff = Number(!!conversationsPrefs[keyB]?.pinned) - Number(!!conversationsPrefs[keyA]?.pinned)
      if (pinDiff) return pinDiff
      const atA = a.lastMessage?.createdAt ?? a.createdAt
      const atB = b.lastMessage?.createdAt ?? b.createdAt
      return atB - atA || a.id.localeCompare(b.id)
    })
  }, [botGroups, conversationsPrefs])

  const needle = query.trim().toLocaleLowerCase()
  const filteredGroups = useMemo(() => {
    const members = category ? new Set(category.members) : undefined
    return sortedBotGroups.filter((group) => {
      if (members && !members.has(group.id)) return false
      if (providerFilter !== 'all' && group.bot?.provider !== providerFilter) return false
      if (!needle) return true
      const hay = [group.name, group.bot?.provider, group.bot?.nativeId, group.lastMessage?.text]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase()
      return hay.includes(needle)
    })
  }, [category, sortedBotGroups, providerFilter, needle])

  const nativeCandidates = useMemo(
    () =>
      nativeBotItems.filter(
        (item) =>
          !botGroups.some(
            (group) =>
              item.connectionId === group.id || (
                group.bot?.provider === item.provider &&
                (group.bot.nativeId === item.nativeId || group.bot.remoteId === item.messagingId)
              ),
          ),
      ),
    [nativeBotItems, botGroups],
  )

  const nativeAvailable = useMemo(() => {
    if (category) return EMPTY_NATIVE_BOTS
    return nativeCandidates.filter((item) => {
      if (providerFilter !== 'all' && item.provider !== providerFilter) return false
      if (!needle) return true
      return [item.name, item.localName, item.descriptionPreview, item.provider, item.nativeId]
        .filter(Boolean).join(' ').toLocaleLowerCase().includes(needle)
    })
  }, [category, nativeCandidates, needle, providerFilter])

  const selectGroup = useCallback(
    (id: string) => {
      nativeEpoch.current++
      setNativeOpening(null)
      setContext(null)
      setError('')
      const key = conversationKey('group', id)
      if (conversationsPrefs[key]?.unread && actions) {
        void actions.conversations([key], { unread: false })
      }
      void act('view.open', { kind: 'chats', chatsSubpage: 'dot-grok', chatId: id })
    },
    [actions, act, botGroups, conversationsPrefs],
  )

  const clearSelectedGroup = useCallback(() => {
    void act('view.open', { kind: 'chats', chatsSubpage: 'dot-grok' })
  }, [act])

  const manageNative = useCallback(
    (
      item?: Pick<NativeBotSummary, 'provider' | 'nativeId'>,
      initialCreateKind?: 'private' | 'group',
      options?: NativeBotManageOptions,
    ) => {
      nativeEpoch.current++
      setNativeOpening(null)
      setNativeTarget(item)
      setNativeCreateKind(initialCreateKind)
      setNativeInitialTab(options?.initialTab)
      setNativeInitialMembers(options?.initialMemberIds)
      setBotsOpen(true)
    },
    [],
  )

  const openNative = useCallback(
    async (item: NativeBotSummary) => {
      const key = nativeBotKey(item)
      const epoch = ++nativeEpoch.current
      setNativeOpening({ key, epoch })
      setError('')
      let request = nativeRequests.current.get(key)
      if (!request) {
        request = api.call<{ id: string }>('bot.connect', {
          provider: item.provider,
          nativeId: item.nativeId,
        })
        nativeRequests.current.set(key, request)
      }
      try {
        const group = await request
        onRefreshCatalogs?.()
        void native.refresh()
        if (epoch === nativeEpoch.current) {
          selectGroup(group.id)
        }
      } catch (cause) {
        if (epoch === nativeEpoch.current) setError((cause as Error).message)
      } finally {
        if (nativeRequests.current.get(key) === request) nativeRequests.current.delete(key)
        setNativeOpening((value) => (value?.epoch === epoch ? null : value))
      }
    },
    [native, onRefreshCatalogs, selectGroup],
  )

  const handleRowContext = useCallback((event: ReactMouseEvent<HTMLDivElement>, group: ChatGroupView) => {
    event.preventDefault()
    setContext({ ...messageContextAnchor(event), group, owner: event.currentTarget })
  }, [])

  const handleRowMenu = useCallback((button: HTMLButtonElement, group: ChatGroupView) => {
    const box = button.getBoundingClientRect()
    setContext({
      group,
      x: box.right + 4,
      y: box.bottom + 4,
      originX: box.right,
      originY: box.bottom,
      owner: button.closest<HTMLElement>('.message-contact-wrap'),
    })
  }, [])

  const selectedGroup = useMemo(
    () => (selectedGroupId ? botGroups.find((g) => g.id === selectedGroupId) : undefined),
    [botGroups, selectedGroupId],
  )
  // Non-blocking silent background delta sync when opening/switching to a Dot/Grok bot conversation.
  const selectedBotProvider = selectedGroup?.bot?.provider
  const refreshInFlightRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!active || !selectedGroupId || !selectedBotProvider) return
    const refresh = () => {
      if (refreshInFlightRef.current.has(selectedGroupId)) return
      refreshInFlightRef.current.add(selectedGroupId)
      void api
        .call('bot.refresh', { id: selectedGroupId })
        .catch(() => {
          // Silent background delta sync: never flash blocking errors on tab switch.
        })
        .finally(() => {
          refreshInFlightRef.current.delete(selectedGroupId)
        })
    }
    refresh()
    const off = api.onEvent((event) => {
      if (event.channel === 'client:connected') refresh()
    })
    return () => {
      off()
    }
  }, [active, selectedGroupId, selectedBotProvider])


  const nativeSummary =
    native.catalog && !native.catalog.providers.some((p) => p.available || p.stale)
      ? (isZh ? '连接 Grok / Dot 账号' : 'Sign in to Grok / Dot')
      : native.catalog
        ? isZh
          ? `${native.catalog.totals.bots} 个 Bot · ${native.catalog.totals.groups} 个群组`
          : `${native.catalog.totals.bots} bots · ${native.catalog.totals.groups} groups`
        : isCatalogLoading
          ? (isZh ? '正在同步…' : 'Syncing…')
          : (isZh ? '未连接账号' : 'Not signed in')

  const providerErrors = useMemo(
    () => (native.catalog?.providers ?? []).filter((provider) => Boolean(provider.error)),
    [native.catalog?.providers],
  )

  const providerNotices = useMemo(() => {
    const byError = new Map<string, { names: string[]; providers: Array<'dots' | 'grok'> }>()
    for (const provider of providerErrors) {
      if (!provider.error) continue
      const entry = byError.get(provider.error) ?? { names: [], providers: [] }
      entry.names.push(botProviderLabel(provider.provider))
      entry.providers.push(provider.provider)
      byError.set(provider.error, entry)
    }
    return [...byError]
  }, [providerErrors])

  const handleRefreshDirectory = useCallback(() => {
    const epoch = ++manualRefreshEpoch.current
    setCatalogTimedOut(false)
    setError('')
    setManualRefreshing(true)
    const timeoutId = window.setTimeout(() => {
      if (manualRefreshEpoch.current === epoch) {
        setManualRefreshing(false)
        setCatalogTimedOut(true)
      }
    }, 3000)
    void Promise.race([
      api.call('bot.sync').catch(() => {}).then(() => Promise.resolve(native.refresh())),
      new Promise<void>((resolve) => window.setTimeout(resolve, 3000)),
    ]).finally(() => {
      window.clearTimeout(timeoutId)
      if (manualRefreshEpoch.current === epoch) {
        setManualRefreshing(false)
      }
      onRefreshCatalogs?.()
    })
  }, [native, onRefreshCatalogs])

  useEffect(() => {
    if (!onSidebarSnapshot) return
    onSidebarSnapshot({
      botGroups: sortedBotGroups,
      nativeCandidates,
      nativeBotItems,
      liveStreams,
      isCatalogLoading,
      selectedGroupId,
      nativeOpeningKey: nativeOpening?.key ?? null,
    })
  }, [
    onSidebarSnapshot,
    sortedBotGroups,
    nativeCandidates,
    nativeBotItems,
    liveStreams,
    isCatalogLoading,
    selectedGroupId,
    nativeOpening?.key,
  ])

  useEffect(() => {
    if (!bridgeRef) return
    bridgeRef.current = {
      selectGroup,
      openNative: (item) => {
        onEnsureVisible?.()
        void openNative(item)
      },
      manageNative: (target, kind, opts) => {
        onEnsureVisible?.()
        manageNative(target, kind, opts)
      },
      openLinkDialog: () => {
        onEnsureVisible?.()
        setLinkTarget('new')
      },
      openRowMenu: handleRowMenu,
      contextRowMenu: handleRowContext,
      refresh: handleRefreshDirectory,
    }
    return () => {
      bridgeRef.current = null
    }
  }, [
    bridgeRef,
    selectGroup,
    openNative,
    manageNative,
    handleRowMenu,
    handleRowContext,
    handleRefreshDirectory,
    onEnsureVisible,
  ])

  const totalCount = category ? filteredGroups.length : botGroups.length + nativeCandidates.length

  return (
    <NativeBotManageContext.Provider value={manageNative}>
      <ConnectedBotsContext.Provider value={botGroups}>
      <NativeBotDirectoryContext.Provider value={nativeBotItems}>
        <div
          className={`dot-grok-subpage${selectedGroup ? ' has-conversation' : ''}${hideSidebar ? ' is-unified-stage' : ''}`}
          data-dot-grok-subpage="true"
        >
          {!hideSidebar && (
          <aside className="dot-grok-sidebar" aria-label={isZh ? '云端机器人' : 'Cloud Bots'}>
            <header className="dot-grok-sidebar-header chats-sidebar-top">
              <div className="chats-sidebar-title">
                <h2>{isZh ? '会话' : 'Bots'}</h2>
                {totalCount > 0 && <span className="dot-grok-heading-count">{totalCount}</span>}
              </div>
              <div className="chats-sidebar-tools">
              {themeToggle}
              <button
                type="button"
                aria-label={isZh ? '刷新云端机器人' : 'Refresh Cloud Bots'}
                title={isZh ? '同步 Grok 机器人与群组' : 'Sync Grok Bots & groups'}
                onClick={handleRefreshDirectory}
              >
                <Icon name="refresh" />
              </button>
              <button
                type="button"
                data-bots-manage-trigger="true"
                aria-label={isZh ? '管理 Bot 与群组' : 'Manage Bots & Groups'}
                title={nativeSummary}
                onClick={() => manageNative()}
              >
                <Icon name="robot" />
              </button>
              <button
                type="button"
                className="chats-sidebar-new-pill dot-grok-new-group-pill"
                data-bots-new-group="true"
                aria-label={isZh ? '新建 Grok 群组' : 'New Grok group'}
                title={isZh ? '新建 Grok 群组（实时同步官方）' : 'New Grok group (real-time official sync)'}
                onClick={() => manageNative(undefined, 'group')}
              >
                <Icon name="add" />
                <span>{isZh ? '新建群组' : 'New Group'}</span>
              </button>
              </div>
            </header>

            <div className="dot-grok-search-row">
              <label className="dot-grok-search">
                <Icon name="search" />
                <input
                  type="search"
                  aria-label={isZh ? '搜索云端机器人' : 'Search Cloud Bots'}
                  placeholder={isZh ? '搜索…' : 'Search…'}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <AppSelect className="dot-grok-provider-picker" value={providerFilter}
                aria-label={isZh ? '筛选提供方' : 'Filter by provider'}
                onChange={(event) => setProviderFilter(event.target.value as typeof providerFilter)}>
                <option value="all">{isZh ? '所有平台' : 'All providers'}</option>
                <option value="dots">Dot</option>
                <option value="grok">Grok</option>
              </AppSelect>
            </div>

            {(error || native.error) && (
              <p className="message-list-error" role="alert">
                {error || native.error}
              </p>
            )}
            {providerNotices.map(([notice, info]) => (
              <div className="dot-grok-connection-note" role="alert" key={notice}>
                <Icon name="warning" />
                <div className="dot-grok-connection-note-body">
                  <div>
                    <strong>{info.names.join(' · ')}</strong>
                    <span>{uiText(notice)}</span>
                  </div>
                  <div className="dot-grok-connection-note-actions">
                    <button
                      type="button"
                      className="dot-grok-note-cta"
                      onClick={() => {
                        const targetProvider = info.providers[0] ?? 'grok'
                        void api.call('bot.browser-open', { provider: targetProvider }).catch(() => {
                          setLinkTarget('new')
                        })
                      }}
                    >
                      {isZh ? '登录 / 打开网页' : 'Sign in / Open Web'}
                    </button>
                  </div>
                </div>
              </div>
            ))}
            {providerErrors.some((provider) => provider.error?.includes('chrome://extensions')) && (
              <button
                type="button"
                className="dot-grok-reload-btn"
                onClick={() =>
                  void api
                    .call('bot.browser-reload')
                    .then(() => window.setTimeout(() => handleRefreshDirectory(), 1400))
                    .catch((cause) => setError((cause as Error).message))
                }
              >
                <Icon name="refresh" />
                <span>{isZh ? '重新加载 Chrome 中转扩展' : 'Reload Chrome relay'}</span>
              </button>
            )}

            <div className="dot-grok-contacts message-contacts" role="list" aria-label={isZh ? '云端机器人列表' : 'Cloud Bots'}>
              {filteredGroups.map((group) => {
                const key = conversationKey('group', group.id)
                const prefs = conversationsPrefs[key] ?? EMPTY_PREFS
                const current = selectedGroupId === group.id
                const unread = !(active && current) && (!!prefs.unread || !!group.unread)
                const timestamp = group.lastMessage?.createdAt ?? null
                const bot = group.bot!
                const matchedNative = nativeBotItems.find(
                  (item) =>
                    item.connectionId === group.id ||
                    (item.provider === bot.provider &&
                      (item.nativeId === bot.nativeId || item.messagingId === bot.remoteId)),
                )
                const idleSubtitle = (() => {
                  if (bot.kind === 'group') {
                    const memberIds = matchedNative?.members?.length
                      ? matchedNative.members
                      : (bot.participantIds ?? [])
                    const memberNames = memberIds
                      .map((mid) => {
                        const fromDir = nativeBotItems.find(
                          (item) =>
                            item.provider === bot.provider &&
                            item.kind === 'private' &&
                            (item.nativeId === mid || item.messagingId === mid),
                        )
                        if (fromDir?.name) return fromDir.name
                        const fromConn = botGroups.find(
                          (g) =>
                            g.bot?.provider === bot.provider &&
                            g.bot.kind === 'private' &&
                            (g.bot.nativeId === mid || g.bot.remoteId === mid),
                        )
                        return fromConn?.name || ''
                      })
                      .filter(Boolean)
                    if (memberNames.length > 0) {
                      const shown = memberNames.slice(0, 3).join(', ')
                      return memberNames.length > 3 ? `${shown} +${memberNames.length - 3}` : shown
                    }
                    if (memberIds.length > 0) {
                      return isZh
                        ? `${memberIds.length} 个 Bot`
                        : `${memberIds.length} ${memberIds.length === 1 ? 'bot' : 'bots'}`
                    }
                    return bot.description?.trim() || matchedNative?.descriptionPreview?.trim() || (isZh ? 'Grok 群组' : 'Grok group')
                  }
                  const detail =
                    bot.title?.trim() ||
                    matchedNative?.title?.trim() ||
                    bot.description?.trim() ||
                    matchedNative?.descriptionPreview?.trim()
                  if (detail) return detail
                  return bot.provider === 'dots' ? 'OpenAI Dot' : 'Grok Bot'
                })()
                const snippetAuthor = (() => {
                  const lm = group.lastMessage
                  if (!lm) return ''
                  if (lm.author?.kind === 'operator') return uiText('You')
                  if (bot.kind === 'private') return group.name
                  if (lm.authorAgentId) {
                    const fromDir = nativeBotItems.find(
                      (item) =>
                        item.provider === bot.provider &&
                        item.kind === 'private' &&
                        (item.nativeId === lm.authorAgentId || item.messagingId === lm.authorAgentId),
                    )
                    if (fromDir?.name) return fromDir.name
                    const fromConn = botGroups.find(
                      (g) =>
                        g.bot?.provider === bot.provider &&
                        g.bot.kind === 'private' &&
                        (g.bot.nativeId === lm.authorAgentId || g.bot.remoteId === lm.authorAgentId),
                    )
                    if (fromConn?.name) return fromConn.name
                  }
                  return lm.authorName || group.name
                })()
                const snippet = bot.issue ? (
                  <span className="message-bot-issue">
                    <Icon name="warning" />
                    {botIssueLabel(bot.issue)}
                  </span>
                ) : group.lastMessage ? (
                  <>
                    <b className="message-snippet-author">
                      {snippetAuthor}
                      :{' '}
                    </b>
                    {group.lastMessage.removed
                      ? uiText('Message withdrawn')
                      : plainMessagePreview(group.lastMessage.text)}
                  </>
                ) : (
                  idleSubtitle
                )
                return (
                  <div
                    key={key}
                    role="listitem"
                    className="message-contact-wrap"
                    data-conversation-key={key}
                    data-selected={current ? 'true' : undefined}
                    onContextMenu={(event) => handleRowContext(event, group)}
                  >
                    <button
                      type="button"
                      className={`message-contact message-group-contact ${current ? 'selected' : ''}`}
                      data-chat={group.id}
                      data-native-id={bot.nativeId ?? bot.remoteId}
                      data-bot-provider={bot.provider}
                      data-unread={unread || undefined}
                      aria-label={uiText('Message {0}', [group.name])}
                      aria-current={current ? 'true' : undefined}
                      onClick={() => selectGroup(group.id)}
                    >
                      <BotGroupAvatar
                        group={group}
                        state={liveStreams[group.id]?.state}
                        activeMemberId={liveStreams[group.id]?.activeAgentId}
                      />
                      <span className="message-contact-content">
                        <span className="message-contact-line">
                          <strong title={group.name}>{group.name}</strong>
                          {prefs.pinned && <Icon name="pinned" />}
                          <time
                            dateTime={timestamp ? new Date(timestamp).toISOString() : undefined}
                            title={timestamp ? formatMessageDateTime(timestamp, true) : undefined}
                          >
                            {dateLabel(timestamp)}
                          </time>
                        </span>
                        <span className="message-contact-line message-contact-preview">
                          {bot.kind === 'group' &&
                            (Boolean(group.lastMessage) ||
                              (idleSubtitle !== 'Grok 群组' && idleSubtitle !== 'Grok group')) && (
                              <span className="dot-grok-kind-tag">{isZh ? '群组' : 'Group'}</span>
                            )}
                          <span className="message-snippet">{snippet}</span>
                          {unread && (
                            <i
                              className="message-unread-dot message-unread-badge"
                              aria-label={uiText('Unread group messages')}
                            >
                              {uiText('Unread')}
                            </i>
                          )}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="message-row-menu"
                      aria-label={uiText('Actions for {0}', [group.name])}
                      onClick={(event) => handleRowMenu(event.currentTarget, group)}
                    >
                      <Icon name="ellipsis" />
                    </button>
                  </div>
                )
              })}

              {nativeAvailable.length > 0 && (
                <NativeBotRows
                  items={nativeAvailable}
                  directory={nativeBotItems}
                  opening={nativeOpening?.key ?? null}
                  onOpen={(item) => void openNative(item)}
                  onManage={manageNative}
                />
              )}

              {!filteredGroups.length && !nativeAvailable.length && (
                <div className="dot-grok-empty hub-empty-state">
                  {isCatalogLoading ? (
                    <span className="spinner" aria-hidden="true" />
                  ) : (
                    <Icon name="robot" />
                  )}
                  <strong role="status">
                    {isCatalogLoading
                      ? (isZh ? '正在同步云端机器人…' : 'Checking Cloud Bots…')
                      : needle || providerFilter !== 'all'
                        ? (isZh ? '没有匹配的会话' : 'No matching conversations')
                        : category
                          ? (isZh ? '此分类还没有会话' : 'No conversations in this category')
                          : (isZh ? '尚未连接 Grok 或 Dot 账号' : 'Not signed in to Grok or Dot')}
                  </strong>
                  {!isCatalogLoading && !needle && !category && providerFilter === 'all' && (
                    <>
                      <p className="dot-grok-empty-hint">
                        {isZh
                          ? '登录后即可同步你的 Grok 机器人、群组与 OpenAI Dot 会话。'
                          : 'Sign in to sync your Grok Bots, groups, and OpenAI Dot chats.'}
                      </p>
                      <button
                        type="button"
                        className="dot-grok-empty-primary"
                        onClick={() => setLinkTarget('new')}
                      >
                        <Icon name="link" />
                        <span>{isZh ? '登录 Grok / Dot' : 'Sign in to Grok / Dot'}</span>
                      </button>
                    </>
                  )}
                  {!isCatalogLoading && (needle || category || providerFilter !== 'all') && (
                    <button type="button" onClick={() => { setQuery(''); setProviderFilter('all'); if (category) onShowAll() }}>
                      {isZh ? '清除筛选' : 'Clear filters'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </aside>
          )}

          <div className="dot-grok-stage message-stage">
            {selectedGroup ? (
              <DotGrokConversation
                key={selectedGroup.id}
                active={active}
                nativeWebViewAvailable={nativeWebViewAvailable}
                parentOverlayOpen={Boolean(parentOverlayOpen || botsOpen || botAction || accessTarget || linkTarget || context)}
                group={selectedGroup}
                store={store}
                sessions={sessions}
                drafts={groupDrafts}
                onBack={clearSelectedGroup}
                onPrivate={(employeeId) => onOpenEmployee?.(employeeId)}
                onLinkChrome={() => setLinkTarget(selectedGroup)}
              />
            ) : (
              <div className="dot-grok-welcome message-welcome">
                <div className="message-welcome-mark">
                  <Icon name="robot" />
                </div>
                <h2>{isZh ? '选择或连接云端机器人' : 'Choose or connect a Cloud Bot'}</h2>
                <div className="message-welcome-stats">
                  <span className="message-welcome-stat">
                    <Icon name="robot" />
                    <b>{botGroups.length}</b> {isZh ? '已连接' : 'connected'}
                  </span>
                  <span className="message-welcome-stat">
                    <Icon name="organization" />
                    {nativeSummary}
                  </span>
                </div>
                <div className="message-welcome-actions">
                  <button type="button" data-bots-welcome-new-group="true" onClick={() => manageNative(undefined, 'group')}>
                    <Icon name="organization" /><span>{isZh ? '新建 Grok 群组' : 'New Grok group'}</span><Icon name="arrow-right" />
                  </button>
                  <button type="button" onClick={() => manageNative()}>
                    <Icon name="robot" />
                    <span>{isZh ? '管理 Bot 与群组' : 'Manage Bots & Groups'}</span>
                    <Icon name="arrow-right" />
                  </button>
                  <button type="button" onClick={() => setLinkTarget('new')}>
                    <Icon name="link" /><span>{isZh ? '关联 Chrome 会话' : 'Link Chrome conversation'}</span><Icon name="arrow-right" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {context && (
            <MessageMenu
              anchor={context}
              owner={context.owner}
              label={uiText('Conversation actions')}
              onClose={() => setContext(null)}
            >
              <span className="messenger-menu-label">{uiText('CONVERSATION')}</span>
              <button role="menuitem" onClick={() => { onOrganize(context.group.id); setContext(null) }}>
                <Icon name="tag" />{isZh ? '加入分类' : 'Organize conversation'}
              </button>
              <button role="menuitem" onClick={() => {onEnsureVisible?.();setLinkTarget(context.group);setContext(null)}}>
                <Icon name="link" />{isZh ? '关联 Chrome 会话' : 'Link Chrome conversation'}
              </button>
              {context.group.bot?.provider === 'grok' && context.group.bot.kind === 'group' && (
                <button
                  role="menuitem"
                  onClick={() => {
                    const g = context.group
                    setContext(null)
                    onEnsureVisible?.()
                    const found = nativeBotItems.find(
                      (item) =>
                        item.connectionId === g.id ||
                        (item.provider === g.bot?.provider &&
                          (item.nativeId === g.bot?.nativeId || item.messagingId === g.bot?.remoteId)),
                    )
                    manageNative(
                      found ?? (g.bot ? { provider: g.bot.provider, nativeId: g.bot.nativeId || g.bot.remoteId } : undefined),
                      undefined,
                      { initialTab: 'members' },
                    )
                  }}
                >
                  <Icon name="organization" />
                  {isZh ? '管理群组成员' : 'Manage group members'}
                </button>
              )}
              {context.group.bot?.provider === 'grok' && context.group.bot.kind === 'private' && (
                <button
                  role="menuitem"
                  onClick={() => {
                    const g = context.group
                    setContext(null)
                    onEnsureVisible?.()
                    const memberId = g.bot?.nativeId || g.bot?.remoteId
                    manageNative(undefined, 'group', memberId ? { initialMemberIds: [memberId] } : undefined)
                  }}
                >
                  <Icon name="organization" />
                  {isZh ? '用此 Bot 新建群组' : 'New group with this bot'}
                </button>
              )}
              <button
                role="menuitem"
                onClick={() => {
                  const g = context.group
                  setContext(null)
                  onEnsureVisible?.()
                  const found = nativeBotItems.find(
                    (item) =>
                      item.connectionId === g.id ||
                      (item.provider === g.bot?.provider &&
                        (item.nativeId === g.bot?.nativeId || item.messagingId === g.bot?.remoteId)),
                  )
                  manageNative(
                    found ?? (g.bot ? { provider: g.bot.provider, nativeId: g.bot.nativeId || g.bot.remoteId } : undefined),
                  )
                }}
              >
                <Icon name="settings-gear" />
                {uiText('Native bot settings')}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  const g = context.group
                  setContext(null)
                  onEnsureVisible?.()
                  setAccessTarget(g)
                }}
              >
                <Icon name="organization" />
                {uiText('Authorized people')}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  const g = context.group
                  setContext(null)
                  onEnsureVisible?.()
                  setBotAction({ bot: g, mode: 'edit' })
                }}
              >
                <Icon name="edit" />
                {uiText('Edit bot')}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  const g = context.group
                  setContext(null)
                  onEnsureVisible?.()
                  setBotAction({ bot: g, mode: 'remove' })
                }}
              >
                <Icon name="trash" />
                {uiText('Remove bot')}
              </button>
              {actions && (
                <>
                  <hr />
                  <button
                    role="menuitem"
                    onClick={() => {
                      const key = conversationKey('group', context.group.id)
                      const pinned = !conversationsPrefs[key]?.pinned
                      setContext(null)
                      void actions.conversations([key], { pinned })
                    }}
                  >
                    <Icon name="pinned" />
                    {conversationsPrefs[conversationKey('group', context.group.id)]?.pinned
                      ? uiText('Unpin conversation')
                      : uiText('Pin conversation')}
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      const key = conversationKey('group', context.group.id)
                      const unread = !conversationsPrefs[key]?.unread
                      setContext(null)
                      void actions.conversations([key], { unread })
                    }}
                  >
                    <Icon name="mail" />
                    {conversationsPrefs[conversationKey('group', context.group.id)]?.unread
                      ? uiText('Clear unread reminder')
                      : uiText('Mark as unread')}
                  </button>
                </>
              )}
            </MessageMenu>
          )}

          {active && botAction && (
            <Suspense fallback={null}>
              <BotConnectionDialog
                {...botAction}
                onClose={() => setBotAction(null)}
                onSaved={() => {
                  if (botAction.mode === 'remove' && selectedGroupId === botAction.bot.id) {
                    clearSelectedGroup()
                  }
                  setBotAction(null)
                  onRefreshCatalogs?.()
                }}
              />
            </Suspense>
          )}

          {active && accessTarget && (
            <Suspense fallback={null}>
              <BotAccessDialog
                id={accessTarget.id}
                name={accessTarget.name}
                onClose={() => setAccessTarget(null)}
                onRefresh={onRefreshCatalogs}
              />
            </Suspense>
          )}
          {active && linkTarget && (
            <Suspense fallback={null}>
              <BotBrowserLinkDialog group={linkTarget === 'new' ? undefined : linkTarget} onClose={() => setLinkTarget(null)}
                onSaved={(id) => {setLinkTarget(null);onRefreshCatalogs?.();selectGroup(id)}} />
            </Suspense>
          )}

          {active && botsOpen && (
            <Suspense fallback={null}>
              <BotWorkers
                initialTarget={nativeTarget}
                initialCreateKind={nativeCreateKind}
                initialTab={nativeInitialTab}
                initialMemberIds={nativeInitialMembers}
                initialCatalog={native.catalog}
                initialConnections={botGroups}
                onClose={() => {
                  setBotsOpen(false)
                  setNativeCreateKind(undefined)
                  setNativeInitialTab(undefined)
                  setNativeInitialMembers(undefined)
                  void native.refresh()
                }}
                onRefresh={() => {
                  void native.refresh()
                  onRefreshCatalogs?.()
                }}
                onOpen={(id) => {
                  setBotsOpen(false)
                  setNativeCreateKind(undefined)
                  setNativeInitialTab(undefined)
                  setNativeInitialMembers(undefined)
                  selectGroup(id)
                }}
              />
            </Suspense>
          )}
        </div>
      </NativeBotDirectoryContext.Provider>
      </ConnectedBotsContext.Provider>
    </NativeBotManageContext.Provider>
  )
})
