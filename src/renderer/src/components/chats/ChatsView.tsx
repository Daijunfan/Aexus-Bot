import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import type { ChatStatusSnapshot } from '../../../../shared/chats'
import { isDarkThemeId, PRESENTATION_VIEWS } from '../../../../shared/preferences'
import type { Session, Store } from '../../../../shared/types'
import type { ChatsSubpage } from '../../../../shared/view'
import { api } from '../../api'
import { MessageWallpaper } from '../../chat/MessageWallpaper'
import { useSelectionMotion } from '../../chat/useSelectionMotion'
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../../chat/telegramRipple'
import { clientModSymbol, isImeComposing } from '../../utils/clientPlatform'
import { useI18n } from '../../i18n'
import { activeDialog } from '../../office/useDialogFocus'
import { consumeChatsSubpageIntent, useChatsSubpageIntent } from '../../navigation/hubActivityStore'
import '../../styles/chats-subpages.css'
import type { GroupDraft } from '../GroupConversationCore'
import { Icon } from '../Icon'
import { BotGroupAvatar } from './BotGroupAvatar'
import {
  ChatsCategoryEditor, ChatsCategoryMembership, ChatsCategoryRail, useChatsCategories,
  type CategoryCandidate, type ChatsCategory,
} from './ChatsCategories'
import { BoardSubpage } from './BoardSubpage'
import { DotGrokSubpage } from './DotGrokSubpage'
import { WebAiSubpage } from './WebAiSubpage'

const SUBPAGE_ORDER: readonly ChatsSubpage[] = ['web', 'dot-grok', 'board']

type Props = {
  active?: boolean
  store: Store
  act: (cmd: string, args?: Record<string, unknown>, propagateError?: boolean) => Promise<any>
  chatsSubpage?: ChatsSubpage
  chatId?: string
  groups?: ChatGroupView[]
  sessions?: Session[]
  groupDrafts?: Record<string, GroupDraft>
  dotGrokUnread?: number
  onRefreshCatalogs?: () => void
  onOpenEmployee?: (id: string) => void
}

const EMPTY_GROUPS: ChatGroupView[] = []
const EMPTY_SESSIONS: Session[] = []
const EMPTY_DRAFTS: Record<string, GroupDraft> = {}
const THEME_KEY = 'aexus.chats-theme'
const SIDEBAR_COLLAPSED_KEY = 'aexus.chats.sidebarCollapsed'

