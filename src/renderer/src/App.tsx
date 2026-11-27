import { AvatarCatalogContext } from './components/AvatarCatalog'
import { CharacterActivityContext } from './components/EmployeePortrait'
import type { MessageAvatarState } from './components/MessageListAvatar'
import { AmbientFeedbackIsland } from './components/AmbientFeedbackIsland'
import { dismissAmbientFeedbackByKey, emitAmbientFeedback } from './chat/ambientFeedback'
import { useHubQuickPeek } from './navigation/hubActivityStore'
import { AudioPlaybackProvider, useAudioPlayback } from './chat/AudioPlayback'
import { AudioDock } from './chat/AudioDock'
import { translate as uiText, useI18n, setInterfaceLanguage } from './i18n'
import { MessengerProvider, useMessengerActions, useMessengerSelection, useMessengerUI } from './components/useMessenger'
import { MessageView } from './components/MessageView'
import { NewsView } from './components/NewsView'
import { useChannelCatalog } from './components/useChannels'
import { CONVERGED_CHANNEL_ID } from '../../shared/channels'
import type { GroupDraft } from './components/GroupConversation'
import { useChatCatalog } from './components/useChatCatalog'
import { PrivateConversation, composerDraftCache, type ComposerDraftCache } from './components/PrivateConversation'
import { retainEqual, createRefreshQueue } from './snapshot'
import { readSnapshot } from './readSnapshot'
import { syncAppStore } from './state/appStore'
import { sessionStore, useSessionByCardId, useSessionSummaries } from './state/sessionStore'
import { employeeInitializing, employeeReady, type Session, type Store, type StoredSession } from '../../shared/types'
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type RefObject } from 'react'
import { api } from './api'
import { HomeView } from './components/HomeView'
import { DEFAULT_PREFERENCES, mergePreferences, readableThemeAccent, presentationForView, type ShellTheme } from '../../shared/preferences'
import { VIEW_MUTATIONS } from '../../shared/app-views'
import type { ViewState } from '../../shared/view'

let cachedLibraryView: ComponentType<any> | null = null
let cachedChannelConversation: ComponentType<any> | null = null
let cachedGroupConversation: ComponentType<any> | null = null

let libraryPromise: Promise<{ default: ComponentType<any> }> | null = null
let channelPromise: Promise<{ default: ComponentType<any> }> | null = null
let groupPromise: Promise<{ default: ComponentType<any> }> | null = null

const loadLibraryView = () =>
  (libraryPromise ??= import('./components/LibraryView').then((m) => {
    cachedLibraryView = m.LibraryView
    return { default: m.LibraryView }
  }))
const loadChannelConversation = () =>
  (channelPromise ??= import('./components/ChannelConversation').then((m) => {
    cachedChannelConversation = m.ChannelConversation
    return { default: m.ChannelConversation }
  }))
const loadGroupConversation = () =>
  (groupPromise ??= import('./components/GroupConversation').then((m) => {
    cachedGroupConversation = m.GroupConversation
    return { default: m.GroupConversation }
  }))

const LazyLibraryView = lazy(loadLibraryView)
const LazyChannelConversation = lazy(loadChannelConversation)
const LazyGroupConversation = lazy(loadGroupConversation)
const LazyHubQuickPeekDrawer = lazy(() => import('./components/HubQuickPeekDrawer'))

function DeferredHubQuickPeekHost() {
  const activePeek = useHubQuickPeek()
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    if (activePeek) setMounted(true)
  }, [activePeek])
  if (!mounted && !activePeek) return null
  return (
    <Suspense fallback={null}>
      <LazyHubQuickPeekDrawer />
    </Suspense>
  )
}

const EMPTY_DRAFTS: Record<string, string> = {}

function sameViewExceptRevision(a: ViewState, b: ViewState): boolean {
  if (a === b) return true
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'revision') continue
    const va = (a as Record<string, unknown>)[key]
    const vb = (b as Record<string, unknown>)[key]
    if (va === vb) continue
    if (key === 'returnTo' && retainEqual(va, vb) === va) continue
    return false
  }
  return true
}

function AudioDockShellObserver({ appRef }: { appRef: RefObject<HTMLDivElement | null> }) {
  const active = Boolean(useAudioPlayback()?.selected)
  useLayoutEffect(() => {
    const el = appRef.current
    if (!el) return
    if (active) el.dataset.audioDock = 'true'
    else delete el.dataset.audioDock
  }, [appRef, active])
  return null
}

function MessengerShellState({ appRef }: { appRef: RefObject<HTMLDivElement | null> }) {
  const library = Boolean(useMessengerUI()?.library)
  const selecting = Boolean(useMessengerSelection()?.selection)
  useLayoutEffect(() => {
    const el = appRef.current
    if (!el) return
    if (library) el.dataset.messageLibrary = 'true'
    else delete el.dataset.messageLibrary
  }, [appRef, library])
  useLayoutEffect(() => {
    const el = appRef.current
    if (!el) return
    if (selecting) el.dataset.messageSelecting = 'true'
    else delete el.dataset.messageSelecting
  }, [appRef, selecting])
  return null
}

