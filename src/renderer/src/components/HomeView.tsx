import { onPluginFlush } from '../plugins'
import { useBeforeUnloadGuard } from './useBeforeUnloadGuard'
import { interfaceLanguage, translate as uiText, useI18n } from '../i18n'
import { retainEqual } from '../snapshot'
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChannelView } from '../../../shared/channels'
import type { ChatGroupView } from '../../../shared/chat-groups'
import { hubEntityKey, hubEntitySummaryLabel, type HubEntityRef } from '../../../shared/hub-entity'
import { employeeReady, type Session, type Store, type StoredSession } from '../../../shared/types'
import type { PluginDescriptor } from '../../../shared/plugins'
import { api } from '../api'
import type { ChatsSubpage, ViewState } from '../../../shared/view'
import { mergePreferences, presentationForView } from '../../../shared/preferences'
import { ApplicationLauncher } from './ApplicationLauncher'
import { useDialogFocus } from '../office/useDialogFocus'
import { TeamViews, hasVisibleModalDialog } from './TeamViews'
import { BackButton } from './BackButton'
import { GlobalActivityPill } from './GlobalActivityPill'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { motionAllowed, playViewReveal } from '../chat/surfaceMotion'
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../chat/telegramRipple'
import { HUB_HISTORY_RECORD_EVENT } from '../navigation/hubActivityStore'
import { openHubEntity } from '../navigation/hubRouter'
import { clientModSymbol, clientPrimaryModifierKey, isClientMac, isImeComposing } from '../utils/clientPlatform'
import { Icon } from './Icon'

const EmployeeProfile = lazy(() => import('./EmployeeProfile').then((m) => ({ default: m.EmployeeProfile })))
const EmployeeInitialization = lazy(() =>
  import('./EmployeeInitialization').then((m) => ({ default: m.EmployeeInitialization })),
)
const CloneEmployeeForm = lazy(() => import('./CloneEmployeeForm').then((m) => ({ default: m.CloneEmployeeForm })))
const SettingsPanel = lazy(() => import('./SettingsPanel').then((m) => ({ default: m.SettingsPanel })))
const GlobalCommandPalette = lazy(() =>
  import('./GlobalCommandPalette').then((m) => ({ default: m.GlobalCommandPalette })),
)
const ShortcutCheatsheetModal = lazy(() =>
  import('./ShortcutCheatsheetModal').then((m) => ({ default: m.ShortcutCheatsheetModal })),
)
const EmployeeForm = lazy(() => import('../office/OfficeForms').then((m) => ({ default: m.EmployeeForm })))

type Action = (cmd: string, args?: Record<string, unknown>, propagateError?: boolean) => Promise<any>

type NavTarget =
  | { kind: 'chats'; chatsSubpage?: ChatsSubpage; chatId?: string }
  | { kind: 'messages'; employee?: string; chatId?: string }
  | { kind: 'news'; channelId?: string; sourceId?: string }
  | { kind: 'hub'; ref: HubEntityRef }

const MAX_NAV_HISTORY = 30
const MODAL_EXIT_MS = 135

function extractNavTarget(view: ViewState): NavTarget | null {
  if (view.kind === 'chats') {
    const chatsSubpage: ChatsSubpage =
      view.chatsSubpage === 'dot-grok' || view.chatsSubpage === 'board' ? view.chatsSubpage : 'web'
    return {
      kind: 'chats',
      chatsSubpage,
      ...(chatsSubpage === 'dot-grok' && view.chatId ? { chatId: view.chatId } : {}),
    }
  }
  if (view.kind === 'messages') {
    return {
      kind: 'messages',
      employee: view.employee,
      chatId: view.chatId,
    }
  }
  if (view.kind === 'news') {
    return {
      kind: 'news',
      channelId: view.channelId,
      sourceId: view.sourceId,
    }
  }
  return null
}

function navTargetKey(target: NavTarget): string {
  if (target.kind === 'hub') return `hub:${hubEntityKey(target.ref)}`
  if (target.kind === 'chats') {
    const subpage: ChatsSubpage =
      target.chatsSubpage === 'dot-grok' || target.chatsSubpage === 'board' ? target.chatsSubpage : 'web'
    return subpage === 'dot-grok' && target.chatId ? `chats:${subpage}:${target.chatId}` : `chats:${subpage}`
  }
  if (target.kind === 'news') return target.channelId ? `news:chn:${target.channelId}:${target.sourceId ?? ''}` : 'news:root'
  if (target.employee) return `messages:emp:${target.employee}`
  if (target.chatId) return `messages:grp:${target.chatId}`
  return 'messages:root'
}

