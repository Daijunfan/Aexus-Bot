import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react'
import { readingPosition, useReadingPosition } from '../chat/useReadingPosition'
import { retainEqual } from '../snapshot'
import { useMessageChrome } from '../chat/useMessageChrome'
import { PendingQuestions } from './ChatQuestions'
import type { MessageAvatarState } from './MessageListAvatar'
import { useDirectMessages } from '../chat/useDirectMessages'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { saveChatSnippetToMission } from '../chat/saveToMission'
import {
  consumePendingTraceFlash,
  saveSnippetToStudyMindMap,
  triggerTraceFlashOnElement,
} from '../chat/saveToStudyMindMap'
import { SOURCE_VIEW_LABELS } from '../../../shared/message-source'
import { MessageGalleryContext, messageGalleryItems } from '../chat/MessageImage'
import { type MessageViewportHandle } from '../chat/MessageViewport'
import { QuoteSelection } from '../chat/QuoteSelection'
import { highlightQuote } from '../chat/quoteTextRange'
import type { MessageQuote } from '../../../shared/message-quotes'
import { translate as uiText, useI18n, interfaceLanguage } from '../i18n'
import { MessageSelectionBar } from './MessageSelectionBar'
import { PinnedMessages, SavedMessages } from './PinnedMessages'
import { useMessengerActions, useMessengerMeta, useMessengerUI } from './useMessenger'
import { conversationKey, messageKey } from '../../../shared/messenger'
import { MessageHeader } from './MessageView'
import { MessageSessionSettings } from './MessageSessionSettings'
import { ConversationBody } from './ConversationBody'
import { ConversationSearch } from '../chat/ConversationSearch'
import { FloatingScrollDate } from '../chat/FloatingScrollDate'
import { ChatDropOverlay, useChatFileDrop } from '../chat/ChatDropOverlay'
import { messageTime, messageReply } from '../../../shared/messages'
import { messageGroups, useMessageMotion } from '../chat/messagePresentation'
import { ENGINE_DEFINITIONS } from '../../../shared/engines'
import { employeeInitializing, employeeReady, employeeSettings, type Item, type Session, type Store, type StoredSession } from '../../../shared/types'
import { activeModel, modelEfforts, supportsFast, fastTier, enginePermissionModes } from '../../../shared/engine-commands'
import { useReplyRead, useVisibleReceipt, useReadAtBottom } from '../chat/useReplyRead'
import { Icon } from './Icon'
import { AgentApproval } from './AgentApproval'
import { api } from '../api'
import { EngineMark } from './EngineMark'
import { Dropdown } from './Dropdown'
import { useChatTargetJump } from '../chat/Chat'
import { hasVisibleFloatingMenu, hasVisibleModalDialog, isSurfaceNodeActive, useMessageSurfaceState } from '../chat/useMessageSurfaceVisible'
import { useDialogFocus } from '../office/useDialogFocus'
import { openHubQuickPeek } from '../navigation/hubActivityStore'
import type { ViewState } from '../../../shared/view'
import { PrivateTranscriptStage } from './PrivateTranscriptStage'
import {
  PrivateComposer,
  composerDraftCache,
  type ComposerDraftCache,
  type PrivateComposerHandle,
} from './PrivateComposer'
import {
  AgentWorkbenchHost,
  AgentWorkbenchOverlays,
  AgentWorkbenchToolbar,
} from './AgentWorkbenchHost'

export { composerDraftCache, type ComposerDraftCache, type PrivateComposerHandle }

const wording = (english: string, chinese: string) => (interfaceLanguage() === 'en' ? english : chinese)

export type PrivateConversationProps = {
  employee: StoredSession
  liveSession?: Session
  store: Store
  view: ViewState
  messageMode: boolean
  embeddedAgentConversation: boolean
  inMessageView: boolean
  viewedSessionRef: MutableRefObject<string | null>
  draftCachesRef: MutableRefObject<{ messages: ComposerDraftCache; work: ComposerDraftCache }>
  lastOpenedRef: MutableRefObject<Map<string, { sessionId: string; mode: 'messages' | 'conversation' }>>
  act: (cmd: string, args?: Record<string, unknown>, propagateError?: boolean) => Promise<any>
  refresh: (full?: boolean, detail?: boolean, live?: boolean) => Promise<void>
  onClose: () => void
  onError: (message: string) => void
  onClearedSelection?: () => void
}