const ViewedPrivateConversation = memo(function ViewedPrivateConversation(
  props: Omit<ComponentProps<typeof PrivateConversation>, 'liveSession'>,
) {
  const liveSession = useSessionByCardId(props.employee.id)
  return <PrivateConversation {...props} liveSession={liveSession} />
})

function AppContent() {
  useI18n()
  useEffect(() => api.rendererReady(), [])

  const messengerActions = useMessengerActions()!
  const [store, setStore] = useState<Store>({ sessions: [] })
  useLayoutEffect(() => {
    syncAppStore(store)
  }, [store])
  const avatarCatalog = useMemo(() => store.avatarCatalog, [store.avatarCatalog?.revision])
  useEffect(() => {
    if (store.preferences) setInterfaceLanguage(store.preferences.language ?? DEFAULT_PREFERENCES.language)
  }, [store.preferences?.language])

  const chatCatalog = useChatCatalog()
  const channelCatalog = useChannelCatalog(true)
  const groupDrafts = useRef<Record<string, GroupDraft>>({})
  useEffect(() => {
    document.documentElement.style.setProperty('--page-zoom', String(store.preferences?.pageZoom ?? 1))
    if (api.mode === 'web') document.documentElement.style.zoom = String(store.preferences?.pageZoom ?? 1)
  }, [store.preferences?.pageZoom])

  const sessions = useSessionSummaries()
  const characterActivityRef = useRef<Record<string, MessageAvatarState>>({})
  const characterActivity = useMemo(() => {
    const liveByCard = new Map(sessions.map((s) => [s.cardId ?? s.id, s]))
    const next: Record<string, MessageAvatarState> = {}
    for (const card of store.sessions) {
      const live = liveByCard.get(card.id)
      next[card.id] =
        !employeeReady(card) || card.workspaceError || live?.approvals?.length || live?.error
          ? 'attention'
          : live?.busy
            ? live.activityPreview?.kind === 'speech'
              ? 'responding'
              : 'working'
            : 'idle'
    }
    const retained = retainEqual(characterActivityRef.current, next)
    characterActivityRef.current = retained
    return retained
  }, [store.sessions, sessions])

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null)
  const draftCaches = useRef<{ messages: ComposerDraftCache; work: ComposerDraftCache }>({
    messages: composerDraftCache(),
    work: composerDraftCache(),
  })
  const lastOpenedRef = useRef(new Map<string, { sessionId: string; mode: 'messages' | 'conversation' }>())
  const [error, setError] = useState('')
  const [view, setView] = useState<ViewState>({ kind: 'messages', revision: 0 })

  const presentation = presentationForView(view)
  const mergedPreferences = useMemo(() => mergePreferences(store.preferences), [store.preferences])
  const shellThemePref: ShellTheme = mergedPreferences.shellTheme
  const appliedShellThemeRef = useRef<{ resolved?: 'light' | 'dark'; themeColor?: string }>({})
  useLayoutEffect(() => {
    const root = document.documentElement
    if (root.dataset.presentation !== presentation) root.dataset.presentation = presentation
  }, [presentation])

  // Unified global shell theme: resolves 'system' via prefers-color-scheme and never flashes on view switches.
  useLayoutEffect(() => {
    const root = document.documentElement
    const media =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : null
    const applyShellTheme = () => {
      const resolved: 'light' | 'dark' =
        shellThemePref === 'system' ? (media?.matches ? 'dark' : 'light') : shellThemePref
      if (appliedShellThemeRef.current.resolved !== resolved || root.dataset.shellTheme !== resolved) {
        root.dataset.shellTheme = resolved
        root.dataset.theme = resolved === 'dark' ? 'space' : 'white'
        appliedShellThemeRef.current.resolved = resolved
      }
      const themeColor = mergedPreferences.themeColor || DEFAULT_PREFERENCES.themeColor
      if (appliedShellThemeRef.current.themeColor !== themeColor) {
        appliedShellThemeRef.current.themeColor = themeColor
        root.style.setProperty('--custom-theme-color', themeColor)
        root.style.setProperty('--custom-theme-accent', readableThemeAccent(themeColor))
      }
    }
    applyShellTheme()
    if (shellThemePref !== 'system' || !media) return
    media.addEventListener('change', applyShellTheme)
    return () => media.removeEventListener('change', applyShellTheme)
  }, [shellThemePref, mergedPreferences.themeColor])

  const embeddedAgentConversation = view.kind === 'conversation' && view.returnTo?.kind === 'messages'
  const standaloneConversation =
    view.kind === 'conversation' && (view.returnTo?.kind === 'news' || view.returnTo?.kind === 'library')
  const libraryActive = presentation === 'library' && !standaloneConversation
  const newsActive = presentation === 'news' && !standaloneConversation
  const inMessageView = presentation === 'messages' && !standaloneConversation

  const serverViewRevisionRef = useRef(-1)
  const lastConfirmedViewRef = useRef<ViewState>({ kind: 'messages', revision: 0 })
  const navIntentTokenRef = useRef(0)
  const pendingNavCallsRef = useRef(0)
  const showView = useCallback((state: ViewState, force = false) => {
    setView((previous) => {
      if (!force && state.revision < previous.revision) return previous
      if (sameViewExceptRevision(previous, state)) {
        return previous
      }
      return state
    })
  }, [])

  const viewedSession = useRef<string | null>(null)
  const refresh = useMemo(
    () =>
      createRefreshQueue(async (configuration, detail, status) => {
        const [saved, live] = await Promise.all([
          configuration ? api.call<Store>('session.list') : Promise.resolve(null),
          status ? api.call<Session[]>('session.list', { live: true, summary: true }) : Promise.resolve(null),
        ])
        const requested = viewedSession.current
        const snapshot =
          detail && requested && live?.some((item) => item.id === requested)
            ? await readSnapshot<Session>('session.snapshot', { id: requested })
            : undefined
        if (saved) setStore((previous) => retainEqual(previous, saved))
        if (live) sessionStore.setSummaries(live, viewedSession.current, snapshot)
      }),
    [],
  )

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let snapshotTimer: ReturnType<typeof setTimeout> | undefined
    let configuration = false
    let conversation = false
    let status = false
    const schedule = (full = false, detail = false, live = true) => {
      configuration ||= full
      conversation ||= detail
      status ||= live || detail
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        const fullFlag = configuration
        const detailFlag = conversation
        const liveFlag = status
        configuration = false
        conversation = false
        status = false
        void refresh(fullFlag, detailFlag, liveFlag).catch((e) => setError((e as Error).message ?? String(e)))
      }, 65)
    }
    const scheduleViewedSnapshot = (targetSessionId: string) => {
      if (sessionStore.isDeltaStreamingHealthy(targetSessionId)) return
      if (snapshotTimer) return
      snapshotTimer = setTimeout(() => {
        snapshotTimer = undefined
        if (viewedSession.current !== targetSessionId) return
        if (sessionStore.isDeltaStreamingHealthy(targetSessionId)) return
        void readSnapshot<Session>('session.snapshot', { id: targetSessionId })
          .then((snapshot) => {
            if (!snapshot || viewedSession.current !== snapshot.id) return
            sessionStore.applyFullSnapshot(snapshot)
          })
          .catch(() => {})
      }, 120)
    }
    const applySessionPatch = (payload: { sessionId?: string; cardId?: string; closed?: boolean; summary?: Session }) => {
      const sid = payload?.sessionId
      if (!sid) return
      if (payload.closed) {
        sessionStore.applySummaryPatch(payload)
        return
      }
      if (!payload.summary) {
        schedule(false, viewedSession.current === sid, true)
        return
      }
      sessionStore.applySummaryPatch(payload)
      if (viewedSession.current === sid) scheduleViewedSnapshot(sid)
    }
    const off = api.onEvent((event) => {
      if (event.channel === 'client:connected') {
        schedule(true, true)
      } else if (event.channel === 'view:changed') {
        const payload = event.payload as ViewState
        if (payload.revision > serverViewRevisionRef.current) {
          serverViewRevisionRef.current = payload.revision
          lastConfirmedViewRef.current = payload
          if (pendingNavCallsRef.current === 0) showView(payload)
        }
      } else if (event.channel === 'store:changed') {
        schedule(true, false, !event.payload?.changes || event.payload.changes.authority)
      } else if (event.channel === 'hosts:changed' || event.channel === 'access:changed') {
        schedule(true)
      } else if (event.channel === 'session:patch') {
        applySessionPatch(event.payload as { sessionId?: string; closed?: boolean; summary?: Session })
      } else if (
        event.channel === 'session:message' ||
        event.channel === 'session:codex' ||
        event.channel === 'session:agent' ||
        event.channel === 'session:context-event'
      ) {
        // High-frequency stream tokens are already coalesced into `session:patch` on Core;
        // only fetch single-session transcript snapshot if this exact native session is open.
        if (viewedSession.current && event.payload?.sessionId === viewedSession.current) {
          scheduleViewedSnapshot(viewedSession.current)
        }
      } else if (event.channel.startsWith('session:')) {
        // Fallback for non-patch session events (e.g. session:result/session:end) without flooding session.list
        const sid = event.payload?.sessionId as string | undefined
        if (sid && viewedSession.current === sid) scheduleViewedSnapshot(sid)
      }
    })
    void api
      .call<ViewState>('view.get')
      .then((state) => {
        if (state.revision > serverViewRevisionRef.current) {
          serverViewRevisionRef.current = state.revision
          lastConfirmedViewRef.current = state
          if (pendingNavCallsRef.current === 0) showView(state)
        }
      })
      .catch((e) => setError((e as Error).message ?? String(e)))
    void refresh().catch((e) => setError((e as Error).message ?? String(e)))
    return () => {
      off()
      clearTimeout(timer)
      clearTimeout(snapshotTimer)
    }
  }, [refresh, showView])

  const storeRef = useRef(store)
  storeRef.current = store
  const viewRef = useRef(view)
  viewRef.current = view
  const lastMessageNavRef = useRef<Pick<ViewState, 'employee' | 'chatId'>>({})
  if (view.kind === 'messages') {
    lastMessageNavRef.current = {
      employee: view.employee,
      chatId: view.chatId,
    }
  } else if (view.kind === 'conversation' && view.returnTo?.kind === 'messages') {
    lastMessageNavRef.current = {
      employee: view.returnTo.employee ?? view.employee,
      chatId: view.returnTo.chatId,
    }
  }
  const lastNewsNavRef = useRef<Pick<ViewState, 'channelId' | 'sourceId'>>({})
  if (view.kind === 'news') {
    lastNewsNavRef.current = {
      channelId: view.channelId,
      sourceId: view.sourceId,
    }
  } else if (view.kind === 'conversation' && view.returnTo?.kind === 'news') {
    lastNewsNavRef.current = {
      channelId: view.returnTo.channelId,
      sourceId: view.returnTo.sourceId,
    }
  }

  const act = useCallback(
    async (cmd: string, args?: Record<string, unknown>, propagateError = false) => {
      const prevView = viewRef.current
      const isViewMutation = VIEW_MUTATIONS.has(cmd)
      let myToken = 0
      let appliedOptimistic = false

      if (
        cmd === 'settings.set' &&
        args &&
        (typeof args.shellTheme === 'string' ||
          typeof args.theme === 'string' ||
          (args.viewAppearance && typeof args.viewAppearance === 'object'))
      ) {
        setStore((prev) => {
          const prevPrefs = prev.preferences ?? { ...DEFAULT_PREFERENCES }
          const prevVa = prevPrefs.viewAppearance ?? {}
          const incomingVa = (args.viewAppearance && typeof args.viewAppearance === 'object' ? args.viewAppearance : null) as Record<string, Record<string, unknown>> | null
          const nextVa = incomingVa
            ? {
                ...prevVa,
                ...(incomingVa.messages ? { messages: { ...(prevVa.messages ?? {}), ...incomingVa.messages } } : {}),
                ...(incomingVa.library ? { library: { ...(prevVa.library ?? {}), ...incomingVa.library } } : {}),
                ...(incomingVa.news ? { news: { ...(prevVa.news ?? {}), ...incomingVa.news } } : {}),
              }
            : prevPrefs.viewAppearance
          return {
            ...prev,
            preferences: {
              ...prevPrefs,
              ...(typeof args.shellTheme === 'string' ? { shellTheme: args.shellTheme as ShellTheme } : {}),
              ...(typeof args.theme === 'string' ? { theme: args.theme as any } : {}),
              ...(nextVa ? { viewAppearance: nextVa as any } : {}),
            },
          }
        })
      }

      if (isViewMutation) {
        myToken = ++navIntentTokenRef.current
        pendingNavCallsRef.current++
      }

      if (prevView.kind !== 'employee' && prevView.kind !== 'clone' && prevView.kind !== 'plugin') {
        if (cmd === 'view.select' && typeof args?.id === 'string' && !args.toggleNavigation) {
          const modeId = args.id
          if (modeId === 'library' && prevView.kind !== 'library') {
            appliedOptimistic = true
            showView({
              ...prevView,
              kind: 'library',
              librarySection: prevView.librarySection ?? 'files',
            })
          } else if (modeId === 'news' && prevView.kind !== 'news') {
            appliedOptimistic = true
            showView({
              ...prevView,
              kind: 'news',
              ...lastNewsNavRef.current,
              employee: undefined,
              chatId: undefined,
            })
          } else if (modeId === 'messages' && prevView.kind !== 'messages') {
            appliedOptimistic = true
            showView({
              ...prevView,
              kind: 'messages',
              ...lastMessageNavRef.current,
              channelId: undefined,
              sourceId: undefined,
            })
          }
        } else if (cmd === 'view.open' && args?.kind === 'library') {
          const section =
            (args.librarySection as ViewState['librarySection']) ??
            prevView.librarySection ??
            'files'
          const nextView: ViewState = {
            ...prevView,
            kind: 'library',
            librarySection: section,
            libraryHostId: typeof args.libraryHostId === 'string' ? args.libraryHostId : undefined,
            libraryQuery: typeof args.libraryQuery === 'string' ? args.libraryQuery : undefined,
            details: false,
            tools: undefined,
            settings: undefined,
            returnTo: undefined,
          }
          if (!sameViewExceptRevision(prevView, nextView)) {
            appliedOptimistic = true
            showView(nextView)
          }
        } else if (cmd === 'view.open' && args?.kind === 'news') {
          const nextChannelId = typeof args.channelId === 'string' ? args.channelId : undefined
          const nextSourceId = typeof args.sourceId === 'string' ? args.sourceId : undefined
          if (
            prevView.kind !== 'news' ||
            prevView.channelId !== nextChannelId ||
            prevView.sourceId !== nextSourceId
          ) {
            appliedOptimistic = true
            showView({
              ...prevView,
              kind: 'news',
              channelId: nextChannelId,
              sourceId: nextSourceId,
              employee: undefined,
              chatId: undefined,
              details: false,
              tools: undefined,
              settings: undefined,
              returnTo: undefined,
            })
          }
        } else if (cmd === 'view.open' && args?.kind === 'messages') {
          const nextEmployee = typeof args.employee === 'string' ? args.employee : undefined
          const nextChatId = typeof args.chatId === 'string' ? args.chatId : undefined
          if (
            prevView.kind !== 'messages' ||
            prevView.employee !== nextEmployee ||
            prevView.chatId !== nextChatId
          ) {
            appliedOptimistic = true
            showView({
              ...prevView,
              kind: 'messages',
              employee: nextEmployee,
              chatId: nextChatId,
              channelId: undefined,
              sourceId: undefined,
              details: false,
              tools: undefined,
            })
          }
        } else if (cmd === 'view.open' && args?.kind === 'conversation' && typeof args.employee === 'string') {
          const card = storeRef.current.sessions.find((c) => c.id === args.employee)
          if (card && employeeReady(card)) {
            appliedOptimistic = true
            const returnTo =
              prevView.kind === 'library'
                ? { kind: 'library' as const, librarySection: prevView.librarySection }
                : prevView.kind === 'news'
                  ? {
                      kind: 'news' as const,
                      ...(prevView.channelId
                        ? { channelId: prevView.channelId, ...(prevView.sourceId ? { sourceId: prevView.sourceId } : {}) }
                        : {}),
                    }
                  : prevView.kind === 'messages'
                    ? {
                        kind: 'messages' as const,
                        employee: prevView.employee,
                        ...(prevView.chatId ? { chatId: prevView.chatId } : {}),
                      }
                    : prevView.returnTo
            showView({
              ...prevView,
              kind: 'conversation',
              employee: card.id,
              details: !!args.details,
              chatId: undefined,
              channelId: undefined,
              sourceId: undefined,
              tools: undefined,
              settings: undefined,
              returnTo,
            })
          }
        } else if (cmd === 'view.open' && args?.kind === 'settings' && prevView.kind !== 'settings') {
          appliedOptimistic = true
          const returnTo =
            prevView.kind === 'library'
              ? { kind: 'library' as const, librarySection: prevView.librarySection }
              : prevView.kind === 'news'
                ? {
                    kind: 'news' as const,
                    ...(prevView.channelId
                      ? { channelId: prevView.channelId, ...(prevView.sourceId ? { sourceId: prevView.sourceId } : {}) }
                      : {}),
                  }
                : prevView.kind === 'messages'
                  ? {
                      kind: 'messages' as const,
                      employee: prevView.employee,
                      ...(prevView.chatId ? { chatId: prevView.chatId } : {}),
                    }
                  : prevView.returnTo
          showView({
            ...prevView,
            kind: 'settings',
            settings: typeof args.settings === 'string' ? (args.settings as any) : undefined,
            returnTo,
          })
        } else if (cmd === 'view.close') {
          appliedOptimistic = true
          const rt = prevView.returnTo
          if (rt?.kind === 'library') {
            showView({
              revision: prevView.revision,
              kind: 'library',
              librarySection: rt.librarySection ?? 'files',
              ...(prevView.shared ? { shared: prevView.shared } : {}),
            })
          } else if (rt?.kind === 'news') {
            showView({
              revision: prevView.revision,
              kind: 'news',
              ...(rt.channelId ? { channelId: rt.channelId, ...(rt.sourceId ? { sourceId: rt.sourceId } : {}) } : {}),
              ...(prevView.shared ? { shared: prevView.shared } : {}),
            })
          } else if (rt?.kind === 'messages') {
            showView({
              revision: prevView.revision,
              kind: 'messages',
              employee: rt.employee,
              ...(rt.chatId ? { chatId: rt.chatId } : {}),
              ...(prevView.shared ? { shared: prevView.shared } : {}),
            })
          } else {
            showView({
              revision: prevView.revision,
              kind: 'messages',
              ...(prevView.pluginId ? { pluginId: prevView.pluginId } : {}),
              ...(prevView.shared ? { shared: prevView.shared } : {}),
            })
          }
        }
      }

      try {
        setError('')
        const result = await api.call(cmd, args)
        if (isViewMutation) {
          if (result && typeof result === 'object' && 'kind' in result && 'revision' in result) {
            const viewResult = result as ViewState
            if (viewResult.revision >= serverViewRevisionRef.current) {
              serverViewRevisionRef.current = viewResult.revision
              lastConfirmedViewRef.current = viewResult
            }
            if (myToken === navIntentTokenRef.current) showView(viewResult, true)
          }
          return result
        }
        await refresh(true, /^(session|config|approval|commands)\./.test(cmd)).catch((err) =>
          setError(uiText('Change applied, but the display could not refresh: {0}', [(err as Error).message ?? String(err)])),
        )
        return result
      } catch (e) {
        const isLatestNav = !isViewMutation || myToken === navIntentTokenRef.current
        if (appliedOptimistic && isLatestNav) {
          showView(isViewMutation ? lastConfirmedViewRef.current : prevView, true)
        }
        if (propagateError) throw e
        if (isLatestNav) setError((e as Error).message ?? String(e))
        return undefined
      } finally {
        if (isViewMutation) pendingNavCallsRef.current--
      }
    },
    [refresh, showView],
  )

  useEffect(() => {
    let zoom = store.preferences?.pageZoom ?? 1
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('.message-image-dialog,.message-media:fullscreen')) return
      if ((e.metaKey || e.ctrlKey) && ['+', '=', '-', '0'].includes(e.key)) {
        e.preventDefault()
        e.stopPropagation()
        zoom = e.key === '0' ? 1 : Math.max(0.75, Math.min(1.5, Math.round((zoom + (e.key === '-' ? -0.1 : 0.1)) * 100) / 100))
        void act('settings.set', { pageZoom: zoom })
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [store.preferences?.pageZoom, act])

  const standaloneAgentConversation = view.kind === 'conversation' && !embeddedAgentConversation
  const retainedMessageNav = useMemo<Pick<ViewState, 'employee' | 'chatId'>>(() => {
    if (view.kind === 'messages') {
      return {
        employee: view.employee,
        chatId: view.chatId,
      }
    }
    if (embeddedAgentConversation) {
      return { employee: view.employee }
    }
    if (standaloneAgentConversation) {
      return lastMessageNavRef.current.employee === view.employee ? {} : lastMessageNavRef.current
    }
    if (view.kind === 'initialization' && lastMessageNavRef.current.employee === view.employee) {
      return {}
    }
    return lastMessageNavRef.current
  }, [
    view.kind,
    view.employee,
    view.chatId,
    embeddedAgentConversation,
    standaloneAgentConversation,
  ])

  const retainedNewsNav = useMemo<Pick<ViewState, 'channelId' | 'sourceId'>>(() => {
    if (view.kind === 'news') {
      return {
        channelId: view.channelId,
        sourceId: view.sourceId,
      }
    }
    return lastNewsNavRef.current
  }, [view.kind, view.channelId, view.sourceId])

  const activeConversationEmployee =
    view.kind === 'conversation' ? view.employee : retainedMessageNav.employee

  const activeEmployeeCard = useMemo(
    () =>
      activeConversationEmployee
        ? store.sessions.find((c) => c.id === activeConversationEmployee && !c.deleting)
        : undefined,
    [activeConversationEmployee, store.sessions],
  )

  useEffect(() => {
    if (activeEmployeeCard && employeeInitializing(activeEmployeeCard)) {
      if (inMessageView || view.kind === 'conversation') {
        void act('view.open', { kind: 'initialization', employee: activeEmployeeCard.id })
      }
      return
    }
    if (activeEmployeeCard) {
      setSelectedCardId(activeEmployeeCard.id)
      return
    }
    if (view.kind === 'library' || view.kind === 'news') {
      if (selectedCardId && store.sessions.some((c) => c.id === selectedCardId && !c.deleting) && viewedSession.current === null) {
        return
      }
    }
    viewedSession.current = null
    sessionStore.pruneFullSnapshotsExcept(null)
    setSelectedCardId(null)
  }, [view.kind, inMessageView, activeEmployeeCard?.id, activeEmployeeCard?.initialization?.status, selectedCardId, store.sessions, act])

  const closeConversation = useCallback(() => void act('view.close'), [act])
  const clearSelectedCard = useCallback(() => setSelectedCardId(null), [])

  const privateConversationMessageMode = view.kind !== 'conversation'
  const showPrivateConversation =
    (view.kind === 'conversation' || !!retainedMessageNav.employee) &&
    !!activeEmployeeCard &&
    !employeeInitializing(activeEmployeeCard)

  const conversationNode = useMemo(
    () =>
      showPrivateConversation && activeEmployeeCard ? (
        <ViewedPrivateConversation
          employee={activeEmployeeCard}
          store={store}
          view={view}
          messageMode={privateConversationMessageMode}
          embeddedAgentConversation={embeddedAgentConversation}
          inMessageView={inMessageView}
          viewedSessionRef={viewedSession}
          draftCachesRef={draftCaches}
          lastOpenedRef={lastOpenedRef}
          act={act}
          refresh={refresh}
          onClose={closeConversation}
          onError={setError}
          onClearedSelection={clearSelectedCard}
        />
      ) : null,
    [
      showPrivateConversation,
      activeEmployeeCard,
      store,
      view,
      privateConversationMessageMode,
      embeddedAgentConversation,
      inMessageView,
      act,
      refresh,
      closeConversation,
      clearSelectedCard,
    ],
  )

  const audioTitle = useCallback(
    (ref: string) => {
      const [kind, id] = ref.split(':')
      return kind === 'group'
        ? chatCatalog.groups.find((group) => group.id === id)?.name ?? uiText('Former group')
        : store.sessions.find((card) => card.id === id)?.title ?? uiText('Former teammate')
    },
    [store.sessions, chatCatalog.groups],
  )
  const audioDockElement = useMemo(() => <AudioDock />, [])

  // On-demand heavy view mounting + background idle hibernation (15s default).
  const [messageMounted, setMessageMounted] = useState(inMessageView)
  const [newsMounted, setNewsMounted] = useState(newsActive)
  const [libraryMounted, setLibraryMounted] = useState(libraryActive)

  useEffect(() => {
    if (inMessageView) setMessageMounted(true)
  }, [inMessageView])

  useEffect(() => {
    if (newsActive) setNewsMounted(true)
  }, [newsActive])

  useEffect(() => {
    if (libraryActive) {
      setLibraryMounted(true)
      return
    }
    if (!libraryMounted) return
    const idleMs = Math.max(
      200,
      Number((window as unknown as { __AEXUS_VIEW_HIBERNATE_MS?: number }).__AEXUS_VIEW_HIBERNATE_MS) || 15_000,
    )
    const timer = window.setTimeout(() => {
      setLibraryMounted(false)
    }, idleMs)
    return () => window.clearTimeout(timer)
  }, [libraryActive, libraryMounted])

  const showMessage = inMessageView || messageMounted
  const showNews = newsActive || newsMounted
  const showLibrary = libraryActive || libraryMounted
  const viewFallback = useMemo(() => <div style={{ flex: 1, minWidth: 0, minHeight: 0, background: 'var(--bg)' }} />, [])

  const handleSelectChannel = useCallback(
    (id: string, sourceId?: string) => act('view.open', { kind: 'news', channelId: id, ...(sourceId ? { sourceId } : {}) }),
    [act],
  )
  const handleBackToAllFeeds = useCallback(() => void act('view.open', { kind: 'news', channelId: CONVERGED_CHANNEL_ID }), [act])
  const handleRefreshCatalogs = useCallback(() => {
    void chatCatalog.refresh()
    void channelCatalog.refresh()
  }, [chatCatalog.refresh, channelCatalog.refresh])
  const handleSelectGroup = useCallback((id: string) => act('view.open', { kind: 'messages', chatId: id }), [act])
  const handleNewEmployee = useCallback(() => void act('view.open', { kind: 'employee' }), [act])
  const handleOpenMessageCard = useCallback(
    (card: StoredSession) => act('view.open', { kind: employeeInitializing(card) ? 'initialization' : 'messages', employee: card.id }),
    [act],
  )
  const handlePrivateFromGroup = useCallback((id: string) => void act('view.open', { kind: 'messages', employee: id }), [act])

  const groupUnread = useMemo(() => chatCatalog.groups.filter((group) => group.unread).length, [chatCatalog.groups])
  const onAudioReveal = useCallback(
    (track: { conversation: string; messageId: string }) => {
      messengerActions.setLibrary(null)
      void messengerActions.navigate({ conversation: track.conversation, id: track.messageId })
    },
    [messengerActions],
  )

  const appRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!error) {
      dismissAmbientFeedbackByKey('app-error')
      return
    }
    emitAmbientFeedback({
      source: 'error',
      dedupeKey: 'app-error',
      tone: 'error',
      role: 'alert',
      priority: 'high',
      icon: 'warning',
      label: error,
      durationMs: 7500,
      onDismiss: () => setError((prev) => (prev === error ? '' : prev)),
    })
  }, [error])
  const activeChannel =
    retainedNewsNav.channelId && retainedNewsNav.channelId !== CONVERGED_CHANNEL_ID
      ? channelCatalog.channels.find((channel) => channel.id === retainedNewsNav.channelId)
      : undefined
  const activeGroup = retainedMessageNav.chatId
    ? chatCatalog.groups.find((group) => group.id === retainedMessageNav.chatId)
    : undefined

  const channelCompRef = useRef<ComponentType<any> | null>(null)
  const groupCompRef = useRef<ComponentType<any> | null>(null)
  const libraryCompRef = useRef<ComponentType<any> | null>(null)
  if (activeChannel && !channelCompRef.current) channelCompRef.current = cachedChannelConversation ?? LazyChannelConversation
  if (activeGroup && !groupCompRef.current) groupCompRef.current = cachedGroupConversation ?? LazyGroupConversation
  if (showLibrary && !libraryCompRef.current) libraryCompRef.current = cachedLibraryView ?? LazyLibraryView
  const ChannelComp = channelCompRef.current ?? LazyChannelConversation
  const GroupComp = groupCompRef.current ?? LazyGroupConversation
  const LibraryComp = libraryCompRef.current ?? LazyLibraryView

  const newsStageChild = useMemo(() => {
    if (!retainedNewsNav.channelId || retainedNewsNav.channelId === CONVERGED_CHANNEL_ID) return undefined
    return activeChannel ? (
      <Suspense fallback={viewFallback}>
        <ChannelComp
          key={retainedNewsNav.channelId + '/' + (retainedNewsNav.sourceId ?? '')}
          sourceId={retainedNewsNav.sourceId}
          store={store}
          channel={activeChannel}
          onBack={handleBackToAllFeeds}
        />
      </Suspense>
    ) : (
      <div className="message-welcome">
        <h2>{channelCatalog.ready ? uiText('Channel unavailable') : uiText('Loading channel…')}</h2>
        <p>{channelCatalog.error}</p>
        <button onClick={handleBackToAllFeeds}>{uiText('Back to conversations')}</button>
      </div>
    )
  }, [
    retainedNewsNav.channelId,
    retainedNewsNav.sourceId,
    activeChannel,
    store,
    channelCatalog.ready,
    channelCatalog.error,
    handleBackToAllFeeds,
    viewFallback,
    ChannelComp,
  ])

  const messageStageChild = useMemo(() => {
    if (embeddedAgentConversation) return conversationNode || undefined
    if (retainedMessageNav.chatId) {
      return activeGroup ? (
        <Suspense fallback={viewFallback}>
          <GroupComp
            key={retainedMessageNav.chatId}
            group={activeGroup}
            store={store}
            sessions={sessions}
            drafts={groupDrafts.current}
            onBack={closeConversation}
            onPrivate={handlePrivateFromGroup}
          />
        </Suspense>
      ) : (
        <div className="message-welcome">
          <h2>{chatCatalog.ready ? uiText('Group unavailable') : uiText('Loading group…')}</h2>
          <p>{chatCatalog.error}</p>
          <button onClick={closeConversation}>{uiText('Back to conversations')}</button>
        </div>
      )
    }
    return (!standaloneAgentConversation ? conversationNode : null) || undefined
  }, [
    embeddedAgentConversation,
    standaloneAgentConversation,
    conversationNode,
    retainedMessageNav.chatId,
    activeGroup,
    store,
    sessions,
    chatCatalog.ready,
    chatCatalog.error,
    closeConversation,
    handlePrivateFromGroup,
    viewFallback,
    GroupComp,
  ])

  return (
    <AvatarCatalogContext.Provider value={avatarCatalog}>
      <CharacterActivityContext.Provider value={characterActivity}>
        <AudioPlaybackProvider titleFor={audioTitle} onReveal={onAudioReveal}>
          <div
            ref={appRef}
            className={`app in-office ${view.pluginId ? 'in-plugin' : ''} ${inMessageView ? 'in-messages' : ''}`}
            data-mounted-views={[showMessage && 'messages', showNews && 'news', showLibrary && 'library'].filter(Boolean).join(',')}
          >
            <AudioDockShellObserver appRef={appRef} />
            <MessengerShellState appRef={appRef} />
            <HomeView
              underHeader={audioDockElement}
              groupUnread={groupUnread}
              store={store}
              groups={chatCatalog.groups}
              channels={channelCatalog.channels}
              view={view}
              act={act}
            >
              {showMessage && (
                <MessageView
                  active={inMessageView}
                  store={store}
                  groups={chatCatalog.groups}
                  groupError={chatCatalog.error}
                  onRefresh={handleRefreshCatalogs}
                  groupId={retainedMessageNav.chatId}
                  onGroup={handleSelectGroup}
                  sessions={sessions}
                  selectedId={retainedMessageNav.employee}
                  drafts={EMPTY_DRAFTS}
                  onNew={handleNewEmployee}
                  onOpen={handleOpenMessageCard}
                >
                  {messageStageChild}
                </MessageView>
              )}
              {showNews && (
                <NewsView
                  active={newsActive}
                  store={store}
                  channels={channelCatalog.channels}
                  channelId={retainedNewsNav.channelId}
                  sourceId={retainedNewsNav.sourceId}
                  onChannel={handleSelectChannel}
                  onRefresh={handleRefreshCatalogs}
                >
                  {newsStageChild}
                </NewsView>
              )}
              {showLibrary && (
                <Suspense fallback={libraryActive ? viewFallback : null}>
                  <LibraryComp store={store} view={view} act={act} active={libraryActive} />
                </Suspense>
              )}
            </HomeView>
            {standaloneAgentConversation && conversationNode}
            <AmbientFeedbackIsland />
            <DeferredHubQuickPeekHost />
          </div>
        </AudioPlaybackProvider>
      </CharacterActivityContext.Provider>
    </AvatarCatalogContext.Provider>
  )
}

export default function App() {
  return (
    <MessengerProvider enabled>
      <AppContent />
    </MessengerProvider>
  )
}