function navTargetDomain(target: NavTarget): 'chats' | 'library' | 'messages' | 'news' {
  if (target.kind === 'hub') {
    if (target.ref.kind === 'library') return 'library'
    if (target.ref.channelId || target.ref.conversation.startsWith('channel:')) return 'news'
    return 'messages'
  }
  return target.kind
}

function sameChatLocation(
  msgTarget: Extract<NavTarget, { kind: 'messages' }>,
  ref: HubEntityRef,
): boolean {
  if (ref.kind !== 'chat') return false
  if (msgTarget.employee) return ref.conversation === `employee:${msgTarget.employee}`
  if (msgTarget.chatId) return ref.conversation === `group:${msgTarget.chatId}`
  return !ref.conversation
}

function sameNewsLocation(
  newsTarget: Extract<NavTarget, { kind: 'news' }>,
  ref: HubEntityRef,
): boolean {
  if (ref.kind !== 'chat') return false
  if (newsTarget.channelId) {
    if (ref.conversation !== `channel:${newsTarget.channelId}`) return false
    return !newsTarget.sourceId || !ref.sourceId || newsTarget.sourceId === ref.sourceId
  }
  return false
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(
    target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable ||
      target.closest('.xterm'),
  )
}

export const HomeView = memo(function HomeView({
  groupUnread = 0,
  store,
  sessions: _sessions,
  groups = [],
  channels = [],
  view,
  act,
  children,
  underHeader,
}: {
  groupUnread?: number
  children?: ReactNode
  underHeader?: ReactNode
  store: Store
  sessions?: Session[]
  groups?: ChatGroupView[]
  channels?: ChannelView[]
  view: ViewState
  act: Action
}) {
  useI18n()
  const channelUnread = useMemo(
    () => channels.reduce((sum, ch) => sum + Math.max(0, Number(ch.unreadCount) || 0), 0),
    [channels],
  )
  const [spotlightOpen, setSpotlightOpen] = useState(false)
  const [spotlightClosing, setSpotlightClosing] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [shortcutsClosing, setShortcutsClosing] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const [modHint, setModHint] = useState(false)
  const spotlightExitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const shortcutsExitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const layoutRef = useRef<HTMLDivElement>(null)
  const activeMode = presentationForView(view)
  const activeModeRef = useRef(activeMode)
  activeModeRef.current = activeMode
  const prevActiveModeRef = useRef(activeMode)
  const viewRevealAnimRef = useRef<Animation | undefined>(undefined)
  const navHistoryRef = useRef<{
    entries: NavTarget[]
    index: number
    navigating: boolean
    navigatingUntil: number
  }>({
    entries: [],
    index: -1,
    navigating: false,
    navigatingUntil: 0,
  })
  const inSettingsLibrary = view.kind === 'settings' && view.settings === 'library'
  const inSettingsLibraryRef = useRef(inSettingsLibrary)
  inSettingsLibraryRef.current = inSettingsLibrary
  const libraryNavRef = useRef({ canBack: false, canForward: false })
  const lastNavWasLibraryRef = useRef(false)
  const navSnapshotRef = useRef({ canBack: false, canForward: false })
  const navListenersRef = useRef(new Set<() => void>())
  const subscribeNavState = useCallback((listener: () => void) => {
    navListenersRef.current.add(listener)
    return () => {
      navListenersRef.current.delete(listener)
    }
  }, [])
  const getNavSnapshot = useCallback(() => navSnapshotRef.current, [])
  const modKey = clientModSymbol()

  useEffect(
    () => () => {
      clearTimeout(spotlightExitTimerRef.current)
      clearTimeout(shortcutsExitTimerRef.current)
    },
    [],
  )

  const openSpotlight = useCallback(() => {
    clearTimeout(spotlightExitTimerRef.current)
    clearTimeout(shortcutsExitTimerRef.current)
    window.dispatchEvent(new CustomEvent('shell:overlay-open'))
    setShortcutsOpen(false)
    setShortcutsClosing(false)
    setSpotlightClosing(false)
    setSpotlightOpen(true)
  }, [])

  const closeSpotlight = useCallback((immediate = false) => {
    clearTimeout(spotlightExitTimerRef.current)
    if (immediate || !motionAllowed()) {
      setSpotlightClosing(false)
      setSpotlightOpen(false)
      return
    }
    setSpotlightClosing(true)
    spotlightExitTimerRef.current = setTimeout(() => {
      spotlightExitTimerRef.current = undefined
      setSpotlightClosing(false)
      setSpotlightOpen(false)
    }, MODAL_EXIT_MS)
  }, [])

  const openShortcuts = useCallback(() => {
    clearTimeout(shortcutsExitTimerRef.current)
    clearTimeout(spotlightExitTimerRef.current)
    window.dispatchEvent(new CustomEvent('shell:overlay-open'))
    setSpotlightClosing(false)
    setSpotlightOpen(false)
    setShortcutsClosing(false)
    setShortcutsOpen(true)
  }, [])

  const closeShortcuts = useCallback((immediate = false) => {
    clearTimeout(shortcutsExitTimerRef.current)
    if (immediate || !motionAllowed()) {
      setShortcutsClosing(false)
      setShortcutsOpen(false)
      return
    }
    setShortcutsClosing(true)
    shortcutsExitTimerRef.current = setTimeout(() => {
      shortcutsExitTimerRef.current = undefined
      setShortcutsClosing(false)
      setShortcutsOpen(false)
    }, MODAL_EXIT_MS)
  }, [])

  const viewRevealVeilRef = useRef<HTMLDivElement>(null)

  // Silky GPU micro-veil dissolve when switching Library / Message / Mission.
  // Never animates opacity/transform/filter on view containers so fixed modals always stay above .company-header (z-index: 70).
  useLayoutEffect(() => {
    if (prevActiveModeRef.current === activeMode) return
    prevActiveModeRef.current = activeMode
    viewRevealAnimRef.current?.cancel()
    viewRevealAnimRef.current = undefined

    const veil = viewRevealVeilRef.current
    if (veil && veil.isConnected) {
      viewRevealAnimRef.current = playViewReveal(veil)
    }
    return () => {
      viewRevealAnimRef.current?.cancel()
      viewRevealAnimRef.current = undefined
    }
  }, [activeMode])

  const syncNavState = useCallback(() => {
    const { entries, index } = navHistoryRef.current
    const inLibrary =
      inSettingsLibraryRef.current ||
      Boolean(document.querySelector('.view-preferences-panel[data-settings-mode="library"] .settings-library-host'))
    const canBack = index > 0 || (inLibrary && libraryNavRef.current.canBack)
    const canForward =
      (index >= 0 && index < entries.length - 1) || (inLibrary && libraryNavRef.current.canForward)
    if (navSnapshotRef.current.canBack === canBack && navSnapshotRef.current.canForward === canForward) return
    navSnapshotRef.current = { canBack, canForward }
    for (const listener of navListenersRef.current) listener()
  }, [])

  useEffect(() => {
    const onLibraryNavState = (event: Event) => {
      const detail = (event as CustomEvent<{ canBack?: boolean; canForward?: boolean }>).detail
      libraryNavRef.current = {
        canBack: Boolean(detail?.canBack),
        canForward: Boolean(detail?.canForward),
      }
      syncNavState()
    }
    const onSettingsModeChange = () => syncNavState()
    window.addEventListener('library:nav-state', onLibraryNavState)
    window.addEventListener('settings:mode-change', onSettingsModeChange)
    return () => {
      window.removeEventListener('library:nav-state', onLibraryNavState)
      window.removeEventListener('settings:mode-change', onSettingsModeChange)
    }
  }, [syncNavState])

  useEffect(() => {
    syncNavState()
  }, [activeMode, inSettingsLibrary, syncNavState])

  // Listen for fine-grained HubEntityRef location reports from Library (documents/pages) & Mission (pages/schedules).
  useEffect(() => {
    const onHubRecord = (event: Event) => {
      const ref = (event as CustomEvent<HubEntityRef>).detail
      if (!ref || typeof ref !== 'object') return
      const target: NavTarget = { kind: 'hub', ref }
      const key = navTargetKey(target)
      const state = navHistoryRef.current
      const inSettlingWindow = state.navigating || performance.now() < state.navigatingUntil
      if (inSettlingWindow) {
        const expected = state.entries[state.index]
        if (expected && navTargetKey(expected) === key) {
          state.navigating = false
          syncNavState()
          return
        }
        if (expected && navTargetDomain(expected) === navTargetDomain(target)) {
          state.navigating = false
          // Preserve fine-grained fields (e.g. blockId/quote) on an existing hub entry during Back/Forward replay;
          // only upgrade if the replayed entry was a coarse view-level target.
          if (expected.kind !== 'hub') {
            state.entries[state.index] = target
          }
          syncNavState()
          return
        }
      }
      state.navigating = false
      state.navigatingUntil = 0
      const current = state.entries[state.index]
      if (current && navTargetKey(current) === key) {
        state.entries[state.index] = target
        syncNavState()
        return
      }
      lastNavWasLibraryRef.current = false
      // Upgrade a coarse view-only entry at the top of the stack to its fine-grained entity ref
      // when they belong to the same view domain, avoiding redundant double-back steps.
      const sameCoarseDomain =
        current &&
        ((current.kind === 'news' && sameNewsLocation(current, ref)) ||
          (current.kind === 'messages' && sameChatLocation(current, ref)))
      if (sameCoarseDomain) {
        state.entries[state.index] = target
        syncNavState()
        return
      }
      const nextEntries = state.entries.slice(0, state.index + 1)
      nextEntries.push(target)
      if (nextEntries.length > MAX_NAV_HISTORY) {
        nextEntries.splice(0, nextEntries.length - MAX_NAV_HISTORY)
      }
      state.entries = nextEntries
      state.index = nextEntries.length - 1
      syncNavState()
    }
    window.addEventListener(HUB_HISTORY_RECORD_EVENT, onHubRecord)
    return () => window.removeEventListener(HUB_HISTORY_RECORD_EVENT, onHubRecord)
  }, [syncNavState])

  // Record navigable Library / Message / Mission destinations for Arc/Linear back-forward fluency.
  useLayoutEffect(() => {
    const target = extractNavTarget(view)
    if (!target) return
    const key = navTargetKey(target)
    const state = navHistoryRef.current
    const inSettlingWindow = state.navigating || performance.now() < state.navigatingUntil
    if (inSettlingWindow) {
      const expected = state.entries[state.index]
      state.navigating = false
      if (expected && (navTargetKey(expected) === key || navTargetDomain(expected) === navTargetDomain(target))) {
        syncNavState()
        return
      }
    }
    state.navigatingUntil = 0
    const current = state.entries[state.index]
    if (current && navTargetKey(current) === key) {
      state.entries[state.index] = target
      syncNavState()
      return
    }
    // Don't clobber a fine-grained hub entry when view.revision ticks in the same view.
    if (
      current?.kind === 'hub' &&
      ((target.kind === 'news' && sameNewsLocation(target, current.ref)) ||
        (target.kind === 'messages' && sameChatLocation(target, current.ref)))
    ) {
      syncNavState()
      return
    }
    lastNavWasLibraryRef.current = false
    const nextEntries = state.entries.slice(0, state.index + 1)
    nextEntries.push(target)
    if (nextEntries.length > MAX_NAV_HISTORY) {
      nextEntries.splice(0, nextEntries.length - MAX_NAV_HISTORY)
    }
    state.entries = nextEntries
    state.index = nextEntries.length - 1
    syncNavState()
  }, [
    view.kind,
    view.chatsSubpage,
    view.employee,
    view.chatId,
    view.channelId,
    view.sourceId,
    syncNavState,
  ])

  const describeNavTarget = useCallback(
    (target: NavTarget): string => {
      if (target.kind === 'hub') {
        return hubEntitySummaryLabel(target.ref, interfaceLanguage() === 'zh-CN')
      }
      if (target.kind === 'chats') {
        if (target.chatsSubpage === 'dot-grok') {
          return target.chatId ? (groups.find((g) => g.id === target.chatId)?.name ?? 'Dot & Grok') : 'Dot & Grok'
        }
        if (target.chatsSubpage === 'board') {
          return 'Board'
        }
        return 'Chats'
      }
      if (target.kind === 'news') {
        if (target.channelId) {
          return channels.find((c) => c.id === target.channelId)?.name ?? 'News'
        }
        return 'News'
      }
      if (target.employee) {
        return store.sessions.find((c) => c.id === target.employee)?.title ?? 'Bots'
      }
      if (target.chatId) {
        return groups.find((g) => g.id === target.chatId)?.name ?? 'Bots'
      }
      return 'Bots'
    },
    [store.sessions, groups, channels],
  )

  const navigateHistory = useCallback(
    (delta: -1 | 1) => {
      const state = navHistoryRef.current
      if (
        inSettingsLibraryRef.current ||
        Boolean(document.querySelector('.view-preferences-panel[data-settings-mode="library"] .settings-library-host'))
      ) {
        const allowLibraryStep =
          delta < 0
            ? libraryNavRef.current.canBack
            : libraryNavRef.current.canForward &&
              (state.index >= state.entries.length - 1 || lastNavWasLibraryRef.current)
        if (
          allowLibraryStep &&
          !window.dispatchEvent(new CustomEvent('shell:history-hotkey', { cancelable: true, detail: { delta } }))
        ) {
          lastNavWasLibraryRef.current = true
          return
        }
      }
      lastNavWasLibraryRef.current = false
      const nextIndex = state.index + delta
      if (nextIndex < 0 || nextIndex >= state.entries.length) return
      const target = state.entries[nextIndex]
      if (!target) return
      state.index = nextIndex
      state.navigating = true
      state.navigatingUntil = performance.now() + 800
      syncNavState()

      if (target.kind === 'hub') {
        void openHubEntity(target.ref, { mode: 'jump', recordHistory: false })
      } else if (target.kind === 'chats') {
        if (target.chatsSubpage === 'dot-grok') {
          void act('view.open', {
            kind: 'chats',
            chatsSubpage: 'dot-grok',
            ...(target.chatId ? { chatId: target.chatId } : {}),
          })
        } else if (target.chatsSubpage === 'board') {
          void act('view.select', { id: 'chats', chatsSubpage: 'board' })
        } else {
          void act('view.select', { id: 'chats', chatsSubpage: 'web' })
        }
      } else if (target.kind === 'news') {
        if (target.channelId) {
          void act('view.open', {
            kind: 'news',
            channelId: target.channelId,
            ...(target.sourceId ? { sourceId: target.sourceId } : {}),
          })
        } else {
          void act('view.select', { id: 'news' })
        }
      } else {
        if (target.employee || target.chatId) {
          void act('view.open', {
            kind: 'messages',
            ...(target.employee ? { employee: target.employee } : {}),
            ...(target.chatId ? { chatId: target.chatId } : {}),
          })
        } else {
          void act('view.select', { id: 'messages' })
        }
      }

      emitAmbientFeedback({
        icon: delta < 0 ? 'arrow-left' : 'arrow-right',
        tone: 'info',
        label: describeNavTarget(target),
        durationMs: 1500,
      })
    },
    [act, describeNavTarget, syncNavState],
  )

  const navigateBack = useCallback(() => navigateHistory(-1), [navigateHistory])
  const navigateForward = useCallback(() => navigateHistory(1), [navigateHistory])

  const toggleFocusMode = useCallback(() => {
    setFocusMode((prev) => {
      const next = !prev
      emitAmbientFeedback(
        next
          ? {
              icon: 'screen-full',
              tone: 'accent',
              label: uiText('Focus mode on'),
              action: {
                label: uiText('Exit'),
                onClick: () => setFocusMode(false),
              },
            }
          : {
              icon: 'screen-normal',
              tone: 'info',
              label: uiText('Focus mode off'),
            },
      )
      return next
    })
  }, [])

  // Whisper keycap hints on 420ms Meta/Control hold (disabled inside inputs or open modals).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const primaryKey = clientPrimaryModifierKey()
    const isMacClient = isClientMac()
    const cancel = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      setModHint(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== primaryKey) {
        cancel()
        return
      }
      if (event.repeat || event.altKey || event.shiftKey || (isMacClient ? event.ctrlKey : event.metaKey)) {
        cancel()
        return
      }
      if (isEditableKeyboardTarget(event.target) || hasVisibleModalDialog()) {
        cancel()
        return
      }
      if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined
          if (!hasVisibleModalDialog()) setModHint(true)
        }, 420)
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === primaryKey) cancel()
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', onKeyUp, true)
    window.addEventListener('blur', cancel)
    return () => {
      cancel()
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', onKeyUp, true)
      window.removeEventListener('blur', cancel)
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event)) return
      const mod = event.metaKey || event.ctrlKey
      const key = event.key.toLowerCase()

      // Cmd/Ctrl+K (or Cmd/Ctrl+Shift+K) -> Unified Global Omni-Search & Command Palette
      if (mod && !event.altKey && key === 'k') {
        if ((!spotlightOpen || spotlightClosing) && hasVisibleModalDialog()) return
        event.preventDefault()
        if (spotlightOpen && !spotlightClosing) closeSpotlight()
        else openSpotlight()
        return
      }

      // Cmd/Ctrl+Shift+\ -> Zen Focus Mode
      if (mod && event.shiftKey && !event.altKey && (event.key === '\\' || event.key === '|' || event.code === 'Backslash')) {
        if (hasVisibleModalDialog()) return
        event.preventDefault()
        toggleFocusMode()
        return
      }

      // Cmd/Ctrl+[ or Cmd/Ctrl+] -> Arc/Linear Quick Back / Forward Navigation
      if (mod && !event.altKey && !event.shiftKey && (event.key === '[' || event.key === ']')) {
        const settingsLib = document.querySelector('.view-preferences-panel[data-settings-mode="library"]')
        if (hasVisibleModalDialog(settingsLib)) return
        if (isEditableKeyboardTarget(event.target)) return
        const delta: -1 | 1 = event.key === '[' ? -1 : 1
        if (settingsLib) {
          if (!window.dispatchEvent(new CustomEvent('shell:history-hotkey', { cancelable: true, detail: { delta } }))) {
            event.preventDefault()
          }
          return
        }
        event.preventDefault()
        navigateHistory(delta)
        return
      }

      // Alt+ArrowLeft / Alt+ArrowRight -> Back / Forward (guarded against text fields & sortable tabs)
      if (!mod && event.altKey && !event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        if (hasVisibleModalDialog()) return
        if (isEditableKeyboardTarget(event.target)) return
        const el = event.target instanceof HTMLElement ? event.target : null
        if (el?.closest('[data-sort-start], [aria-keyshortcuts*="Alt+Arrow"]')) return
        event.preventDefault()
        navigateHistory(event.key === 'ArrowLeft' ? -1 : 1)
        return
      }

      // Cmd/Ctrl+/ -> Keyboard Shortcuts Cheatsheet
      if (mod && !event.altKey && !event.shiftKey && event.key === '/') {
        if ((!shortcutsOpen || shortcutsClosing) && hasVisibleModalDialog()) return
        event.preventDefault()
        if (shortcutsOpen && !shortcutsClosing) closeShortcuts()
        else openShortcuts()
        return
      }

      // Bare '?' outside inputs/modals -> Keyboard Shortcuts Cheatsheet
      if (!mod && !event.altKey && event.key === '?') {
        if (isEditableKeyboardTarget(event.target)) return
        if (hasVisibleModalDialog()) return
        event.preventDefault()
        openShortcuts()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    spotlightOpen,
    spotlightClosing,
    shortcutsOpen,
    shortcutsClosing,
    activeMode,
    toggleFocusMode,
    navigateHistory,
    openSpotlight,
    closeSpotlight,
    openShortcuts,
    closeShortcuts,
  ])

  const creationAttempt = useRef({ panel: '', signature: '', id: crypto.randomUUID() })
  const formIdentity = `${view.kind}:${view.employee ?? ''}`
  if (creationAttempt.current.panel !== formIdentity)
    creationAttempt.current = { panel: formIdentity, signature: '', id: crypto.randomUUID() }

  const panel: { kind: 'employee'; card?: StoredSession } | null =
    view.kind === 'employee'
      ? { kind: 'employee' as const, card: store.sessions.find((c) => c.id === view.employee) }
      : null
  const editablePanel = !!panel && !panel.card
  const formExit = useRef({ dirty: false, saving: false, done: false })
  const panelActive = useRef(editablePanel)
  panelActive.current = editablePanel
  const [discardForm, setDiscardForm] = useState(false)

  useBeforeUnloadGuard(() => panelActive.current && !formExit.current.done && (formExit.current.dirty || formExit.current.saving))
  useEffect(() => {
    if (!editablePanel) {
      formExit.current = { dirty: false, saving: false, done: false }
      setDiscardForm(false)
    }
  }, [editablePanel])
  useEffect(
    () =>
      onPluginFlush(async () => {
        if (!panelActive.current || formExit.current.done) return
        if (formExit.current.saving) throw Error('Wait for this form to finish saving.')
        if (formExit.current.dirty) {
          setDiscardForm(true)
          throw Error('Save or discard this form before leaving.')
        }
      }),
    [],
  )

  const initializing = view.kind === 'initialization' ? store.sessions.find((card) => card.id === view.employee) : undefined
  const cloning = view.kind === 'clone' ? store.sessions.find((c) => c.id === view.employee) : undefined
  const setPanel = (value: typeof panel) =>
    value ? act('view.open', { kind: 'employee', employee: value.card?.id }) : act('view.close')
  const pluginId = view.pluginId ?? null

  const [plugins, setPlugins] = useState<PluginDescriptor[]>([])
  useEffect(() => {
    const load = () =>
      void api
        .call<PluginDescriptor[]>('plugin.list')
        .then((value) => setPlugins((previous) => retainEqual(previous, value)))
        .catch(() => {})
    load()
    return api.onEvent((e) => {
      if (e.channel === 'store:changed') load()
    })
  }, [])

  const [checkingHosts, setCheckingHosts] = useState(false)
  const checkingHostsRef = useRef(false)
  const refreshHosts = useCallback(async () => {
    if (checkingHostsRef.current) return
    checkingHostsRef.current = true
    setCheckingHosts(true)
    try {
      const hosts = await api.call<Array<{ id: string }>>('host.list')
      await Promise.all(hosts.map((host) => api.call('host.check', { id: host.id }).catch(() => {})))
    } finally {
      checkingHostsRef.current = false
      setCheckingHosts(false)
    }
  }, [])

  const handleRefreshHosts = useCallback(() => void refreshHosts(), [refreshHosts])
  const handlePluginOpen = useCallback((id: string) => void act('plugin.open', { id }), [act])
  const handleOpenSettings = useCallback(() => void act('view.open', { kind: 'settings' }), [act])
  const handleOpenShortcuts = useCallback(() => openShortcuts(), [openShortcuts])
  const handleCloseSpotlight = useCallback(() => closeSpotlight(), [closeSpotlight])
  const handleCloseShortcuts = useCallback(() => closeShortcuts(), [closeShortcuts])

  const returnLabel =
    view.returnTo?.kind === 'chats'
      ? 'Back to Chats'
      : view.returnTo?.kind === 'library'
        ? 'Back to Library'
        : view.returnTo?.kind === 'news'
          ? 'Back to News'
          : 'Back to Bots'

  useDialogFocus('.office-panel', !!panel || !!cloning)
  const lastEmployee =
    store.lastEmployeeTemplate ??
    store.sessions.reduce<StoredSession | undefined>(
      (latest, card) => (!latest || card.createdAt > latest.createdAt ? card : latest),
      undefined,
    )

  const messageSurface =
    activeMode === 'news'
      ? 'channel'
      : activeMode === 'messages'
        ? view.chatId
          ? 'group'
          : view.employee
            ? 'private'
            : undefined
        : undefined

  return (
    <div
      className="home office-home"
      data-focus-mode={focusMode ? 'true' : undefined}
      data-mod-hint={modHint ? 'true' : undefined}
      data-message-surface={messageSurface}
    >
      <header className="company-header">
        <ApplicationLauncher
          settingsOpen={view.kind === 'settings'}
          checkingHosts={checkingHosts}
          subscribeNavState={subscribeNavState}
          getNavSnapshot={getNavSnapshot}
          onBack={navigateBack}
          onForward={navigateForward}
          onRefreshHosts={handleRefreshHosts}
          plugins={plugins}
          active={pluginId}
          onOpen={handlePluginOpen}
          onSettings={handleOpenSettings}
          onShortcuts={handleOpenShortcuts}
          act={act}
        />
        <TeamViews store={store} view={view} act={act} groupUnread={groupUnread} channelUnread={channelUnread} />
        <div
          className="company-header-right"
          onPointerDownCapture={(e) => handleTelegramRipplePointerDown(e, '.header-spotlight-trigger, .header-focus-exit')}
          onClickCapture={(e) => handleTelegramRippleClick(e, '.header-spotlight-trigger, .header-focus-exit')}
        >
          <GlobalActivityPill store={store} view={view} act={act} />
          {focusMode && (
            <button
              type="button"
              className="header-focus-exit"
              aria-label={uiText('Exit focus mode')}
              title={`${uiText('Exit focus mode')} · ${modKey}⇧\\`}
              onClick={toggleFocusMode}
            >
              <Icon name="screen-normal" />
              <span>{uiText('Exit focus')}</span>
            </button>
          )}
          <button
            type="button"
            className="header-spotlight-trigger"
            data-mod-key="K"
            aria-label={uiText('Command palette')}
            title={`${uiText('Global search & commands')} · ${modKey}K`}
            aria-haspopup="dialog"
            aria-expanded={spotlightOpen}
            onClick={() => {
              if (spotlightOpen && !spotlightClosing) closeSpotlight()
              else openSpotlight()
            }}
          >
            <Icon name="search" />
            <span className="header-spotlight-hint" aria-hidden="true">{uiText('Search…')}</span>
            <kbd>{modKey}K</kbd>
          </button>
        </div>
      </header>
      {spotlightOpen && (
        <Suspense fallback={null}>
          <GlobalCommandPalette
            open={spotlightOpen}
            closing={spotlightClosing}
            onClose={handleCloseSpotlight}
            store={store}
            groups={groups}
            channels={channels}
            view={view}
            focusMode={focusMode}
            canBack={navSnapshotRef.current.canBack}
            canForward={navSnapshotRef.current.canForward}
            onBack={navigateBack}
            onForward={navigateForward}
            onToggleFocusMode={toggleFocusMode}
            onOpenShortcuts={handleOpenShortcuts}
            onRefreshHosts={handleRefreshHosts}
            act={act}
          />
        </Suspense>
      )}
      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutCheatsheetModal open={shortcutsOpen} closing={shortcutsClosing} onClose={handleCloseShortcuts} />
        </Suspense>
      )}
      {underHeader}
      <div ref={layoutRef} className="office-layout" data-active-view={activeMode}>
        <div ref={viewRevealVeilRef} className="office-view-reveal-veil" data-view-reveal-veil="true" aria-hidden="true" />
        {children}
      </div>

      {initializing && (
        <Suspense fallback={null}>
          <EmployeeInitialization employee={initializing} onClose={() => void act('view.close')} />
        </Suspense>
      )}
      {view.kind === 'settings' && (
        <Suspense fallback={null}>
          <SettingsPanel
            backLabel={returnLabel}
            initialView={presentationForView(view)}
            value={mergePreferences(store.preferences)}
            store={store}
            view={view}
            act={act}
            onSave={(value) => act('settings.set', value, true)}
            onClose={() => void act('view.close')}
          />
        </Suspense>
      )}
      {cloning && (
        <div
          className="office-panel-wrap"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) void act('view.close')
          }}
        >
          <div className="panel-backdrop" onClick={() => void act('view.close')} />
          <section className="office-panel employee-clone-panel" role="dialog" aria-modal="true" aria-label={uiText('Clone employee')}>
            <header className="employee-subpage-header">
              <BackButton ariaLabel="Close panel" onClick={() => void act('view.close')} />
              <h2>{uiText('Clone employee')}</h2>
              <span />
            </header>
            <div className="profile-scroll profile-edit">
              <Suspense fallback={null}>
                <CloneEmployeeForm source={cloning} onCreated={() => void act('view.close')} />
              </Suspense>
            </div>
          </section>
        </div>
      )}
      {panel?.card && (
        <div className="office-panel-wrap">
          <div className="panel-backdrop" />
          <section className="office-panel employee-profile-panel" role="dialog" aria-modal="true" aria-label={uiText('Employee details')}>
            <Suspense fallback={null}>
              <EmployeeProfile
                key={panel.card.id}
                employee={panel.card}
                store={store}
                onBack={() => void act('view.close')}
                backLabel={returnLabel}
                onWorkspace={() => void act('view.open', { kind: 'conversation', employee: panel.card!.id })}
              />
            </Suspense>
          </section>
        </div>
      )}
      {panel && !panel.card && (
        <div
          className="office-panel-wrap"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.stopPropagation()
              void setPanel(null)
            }
          }}
        >
          <div className="panel-backdrop" onClick={() => void setPanel(null)} />
          <section className="office-panel creation-panel" role="dialog" aria-modal="true" aria-label={uiText('Create employee')}>
            <header className="panel-header">
              <div>
                <h2>{uiText('Create employee')}</h2>
              </div>
              <button className="panel-close" onClick={() => void setPanel(null)} aria-label={uiText('Close panel')}>
                ×
              </button>
            </header>
            {discardForm && (
              <div className="creation-discard" role="alert">
                <p>{uiText('Discard unsaved form changes?')}</p>
                <button type="button" onClick={() => setDiscardForm(false)}>
                  {uiText('Keep editing')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    formExit.current.done = true
                    setDiscardForm(false)
                    void setPanel(null)
                  }}
                >
                  {uiText('Discard changes')}
                </button>
              </div>
            )}
            <Suspense fallback={null}>
              <EmployeeForm
                inert={discardForm}
                onDirtyChange={(value) => {
                  formExit.current.dirty = value
                }}
                onSavingChange={(value) => {
                  formExit.current.saving = value
                }}
                onCancel={() => {
                  formExit.current.done = true
                  void setPanel(null)
                }}
                template={lastEmployee}
                onSave={async (fields) => {
                  const patch = { ...fields, title: fields.title.trim() }
                  const signature = JSON.stringify(patch)
                  if (signature !== creationAttempt.current.signature)
                    creationAttempt.current = { ...creationAttempt.current, signature, id: crypto.randomUUID() }
                  const created = await api.call<StoredSession>('card.create', {
                    ...patch,
                    clientRequestId: creationAttempt.current.id,
                  })
                  if (created) {
                    formExit.current.done = true
                    await act(
                      'view.open',
                      employeeReady(created)
                        ? { kind: 'messages', employee: created.id }
                        : { kind: 'initialization', employee: created.id },
                    )
                  }
                  return !!created
                }}
              />
            </Suspense>
          </section>
        </div>
      )}
    </div>
  )
}, (prev, next) => (
  prev.groupUnread === next.groupUnread &&
  prev.store === next.store &&
  prev.groups === next.groups &&
  prev.channels === next.channels &&
  prev.view === next.view &&
  prev.act === next.act &&
  prev.children === next.children &&
  prev.underHeader === next.underHeader
))