export const PrivateConversation = memo(function PrivateConversation({
  employee,
  liveSession,
  store,
  view,
  messageMode,
  embeddedAgentConversation,
  inMessageView,
  viewedSessionRef,
  draftCachesRef,
  lastOpenedRef,
  act,
  refresh,
  onClose,
  onError,
  onClearedSelection,
}: PrivateConversationProps) {
  useI18n()
  const messengerActions = useMessengerActions()!
  const messengerMeta = useMessengerMeta()!
  const messengerUI = useMessengerUI()!

  const [activeId, setActiveId] = useState<string | null>(() => liveSession?.id ?? null)
  const [deletingEmployee, setDeletingEmployee] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState('')
  const [savedItems, setSavedItems] = useState<Item[]>([])
  const openSequence = useRef(0)

  const [returnToMessage, setReturnToMessage] = useState<string | undefined>(undefined)
  const [messageSettings, setMessageSettings] = useState(false)
  const [messageProfile, setMessageProfile] = useState(false)
  const [livePeekOpen, setLivePeekOpen] = useState(false)
  const [clearingPrivate, setClearingPrivate] = useState<StoredSession | null>(null)
  const [messageSearch, setMessageSearch] = useState(false)
  const [awayFromLatest, setAwayFromLatest] = useState(false)
  const [unseenBelow, setUnseenBelow] = useState(0)
  const unseenAnchor = useRef<{ key?: string; lastId?: string }>({})
  const [menu, setMenu] = useState<'engine' | 'model' | 'perm' | 'effort' | null>(null)

  const currentEmployee = useRef<string | null>(employee.id)
  const transcript = useRef<HTMLDivElement>(null)
  const { visible: surfaceVisible, activationEpoch: surfaceActivationEpoch } = useMessageSurfaceState(transcript)
  const [jumpRetryTick, setJumpRetryTick] = useState(0)
  const surfaceVisibleRef = useRef(surfaceVisible)
  surfaceVisibleRef.current = surfaceVisible

  const activeJumpHighlightRef = useRef<{ target: NonNullable<typeof messengerUI.jump>; cancel: () => void } | null>(null)
  useEffect(() => {
    if (!surfaceVisible) {
      setMenu(null)
      if (activeJumpHighlightRef.current) {
        const landedTarget = activeJumpHighlightRef.current.target
        activeJumpHighlightRef.current.cancel()
        activeJumpHighlightRef.current = null
        messengerActions.setJump((current) => (current === landedTarget ? null : current))
      }
      if (messageMode) {
        setLivePeekOpen(false)
        setMessageProfile(false)
        setMessageSettings(false)
        setClearingPrivate(null)
        setDeletingEmployee(null)
      }
    }
  }, [surfaceVisible, messageMode, messengerActions.setJump])
  useEffect(() => {
    if (!menu) return
    const closeMenu = () => setMenu(null)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      const openPicker =
        typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>(`.picker[data-control="${menu}"] .ctl.open`)?.closest<HTMLElement>('.picker') ??
            document.querySelector<HTMLElement>('.picker .ctl.open')?.closest<HTMLElement>('.picker')
          : null
      const anchorNode = openPicker ?? transcript.current
      if (!isSurfaceNodeActive(anchorNode)) return
      const hostModal = openPicker?.closest<HTMLElement>('[aria-modal="true"]') ?? null
      if (hasVisibleModalDialog(hostModal) || hasVisibleFloatingMenu()) return
      if (
        document.querySelector(
          '.cmdk-backdrop, .spotlight-backdrop:not([hidden]), .spotlight-dialog[aria-modal="true"], .shortcuts-dialog[aria-modal="true"]',
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      setMenu(null)
      const trigger = openPicker?.querySelector<HTMLButtonElement>('.ctl')
      if (isSurfaceNodeActive(trigger)) trigger?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('shell:overlay-open', closeMenu)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('shell:overlay-open', closeMenu)
    }
  }, [menu])
  const messageViewport = useRef<MessageViewportHandle | null>(null)
  const transcriptScroll = useRef<{ employee?: string; follow: boolean; targetTop?: number }>({ follow: true })
  const composerHandleRef = useRef<PrivateComposerHandle | null>(null)

  const liveActiveRef = useRef<Session | undefined>(liveSession)
  liveActiveRef.current = liveSession
  const liveActive = liveSession

  const readingKey = messageMode ? 'employee:' + employee.id : undefined
  const savedReading = useMemo(() => readingPosition(readingKey), [readingKey])
  const privateMessages = useDirectMessages(
    messageMode ? employee.id : undefined,
    messageMode,
    messengerUI.jump?.conversation === readingKey ? messengerUI.jump?.id : undefined,
    !savedReading?.following ? savedReading?.messageId : undefined,
  )

  const jumpScope = messageMode || view.kind === 'conversation' ? conversationKey('employee', employee.id) : undefined
  const isSelectedEmployee = view.employee === employee.id
  const jumpActive = view.kind === 'conversation' ? isSelectedEmployee : messageMode && inMessageView && isSelectedEmployee
  useChatTargetJump(jumpScope, transcript, {
    currentConversation: view.kind === 'conversation' && isSelectedEmployee ? jumpScope : undefined,
    active: jumpActive,
  })
  useLayoutEffect(() => {
    if (!jumpScope || !isSelectedEmployee) return
    return () => {
      activeJumpHighlightRef.current?.cancel()
      activeJumpHighlightRef.current = null
      messengerActions.setJump((current) => (current?.conversation === jumpScope ? null : current))
    }
  }, [jumpScope, isSelectedEmployee, messengerActions.setJump])

  useLayoutEffect(() => {
    openSequence.current++
    currentEmployee.current = employee.id
    viewedSessionRef.current = messageMode ? null : liveActiveRef.current?.id ?? null
    setActiveId(liveActiveRef.current?.id ?? null)
    setOpenError(employee.workspaceError ?? '')
    setOpening(!employee.workspaceError && !liveActiveRef.current)
    setSavedItems([])
    setMessageSettings(false)
    setMessageProfile(false)
    setLivePeekOpen(false)
    setClearingPrivate(null)
    setMessageSearch(false)
    setAwayFromLatest(false)
    setUnseenBelow(0)
    unseenAnchor.current = {}
    setReturnToMessage(undefined)
    setMenu(null)
    messengerActions.setSelection(null)
  }, [employee.id, view.kind, messageMode, employee.workspaceError, messengerActions.setSelection, viewedSessionRef])
  useEffect(() => setMessageProfile(false), [view.revision])

  const editingEmployee = !!view.details
  const setEditingEmployee = useCallback((enabled: boolean) => void act('view.details', { enabled }), [act])

  const scrollToLatest = useCallback(() => {
    if (messageMode) privateMessages.loadLatest()
    const el = transcript.current
    if (el) {
      if (messageViewport.current?.managed) messageViewport.current.scrollToEnd()
      else el.scrollTop = el.scrollHeight
      transcriptScroll.current.targetTop = el.scrollTop
    }
  }, [messageMode, privateMessages.loadLatest])

  const revealMessage = useCallback((id: string, signal?: AbortSignal) => {
    transcriptScroll.current.follow = false
    return messageViewport.current?.scrollToMessage(id, { block: 'center', signal }) ?? Promise.resolve(null)
  }, [])

  const openCard = useCallback(
    async (card: StoredSession, forceReconnect = false) => {
      if (employeeInitializing(card)) {
        await act('view.open', { kind: 'initialization', employee: card.id })
        return
      }
      const mode: 'messages' | 'conversation' = messageMode ? 'messages' : 'conversation'
      const warmLive = !card.workspaceError ? liveActiveRef.current : undefined
      const sequence = ++openSequence.current
      currentEmployee.current = card.id
      viewedSessionRef.current = mode === 'conversation' && warmLive ? warmLive.id : null
      setActiveId(warmLive?.id ?? null)
      setMenu(null)
      setSavedItems([])
      setOpenError(card.workspaceError ?? '')
      setOpening(!card.workspaceError && !warmLive)

      if (forceReconnect) {
        lastOpenedRef.current.delete(card.id)
      }
      const cachedOpen = lastOpenedRef.current.get(card.id)
      if (!forceReconnect && warmLive && cachedOpen?.sessionId === warmLive.id && cachedOpen.mode === mode) {
        if (mode === 'conversation') {
          void api
            .call<{ items: Item[] }>('session.transcript', { id: card.id })
            .then((data) => {
              if (sequence === openSequence.current) setSavedItems(data.items)
            })
            .catch(() => {})
        }
        return
      }

      if (mode === 'conversation') {
        void api
          .call<{ items: Item[] }>('session.transcript', { id: card.id })
          .then((data) => {
            if (sequence === openSequence.current) setSavedItems(data.items)
          })
          .catch(() => {})
      }
      if (card.workspaceError) return
      try {
        const opened = await api.call<{ sessionId: string }>('session.open', { cardId: card.id })
        if (sequence !== openSequence.current) return
        viewedSessionRef.current = mode === 'messages' ? null : opened.sessionId
        lastOpenedRef.current.set(card.id, { sessionId: opened.sessionId, mode })
        setActiveId(opened.sessionId)
        if (!warmLive || mode === 'conversation' || opened.sessionId !== warmLive.id) {
          await refresh(false)
        }
      } catch (error) {
        if (sequence === openSequence.current) setOpenError((error as Error).message)
      } finally {
        if (sequence === openSequence.current) setOpening(false)
      }
    },
    [act, messageMode, refresh, viewedSessionRef, lastOpenedRef],
  )

  useEffect(() => {
    const wantViewed = view.kind === 'conversation'
    const mode = messageMode ? 'messages' : 'conversation'
    const cachedOpen = lastOpenedRef.current.get(employee.id)
    const alreadyWarm =
      currentEmployee.current === employee.id &&
      (liveActiveRef.current?.id ?? activeId) !== null &&
      !employee.workspaceError &&
      Boolean(viewedSessionRef.current) === wantViewed &&
      cachedOpen?.mode === mode
    if (!alreadyWarm) {
      void openCard(employee)
    }
  }, [employee.id, employee.workspaceError, view.kind, messageMode])

  const privateIncoming = privateMessages.latestIncoming
  const privateUnreadId =
    privateIncoming && privateIncoming.sequence > privateMessages.readSequence
      ? privateIncoming.messageId
      : undefined
  const unreadKey = messageMode ? employee.id : undefined
  const [unreadEntry, setUnreadEntry] = useState<{ key?: string; id?: string }>({})
  const privatePositioned = useRef(false)
  const interruptPrivateEntry = useCallback(() => {
    privatePositioned.current = true
    messageViewport.current?.cancelNavigation()
    activeJumpHighlightRef.current?.cancel()
    activeJumpHighlightRef.current = null
    if (jumpScope) {
      messengerActions.setJump((current) => (current?.conversation === jumpScope ? null : current))
    }
  }, [messengerActions.setJump, jumpScope])

  useEffect(() => {
    const id = privateUnreadId
    setUnreadEntry((previous) =>
      previous.key !== unreadKey || !id ? { key: unreadKey, id } : !previous.id ? { key: unreadKey, id } : previous,
    )
  }, [unreadKey, privateUnreadId])

  const active: Session = liveActive ?? {
    id: activeId ?? employee.id,
    cardId: employee.id,
    engine: employee.engine,
    title: employee.title,
    cwd: employee.remote?.directory ?? employee.cwd,
    createdAt: employee.createdAt,
    model: employee.model,
    effort: employee.effort,
    permissionMode: employee.permissionMode ?? 'default',
    thinking: employee.thinking ?? false,
    thinkingSupported: employee.engine === 'claude',
    busy: false,
    items: savedItems,
    commands: [],
    models: [],
  }

  const isDirectItemVisible = (item: { role?: string; delivery?: { state?: string } }) =>
    item.role !== 'user' || !item.delivery || !['queued', 'interrupted'].includes(item.delivery.state ?? '')

  const visibleItems = useMemo(
    () => (messageMode ? privateMessages.items.filter(isDirectItemVisible) : active.items ?? []),
    [messageMode, privateMessages.items, active.items],
  )

  useEffect(() => {
    if (messageMode && active.currentTask?.directMessageId) privateMessages.refresh()
  }, [messageMode, employee.id, active.currentTask?.directMessageId, privateMessages.refresh])

  useLayoutEffect(() => {
    const id = messageMode ? readingKey : active.cardId ?? active.id
    if (transcriptScroll.current.employee !== id) {
      transcriptScroll.current = {
        employee: id,
        follow: messageMode && savedReading ? savedReading.following : true,
      }
      privatePositioned.current = messageMode && !!savedReading
    }
  }, [active.cardId, active.id, readingKey, messageMode, savedReading])

  useEffect(() => {
    const el = transcript.current
    if (!messageMode || !el) return
    const observer = new ResizeObserver(() => {
      if (transcriptScroll.current.follow) scrollToLatest()
      setAwayFromLatest(el.scrollHeight - el.clientHeight - el.scrollTop > 80)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [messageMode, active.id, scrollToLatest])

  const jumpLoaded = visibleItems.some((item) => item.id === messengerUI.jump?.id)
  useLayoutEffect(() => {
    const target = messengerUI.jump
    const empConv = conversationKey('employee', employee.id)
    if (
      (!messageMode && view.kind !== 'conversation') ||
      view.employee !== employee.id ||
      target?.conversation !== empConv
    ) {
      activeJumpHighlightRef.current?.cancel()
      activeJumpHighlightRef.current = null
      return
    }
    if (!surfaceVisible || !jumpActive) return
    if (!isSurfaceNodeActive(transcript.current)) {
      let frame = 0
      let cancelled = false
      let attempts = 0
      const retry = () => {
        if (cancelled) return
        if (isSurfaceNodeActive(transcript.current)) {
          setJumpRetryTick((tick) => tick + 1)
          return
        }
        if (++attempts < 20) frame = requestAnimationFrame(retry)
      }
      frame = requestAnimationFrame(retry)
      return () => {
        cancelled = true
        if (frame) cancelAnimationFrame(frame)
      }
    }
    if (activeJumpHighlightRef.current?.target === target) return
    if (activeJumpHighlightRef.current) {
      activeJumpHighlightRef.current.cancel()
      activeJumpHighlightRef.current = null
    }
    if (!jumpLoaded) {
      if (messageMode) {
        const localRawMatch = privateMessages.items.find((item) => item.id === target.id)
        if (localRawMatch && !isDirectItemVisible(localRawMatch)) {
          consumePendingTraceFlash(empConv, target.id)
          messengerActions.setJump((current) => (current === target ? null : current))
          return
        }
        if (!privateMessages.ready || opening) return
        if (privateMessages.nextBefore === null && privateMessages.items.length === 0) {
          consumePendingTraceFlash(empConv, target.id)
          messengerActions.setJump((current) => (current === target ? null : current))
          return
        }
        let cancelled = false
        void api
          .call<{ items?: Array<{ id: string; role?: string; delivery?: { state?: string } }> }>('direct.history', {
            employee: employee.id,
            around: target.id,
            limit: 1,
          })
          .then((res) => {
            if (cancelled) return
            const remoteMatch = res?.items?.find((item) => item.id === target.id)
            if (!remoteMatch || !isDirectItemVisible(remoteMatch)) {
              consumePendingTraceFlash(empConv, target.id)
              messengerActions.setJump((current) => (current === target ? null : current))
            }
          })
          .catch(() => {
            if (cancelled) return
            consumePendingTraceFlash(empConv, target.id)
            messengerActions.setJump((current) => (current === target ? null : current))
          })
        return () => {
          cancelled = true
        }
      }
      if (opening) return
      const timer = setTimeout(() => {
        consumePendingTraceFlash(empConv, target.id)
        messengerActions.setJump((current) => (current === target ? null : current))
      }, 120)
      return () => clearTimeout(timer)
    }
    const cancellation = new AbortController()
    setReturnToMessage(target.returnTo)
    privatePositioned.current = true
    transcriptScroll.current.follow = false
    void messageViewport.current?.scrollToMessage(target.id, { block: 'center', signal: cancellation.signal }).then((node) => {
      if (cancellation.signal.aborted) return
      if (!node) {
        consumePendingTraceFlash(empConv, target.id)
        messengerActions.setJump((current) => (current === target ? null : current))
        return
      }
      node.dataset.messageJump = 'true'
      node.dataset.replyHighlight = 'true'
      const clearTrace = consumePendingTraceFlash(empConv, target.id) ? triggerTraceFlashOnElement(node) : () => {}
      const source = visibleItems.find((item) => item.id === target.id)
      const clearQuote =
        target.quote && source
          ? highlightQuote(
              node,
              source.role === 'assistant' ? source.blocks.filter((b) => b.kind === 'text').map((b) => b.text) : source.text,
              target.quote,
            )
          : () => {}
      if (transcript.current) transcriptScroll.current.targetTop = transcript.current.scrollTop
      const cleanupDom = () => {
        clearQuote()
        clearTrace()
        delete node.dataset.messageJump
        delete node.dataset.replyHighlight
      }
      const timer = setTimeout(() => {
        cleanupDom()
        if (activeJumpHighlightRef.current?.target === target) activeJumpHighlightRef.current = null
        messengerActions.setJump((current) => (current === target ? null : current))
      }, 2400)
      activeJumpHighlightRef.current = {
        target,
        cancel: () => {
          clearTimeout(timer)
          cleanupDom()
        },
      }
    })
    return () => {
      cancellation.abort()
    }
  }, [
    messengerUI.jump,
    employee.id,
    jumpLoaded,
    messageMode,
    view.kind,
    view.employee,
    surfaceVisible,
    surfaceActivationEpoch,
    jumpRetryTick,
    jumpActive,
    privateMessages.ready,
    privateMessages.nextBefore,
    privateMessages.items.length,
    opening,
    messengerActions.setJump,
  ])

  const privateUnread =
    messageMode &&
    privateUnreadId &&
    !messengerMeta.state.messages[messageKey(conversationKey('employee', employee.id), privateUnreadId)]?.hidden
      ? privateUnreadId
      : undefined
  const privateEntryReady = !!visibleItems.length && (!privateUnread || visibleItems.some((item) => item.id === privateUnread))

  const displayItems = visibleItems
  useMessageChrome(
    transcript,
    active.id,
    messageMode && !editingEmployee && !view.tools,
    () => transcriptScroll.current.follow,
    () => {
      transcriptScroll.current.follow = false
    },
    (top) => {
      transcriptScroll.current.targetTop = top
    },
  )
  const reading = useReadingPosition({
    identity: readingKey,
    initial: savedReading,
    ready: messageMode && privateMessages.ready && !opening && employee.id === view.employee,
    items: displayItems,
    root: transcript,
    viewport: messageViewport,
    skip: messengerUI.jump?.conversation === readingKey,
    onRestore: (following) => {
      privatePositioned.current = true
      transcriptScroll.current.follow = following
    },
  })

  useLayoutEffect(() => {
    if (!messageMode || !privateEntryReady || !messengerMeta.ready || privatePositioned.current) return
    if (!privateUnread) {
      privatePositioned.current = true
      reading.remember()
      return
    }
    const cancellation = new AbortController()
    transcriptScroll.current.follow = false
    void messageViewport.current
      ?.scrollToMessage(privateUnread, { block: 'start', signal: cancellation.signal })
      .then((node) => {
        if (node && !cancellation.signal.aborted) {
          privatePositioned.current = true
          reading.remember()
        }
      })
    return () => cancellation.abort()
  }, [employee.id, messageMode, privateEntryReady, privateUnread, messengerMeta.ready])

  const openWorkspace = useCallback(
    (details = false) => void act('view.open', { kind: 'conversation', employee: employee.id, details }),
    [act, employee.id],
  )
  const chooseReply = useCallback((item: Item, quote?: MessageQuote) => {
    composerHandleRef.current?.chooseReply(item, quote)
  }, [])
  const handleSaveToMindMap = useCallback(
    (text: string, authorName: string, messageId: string) => {
      void saveSnippetToStudyMindMap({
        text,
        sourceTitle: employee.title,
        authorName,
        conversation: conversationKey('employee', employee.id),
        messageId,
      }).catch((cause) => {
        emitAmbientFeedback({
          source: 'error',
          dedupeKey: 'mindmap-save-error',
          tone: 'error',
          icon: 'warning',
          label: cause instanceof Error ? cause.message : String(cause),
        })
      })
    },
    [employee.id, employee.title],
  )
  const handleSaveToMission = useCallback(
    (text: string, authorName: string, messageId?: string) => {
      void saveChatSnippetToMission({
        sourceTitle: employee.title,
        authorName,
        text,
        conversation: conversationKey('employee', employee.id),
        messageId,
      }).catch((cause) => {
        emitAmbientFeedback({
          source: 'error',
          dedupeKey: 'mission-save-error',
          tone: 'error',
          icon: 'warning',
          label: cause instanceof Error ? cause.message : String(cause),
        })
      })
    },
    [employee.id, employee.title],
  )
  const toggleLivePeek = useCallback(() => setLivePeekOpen((v) => !v), [])
  const openLivePeek = useCallback(() => setLivePeekOpen(true), [])
  const attachImage = useCallback((path: string) => {
    composerHandleRef.current?.attachImage(path)
  }, [])

  const authorNamesRef = useRef<Record<string, string>>({})
  const authorNames = useMemo(() => {
    const next = Object.fromEntries(store.sessions.map((card) => [card.id, card.title]))
    const retained = retainEqual(authorNamesRef.current, next)
    authorNamesRef.current = retained
    return retained
  }, [store.sessions])

  const searchItems = useMemo(
    () =>
      displayItems
        .filter((item) => item.role !== 'notice')
        .map((item) => ({
          id: item.id,
          images: item.role === 'user' ? [...(item.images ?? []), ...(item.files ?? []).map((file) => file.path)] : [],
          text:
            item.role === 'assistant'
              ? item.blocks
                  .filter((block) => block.kind === 'text')
                  .map((block) => block.text)
                  .join('\n')
              : item.text,
        })),
    [displayItems],
  )
  const galleryImages = useMemo(
    () =>
      displayItems.flatMap((item) =>
        item.role !== 'notice' &&
        !messengerMeta.state.messages[messageKey(conversationKey('employee', employee.id), item.id)]?.hidden
          ? messageGalleryItems(
              { employee: employee.id, messageId: item.id },
              item.images ?? [],
              item.role === 'user' ? item.text : item.blocks.filter((b) => b.kind === 'text').map((b) => b.text).join('\n'),
              item.imageNames,
            )
          : [],
      ),
    [displayItems, employee.id, messengerMeta.state.messages],
  )
  const galleryValue = useMemo(
    () => ({ images: galleryImages, history: { conversation: conversationKey('employee', employee.id) } }),
    [galleryImages, employee.id],
  )

  const dateMarkers = useMemo(() => {
    const result = new Map<string, number>()
    let day = ''
    for (const item of displayItems) {
      const time = messageTime(item, employee.lastReply)
      if (!time) continue
      const next = new Date(time).toDateString()
      if (next !== day) {
        result.set(item.id, time)
        day = next
      }
    }
    return result
  }, [displayItems, employee.lastReply])

  const bubbleGroups = useMemo(
    () =>
      messageGroups(
        displayItems.map((item) => ({
          id: item.id,
          author:
            item.role === 'user'
              ? item.author?.kind === 'agent'
                ? 'user:' + item.author.employeeId
                : 'user:' + item.author?.kind
              : item.role,
          time: messageTime(item, employee.lastReply),
          breakBefore: unreadEntry.key === employee.id && unreadEntry.id === item.id,
          break:
            item.role === 'notice' ||
            (item.role === 'user' && (!item.author || !!item.reply)) ||
            !!messengerMeta.state.messages[messageKey(conversationKey('employee', employee.id), item.id)]?.hidden,
        })),
      ),
    [displayItems, employee.id, employee.lastReply, messengerMeta.state.messages, unreadEntry],
  )
  const quoteSources = useMemo(
    () =>
      displayItems
        .filter((item) => item.role !== 'notice')
        .map((item) => ({
          id: item.id,
          authorName:
            item.role === 'user'
              ? item.author?.kind === 'agent'
                ? authorNames[item.author.employeeId] ?? uiText('Former teammate')
                : uiText('You')
              : employee.title ?? uiText('Teammate'),
          source:
            item.role === 'assistant'
              ? item.blocks.filter((block) => block.kind === 'text').map((block) => block.text)
              : item.text,
        })),
    [displayItems, authorNames, employee.title],
  )

  useDialogFocus('.conversation-dialog', view.kind === 'conversation' && !view.pluginId && !inMessageView)

  const privateBottomError = useReadAtBottom(
    transcript,
    employee.id + ':' + active.id + ':' + messageMode,
    messageMode &&
      inMessageView &&
      privateMessages.ready &&
      !reading.restoring &&
      messengerMeta.ready &&
      !messageProfile &&
      !messageSettings &&
      !messengerUI.library &&
      !editingEmployee &&
      !view.tools &&
      !!(privateUnread || messengerMeta.state.conversations[conversationKey('employee', employee.id)]?.unread) &&
      (!privateIncoming ||
        ((visibleItems.at(-1) as { directSequence?: number } | undefined)?.directSequence ?? 0) >=
          privateIncoming.sequence),
    async (passive = false) => {
      if (privateIncoming) {
        const result = await api.call<{ acknowledged: boolean }>('direct.acknowledge', {
          employee: employee.id,
          messageId: privateIncoming.messageId,
        })
        if (!result.acknowledged) {
          if (passive) return
          throw Error(uiText('Activate this window before marking messages as read.'))
        }
      }
      if (!(await messengerActions.conversations([conversationKey('employee', employee.id)], { unread: false }))) {
        throw Error(uiText('Could not update the unread reminder. Try again.'))
      }
    },
  )

  const configure = (cmd: string, args: Record<string, unknown>) => act(cmd, { id: active.id, ...args })

  useLayoutEffect(() => {
    const el = transcript.current
    if (el && transcriptScroll.current.follow) scrollToLatest()
    if (el) setAwayFromLatest(el.scrollHeight - el.clientHeight - el.scrollTop > 80)
  }, [active.cardId, active.id, displayItems, active.busy, unreadEntry.id, scrollToLatest])

  useEffect(() => {
    const key = employee.id
    const lastId = displayItems.at(-1)?.id
    if (!awayFromLatest) {
      unseenAnchor.current = { key, lastId }
      setUnseenBelow(0)
      return
    }
    if (unseenAnchor.current.key !== key) {
      unseenAnchor.current = { key, lastId }
      setUnseenBelow(0)
      return
    }
    const prevId = unseenAnchor.current.lastId
    if (lastId && prevId && lastId !== prevId) {
      const idx = displayItems.findIndex((item) => item.id === prevId)
      if (idx >= 0) {
        const added = displayItems.slice(idx + 1).filter((item) => item.role !== 'notice').length
        if (added > 0) setUnseenBelow((count) => count + added)
      }
      unseenAnchor.current = { key, lastId }
    } else if (lastId && !prevId) {
      unseenAnchor.current = { key, lastId }
    }
  }, [awayFromLatest, employee.id, displayItems])

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const host = transcript.current
      if (
        !surfaceVisibleRef.current ||
        !host ||
        !host.isConnected ||
        host.closest('[hidden], [inert], [data-view-frozen="true"]') ||
        (host.closest('.message-view') &&
          document.documentElement.dataset.presentation &&
          document.documentElement.dataset.presentation !== 'messages')
      ) {
        return
      }
      if (
        !e.defaultPrevented &&
        !e.isComposing &&
        e.key === 'Escape' &&
        (view.kind === 'conversation' || (messageMode && inMessageView && view.employee)) &&
        !(e.target as HTMLElement)?.closest('.xterm,[role=dialog]:not(.conversation-dialog),[role=menu]') &&
        ![...document.querySelectorAll<HTMLElement>('[aria-modal=true]:not(.conversation-dialog)')].some(
          (dialog) =>
            !dialog.closest('[hidden],[inert],[data-view-frozen="true"],[aria-hidden=true]') &&
            !(
              document.documentElement.dataset.presentation &&
              document.documentElement.dataset.presentation !== 'messages' &&
              dialog.closest('.message-view')
            ) &&
            dialog.getClientRects().length,
        )
      ) {
        e.preventDefault()
        if (messageMode && composerHandleRef.current?.hasReply()) composerHandleRef.current.cancelReply()
        else onClose()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [active.id, active.busy, act, view.kind, view.employee, messageMode, inMessageView, onClose])

  const permissions = enginePermissionModes(active.engine)
  const model = activeModel(active.models, active.model)
  const efforts = modelEfforts(active.engine, model)
  const fastAvailable = supportsFast(active.engine, model)
  const modelLabel =
    active.models.find((m) => m.value === active.model)?.displayName ?? active.model ?? 'Configured model'
  const work = employeeSettings(store, employee).mode === 'work'

  useReplyRead(
    transcript,
    employee.id,
    employee.lastReply,
    view.kind === 'conversation' &&
      !messageProfile &&
      !messengerUI.library &&
      !editingEmployee &&
      !view.tools &&
      !!active.items.some((item) => item.id === employee.lastReply?.itemId),
    view.kind,
  )
  useVisibleReceipt(
    transcript,
    messageMode && privateIncoming && privateUnread
      ? {
          key: employee.id + ':' + privateIncoming.messageId,
          selector: `[data-reply-id="${privateIncoming.messageId}"]`,
          command: 'direct.acknowledge',
          args: { employee: employee.id, messageId: privateIncoming.messageId },
        }
      : undefined,
    messageMode &&
      privateMessages.ready &&
      !reading.restoring &&
      messengerMeta.ready &&
      !messageProfile &&
      !messageSettings &&
      !messengerUI.library &&
      !editingEmployee &&
      !view.tools,
    visibleItems,
  )

  const privateDrop = useChatFileDrop({
    enabled: !!liveActive,
    onDropFiles: (droppedFiles) => {
      composerHandleRef.current?.pasteImages(droppedFiles)
    },
  })

  const clearReturnToMessage = useCallback(() => setReturnToMessage(undefined), [])
  const jumpingToReading = Boolean(jumpScope && messengerUI.jump?.conversation === jumpScope)
  const [missionConfirmDraft, setMissionConfirmDraft] = useState<{
    messageId: string
    text: string
    reminderSeconds: number
  } | null>(null)
  const [missionConfirmBusy, setMissionConfirmBusy] = useState(false)
  useEffect(() => {
    setMissionConfirmDraft(null)
  }, [employee.id])
  const handleTrackMission = useCallback(
    (item: Extract<Item, { role: 'user' }>) => {
      if (employee.managementRole !== 'secretary' || !item.text.trim()) return
      setMissionConfirmDraft({ messageId: item.id, text: item.text.trim(), reminderSeconds: 1800 })
    },
    [employee.managementRole],
  )
  const confirmTrackMission = useCallback(async () => {
    if (!missionConfirmDraft || missionConfirmBusy) return
    setMissionConfirmBusy(true)
    try {
      await api.call('mission.create', {
        spec: {
          name: missionConfirmDraft.text.replace(/\s+/g, ' ').slice(0, 150),
          prompt: missionConfirmDraft.text.slice(0, 64000),
          employeeIds: [employee.id],
          type: 'supervised',
          secretaryId: employee.id,
          reminderSeconds: missionConfirmDraft.reminderSeconds,
        },
        clientRequestId: `private:${employee.id}:${missionConfirmDraft.messageId}`,
      })
      setMissionConfirmDraft(null)
      emitAmbientFeedback({
        source: 'mission',
        tone: 'success',
        icon: 'check',
        label: uiText('Set as persistent follow-up goal'),
      })
    } catch (cause) {
      onError((cause as Error).message ?? String(cause))
    } finally {
      setMissionConfirmBusy(false)
    }
  }, [employee.id, missionConfirmBusy, missionConfirmDraft, onError])

  return (
    <>
      <div
        className={
          messageMode
            ? `message-conversation ${messageSettings ? 'message-controls-open' : ''}`
            : `conversation-layer${embeddedAgentConversation ? ' message-agent-conversation' : ''}`
        }
      >
        {!messageMode && !embeddedAgentConversation && <div className="conversation-backdrop" onClick={onClose} />}
        <section
          className="conversation-dialog"
          role={messageMode || embeddedAgentConversation ? 'region' : 'dialog'}
          aria-modal={messageMode || embeddedAgentConversation ? undefined : !view.shared && !view.pluginId}
          aria-label={uiText('Conversation with {0}', [active.title])}
          data-dragging={privateDrop.dragging ? 'true' : undefined}
          {...privateDrop.dropProps}
        >
          <ChatDropOverlay active={privateDrop.dragging} targetName={active.title} />
          <main className="main session-main">
            <FloatingScrollDate scrollRef={transcript} active={messageMode} />
            {editingEmployee || view.tools ? null : messageMode ? (
              <MessageHeader
                employee={employee}
                session={liveActive}
                opening={opening}
                settings={messageSettings}
                search={messageSearch}
                peekOpen={livePeekOpen}
                onPeek={toggleLivePeek}
                onSearch={() => setMessageSearch(!messageSearch)}
                onFiles={() =>
                  openHubQuickPeek({ ref: { kind: 'library', section: 'files', title: employee.title } })
                }
                onSettings={() => {
                  setMenu(null)
                  setMessageSettings(!messageSettings)
                }}
                onBack={() => void act('view.open', { kind: 'messages' })}
                onWorkspace={() => openWorkspace()}
                onProfile={() => setMessageProfile(!messageProfile)}
              />
            ) : (
              <AgentWorkbenchToolbar
                employee={employee}
                active={active}
                liveActive={liveActive}
                view={view}
                onClose={onClose}
                onEditEmployee={() => setEditingEmployee(true)}
                onOpenTools={() => void act('view.tools', { section: 'skills' })}
                onClone={() => void act('view.open', { kind: 'clone', employee: employee.id })}
                onDelete={() => setDeletingEmployee(employee.id)}
              />
            )}
            {messageMode && <MessageSelectionBar conversation={conversationKey('employee', employee.id)} messages={searchItems} />}
            {messageMode && <PinnedMessages conversation={conversationKey('employee', employee.id)} />}
            {messageMode && <SavedMessages conversation={conversationKey('employee', employee.id)} />}
            {!!active.approvals?.length && (
              <div className="agent-requests">
                {active.approvals?.map((p) => (
                  <AgentApproval
                    key={p.id}
                    english={messageMode}
                    compact={messageMode}
                    approval={p}
                    respond={async (decision, answers, form) => {
                      await api.call('approval.respond', { id: active.id, requestId: p.id, decision, answers, form })
                      await refresh()
                    }}
                  />
                ))}
              </div>
            )}
            <AgentWorkbenchHost
              employee={employee}
              active={active}
              liveActive={liveActive}
              store={store}
              view={view}
              editingEmployee={editingEmployee}
              deletingEmployee={deletingEmployee}
              onCloseEditingEmployee={() => setEditingEmployee(false)}
              onCancelDelete={() => setDeletingEmployee(null)}
              onConfirmDelete={async (deleteWorkspace) => {
                await api.call('card.remove', { id: employee.id, deleteWorkspace })
                lastOpenedRef.current.delete(employee.id)
                setDeletingEmployee(null)
                setActiveId(null)
                onClearedSelection?.()
                await act('view.close')
              }}
              onToolsSection={(section) => void act('view.tools', { section })}
            >
              <ConversationBody
                messages={messageMode}
                settingsRevision={(store.revision ?? 0) + (store.preferencesRevision ?? 0)}
                explorerWidth={store.preferences?.explorerWidth}
                explorerCollapsed={store.preferences?.explorerCollapsed}
                explorerTreeCollapsed={store.preferences?.explorerTreeCollapsed}
                terminalHeight={store.preferences?.terminalHeight}
                onAttachImage={attachImage}
                key={'body-' + employee.id}
                employee={employee.id}
              >
                {openError && (
                  <div className="conversation-repair" role="alert">
                    <span>{openError}</span>
                    <button onClick={() => setEditingEmployee(true)}>{wording('Workspace settings', '配置工作目录')}</button>
                    {!employee.workspaceError && (
                      <button onClick={() => void openCard(employee, true)}>{wording('Reconnect', '重试连接')}</button>
                    )}
                  </div>
                )}
                {liveActive ? (
                  <MessageSessionSettings
                    messages={messageMode}
                    open={messageSettings}
                    title={employee.title ?? active.title}
                    onClose={() => {
                      setMenu(null)
                      setMessageSettings(false)
                    }}
                  >
                    <div className="session-settings controls" data-permission={active.permissionMode}>
                      <span
                        className="engine-readonly"
                        data-control="engine"
                        title={wording('The engine is fixed for this employee', '引擎创建后固定；如需更换，请删除员工后重新添加')}
                      >
                        <EngineMark engine={active.engine} size={15} />
                        {ENGINE_DEFINITIONS[active.engine].label}
                      </span>
                      <Dropdown
                        control="model"
                        icon={<Icon name="symbol-misc" />}
                        open={menu === 'model'}
                        onToggle={() => setMenu(menu === 'model' ? null : 'model')}
                        onClose={() => setMenu(null)}
                        label={modelLabel}
                        width={330}
                      >
                        {active.models.map((m) => (
                          <button
                            className={`menu-item col ${m.value === active.model ? 'sel' : ''}`}
                            key={m.value}
                            disabled={active.busy}
                            onClick={() => {
                              setMenu(null)
                              void configure('config.model', { model: m.value })
                            }}
                          >
                            <span className="menu-name">
                              {m.value === active.model ? '✓ ' : ''}
                              {m.displayName}
                            </span>
                            <span className="menu-desc">{m.description || m.value}</span>
                          </button>
                        ))}
                        {!active.models.length && <div className="menu-item">{uiText('Loading models…')}</div>}
                      </Dropdown>
                      {work || (employee.remote && employee.kind !== 'cloud-native-worker') ? (
                        <span className="work-permission" data-control="workspace" title={active.cwd}>
                          <Icon name={employee.remote ? 'remote' : 'folder'} />
                          {employee.remote
                            ? uiText('SSH · {0}', [employee.remote.host])
                            : wording('Work · Current workspace', 'Work · 当前目录及子目录')}
                        </span>
                      ) : (
                        <Dropdown
                          control="perm"
                          icon={<Icon name="shield" />}
                          open={menu === 'perm'}
                          onToggle={() => setMenu(menu === 'perm' ? null : 'perm')}
                          onClose={() => setMenu(null)}
                          label={permissions.find((p) => p.value === active.permissionMode)?.label ?? active.permissionMode}
                          width={310}
                        >
                          {permissions.map((p) => (
                            <button
                              key={p.value}
                              className={`menu-item col ${p.value === active.permissionMode ? 'sel' : ''}`}
                              onClick={() => {
                                setMenu(null)
                                void configure('config.permission', { mode: p.value })
                              }}
                            >
                              <span className="menu-name">{uiText(p.label)}</span>
                              <span className="menu-desc">{uiText(p.hint)}</span>
                            </button>
                          ))}
                        </Dropdown>
                      )}
                      {ENGINE_DEFINITIONS[active.engine].capabilities.effort && (
                        <Dropdown
                          control="effort"
                          icon={<Icon name="lightbulb" />}
                          open={menu === 'effort'}
                          onToggle={() => setMenu(menu === 'effort' ? null : 'effort')}
                          onClose={() => setMenu(null)}
                          label={`${wording('Reasoning', '思考')} · ${uiText(active.effort ?? 'Default')}`}
                          width={190}
                        >
                          <button
                            className="menu-item"
                            onClick={() => {
                              setMenu(null)
                              void configure('config.effort', { effort: 'default' })
                            }}
                          >
                            {uiText('Default')}
                          </button>
                          {efforts.map((value) => (
                            <button
                              key={value}
                              className={`menu-item ${value === active.effort ? 'sel' : ''}`}
                              onClick={() => {
                                setMenu(null)
                                void configure('config.effort', { effort: value })
                              }}
                            >
                              {uiText(value)}
                            </button>
                          ))}
                        </Dropdown>
                      )}
                      {(['cline', 'opencode', 'kilo'].includes(active.engine) || active.engine === 'pi') &&
                        !active.thinkingManaged && <span className="work-permission">{uiText('Thinking off')}</span>}
                      {active.thinkingManaged && <span className="ctl-label">{uiText('Provider-controlled reasoning')}</span>}
                      {active.engine === 'claude' && (
                        <button
                          className={`toggle ${active.thinking ? 'on' : ''}`}
                          data-control="thinking"
                          aria-pressed={!!active.thinking}
                          disabled={active.busy || !active.thinkingSupported}
                          onClick={() => void configure('config.thinking', { enabled: !active.thinking })}
                        >
                          <Icon name="sparkle" />
                          {uiText('Thinking')} {active.thinking ? uiText('on') : uiText('off')}
                        </button>
                      )}
                      {ENGINE_DEFINITIONS[active.engine].capabilities.plan && (
                        <button
                          className={`toggle ${active.planMode ? 'on' : ''}`}
                          data-control="plan"
                          aria-pressed={!!active.planMode}
                          disabled={active.busy}
                          onClick={() => void configure('config.plan', { enabled: !active.planMode })}
                        >
                          <Icon name={active.planMode ? 'checklist' : 'play'} />
                          {active.planMode ? wording('Plan mode', '计划模式') : wording('Act mode', '执行模式')}
                        </button>
                      )}
                      {employee.remote && employee.kind !== 'cloud-native-worker' && active.engine === 'codex' && (
                        <button
                          className={`toggle ${active.remoteAdmin ? 'on' : ''}`}
                          data-control="remote-admin"
                          aria-pressed={!!active.remoteAdmin}
                          disabled={active.busy}
                          title={wording(
                            'Allow administration only on the remote host',
                            '仅在远端使用 SSH 用户权限访问硬件和管理服务；不会授权本机执行',
                          )}
                          onClick={() => void configure('config.remote-admin', { enabled: !active.remoteAdmin })}
                        >
                          <Icon name="shield" />
                          {active.remoteAdmin
                            ? wording('Remote administration: on', '远端主机管理：已授权')
                            : wording('Remote administration: off', '远端主机管理：关闭')}
                        </button>
                      )}
                      {(fastAvailable || active.fastMode) && (
                        <button
                          className={`toggle ${active.fastMode ? 'on' : ''}`}
                          data-control="fast"
                          aria-label={wording('Fast mode', 'Fast 模式')}
                          aria-pressed={!!active.fastMode}
                          disabled={active.busy}
                          onClick={() => void configure('config.fast', { enabled: !active.fastMode })}
                          title={
                            active.fastModeDisabledReason
                              ? uiText('Fast status: {0}', [active.fastModeDisabledReason])
                              : fastTier(model)?.description ?? uiText('Official Fast mode uses more quota when enabled')
                          }
                        >
                          <Icon name="zap" />
                          {active.fastMode
                            ? 'Fast' +
                              (fastTier(model)?.description.match(/(\d+(?:\.\d+)?)x/)?.[1]
                                ? ' · ' + fastTier(model)!.description.match(/(\d+(?:\.\d+)?)x/)![1] + '×'
                                : '')
                            : uiText('Standard')}
                          {active.fastModeState === 'cooldown' ? wording(' · Cooling down', ' · 冷却中') : ''}
                        </button>
                      )}
                      <span className="cwd" title={active.cwd}>
                        <Icon name="folder-opened" />
                        <span>{active.cwd}</span>
                      </span>
                      {messageMode && (
                        <div data-control="private-storage" className="private-storage-control">
                          <button
                            type="button"
                            className="toggle"
                            onClick={() => {
                              setMessageSettings(false)
                              openHubQuickPeek({ ref: { kind: 'library', section: 'files', title: employee.title } })
                            }}
                          >
                            <Icon name="file-text" />
                            {uiText('Manage files & history')}
                          </button>
                          <button
                            type="button"
                            className="toggle"
                            onClick={() => {
                              setMessageSettings(false)
                              setClearingPrivate(employee)
                            }}
                          >
                            <Icon name="trash" />
                            {uiText('Clear private history…')}
                          </button>
                        </div>
                      )}
                    </div>
                  </MessageSessionSettings>
                ) : (
                  <div className="session-opening">
                    {opening
                      ? wording('Connecting…', '正在连接员工…')
                      : wording(
                          'Conversation opened. Check the workspace to start messaging.',
                          '会话已打开，配置有效工作目录后即可开始。',
                        )}
                  </div>
                )}
                {!messageMode && active.busy && active.currentTask && (
                  <div
                    className="task-provenance"
                    data-message-id={active.currentTask.messageId}
                    data-source-view={active.currentTask.sourceView}
                  >
                    {wording('Task', '任务')} {active.currentTask.messageId.slice(-6)} · {wording('From', '来自')}{' '}
                    {active.currentTask.delegation.requestedBy.kind === 'operator'
                      ? wording('You', '用户')
                      : store.sessions.find(
                          (card) =>
                            active.currentTask!.delegation.requestedBy.kind === 'agent' &&
                            card.id === active.currentTask!.delegation.requestedBy.employeeId,
                        )?.title ?? uiText('Agent')}
                    {active.currentTask.sourceView
                      ? ' · ' + uiText('Sent from {0} view', [uiText(SOURCE_VIEW_LABELS[active.currentTask.sourceView])])
                      : ''}
                    {active.currentTask.runId ? wording(' · Scheduled task', ' · 定时任务') : ''}
                  </div>
                )}
                {messageMode && (privateMessages.error || privateBottomError.error) && (
                  <div className="message-read-error" role="alert">
                    <span>{uiText(privateMessages.error || privateBottomError.error)}</span>
                    <button
                      type="button"
                      onClick={() =>
                        privateBottomError.error ? void privateBottomError.acknowledge() : privateMessages.refresh()
                      }
                    >
                      {uiText('Retry')}
                    </button>
                  </div>
                )}
                {messageMode && <PendingQuestions conversation={'employee:' + employee.id} />}
                {messageMode && (
                  <ConversationSearch
                    conversation={conversationKey('employee', employee.id)}
                    key={employee.id}
                    open={messageSearch}
                    onOpen={setMessageSearch}
                    items={searchItems}
                    transcript={transcript}
                    onReveal={revealMessage}
                    onNavigate={(gap) => {
                      transcriptScroll.current.follow = gap < 4
                      if (gap < 4) transcriptScroll.current.targetTop = transcript.current?.scrollTop
                      setAwayFromLatest(gap > 80)
                    }}
                  />
                )}
                <MessageGalleryContext.Provider value={galleryValue}>
                  <PrivateTranscriptStage
                    transcriptRef={transcript}
                    viewportRef={messageViewport}
                    messageMode={messageMode}
                    readingKey={readingKey}
                    readingRestoring={reading.restoring}
                    privateMessagesReady={privateMessages.ready}
                    opening={opening}
                    jumpingToReading={jumpingToReading}
                    privatePositionedRef={privatePositioned}
                    transcriptScrollRef={transcriptScroll}
                    onRememberReading={reading.remember}
                    onLoadOlder={privateMessages.loadOlder}
                    onReachLatest={privateMessages.loadLatest}
                    hasNextBefore={!!privateMessages.nextBefore}
                    onInterruptEntry={interruptPrivateEntry}
                    onAwayFromLatest={setAwayFromLatest}
                    displayItems={displayItems}
                    active={active}
                    employee={employee}
                    liveActive={liveActive}
                    store={store}
                    dateMarkers={dateMarkers}
                    unreadEntry={unreadEntry}
                    hiddenMessages={messengerMeta.state.messages}
                    bubbleGroups={bubbleGroups}
                    chooseReply={chooseReply}
                    onSaveToMindMap={handleSaveToMindMap}
                    onSaveToMission={handleSaveToMission}
                    onTrackMission={employee.managementRole === 'secretary' ? handleTrackMission : undefined}
                    authorNames={authorNames}
                    privateIncoming={privateIncoming}
                  />
                </MessageGalleryContext.Provider>
                {messageMode && (
                  <QuoteSelection
                    container={transcript}
                    messages={quoteSources}
                    conversation={conversationKey('employee', employee.id)}
                    sourceTitle={employee.title}
                    identity={employee.id}
                    enabled={
                      messageMode &&
                      inMessageView &&
                      !editingEmployee &&
                      !view.tools &&
                      !messageProfile &&
                      !messageSettings &&
                      !livePeekOpen &&
                      !clearingPrivate &&
                      !deletingEmployee &&
                      !messengerUI.library &&
                      !messengerUI.forward &&
                      !messengerUI.replyTarget
                    }
                    onQuote={(id, quote) => {
                      const item = displayItems.find((item) => item.id === id)
                      if (item) chooseReply(item, quote)
                    }}
                  />
                )}
                {messageMode && employee.managementRole === 'secretary' && missionConfirmDraft && (
                  <section
                    className="mission-confirm-card"
                    data-mission-confirm-card="true"
                    role="region"
                    aria-label={uiText('Confirm persistent follow-up goal')}
                  >
                    <header>
                      <Icon name="target" />
                      <span>{uiText('Set as persistent follow-up goal')}</span>
                      <button
                        type="button"
                        aria-label={uiText('Dismiss')}
                        disabled={missionConfirmBusy}
                        onClick={() => setMissionConfirmDraft(null)}
                      >
                        <Icon name="close" />
                      </button>
                    </header>
                    <p>{missionConfirmDraft.text}</p>
                    <footer>
                      <label>
                        <span>{uiText('Reminder interval')}</span>
                        <select
                          value={String(missionConfirmDraft.reminderSeconds)}
                          disabled={missionConfirmBusy}
                          onChange={(event) =>
                            setMissionConfirmDraft((prev) =>
                              prev ? { ...prev, reminderSeconds: Number(event.target.value) || 1800 } : null,
                            )
                          }
                        >
                          <option value="900">{uiText('15 minutes')}</option>
                          <option value="1800">{uiText('30 minutes')}</option>
                          <option value="3600">{uiText('1 hour')}</option>
                          <option value="7200">{uiText('2 hours')}</option>
                        </select>
                      </label>
                      <small>{uiText('Auto-pauses after 3 reminders with no progress; pause or stop anytime.')}</small>
                      <div className="mission-confirm-card-actions">
                        <button
                          type="button"
                          disabled={missionConfirmBusy}
                          onClick={() => setMissionConfirmDraft(null)}
                        >
                          {uiText('Cancel')}
                        </button>
                        <button
                          type="button"
                          className="primary"
                          data-mission-confirm-submit="true"
                          disabled={missionConfirmBusy}
                          onClick={() => void confirmTrackMission()}
                        >
                          {missionConfirmBusy ? uiText('Creating…') : uiText('Confirm persistent goal')}
                        </button>
                      </div>
                    </footer>
                  </section>
                )}
                <PrivateComposer
                  employee={employee}
                  active={active}
                  liveActive={liveActive}
                  viewKind={view.kind}
                  viewEmployee={view.employee}
                  viewReturnToKind={view.returnTo?.kind}
                  messageMode={messageMode}
                  opening={opening}
                  displayItems={displayItems}
                  authorNames={authorNames}
                  draftCachesRef={draftCachesRef}
                  transcriptRef={transcript}
                  transcriptScrollRef={transcriptScroll}
                  privatePositionedRef={privatePositioned}
                  privateMessagesReady={privateMessages.ready}
                  privateMessagesRefresh={privateMessages.refresh}
                  privateBottomAcknowledge={privateBottomError.acknowledge}
                  awayFromLatest={awayFromLatest}
                  unseenBelow={unseenBelow}
                  returnToMessage={returnToMessage}
                  onClearReturnToMessage={clearReturnToMessage}
                  onAwayFromLatest={setAwayFromLatest}
                  onUnseenBelow={setUnseenBelow}
                  onInterruptEntry={interruptPrivateEntry}
                  onScrollToLatest={scrollToLatest}
                  onOpenWorkspace={openWorkspace}
                  onPeekEmployee={openLivePeek}
                  onSlashMenu={setMenu}
                  act={act}
                  refresh={refresh}
                  onError={onError}
                  composerHandleRef={composerHandleRef}
                />
              </ConversationBody>
            </AgentWorkbenchHost>
          </main>
        </section>
      </div>
      <AgentWorkbenchOverlays
        employee={employee}
        liveActive={liveActive}
        store={store}
        surfaceVisible={surfaceVisible}
        messageMode={messageMode}
        livePeekOpen={livePeekOpen}
        messageProfile={messageProfile}
        clearingPrivate={clearingPrivate}
        onOpenWorkspace={openWorkspace}
        onCloseLivePeek={() => setLivePeekOpen(false)}
        onCloseMessageProfile={() => setMessageProfile(false)}
        onCloseClearingPrivate={() => setClearingPrivate(null)}
      />
    </>
  )
})