export const ChatsView = memo(function ChatsView({
  active = true,
  store,
  act,
  chatsSubpage,
  chatId,
  groups = EMPTY_GROUPS,
  sessions = EMPTY_SESSIONS,
  groupDrafts = EMPTY_DRAFTS,
  dotGrokUnread = 0,
  onRefreshCatalogs,
  onOpenEmployee,
}: Props) {
  const { language, t: uiText } = useI18n()
  const isZh = language === 'zh-CN'
  const intent = useChatsSubpageIntent()
  const subpage = (active ? intent?.subpage : undefined) ?? chatsSubpage ?? 'web'
  const webActive = active && subpage === 'web'
  const boardActive = active && subpage === 'board'
  const categoryState = useChatsCategories(subpage)
  const modeRail = useRef<HTMLElement>(null)
  useSelectionMotion(modeRail, '.chats-mode-pill[aria-selected="true"]', subpage)
  const [webCandidates, setWebCandidates] = useState<CategoryCandidate[]>([])
  const [webCatalogReady, setWebCatalogReady] = useState(false)
  const [boardCandidates, setBoardCandidates] = useState<CategoryCandidate[]>([])
  const [boardCatalogReady, setBoardCatalogReady] = useState(false)
  const handleWebCatalog = useCallback((items: CategoryCandidate[]) => {
    setWebCandidates(items)
    setWebCatalogReady(true)
  }, [])
  const handleBoardCatalog = useCallback((items: CategoryCandidate[]) => {
    setBoardCandidates(items)
    setBoardCatalogReady(true)
  }, [])
  const dotCandidates = useMemo(
    () =>
      groups.flatMap((group) =>
        group.bot
          ? [
              {
                id: group.id,
                title: group.name,
                description:
                  group.bot.provider === 'dots'
                    ? 'OpenAI Dot'
                    : group.bot.kind === 'group'
                      ? isZh
                        ? 'Grok · 群组'
                        : 'Grok · Group'
                      : 'Grok · Bot',
                avatar: <BotGroupAvatar group={group} />,
              },
            ]
          : [],
      ),
    [groups, isZh],
  )
  const candidates =
    subpage === 'web' ? webCandidates : subpage === 'dot-grok' ? dotCandidates : boardCandidates
  const candidatesReady =
    subpage === 'web' ? webCatalogReady : subpage === 'board' ? boardCatalogReady : true
  const [categoryDialog, setCategoryDialog] = useState<{
    scope: ChatsSubpage
    category?: ChatsCategory
    member?: CategoryCandidate
    assignment?: boolean
  }>()
  const organize = useCallback(
    (id: string) => {
      const member = candidates.find((item) => item.id === id)
      if (member) setCategoryDialog({ scope: subpage, member, assignment: categoryState.categories.length > 0 })
    },
    [candidates, categoryState.categories.length, subpage],
  )
  const closeCategory = useCallback(() => setCategoryDialog(undefined), [])
  const selectedCategory = categoryState.selected
  const [dotGrokMounted, setDotGrokMounted] = useState(() => subpage === 'dot-grok')
  const [boardMounted, setBoardMounted] = useState(() => subpage === 'board')
  const [requestedWebChat, setRequestedWebChat] = useState<string>()
  const [status, setStatus] = useState<ChatStatusSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const statusRequest = useRef<Promise<void> | null>(null)
  const statusDirty = useRef(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  const toggleSidebar = useCallback((next?: boolean) => {
    setSidebarCollapsed((prev) => {
      const value = typeof next === 'boolean' ? next : !prev
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, value ? '1' : '0')
      } catch {
        // Ignore storage write errors in restricted contexts.
      }
      return value
    })
  }, [])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposing(e)) return
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key === '\\') {
        if (activeDialog()) return
        e.preventDefault()
        e.stopPropagation()
        toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, toggleSidebar])

  const themePreference = store.preferences?.shellTheme
  const chatsViewTheme = store.preferences?.viewAppearance?.chats?.theme
  const resolveEffectiveTheme = useCallback((): 'light' | 'dark' => {
    const rootTheme = typeof document !== 'undefined' ? document.documentElement.dataset.theme : undefined
    const rootShell = typeof document !== 'undefined' ? document.documentElement.dataset.shellTheme : undefined
    const systemDark =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : rootShell === 'dark'
    if (themePreference === 'system') {
      if (chatsViewTheme && isDarkThemeId(chatsViewTheme)) return 'dark'
      if (rootTheme && isDarkThemeId(rootTheme)) return 'dark'
      if (rootShell === 'dark' || rootShell === 'light') return rootShell
      return systemDark ? 'dark' : 'light'
    }
    if (themePreference === 'dark' || themePreference === 'light') {
      if (chatsViewTheme) return isDarkThemeId(chatsViewTheme) ? 'dark' : 'light'
      if (rootTheme) return isDarkThemeId(rootTheme) ? 'dark' : 'light'
      return themePreference
    }
    if (chatsViewTheme) return isDarkThemeId(chatsViewTheme) ? 'dark' : 'light'
    if (rootTheme) return isDarkThemeId(rootTheme) ? 'dark' : 'light'
    if (rootShell === 'dark' || rootShell === 'light') return rootShell
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'dark' || saved === 'light') return saved
    return systemDark ? 'dark' : 'light'
  }, [themePreference, chatsViewTheme])
  const [localTheme, setLocalTheme] = useState<'light' | 'dark'>(resolveEffectiveTheme)
  useEffect(() => {
    const sync = () => {
      const next = resolveEffectiveTheme()
      setLocalTheme(next)
      try {
        localStorage.setItem(THEME_KEY, next)
      } catch {
        // Ignore storage write errors.
      }
    }
    sync()
    const cleanups: (() => void)[] = []
    if (themePreference === 'system' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)')
      const onChange = () => sync()
      mq.addEventListener('change', onChange)
      cleanups.push(() => mq.removeEventListener('change', onChange))
    }
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      const observer = new MutationObserver(() => {
        const rootTheme = document.documentElement.dataset.theme
        const rootShell = document.documentElement.dataset.shellTheme
        const next: 'light' | 'dark' | undefined =
          rootTheme ? (isDarkThemeId(rootTheme) ? 'dark' : 'light') :
          rootShell === 'dark' || rootShell === 'light' ? rootShell : undefined
        if (next) {
          setLocalTheme((prev) => (prev === next ? prev : next))
        }
      })
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-shell-theme', 'data-theme'],
      })
      cleanups.push(() => observer.disconnect())
    }
    return () => {
      for (const fn of cleanups) fn()
    }
  }, [resolveEffectiveTheme, themePreference])

  useEffect(() => {
    if (subpage === 'dot-grok') setDotGrokMounted(true)
    if (subpage === 'board') setBoardMounted(true)
    if (active && intent && intent.subpage === chatsSubpage && (!intent.botGroupId || intent.botGroupId === chatId)) {
      consumeChatsSubpageIntent(intent.intentId)
    }
  }, [active, chatId, chatsSubpage, intent, subpage])

  const selectSubpage = useCallback(
    (next: ChatsSubpage) => {
      if (intent) consumeChatsSubpageIntent(intent.intentId)
      void act('view.select', { id: 'chats', chatsSubpage: next })
    },
    [act, intent],
  )
  const openBoardWebChat = useCallback((id: string) => {
    setRequestedWebChat(id)
    selectSubpage('web')
  }, [selectSubpage])
  const openBoardBotChat = useCallback((groupId: string) => {
    if (intent) consumeChatsSubpageIntent(intent.intentId)
    void act('view.select', { id: 'chats', chatsSubpage: 'dot-grok', chatId: groupId })
  }, [act, intent])
  const clearRequestedWebChat = useCallback(() => setRequestedWebChat(undefined), [])

  const refreshStatus = useCallback((): Promise<void> => {
    if (statusRequest.current) {
      statusDirty.current = true
      return statusRequest.current
    }
    setLoading(true)
    const request = api.call<ChatStatusSnapshot>('chats.status').then((next) => {
      setStatus(next)
      setError('')
    }).catch((cause) => {
      setError((cause as Error).message)
    }).finally(() => {
      setLoading(false)
      statusRequest.current = null
      if (statusDirty.current) {
        statusDirty.current = false
        void refreshStatus()
      }
    })
    statusRequest.current = request
    return request
  }, [])

  const trackRelay = active || status !== null
  useEffect(() => {
    if (!trackRelay) return
    void refreshStatus()
    const off = api.onEvent((event) => {
      if ((event.channel === 'chats:changed' && event.payload?.kind === 'providers') ||
          event.channel === 'chats:status' || event.channel === 'client:connected') {
        void refreshStatus()
      }
    })
    return off
  }, [trackRelay, refreshStatus])

  const relayInUse = webActive || boardActive
  const offline = !status?.nativeWebViewAvailable && status?.mode === 'waiting_extension' && !status.extensionListenError && !status.extensionNeedsUpdate
  const attemptedWake = useRef(false)
  useEffect(() => {
    if (!relayInUse || !offline) {
      attemptedWake.current = false
      return
    }
    if (attemptedWake.current) return
    attemptedWake.current = true
    void api.call('chats.connect').then(refreshStatus).catch(cause => setError((cause as Error).message))
  }, [relayInUse, offline, refreshStatus])

  const themeButton = (
    <button type="button" id="btn-theme" data-chats-theme-toggle="true" className="chats-icon-btn"
      aria-label={isZh ? '切换明暗主题' : 'Toggle theme'} title={isZh ? '切换明暗主题' : 'Toggle theme'}
      onClick={() => {
        const next = localTheme === 'dark' ? 'light' : 'dark'
        const nextTheme = next === 'dark' ? 'space' : 'white'
        localStorage.setItem(THEME_KEY, next)
        setLocalTheme(next)
        document.documentElement.dataset.shellTheme = next
        document.documentElement.dataset.theme = nextTheme
        const viewAppearance = Object.fromEntries(
          PRESENTATION_VIEWS.map((view) => [view, { theme: nextTheme }]),
        )
        void act('settings.set', { shellTheme: next, theme: nextTheme, viewAppearance }).catch(() => {})
      }}>
      <Icon name={localTheme === 'dark' ? 'lightbulb' : 'color-mode'} />
    </button>
  )

  return (
    <section
      className="chats-view"
      data-chats-view="true"
      data-view="chats"
      data-theme={localTheme}
      data-sidebar-collapsed={sidebarCollapsed ? 'true' : undefined}
      data-chats-subpage-active={subpage}
      data-chats-has-categories="true"
      aria-label="Chats"
      hidden={!active}
      inert={!active}
      data-view-frozen={!active ? 'true' : undefined}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        background: 'transparent',
        color: 'var(--fg)',
        ...(!active ? { contain: 'layout style paint' } : {}),
      }}
    >
      <MessageWallpaper settings={store.preferences?.messageWallpaper} dark={localTheme === 'dark'} />
      {sidebarCollapsed && (
        <button
          type="button"
          className="chats-sidebar-expand-btn"
          data-chats-sidebar-expand="true"
          aria-label={isZh ? '展开侧边栏' : 'Expand sidebar'}
          title={`${isZh ? '展开侧边栏' : 'Expand sidebar'} (${clientModSymbol()}\\)`}
          onClick={() => toggleSidebar(false)}
        >
          <Icon name="layout-sidebar-left" />
        </button>
      )}
      <header className="chats-sidebar-navigation">
        <div className="chats-mode-row">
          <nav ref={modeRail} className="chats-mode-rail" role="tablist"
            aria-label={isZh ? '对话来源' : 'Chat sources'}
            onPointerDownCapture={(event) => handleTelegramRipplePointerDown(event, '.chats-mode-pill')}
            onClickCapture={(event) => handleTelegramRippleClick(event, '.chats-mode-pill')}
            onKeyDown={(event) => {
              if (isImeComposing(event.nativeEvent) || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const currentIndex = Math.max(0, SUBPAGE_ORDER.indexOf(subpage))
              const next =
                event.key === 'Home'
                  ? SUBPAGE_ORDER[0]
                  : event.key === 'End'
                    ? SUBPAGE_ORDER[SUBPAGE_ORDER.length - 1]
                    : SUBPAGE_ORDER[(currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + SUBPAGE_ORDER.length) % SUBPAGE_ORDER.length]
              selectSubpage(next)
              event.currentTarget.querySelector<HTMLButtonElement>(`[data-chats-subpage="${next}"]`)?.focus({ preventScroll: true })
            }}>
            <button type="button" role="tab" id="chats-tab-web" className="chats-mode-pill" data-chats-subpage="web"
              aria-controls="chats-panel-web" tabIndex={subpage === 'web' ? 0 : -1} aria-selected={subpage === 'web'}
              onClick={() => selectSubpage('web')}>
              <span>{uiText('Web AI')}</span>
            </button>
            <button type="button" role="tab" id="chats-tab-dot-grok" className="chats-mode-pill" data-chats-subpage="dot-grok"
              aria-controls="chats-panel-dot-grok" tabIndex={subpage === 'dot-grok' ? 0 : -1} aria-selected={subpage === 'dot-grok'}
              onClick={() => selectSubpage('dot-grok')}>
              <span>{uiText('Cloud Bots')}</span>
              {dotGrokUnread > 0 && <span className="chats-subpage-badge" aria-label={isZh ? `${dotGrokUnread} 条未读` : `${dotGrokUnread} unread`}>
                {dotGrokUnread > 99 ? '99+' : dotGrokUnread}
              </span>}
            </button>
            <button type="button" role="tab" id="chats-tab-board" className="chats-mode-pill" data-chats-subpage="board"
              aria-controls="chats-panel-board" tabIndex={subpage === 'board' ? 0 : -1} aria-selected={subpage === 'board'}
              onClick={() => selectSubpage('board')}>
              <span>{uiText('Board')}</span>
            </button>
          </nav>
        </div>
        <ChatsCategoryRail
          key={subpage}
          scope={subpage}
          categories={categoryState.categories}
          selected={selectedCategory?.id}
          candidates={candidates}
          candidatesReady={candidatesReady}
          isZh={isZh}
          onSelect={categoryState.select}
          onCreate={() => setCategoryDialog({ scope: subpage })}
          onEdit={(category) => setCategoryDialog({ scope: subpage, category })}
          onRemove={categoryState.remove}
        />
      </header>

      {active && categoryDialog?.scope === subpage && (
        categoryDialog.assignment && categoryDialog.member
          ? <ChatsCategoryMembership
              scope={subpage}
              item={categoryDialog.member}
              categories={categoryState.categories}
              isZh={isZh}
              theme={localTheme}
              onClose={closeCategory}
              onCreate={() => setCategoryDialog({ ...categoryDialog, assignment: false })}
              onSave={async (ids) => {
                await categoryState.assign(categoryDialog.member!.id, ids)
                closeCategory()
              }}
            />
          : <ChatsCategoryEditor
              scope={subpage}
              initial={categoryDialog.category}
              member={categoryDialog.member}
              categories={categoryState.categories}
              candidates={candidates}
              isZh={isZh}
              theme={localTheme}
              onClose={closeCategory}
              onSave={async (item, isEdit) => {
                await categoryState.save(item, isEdit)
                closeCategory()
              }}
            />
      )}

      <div
        className="chats-web-subpage"
        id="chats-panel-web"
        role="tabpanel"
        aria-labelledby="chats-tab-web"
        data-chats-subpage-panel="web"
        hidden={subpage !== 'web'}
        inert={subpage !== 'web'}
      >
        <WebAiSubpage
          active={webActive}
          status={status}
          loading={loading}
          error={error}
          requestedChatId={requestedWebChat}
          onRequestedChatOpened={clearRequestedWebChat}
          onRefreshStatus={refreshStatus}
          category={webActive ? selectedCategory : undefined}
          onShowAll={() => categoryState.select()}
          onCatalog={handleWebCatalog}
          onOrganize={organize}
          parentOverlayOpen={Boolean(categoryDialog)}
          themeToggle={webActive ? themeButton : undefined}
        />
      </div>

      <div
        className="chats-dot-grok-subpage"
        id="chats-panel-dot-grok"
        role="tabpanel"
        aria-labelledby="chats-tab-dot-grok"
        data-chats-subpage-panel="dot-grok"
        hidden={subpage !== 'dot-grok'}
        inert={subpage !== 'dot-grok'}
      >
        {(dotGrokMounted || subpage === 'dot-grok') && (
          <DotGrokSubpage
            active={active && subpage === 'dot-grok'}
            store={store}
            act={act}
            chatId={intent?.botGroupId ?? chatId}
            groups={groups}
            sessions={sessions}
            groupDrafts={groupDrafts}
            nativeWebViewAvailable={Boolean(status?.nativeWebViewAvailable)}
            parentOverlayOpen={Boolean(categoryDialog)}
            onRefreshCatalogs={onRefreshCatalogs}
            onOpenEmployee={onOpenEmployee}
            category={subpage === 'dot-grok' ? selectedCategory : undefined}
            onShowAll={() => categoryState.select()}
            onOrganize={organize}
            themeToggle={subpage === 'dot-grok' ? themeButton : undefined}
          />
        )}
      </div>

      <div
        className="chats-board-subpage"
        id="chats-panel-board"
        role="tabpanel"
        aria-labelledby="chats-tab-board"
        data-chats-subpage-panel="board"
        hidden={subpage !== 'board'}
        inert={subpage !== 'board'}
      >
        {(boardMounted || subpage === 'board') && (
          <BoardSubpage
            active={boardActive}
            status={status}
            groups={groups}
            theme={localTheme}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={toggleSidebar}
            onRefreshStatus={refreshStatus}
            onOpenWebChat={openBoardWebChat}
            onOpenBotChat={openBoardBotChat}
            category={boardActive ? selectedCategory : undefined}
            onShowAll={() => categoryState.select()}
            onCatalog={handleBoardCatalog}
            onOrganize={organize}
            themeToggle={subpage === 'board' ? themeButton : undefined}
          />
        )}
      </div>
    </section>
  )
})
