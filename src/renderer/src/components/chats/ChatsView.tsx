import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import type { ChatStatusSnapshot } from '../../../../shared/chats'
import type { Session, Store } from '../../../../shared/types'
import type { ChatsSubpage } from '../../../../shared/view'
import { api } from '../../api'
import { MessageWallpaper } from '../../chat/MessageWallpaper'
import { useSelectionMotion } from '../../chat/useSelectionMotion'
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../../chat/telegramRipple'
import { isImeComposing } from '../../utils/clientPlatform'
import { useI18n } from '../../i18n'
import { consumeChatsSubpageIntent, useChatsSubpageIntent } from '../../navigation/hubActivityStore'
import '../../styles/chats-subpages.css'
import type { GroupDraft } from '../GroupConversationCore'
import { Icon } from '../Icon'
import {
  ChatsCategoryEditor, ChatsCategoryMembership, ChatsCategoryRail, useChatsCategories,
  type CategoryCandidate, type ChatsCategory,
} from './ChatsCategories'
import { WebAiSubpage } from './WebAiSubpage'

const LazyDotGrokSubpage = lazy(() =>
  import('./DotGrokSubpage').then((m) => ({ default: m.DotGrokSubpage })),
)

const LazyBoardSubpage = lazy(() =>
  import('./BoardSubpage').then((m) => ({ default: m.BoardSubpage })),
)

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
  const subpage = (active ? intent?.subpage : undefined) ?? chatsSubpage ?? 'web'
  const webActive = active && subpage === 'web'
  const boardActive = active && subpage === 'board'
  const showCategories = subpage !== 'board'
  const categoryState = useChatsCategories(subpage)
  const modeRail = useRef<HTMLElement>(null)
  useSelectionMotion(modeRail, '.chats-mode-pill[aria-selected="true"]', subpage)
  const [webCandidates, setWebCandidates] = useState<CategoryCandidate[]>([])
  const dotCandidates = useMemo(() => groups.flatMap((group) => group.bot ? [{
    id: group.id, title: group.name, description: group.bot.provider === 'dots' ? 'Dot' : 'Grok',
  }] : []), [groups])
  const candidates = subpage === 'web' ? webCandidates : dotCandidates
  const [categoryDialog, setCategoryDialog] = useState<{
    scope: ChatsSubpage
    category?: ChatsCategory
    member?: CategoryCandidate
    assignment?: boolean
  }>()
  const organize = (id: string) => {
    const member = candidates.find((item) => item.id === id)
    if (member) setCategoryDialog({ scope: subpage, member, assignment: categoryState.categories.length > 0 })
  }
  const closeCategory = () => setCategoryDialog(undefined)
  const selectedCategory = categoryState.selected
  const [dotGrokMounted, setDotGrokMounted] = useState(() => subpage === 'dot-grok')
  const [boardMounted, setBoardMounted] = useState(() => subpage === 'board')
  const [status, setStatus] = useState<ChatStatusSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const statusRequest = useRef<Promise<void> | null>(null)
  const statusDirty = useRef(false)
  const [localTheme, setLocalTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'dark' || saved === 'light') return saved
    return document.documentElement.dataset.shellTheme === 'dark' ? 'dark' : 'light'
  })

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

  const trackRelay = webActive || boardActive || status !== null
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

  const themeButton = (
    <button type="button" id="btn-theme" data-chats-theme-toggle="true" className="chats-icon-btn"
      aria-label={isZh ? '切换明暗主题' : 'Toggle theme'} title={isZh ? '切换明暗主题' : 'Toggle theme'}
      onClick={() => {
        const next = localTheme === 'dark' ? 'light' : 'dark'
        localStorage.setItem(THEME_KEY, next)
        setLocalTheme(next)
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
      data-chats-subpage-active={subpage}
      data-chats-has-categories={(showCategories && categoryState.categories.length > 0) || undefined}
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
              <span>Web AI</span>
            </button>
            <button type="button" role="tab" id="chats-tab-dot-grok" className="chats-mode-pill" data-chats-subpage="dot-grok"
              aria-controls="chats-panel-dot-grok" tabIndex={subpage === 'dot-grok' ? 0 : -1} aria-selected={subpage === 'dot-grok'}
              onClick={() => selectSubpage('dot-grok')}>
              <span>Dot &amp; Grok</span>
              {dotGrokUnread > 0 && <span className="chats-subpage-badge" aria-label={isZh ? `${dotGrokUnread} 条未读` : `${dotGrokUnread} unread`}>
                {dotGrokUnread > 99 ? '99+' : dotGrokUnread}
              </span>}
            </button>
            <button type="button" role="tab" id="chats-tab-board" className="chats-mode-pill" data-chats-subpage="board"
              aria-controls="chats-panel-board" tabIndex={subpage === 'board' ? 0 : -1} aria-selected={subpage === 'board'}
              onClick={() => selectSubpage('board')}>
              <span>Board</span>
            </button>
          </nav>
          {showCategories && (
            <button type="button" className="chats-icon-btn chats-category-create"
              aria-label={isZh ? '新建分类' : 'New category'} title={isZh ? '新建分类' : 'New category'}
              aria-haspopup="dialog" onClick={() => setCategoryDialog({ scope: subpage })}><Icon name="add" /></button>
          )}
        </div>
        {showCategories && categoryState.categories.length > 0 && (
          <ChatsCategoryRail key={subpage} categories={categoryState.categories} selected={selectedCategory?.id}
            candidates={candidates} isZh={isZh} onSelect={categoryState.select}
            onEdit={(category) => setCategoryDialog({ scope: subpage, category })}
            onRemove={categoryState.remove} />
        )}
      </header>

      {active && categoryDialog?.scope === subpage && (
        categoryDialog.assignment && categoryDialog.member
          ? <ChatsCategoryMembership item={categoryDialog.member} categories={categoryState.categories} isZh={isZh} theme={localTheme}
              onClose={closeCategory} onCreate={() => setCategoryDialog({ ...categoryDialog, assignment: false })}
              onSave={(ids) => { categoryState.assign(categoryDialog.member!.id, ids); closeCategory() }} />
          : <ChatsCategoryEditor initial={categoryDialog.category} member={categoryDialog.member}
              categories={categoryState.categories} candidates={candidates} isZh={isZh} theme={localTheme}
              onClose={closeCategory} onSave={(item) => { categoryState.save(item); closeCategory() }} />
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
          onRefreshStatus={refreshStatus}
          category={webActive ? selectedCategory : undefined}
          onShowAll={() => categoryState.select()}
          onCatalog={setWebCandidates}
          onOrganize={organize}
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
          <Suspense fallback={<p className="chats-stage-empty chats-dot-loading" role="status">{isZh ? '正在加载对话…' : 'Loading conversations…'}</p>}>
            <LazyDotGrokSubpage
              active={Boolean(active && subpage === 'dot-grok')}
              store={store}
              act={act}
              chatId={intent?.botGroupId ?? chatId}
              groups={groups}
              sessions={sessions}
              groupDrafts={groupDrafts}
              onRefreshCatalogs={onRefreshCatalogs}
              onOpenEmployee={onOpenEmployee}
              category={subpage === 'dot-grok' ? selectedCategory : undefined}
              onShowAll={() => categoryState.select()}
              onOrganize={organize}
              themeToggle={subpage === 'dot-grok' ? themeButton : undefined}
            />
          </Suspense>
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
          <Suspense fallback={<p className="chats-stage-empty chats-dot-loading" role="status">{isZh ? '正在加载 Board…' : 'Loading Board…'}</p>}>
            <LazyBoardSubpage
              active={boardActive}
              status={status}
              groups={groups}
              onRefreshStatus={refreshStatus}
              themeToggle={subpage === 'board' ? themeButton : undefined}
            />
          </Suspense>
        )}
      </div>
    </section>
  )
})
