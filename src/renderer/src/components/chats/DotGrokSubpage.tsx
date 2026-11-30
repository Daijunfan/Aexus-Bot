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
  type ReactNode,
} from 'react'
import type { NativeBotSummary } from '../../../../shared/bot-management'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import { conversationKey, plainMessagePreview, type ConversationPreferences } from '../../../../shared/messenger'
import type { Session, Store } from '../../../../shared/types'
import { api } from '../../api'
import { useI18n, translate as uiText } from '../../i18n'
import { formatMessageClock, formatMessageDateTime } from '../../message-time'
import { botConversationSubtitle, botProviderLabel } from '../BotAvatar'
import {
  NativeBotDirectoryContext,
  NativeBotManageContext,
  NativeBotRows,
  nativeBotKey,
  useNativeBotDirectory,
} from '../BotDirectory'
import { botIssueLabel } from '../BotIssueNotice'
import { AppSelect } from '../AppSelect'
import type { GroupDraft } from '../GroupConversationCore'
import { Icon } from '../Icon'
import { MessageMenu, messageContextAnchor } from '../MessageMenu'
import { useMessengerActions, useMessengerMeta, useMessengerUI } from '../useMessenger'
import { BotGroupAvatar } from './BotGroupAvatar'
import type { ChatsCategory } from './ChatsCategories'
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
  store: Store
  act: (cmd: string, args?: Record<string, unknown>, propagateError?: boolean) => Promise<any>
  chatId?: string
  groups: ChatGroupView[]
  sessions: Session[]
  groupDrafts: Record<string, GroupDraft>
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
  store,
  act,
  chatId,
  groups,
  sessions,
  groupDrafts,
  onRefreshCatalogs,
  onOpenEmployee,
  category,
  onShowAll,
  onOrganize,
  themeToggle,
}: Props) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const actions = useMessengerActions()
  const meta = useMessengerMeta()
  const ui = useMessengerUI()
  const native = useNativeBotDirectory(active)
  const nativeBotItems = useMemo(() => native.catalog?.items ?? EMPTY_NATIVE_BOTS, [native.catalog?.items])
  const nativeRequests = useRef(new Map<string, Promise<{ id: string }>>())
  const nativeEpoch = useRef(0)

  const selectedGroupId = chatId
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState<'all' | 'dots' | 'grok'>('all')
  const [nativeOpening, setNativeOpening] = useState<{ key: string; epoch: number } | null>(null)
  const [nativeTarget, setNativeTarget] = useState<Pick<NativeBotSummary, 'provider' | 'nativeId'> | undefined>()
  const [botsOpen, setBotsOpen] = useState(false)
  const [botAction, setBotAction] = useState<{ bot: ChatGroupView; mode: 'edit' | 'remove' } | null>(null)
  const [accessTarget, setAccessTarget] = useState<ChatGroupView | null>(null)
  const [linkTarget, setLinkTarget] = useState<ChatGroupView | 'new' | null>(null)
  const [context, setContext] = useState<(ReturnType<typeof messageContextAnchor> & { group: ChatGroupView; owner: HTMLElement | null }) | null>(null)
  const [error, setError] = useState('')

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
      if (botGroups.find((group) => group.id === id)?.bot?.browserUrl) {
        void api.call('bot.refresh', { id }).catch(() => {})
      }
    },
    [actions, act, botGroups, conversationsPrefs],
  )

  const clearSelectedGroup = useCallback(() => {
    void act('view.open', { kind: 'chats', chatsSubpage: 'dot-grok' })
  }, [act])

  const manageNative = useCallback((item?: Pick<NativeBotSummary, 'provider' | 'nativeId'>) => {
    nativeEpoch.current++
    setNativeOpening(null)
    setNativeTarget(item)
    setBotsOpen(true)
  }, [])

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

  const nativeSummary =
    native.catalog && !native.catalog.providers.some((p) => p.available || p.stale)
      ? uiText('Connect native bots')
      : native.catalog
        ? uiText(
            native.catalog.totals.complete
              ? '{0} bots · {1} groups'
              : 'Available: {0} bots · {1} groups',
            [native.catalog.totals.bots, native.catalog.totals.groups],
          )
        : uiText('Loading native directory…')

  const providerErrors = useMemo(
    () => (native.catalog?.providers ?? []).filter((provider) => Boolean(provider.error)),
    [native.catalog?.providers],
  )

  const providerNotices = useMemo(() => {
    const byError = new Map<string, string[]>()
    for (const provider of providerErrors) {
      if (!provider.error) continue
      const names = byError.get(provider.error) ?? []
      names.push(botProviderLabel(provider.provider))
      byError.set(provider.error, names)
    }
    return [...byError]
  }, [providerErrors])

  const totalCount = botGroups.length + nativeCandidates.length

  return (
    <NativeBotManageContext.Provider value={manageNative}>
      <NativeBotDirectoryContext.Provider value={nativeBotItems}>
        <div
          className={`dot-grok-subpage${selectedGroup ? ' has-conversation' : ''}`}
          data-dot-grok-subpage="true"
        >
          <aside className="dot-grok-sidebar" aria-label="Dot & Grok">
            <header className="dot-grok-sidebar-header chats-sidebar-top">
              <div className="chats-sidebar-title">
                <h2>{isZh ? '会话' : 'Conversations'}</h2>
                {totalCount > 0 && <span className="dot-grok-heading-count">{totalCount}</span>}
              </div>
              <div className="chats-sidebar-tools">
              {themeToggle}
              <button type="button" aria-label={isZh ? '关联 Chrome 会话' : 'Link Chrome conversation'}
                title={isZh ? '关联 Chrome 会话' : 'Link Chrome conversation'} onClick={() => setLinkTarget('new')}>
                <Icon name="link" />
              </button>
              <button
                type="button"
                aria-label={uiText('Refresh native directory')}
                title={uiText('Refresh native directory')}
                disabled={native.loading}
                onClick={() => {
                  void native.refresh()
                  onRefreshCatalogs?.()
                }}
              >
                <Icon name="refresh" />
              </button>
              <button
                type="button"
                aria-label={uiText('Manage native bots and groups')}
                title={nativeSummary}
                onClick={() => manageNative()}
              >
                <Icon name="robot" />
              </button>
              </div>
            </header>

            <div className="dot-grok-search-row">
              <label className="dot-grok-search">
                <Icon name="search" />
                <input
                  type="search"
                  aria-label={isZh ? '搜索 Dot 与 Grok' : 'Search Dot & Grok'}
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
            {providerNotices.map(([notice, names]) => (
              <div className="dot-grok-connection-note" role="status" key={notice}>
                <Icon name="link" />
                <div><strong>{names.join(' · ')}</strong><span>{notice}</span></div>
              </div>
            ))}
            {providerErrors.some((provider) => provider.error?.includes('chrome://extensions')) && (
              <button type="button" className="chats-toolbar-btn" onClick={() => void api.call('bot.browser-reload')
                .then(() => window.setTimeout(() => void native.refresh(), 1400))
                .catch((cause) => setError((cause as Error).message))}>
                {isZh ? '重新加载 Chrome 中转扩展' : 'Reload Chrome relay'}
              </button>
            )}

            <div className="dot-grok-contacts message-contacts" role="list" aria-label="Dot & Grok">
              {filteredGroups.map((group) => {
                const key = conversationKey('group', group.id)
                const prefs = conversationsPrefs[key] ?? EMPTY_PREFS
                const current = selectedGroupId === group.id
                const unread = !!prefs.unread || !!group.unread
                const timestamp = group.lastMessage?.createdAt ?? null
                const bot = group.bot!
                const snippet = bot.issue ? (
                  <span className="message-bot-issue">
                    <Icon name="warning" />
                    {botIssueLabel(bot.issue)}
                  </span>
                ) : group.lastMessage ? (
                  <>
                    <b className="message-snippet-author">
                      {group.lastMessage.author?.kind === 'operator'
                        ? uiText('You')
                        : group.lastMessage.authorName}
                      :{' '}
                    </b>
                    {group.lastMessage.removed
                      ? uiText('Message withdrawn')
                      : plainMessagePreview(group.lastMessage.text)}
                  </>
                ) : (
                  uiText(botConversationSubtitle(bot))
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
                      <BotGroupAvatar group={group} />
                      <span className="message-contact-content">
                        <span className="message-contact-line">
                          <strong>{group.name}</strong>
                          <span className="message-role-pill">{botProviderLabel(bot.provider)}</span>
                          {prefs.pinned && <Icon name="pinned" />}
                          <time
                            dateTime={timestamp ? new Date(timestamp).toISOString() : undefined}
                            title={timestamp ? formatMessageDateTime(timestamp, true) : undefined}
                          >
                            {dateLabel(timestamp)}
                          </time>
                        </span>
                        <span className="message-contact-line message-contact-preview">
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
                  <Icon name="robot" />
                  <strong role="status">
                    {native.loading ? (isZh ? '正在加载会话…' : 'Loading conversations…') :
                      needle || providerFilter !== 'all' ? (isZh ? '没有匹配的会话' : 'No matching conversations') :
                      category ? (isZh ? '此分类还没有会话' : 'No conversations in this category') :
                        (isZh ? '暂无 Dot 或 Grok 会话' : 'No Dot or Grok conversations')}
                  </strong>
                  {!native.loading && (needle || category || providerFilter !== 'all') && (
                    <button type="button" onClick={() => { setQuery(''); setProviderFilter('all'); if (category) onShowAll() }}>
                      {isZh ? '清除筛选' : 'Clear filters'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </aside>

          <div className="dot-grok-stage message-stage">
            {selectedGroup ? (
              <DotGrokConversation
                key={selectedGroup.id}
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
                <h2>{isZh ? '选择或连接原生 Dot / Grok' : 'Choose or connect a Dot & Grok bot'}</h2>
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
                  <button type="button" onClick={() => setLinkTarget('new')}>
                    <Icon name="link" /><span>{isZh ? '关联 Chrome 会话' : 'Link Chrome conversation'}</span><Icon name="arrow-right" />
                  </button>
                  <button type="button" onClick={() => manageNative()}>
                    <Icon name="robot" />
                    <span>{uiText('Manage native bots and groups')}</span>
                    <Icon name="arrow-right" />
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
              <button role="menuitem" onClick={() => {setLinkTarget(context.group);setContext(null)}}>
                <Icon name="link" />{isZh ? '关联 Chrome 会话' : 'Link Chrome conversation'}
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  const g = context.group
                  setContext(null)
                  manageNative(
                    nativeBotItems.find(
                      (item) =>
                        item.connectionId === g.id ||
                        (item.provider === g.bot?.provider &&
                          (item.nativeId === g.bot?.nativeId || item.messagingId === g.bot?.remoteId)),
                    ),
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
                onClose={() => {
                  setBotsOpen(false)
                  void native.refresh()
                }}
                onRefresh={() => {
                  void native.refresh()
                  onRefreshCatalogs?.()
                }}
                onOpen={(id) => {
                  setBotsOpen(false)
                  selectGroup(id)
                }}
              />
            </Suspense>
          )}
        </div>
      </NativeBotDirectoryContext.Provider>
    </NativeBotManageContext.Provider>
  )
})
