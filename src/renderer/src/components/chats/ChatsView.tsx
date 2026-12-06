import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import { inferChatsEntryKind, type ChatStatusSnapshot } from '../../../../shared/chats'
import { isDarkThemeId, PRESENTATION_VIEWS } from '../../../../shared/preferences'
import type { Session, Store } from '../../../../shared/types'
import type { ChatsSubpage } from '../../../../shared/view'
import { api } from '../../api'
import { MessageWallpaper } from '../../chat/MessageWallpaper'
import { clientModSymbol, isImeComposing } from '../../utils/clientPlatform'
import { useI18n } from '../../i18n'
import { activeDialog } from '../../office/useDialogFocus'
import { consumeChatsSubpageIntent, useChatsSubpageIntent } from '../../navigation/hubActivityStore'
import '../../styles/chats-subpages.css'
import type { GroupDraft } from '../GroupConversationCore'
import { Icon } from '../Icon'
import { BotGroupAvatar } from './BotGroupAvatar'
import {
  ChatsCategoryEditor,
  ChatsCategoryMembership,
  useChatsCategories,
  type CategoryCandidate,
  type ChatsCategory,
} from './ChatsCategories'
import { ChatsUnifiedSidebar } from './ChatsUnifiedSidebar'
import type {
  BoardSidebarBridge,
  BoardSidebarSnapshot,
  DotGrokSidebarBridge,
  DotGrokSidebarSnapshot,
  WebAiSidebarBridge,
  WebAiSidebarSnapshot,
} from './chatsUnifiedBridge'
import { BoardSubpage } from './BoardSubpage'
import { DotGrokSubpage } from './DotGrokSubpage'
import { WebAiSubpage } from './WebAiSubpage'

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

