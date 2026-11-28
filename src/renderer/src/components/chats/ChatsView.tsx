import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import type { ChatStatusSnapshot } from '../../../../shared/chats'
import type { Session, Store } from '../../../../shared/types'
import type { ChatsSubpage } from '../../../../shared/view'
import { api } from '../../api'
import { useI18n } from '../../i18n'
import { consumeChatsSubpageIntent, useChatsSubpageIntent } from '../../navigation/hubActivityStore'
import '../../styles/chats-subpages.css'
import type { GroupDraft } from '../GroupConversationCore'
import { Icon } from '../Icon'
import { WebAiSubpage } from './WebAiSubpage'

const LazyDotGrokSubpage = lazy(() =>
  import('./DotGrokSubpage').then((m) => ({ default: m.DotGrokSubpage })),
)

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
  const [subpage, setSubpage] = useState<ChatsSubpage>(() =>
    chatsSubpage === 'dot-grok' ? 'dot-grok' : 'web',
  )
  const [dotGrokMounted, setDotGrokMounted] = useState(() => subpage === 'dot-grok')
  const [status, setStatus] = useState<ChatStatusSnapshot | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [localTheme, setLocalTheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.dataset.shellTheme === 'dark' ? 'dark' : 'light',
  )
  const intent = useChatsSubpageIntent()

  useEffect(() => {
    if (chatsSubpage === 'web' || chatsSubpage === 'dot-grok') {
      setSubpage(chatsSubpage)
      if (chatsSubpage === 'dot-grok') setDotGrokMounted(true)
    }
  }, [chatsSubpage])

  useEffect(() => {
    if (!intent) return
    setSubpage(intent.subpage)
    if (intent.subpage === 'dot-grok') {
      setDotGrokMounted(true)
      if (!intent.botGroupId) consumeChatsSubpageIntent(intent.intentId)
    } else {
      consumeChatsSubpageIntent(intent.intentId)
    }
  }, [intent])

  const selectSubpage = useCallback(
    (next: ChatsSubpage) => {
      setSubpage(next)
      if (next === 'dot-grok') setDotGrokMounted(true)
      void act('view.select', { id: 'chats', chatsSubpage: next })
    },
    [act],
  )

  const refreshStatus = useCallback(async () => {
    setLoading(true)
    try {
      const next = await api.call<ChatStatusSnapshot>('chats.status')
      setStatus(next)
      setError('')
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!active) return
    void refreshStatus()
    const off = api.onEvent((event) => {
      if (event.channel === 'chats:changed' || event.channel === 'chats:status') {
        void refreshStatus()
      }
    })
    return off
  }, [active, refreshStatus])

  return (
    <section
      className="chats-view"
      data-chats-view="true"
      data-view="chats"
      data-theme={localTheme}
      data-chats-subpage-active={subpage}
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
        background: 'var(--bg)',
        color: 'var(--fg)',
        ...(!active ? { contain: 'layout style paint' } : {}),
      }}
    >
      <header className="chats-subpage-header">
        <nav
          className="chats-subpage-switcher"
          role="tablist"
          aria-label={isZh ? 'Chats 子页面切换' : 'Chats subpages'}
        >
          <button
            type="button"
            role="tab"
            className="chats-subpage-tab"
            data-chats-subpage="web"
            aria-selected={subpage === 'web'}
            onClick={() => selectSubpage('web')}
          >
            <Icon name="comment" />
            <span>{isZh ? 'Web AI 对话' : 'Web AI'}</span>
          </button>
          <button
            type="button"
            role="tab"
            className="chats-subpage-tab"
            data-chats-subpage="dot-grok"
            aria-selected={subpage === 'dot-grok'}
            onClick={() => selectSubpage('dot-grok')}
          >
            <Icon name="robot" />
            <span>Dot &amp; Grok</span>
            {dotGrokUnread > 0 && <span className="chats-subpage-badge">{dotGrokUnread}</span>}
          </button>
        </nav>
        <button
          type="button"
          id="btn-theme"
          data-chats-theme-toggle="true"
          className="chats-toolbar-btn"
          title={isZh ? '切换明暗主题' : 'Toggle theme'}
          onClick={() => setLocalTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        >
          <Icon name={localTheme === 'dark' ? 'lightbulb' : 'color-mode'} />
          <span>{localTheme === 'dark' ? (isZh ? '深色' : 'Dark') : isZh ? '浅色' : 'Light'}</span>
        </button>
      </header>

      <div
        className="chats-web-subpage"
        data-chats-subpage-panel="web"
        hidden={subpage !== 'web'}
        inert={subpage !== 'web'}
      >
        <WebAiSubpage
          active={Boolean(active && subpage === 'web')}
          status={status}
          loading={loading}
          error={error}
          onRefreshStatus={refreshStatus}
        />
      </div>

      {dotGrokMounted && (
        <div
          className="chats-dot-grok-subpage"
          data-chats-subpage-panel="dot-grok"
          hidden={subpage !== 'dot-grok'}
          inert={subpage !== 'dot-grok'}
        >
          <Suspense fallback={null}>
            <LazyDotGrokSubpage
              active={Boolean(active && subpage === 'dot-grok')}
              store={store}
              act={act}
              chatId={chatId}
              groups={groups}
              sessions={sessions}
              groupDrafts={groupDrafts}
              onRefreshCatalogs={onRefreshCatalogs}
              onOpenEmployee={onOpenEmployee}
            />
          </Suspense>
        </div>
      )}
    </section>
  )
})