function categoryIdForSubpage(subpage: ChatsSubpage): string {
  if (subpage === 'dot-grok') return 'type:dot-grok'
  if (subpage === 'board') return 'type:board'
  return 'type:web'
}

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
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const intent = useChatsSubpageIntent()
  const subpage: ChatsSubpage = (active ? intent?.subpage : undefined) ?? chatsSubpage ?? 'web'
  const webActive = active && subpage === 'web'
  const dotGrokActive = active && subpage === 'dot-grok'
  const boardActive = active && subpage === 'board'

  const categoryState = useChatsCategories()
  const selectedCategory = categoryState.selected

  // Track external subpage navigations vs in-category clicks so clicking a Board/Cloud Bot
  // inside "All" or "gpt" switches the right stage without kicking the user out of their category.
  const suppressSubpageSyncRef = useRef<ChatsSubpage | null>(null)
  const prevSubpageRef = useRef<ChatsSubpage>(subpage)
  const mountedInitialRef = useRef(false)

  useEffect(() => {
    const prev = prevSubpageRef.current
    prevSubpageRef.current = subpage
    if (!mountedInitialRef.current) {
      mountedInitialRef.current = true
      if (subpage === 'board' || subpage === 'dot-grok') {
        categoryState.select(categoryIdForSubpage(subpage))
      } else if (categoryState.selectedId === 'type:board' || categoryState.selectedId === 'type:dot-grok') {
        const target = categoryState.selectedId === 'type:board' ? 'board' : 'dot-grok'
        suppressSubpageSyncRef.current = target
        void act('view.select', { id: 'chats', chatsSubpage: target })
      }
      return
    }
    if (prev !== subpage) {
      if (suppressSubpageSyncRef.current === subpage) {
        suppressSubpageSyncRef.current = null
        return
      }
      suppressSubpageSyncRef.current = null
      categoryState.select(categoryIdForSubpage(subpage))
    }
  }, [subpage, act, categoryState.select, categoryState.selectedId])

  const webBridgeRef = useRef<WebAiSidebarBridge | null>(null)
  const dotBridgeRef = useRef<DotGrokSidebarBridge | null>(null)
  const boardBridgeRef = useRef<BoardSidebarBridge | null>(null)

  const [webSnapshot, setWebSnapshot] = useState<WebAiSidebarSnapshot | null>(null)
  const [dotSnapshot, setDotSnapshot] = useState<DotGrokSidebarSnapshot | null>(null)
  const [boardSnapshot, setBoardSnapshot] = useState<BoardSidebarSnapshot | null>(null)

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

  const dotCandidates = useMemo<CategoryCandidate[]>(
    () =>
      groups.flatMap((group) =>
        group.bot
          ? [
              {
                id: group.id,
                kind: 'dot-grok' as const,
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

  const allCandidates = useMemo<CategoryCandidate[]>(
    () => [...boardCandidates, ...webCandidates, ...dotCandidates],
    [boardCandidates, webCandidates, dotCandidates],
  )
  const candidatesReady = webCatalogReady || boardCatalogReady || dotCandidates.length > 0

  const [categoryDialog, setCategoryDialog] = useState<{
    category?: ChatsCategory
    member?: CategoryCandidate
    assignment?: boolean
  }>()

  const organize = useCallback(
    (id: string) => {
      const member = allCandidates.find((item) => item.id === id)
      if (member) {
        setCategoryDialog({ member, assignment: true })
      }
    },
    [allCandidates],
  )
  const closeCategory = useCallback(() => setCategoryDialog(undefined), [])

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
    if (active && intent && intent.subpage === chatsSubpage && (!intent.botGroupId || intent.botGroupId === chatId)) {
      consumeChatsSubpageIntent(intent.intentId)
    }
  }, [active, chatId, chatsSubpage, intent])

  const switchStage = useCallback(
    (next: ChatsSubpage, keepCategory = true, botChatId?: string) => {
      if (intent) consumeChatsSubpageIntent(intent.intentId)
      if (keepCategory) suppressSubpageSyncRef.current = next
      if (next === 'dot-grok' && botChatId) {
        void act('view.open', { kind: 'chats', chatsSubpage: 'dot-grok', chatId: botChatId })
      } else if (subpage !== next) {
        void act('view.select', { id: 'chats', chatsSubpage: next })
      }
    },
    [act, intent, subpage],
  )

  const handleSelectCategory = useCallback(
    (id?: string) => {
      categoryState.select(id)
      if (id === 'type:web') switchStage('web', true)
      else if (id === 'type:dot-grok') switchStage('dot-grok', true)
      else if (id === 'type:board') switchStage('board', true)
    },
    [categoryState.select, switchStage],
  )

  const handleOpenWebCharacter = useCallback(
    (id: string) => {
      switchStage('web', true)
      webBridgeRef.current?.openCharacter(id)
    },
    [switchStage],
  )

  const handleOpenWebGroup = useCallback(
    (id: string) => {
      switchStage('web', true)
      webBridgeRef.current?.openGroup(id)
    },
    [switchStage],
  )

  const handleOpenCloudBot = useCallback(
    (id: string) => {
      if (subpage !== 'dot-grok') suppressSubpageSyncRef.current = 'dot-grok'
      dotBridgeRef.current?.selectGroup(id)
      switchStage('dot-grok', true, id)
    },
    [subpage, switchStage],
  )

  const handleOpenBoard = useCallback(
    (id: string) => {
      boardBridgeRef.current?.selectBoard(id)
      switchStage('board', true)
    },
    [switchStage],
  )

  const openBoardWebChat = useCallback(
    (id: string) => {
      setRequestedWebChat(id)
      switchStage('web', true)
    },
    [switchStage],
  )

  const openBoardBotChat = useCallback(
    (groupId: string) => {
      switchStage('dot-grok', true, groupId)
    },
    [switchStage],
  )

  const clearRequestedWebChat = useCallback(() => setRequestedWebChat(undefined), [])

  const ensureWebVisible = useCallback(() => switchStage('web', true), [switchStage])
  const ensureDotVisible = useCallback(() => switchStage('dot-grok', true), [switchStage])
  const ensureBoardVisible = useCallback(() => switchStage('board', true), [switchStage])

  const refreshStatus = useCallback((): Promise<void> => {
    if (statusRequest.current) {
      statusDirty.current = true
      return statusRequest.current
    }
    setLoading(true)
    const request = api
      .call<ChatStatusSnapshot>('chats.status')
      .then((next) => {
        setStatus(next)
        setError('')
      })
      .catch((cause) => {
        setError((cause as Error).message)
      })
      .finally(() => {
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

  const handleRefreshAll = useCallback(() => {
    void refreshStatus()
    webBridgeRef.current?.refresh()
    dotBridgeRef.current?.refresh()
    boardBridgeRef.current?.refresh()
    onRefreshCatalogs?.()
  }, [refreshStatus, onRefreshCatalogs])

  const trackRelay = active || status !== null
  useEffect(() => {
    if (!trackRelay) return
    void refreshStatus()
    const off = api.onEvent((event) => {
      if (
        (event.channel === 'chats:changed' && event.payload?.kind === 'providers') ||
        event.channel === 'chats:status' ||
        event.channel === 'client:connected'
      ) {
        void refreshStatus()
      }
    })
    return off
  }, [trackRelay, refreshStatus])

  const relayInUse = active
  const offline =
    !status?.nativeWebViewAvailable &&
    status?.mode === 'waiting_extension' &&
    !status.extensionListenError &&
    !status.extensionNeedsUpdate
  const attemptedWake = useRef(false)
  useEffect(() => {
    if (!relayInUse || !offline) {
      attemptedWake.current = false
      return
    }
    if (attemptedWake.current) return
    attemptedWake.current = true
    void api.call('chats.connect').then(refreshStatus).catch((cause) => setError((cause as Error).message))
  }, [relayInUse, offline, refreshStatus])

  const themeButton = (
    <button
      type="button"
      id="btn-theme"
      data-chats-theme-toggle="true"
      className="chats-icon-btn"
      aria-label={isZh ? '切换明暗主题' : 'Toggle theme'}
      title={isZh ? '切换明暗主题' : 'Toggle theme'}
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
      }}
    >
      <Icon name={localTheme === 'dark' ? 'lightbulb' : 'color-mode'} />
    </button>
  )

  return (
    <section
      className="chats-view is-unified-chats"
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

      <ChatsUnifiedSidebar
        isZh={isZh}
        activeStage={subpage}
        status={status}
        loading={loading}
        categories={categoryState.categories}
        selectedCategory={selectedCategory}
        candidates={allCandidates}
        candidatesReady={candidatesReady}
        dotGrokUnread={dotGrokUnread}
        sidebarCollapsed={sidebarCollapsed}
        themeToggle={themeButton}
        webSnapshot={webSnapshot}
        dotSnapshot={dotSnapshot}
        boardSnapshot={boardSnapshot}
        webBridgeRef={webBridgeRef}
        dotBridgeRef={dotBridgeRef}
        boardBridgeRef={boardBridgeRef}
        onSelectCategory={handleSelectCategory}
        onCreateCategory={() => setCategoryDialog({})}
        onEditCategory={(category) => setCategoryDialog({ category })}
        onRemoveCategory={categoryState.remove}
        onToggleSidebar={toggleSidebar}
        onOpenWebCharacter={handleOpenWebCharacter}
        onOpenWebGroup={handleOpenWebGroup}
        onOpenCloudBot={handleOpenCloudBot}
        onOpenBoard={handleOpenBoard}
        onRefreshAll={handleRefreshAll}
      />

      <div className="chats-unified-stage">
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
            viewActive={active}
            hideSidebar
            bridgeRef={webBridgeRef}
            onSidebarSnapshot={setWebSnapshot}
            onEnsureVisible={ensureWebVisible}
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
          <DotGrokSubpage
            active={dotGrokActive}
            viewActive={active}
            hideSidebar
            bridgeRef={dotBridgeRef}
            onSidebarSnapshot={setDotSnapshot}
            onEnsureVisible={ensureDotVisible}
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
            category={dotGrokActive ? selectedCategory : undefined}
            onShowAll={() => categoryState.select()}
            onOrganize={organize}
          />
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
          <BoardSubpage
            active={boardActive}
            viewActive={active}
            hideSidebar
            bridgeRef={boardBridgeRef}
            onSidebarSnapshot={setBoardSnapshot}
            onEnsureVisible={ensureBoardVisible}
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
          />
        </div>
      </div>

      {active && categoryDialog && (
        categoryDialog.assignment && categoryDialog.member ? (
          <ChatsCategoryMembership
            item={categoryDialog.member}
            categories={categoryState.categories}
            candidates={allCandidates}
            isZh={isZh}
            theme={localTheme}
            onClose={closeCategory}
            onCreate={() => setCategoryDialog({ ...categoryDialog, assignment: false })}
            onSave={async (ids) => {
              const member = categoryDialog.member!
              await categoryState.assign(member.id, member.kind ?? inferChatsEntryKind(member.id), ids)
              closeCategory()
            }}
          />
        ) : (
          <ChatsCategoryEditor
            initial={categoryDialog.category}
            member={categoryDialog.member}
            categories={categoryState.categories}
            candidates={allCandidates}
            isZh={isZh}
            theme={localTheme}
            onClose={closeCategory}
            onSave={async (item, isEdit) => {
              await categoryState.save(item, isEdit)
              closeCategory()
            }}
          />
        )
      )}
    </section>
  )
})
