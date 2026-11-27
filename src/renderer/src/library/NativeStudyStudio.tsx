import '../styles/library-studio.css'
import '../styles/library-modals.css'
import './reader-paper-tone.css'
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { Download, Eye, FileText, Layers, NotebookText, PanelLeftClose, PanelLeftOpen, Pencil, Plus, RotateCcw, Save, Sparkles, X } from 'lucide-react'
import type { LibraryAgentAction, LibraryAgentTask, LibraryAgentWriteBackTarget } from '../../../shared/library-agent'
import type { ReaderSessionView } from '../../../shared/library-api'
import { READER_PAPER_TONES, type ReaderPaperTone } from '../../../shared/preferences'
import type { Store } from '../../../shared/types'
import {
  StudyFlashcardsContext,
  loadStudySetFlashcardsEnabled,
  saveStudySetFlashcardsEnabled,
} from './studyFlashcardsContext'
import { api } from '../api'
import { motionAllowed, useSurfaceMotion } from '../chat/surfaceMotion'
import { isLibrarySurfaceActive, libraryPortalRoot, resolveStudyColorHex } from './studyHelpers'
import {
  cardHasDocumentLocator,
  cardTraceChannel,
  cardTraceConversation,
  cardTraceMission,
  alignUtf16Index,
  getRootZoomScale,
  sliceUtf16Safe,
  type JumpSourceDomain,
} from './mindmapLayout'
import { markPendingTraceFlash } from '../chat/saveToStudyMindMap'
import { Icon } from '../components/Icon'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { pushEntityToMission } from '../chat/saveToMission'
import { recordHubHistoryLocation, registerHubContextActions } from '../navigation/hubActivityStore'
import { translate as uiText } from '../i18n'
import { LibraryAccessDialog } from '../components/LibraryAccessDialog'
import {
  LibraryBotActivityDock,
  LibraryBotComposerPopover,
  type LibraryBotComposerRequest,
  pickDefaultBotId,
  sortReadyEmployees,
  useLibraryAgentTasks,
} from './LibraryBotBridge'
import { lt, useI18n } from './libraryText'
import {
  NativeStudyDocumentPane,
  type ExcerptDraft,
  type HighlightOverlayItem,
} from './NativeStudyDocumentPane'
import { NativeMindMapPane } from './NativeMindMapPane'
import { StudyExportModal } from './StudyExportModal'
import { CoReadingCompanionPane, type CoReadingAnchor } from './CoReadingCompanionPane'
import { MindMapAiGeneratorPopover } from './MindMapAiGeneratorPopover'
import { ChannelPostDetail } from '../components/ChannelPostDetail'

const EDITABLE_READER_FILE_RE =
  /\.(md|markdown|txt|html?|css|json|ya?ml|xml|csv|tsv|ini|toml|sh|py|ts|tsx|js|jsx)$/i

export type StudioTarget = {
  workspace?: string
  path?: string
  documentId?: string
  studySetId?: string
  cardId?: string
  page?: number
  quote?: string
  openCoRead?: boolean
  jumpSeq?: number
  externalSourcePath?: string
  /** Open ordinary files outside Aexus Study in a single-pane reader without multi-view tabs. */
  singlePane?: boolean
  /** Core asset location enabling inline text editing (`assets.file` read/write). */
  editableAsset?: {
    assetRoot: string
    path: string
    readOnly?: boolean
  }
}

type LayoutMode = 'reader' | 'split' | 'coread' | 'map'

type StudySetSummary = { id: string; title: string; cardCount?: number; documentCount?: number }

type StudyListResult = { sets?: StudySetSummary[] }
type DocumentListResult = { documents?: any[] }
type ReaderStatusResult = { root?: string }

const clampRatio = (value: number): number => Math.min(80, Math.max(20, value))
let cachedReaderRoot = ''

const READER_TARGET_JUMP_KEY = 'aexus.readerTargetJump'
const READER_TARGET_JUMP_EVENT = 'aexus:jump-reader-document'

export type ReaderJumpDetail = {
  documentId?: string
  studySetId?: string
  cardId?: string
  path?: string
  page?: number
  quote?: string
  openCoRead?: boolean
}

const EMPTY_HIGHLIGHTS: HighlightOverlayItem[] = []

let capturedReaderJumpDetail: ReaderJumpDetail | null = null
if (typeof window !== 'undefined') {
  window.addEventListener(
    READER_TARGET_JUMP_EVENT,
    (event: Event) => {
      const detail = (event as CustomEvent<ReaderJumpDetail | undefined>).detail
      if (detail && typeof detail === 'object') {
        capturedReaderJumpDetail = { ...detail }
      }
    },
    true,
  )
}

let crossModuleJumpSeq = 0

export { cardHasDocumentLocator }

export function reconcileIncomingStudySet(opts: {
  incomingSet: any
  expectedSetId?: string | null
  activeStudySetId: string | null
  studySets: any[]
}): {
  matchedActive: boolean
  resolvedSet: any | null
  nextStudySets: any[]
} {
  const { incomingSet, expectedSetId, activeStudySetId, studySets } = opts
  const base =
    incomingSet?.studySet && typeof incomingSet.studySet === 'object'
      ? incomingSet.studySet
      : incomingSet
  if (!base || typeof base !== 'object') {
    return { matchedActive: false, resolvedSet: null, nextStudySets: studySets }
  }
  const incomingId = base.id ? String(base.id) : expectedSetId ? String(expectedSetId) : ''
  const matchedActive = Boolean(
    incomingId && activeStudySetId && incomingId === String(activeStudySetId),
  )
  const nextStudySets = incomingId
    ? studySets.map((item) => {
        if (!item || String(item.id) !== incomingId) return item
        return {
          ...item,
          ...(typeof base.title === 'string' ? { title: base.title } : {}),
          ...(typeof base.description === 'string' ? { description: base.description } : {}),
          ...(typeof base.revision === 'number' ? { revision: base.revision } : {}),
          ...(typeof base.updatedAt === 'string' ? { updatedAt: base.updatedAt } : {}),
          ...(Array.isArray(base.cards) ? { cardCount: base.cards.length } : {}),
          ...(Array.isArray(base.documentIds) ? { documentIds: base.documentIds } : {}),
        }
      })
    : studySets
  return {
    matchedActive,
    resolvedSet: incomingId && !base.id ? { ...base, id: incomingId } : base,
    nextStudySets,
  }
}

export function resolveCardJumpRoute(
  card: any,
  preferredDomain?: JumpSourceDomain,
  opts?: { layoutMode?: LayoutMode; hasActiveDoc?: boolean },
):
  | { kind: 'none' }
  | { kind: 'channel'; channelTrace: NonNullable<ReturnType<typeof cardTraceChannel>> }
  | { kind: 'chat'; crossJump: Extract<NonNullable<ReturnType<typeof buildCrossModuleJumpDispatch>>, { kind: 'chat' }> }
  | { kind: 'mission'; crossJump: Extract<NonNullable<ReturnType<typeof buildCrossModuleJumpDispatch>>, { kind: 'mission' }> }
  | {
      kind: 'document'
      sourceDocId?: string
      hasDocLocator: boolean
      shouldAutoSplit: boolean
    } {
  const sourceDocIdRaw = card?.source?.documentId ?? card?.trace?.documentId
  const sourceDocId = typeof sourceDocIdRaw === 'string' && sourceDocIdRaw ? sourceDocIdRaw : undefined
  const hasDocLocator = cardHasDocumentLocator(card)
  const shouldAutoSplit =
    opts?.layoutMode === 'map' && hasDocLocator && Boolean(sourceDocId || opts?.hasActiveDoc)

  if (preferredDomain === 'document') {
    if (!hasDocLocator && !card?.source?.selection?.rects?.length) {
      return { kind: 'none' }
    }
    return { kind: 'document', sourceDocId, hasDocLocator, shouldAutoSplit }
  }
  if (preferredDomain === 'channel') {
    const ct = cardTraceChannel(card)
    return ct ? { kind: 'channel', channelTrace: ct } : { kind: 'none' }
  }
  if (preferredDomain === 'chat') {
    const cj = buildCrossModuleJumpDispatch(card, 'chat')
    return cj && cj.kind === 'chat' ? { kind: 'chat', crossJump: cj } : { kind: 'none' }
  }
  if (preferredDomain === 'mission') {
    const mj = buildCrossModuleJumpDispatch(card, 'mission')
    return mj && mj.kind === 'mission' ? { kind: 'mission', crossJump: mj } : { kind: 'none' }
  }

  const channelTrace = cardTraceChannel(card)
  if (channelTrace) return { kind: 'channel', channelTrace }
  const crossJump = buildCrossModuleJumpDispatch(card)
  if (crossJump?.kind === 'chat') return { kind: 'chat', crossJump }
  if (crossJump?.kind === 'mission') return { kind: 'mission', crossJump }
  return { kind: 'document', sourceDocId, hasDocLocator, shouldAutoSplit }
}

export function buildCrossModuleJumpDispatch(
  card: any,
  preferredDomain?: 'chat' | 'mission',
):
  | {
      kind: 'chat'
      storageKey: 'aexus.chatTargetJump'
      storageValue: string
      viewOpenArgs: Record<string, unknown>
      eventName: 'aexus:jump-chat-message'
      eventDetail: {
        conversation: string
        messageId?: string
        quote?: { text: string; offset: number }
      }
    }
  | {
      kind: 'mission'
      pageId: string
      blockId?: string
      viewOpenArgs: { kind: 'plan' }
      eventName: 'aexus:jump-mission-page'
      eventDetail: { pageId: string; blockId?: string }
    }
  | null {
  const conv = preferredDomain === 'mission' ? null : cardTraceConversation(card)
  if (conv) {
    const raw = conv.conversation
    let viewOpenArgs: Record<string, unknown> = { kind: 'messages' }
    if (raw.startsWith('employee:')) {
      viewOpenArgs = { kind: 'messages', employee: raw.slice('employee:'.length) }
    } else if (raw.startsWith('group:')) {
      viewOpenArgs = { kind: 'messages', chatId: raw.slice('group:'.length) }
    } else if (raw.startsWith('channel:')) {
      viewOpenArgs = { kind: 'messages', channelId: raw.slice('channel:'.length) }
    } else {
      viewOpenArgs = { kind: 'messages', employee: raw }
    }
    const cleanQuote = conv.quote ? sliceUtf16Safe(conv.quote.replace(/\s+/g, ' ').trim(), 240) : ''
    const quoteOffset =
      typeof conv.quoteOffset === 'number' && Number.isFinite(conv.quoteOffset) && conv.quoteOffset >= 0
        ? Math.floor(conv.quoteOffset)
        : 0
    const eventDetail: {
      conversation: string
      messageId?: string
      quote?: { text: string; offset: number }
    } = {
      conversation: raw,
      ...(conv.messageId ? { messageId: conv.messageId } : {}),
      ...(cleanQuote ? { quote: { text: cleanQuote, offset: quoteOffset } } : {}),
    }
    return {
      kind: 'chat',
      storageKey: 'aexus.chatTargetJump',
      storageValue: JSON.stringify(eventDetail),
      viewOpenArgs,
      eventName: 'aexus:jump-chat-message',
      eventDetail,
    }
  }
  const mission = preferredDomain === 'chat' ? null : cardTraceMission(card)
  if (mission) {
    const eventDetail: { pageId: string; blockId?: string } = {
      pageId: mission.missionPageId,
      ...(mission.missionBlockId ? { blockId: mission.missionBlockId } : {}),
    }
    return {
      kind: 'mission',
      pageId: mission.missionPageId,
      blockId: mission.missionBlockId,
      viewOpenArgs: { kind: 'plan' },
      eventName: 'aexus:jump-mission-page',
      eventDetail,
    }
  }
  return null
}

const joinWorkspacePath = (workspace: string | undefined, relative: string | undefined): string => {
  if (!relative) return ''
  if (/^(?:[a-zA-Z]:[\\/]|\/)/.test(relative) && !workspace) return relative
  if (!workspace) return relative
  const base = workspace.replace(/[\\/]+$/, '')
  const rel = relative.replace(/^[\\/]+/, '')
  return base + '/' + rel
}

const hasDocuments = (value: unknown): value is any[] => Array.isArray(value)

const isConflictError = (cause: unknown): boolean => {
  const code = (cause as { code?: unknown } | null)?.code
  const message = cause instanceof Error ? cause.message : String(cause)
  return code === 'CONFLICT' || /conflict|changed in another client/i.test(message)
}

const buildAutoCloze = (raw: string): string => {
  const text = raw.replace(/\s+/g, ' ').trim()
  if (!text) return ''
  const words = text.split(' ')
  if (words.length >= 6) {
    const start = Math.max(1, Math.floor(words.length * 0.32))
    const span = Math.min(3, Math.max(2, Math.floor(words.length * 0.28)))
    const head = words.slice(0, start).join(' ')
    const target = words.slice(start, start + span).join(' ')
    const tail = words.slice(start + span).join(' ')
    return `${head} {{c1::${target}}}${tail ? ` ${tail}` : ''}`
  }
  if (text.length >= 12) {
    const cutStart = alignUtf16Index(text, Math.floor(text.length * 0.35))
    const cutEnd = alignUtf16Index(
      text,
      Math.min(text.length, cutStart + Math.max(4, Math.floor(text.length * 0.38))),
      true,
    )
    return `${text.slice(0, cutStart)}{{c1::${text.slice(cutStart, cutEnd)}}}${text.slice(cutEnd)}`
  }
  return `{{c1::${text}}}`
}

const studyReferencesDocument = (set: any, documentId: string): boolean => {
  if (!set || !documentId) return false
  if (typeof set.documentNotesFor === 'string' && set.documentNotesFor === documentId) return true
  const docs = Array.isArray(set.documents) ? set.documents : []
  if (docs.some((item: any) => item?.id && String(item.id) === documentId)) return true
  const ids = Array.isArray(set.documentIds) ? set.documentIds : []
  return ids.some((id: unknown) => String(id) === documentId)
}

class StudioErrorBoundary extends Component<
  { children: ReactNode; onRecover: () => void },
  { error: string }
> {
  state = { error: '' }
  static getDerivedStateFromError(cause: Error) {
    return { error: cause?.message || 'Unexpected render error' }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="library-studio-state is-error" role="alert">
        <strong>{lt('Study Studio encountered an error', '精读工作台遇到渲染异常')}</strong>
        <p>{this.state.error}</p>
        <button
          type="button"
          className="library-studio-btn"
          onClick={() => {
            this.setState({ error: '' })
            this.props.onRecover()
          }}
        >
          {lt('Reload Studio', '重新加载工作台')}
        </button>
      </div>
    )
  }
}

export type StudioParentCrumb = {
  id: string
  label: string
}

export function NativeStudyStudio(props: {
  target: StudioTarget
  active?: boolean
  sidebarCollapsed?: boolean
  onToggleSidebar?: () => void
  hasReturnToConversation?: boolean
  parentTrail?: StudioParentCrumb[]
  onSelectParentTrail?: (trailIndex: number) => void
  registerBackHandler?: (handler: (() => void) | null) => void
  onBackToShelf: () => void
  onBackToConversation?: () => void
  onDataChanged?: () => void
  employees?: Store['sessions']
  onOpenBotChat?: (target: { employeeId?: string; chatId?: string }) => void
  readerPaperTone?: ReaderPaperTone
  onChangeReaderPaperTone?: (tone: ReaderPaperTone) => void
}) {
  const {
    target,
    active = true,
    sidebarCollapsed = false,
    onToggleSidebar,
    hasReturnToConversation,
    parentTrail,
    onSelectParentTrail,
    registerBackHandler,
    onBackToShelf,
    onBackToConversation,
    onDataChanged,
    employees = [],
    onOpenBotChat,
    readerPaperTone = 'pure',
    onChangeReaderPaperTone,
  } = props
  useI18n()

  const [localPaperTone, setLocalPaperTone] = useState<ReaderPaperTone>(readerPaperTone)
  useEffect(() => {
    setLocalPaperTone(readerPaperTone)
  }, [readerPaperTone])
  const handlePaperToneChange = useCallback(
    (tone: ReaderPaperTone) => {
      setLocalPaperTone(tone)
      onChangeReaderPaperTone?.(tone)
    },
    [onChangeReaderPaperTone],
  )

  const isSinglePaneTarget = Boolean(target.singlePane || target.externalSourcePath)
  const [workspace, setWorkspace] = useState(target.workspace ?? '')
  const [readerRoot, setReaderRoot] = useState('')
  const [activeDoc, setActiveDoc] = useState<any | null>(null)
  const [activeStudySet, setActiveStudySet] = useState<any | null>(null)
  const [flashcardsEnabled, setFlashcardsEnabled] = useState<boolean>(false)
  useEffect(() => {
    setFlashcardsEnabled(loadStudySetFlashcardsEnabled(activeStudySet?.id ? String(activeStudySet.id) : null))
  }, [activeStudySet?.id])
  const toggleFlashcardsEnabled = useCallback(() => {
    setFlashcardsEnabled((prev) => {
      const next = !prev
      if (activeStudySet?.id) {
        saveStudySetFlashcardsEnabled(String(activeStudySet.id), next)
      }
      return next
    })
  }, [activeStudySet?.id])
  const [studySets, setStudySets] = useState<StudySetSummary[]>([])
  const [documents, setDocuments] = useState<any[]>([])
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() =>
    target.studySetId || !isSinglePaneTarget ? 'split' : 'reader',
  )
  const [splitRatio, setSplitRatio] = useState(50)
  const [dragging, setDragging] = useState(false)
  const [activeCardId, setActiveCardId] = useState<string | null>(null)
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([])
  const [focusCardSeq, setFocusCardSeq] = useState(0)
  const [recentExcerptCardId, setRecentExcerptCardId] = useState<string | null>(null)
  const [flyBurst, setFlyBurst] = useState<{
    id: number
    x: number
    y: number
    dx: number
    dy: number
    color: string
    label: string
  } | null>(null)
  const mapPaneRef = useRef<HTMLDivElement | null>(null)
  const [jumpTarget, setJumpTarget] = useState<{
    page?: number
    section?: number
    pageOffset?: number
    quote?: string
    cardId?: string
    seq: number
  } | null>(null)
  const [coReadingAnchor, setCoReadingAnchor] = useState<CoReadingAnchor | null>(null)
  const [coReadingInitialAction, setCoReadingInitialAction] = useState<'pdf.explain' | 'pdf.reproduce' | null>(null)
  const [aiGeneratorTab, setAiGeneratorTab] = useState<'document' | 'channel' | null>(null)
  const [channelTraceDrawer, setChannelTraceDrawer] = useState<{
    id: string
    channelId: string
    quote?: string
    quoteOffset?: number
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const setNotice = useCallback((message: string) => {
    const trimmed = message.trim()
    if (!trimmed) return
    emitAmbientFeedback({
      source: 'library',
      tone: 'success',
      icon: 'check',
      label: trimmed,
      durationMs: 3200,
      queue: true,
    })
  }, [])
  const [savingCopy, setSavingCopy] = useState(false)
  const [accessOpen, setAccessOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [botComposer, setBotComposer] = useState<LibraryBotComposerRequest | null>(null)
  const [aiHighlightCardIds, setAiHighlightCardIds] = useState<string[]>([])
  const aiHighlightTimerRef = useRef<number>(0)
  const recentExcerptTimerRef = useRef<number>(0)
  const flyBurstTimerRef = useRef<number>(0)
  const [addDocPickerOpen, setAddDocPickerOpen] = useState(false)
  const [docPickerPos, setDocPickerPos] = useState<{ top: number; left: number }>({ top: 76, left: 24 })
  const [reloadNonce, setReloadNonce] = useState(0)
  const [savedCopySourceKey, setSavedCopySourceKey] = useState<string | null>(null)
  const [editMode, setEditMode] = useState(false)
  const [editorDraft, setEditorDraft] = useState('')
  const [editorBase, setEditorBase] = useState('')
  const [editorHash, setEditorHash] = useState<string | undefined>(undefined)
  const [editorLoading, setEditorLoading] = useState(false)
  const [editorSaving, setEditorSaving] = useState(false)
  const [readerStats, setReaderStats] = useState<{ words: number; lines: number; chars: number } | null>(null)
  const needsReaderReloadRef = useRef(false)
  const editorDirty = editMode && editorDraft !== editorBase
  const isMacPlatform =
    typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)

  const editorStats = useMemo(() => {
    const chars = editorDraft.length
    if (chars === 0) return { words: 0, lines: 0, chars: 0 }
    const lines = editorDraft.split(/\r\n|\r|\n/).length
    const words = (editorDraft.match(/[\u4e00-\u9fff\u3400-\u4dbf]|[A-Za-z0-9_'-]+/g) ?? []).length
    return { words, lines, chars }
  }, [editorDraft])

  const editableAsset = target.editableAsset
  const canEditFile = Boolean(
    editableAsset &&
      !editableAsset.readOnly &&
      EDITABLE_READER_FILE_RE.test(editableAsset.path),
  )
  const isStudyMode = Boolean(target.studySetId || activeStudySet || !isSinglePaneTarget)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const progressTrackRef = useRef<HTMLDivElement | null>(null)
  const progressFillRef = useRef<HTMLSpanElement | null>(null)
  const splitReadoutRef = useRef<HTMLSpanElement | null>(null)
  const addDocBtnRef = useRef<HTMLButtonElement | null>(null)

  const updateReadProgress = useCallback((progress: number, scrollable: boolean) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0))
    if (progressFillRef.current) {
      progressFillRef.current.style.transform = `scaleX(${clamped.toFixed(4)})`
    }
    if (progressTrackRef.current) {
      progressTrackRef.current.dataset.active = scrollable && clamped > 0.004 ? 'true' : 'false'
    }
  }, [])

  useEffect(() => {
    updateReadProgress(0, false)
  }, [editMode, activeDoc?.id, updateReadProgress])
  const docPickerRef = useSurfaceMotion<HTMLDivElement>('menu')
  const splitDragRef = useRef<{ pointerId: number; rect: DOMRect; el: HTMLDivElement | null } | null>(null)
  const splitRafRef = useRef(0)
  const pendingSplitRef = useRef<number | null>(null)
  const latestSplitRef = useRef(splitRatio)
  const initEpochRef = useRef(0)
  const collectionsEpochRef = useRef(0)
  const navigationEpochRef = useRef(0)
  const readerSessionIdRef = useRef<string | null>(null)
  const latestRevisionRef = useRef(0)
  const revisionBySetRef = useRef<Map<string, number>>(new Map())
  const activeDocRef = useRef<any | null>(null)
  const activeStudySetIdRef = useRef<string | null>(null)
  const activeStudySetRef = useRef<any | null>(null)
  const loadingRef = useRef(loading)
  loadingRef.current = loading
  const mutationQueueRef = useRef<Promise<unknown>>(Promise.resolve())
  const editorReadSeqRef = useRef(0)
  const editorDraftRef = useRef(editorDraft)
  editorDraftRef.current = editorDraft

  const isExternal = useMemo(() => {
    if (target.externalSourcePath) return true
    const candidate = target.workspace || workspace
    return Boolean(candidate && readerRoot && candidate !== readerRoot)
  }, [target.externalSourcePath, target.workspace, workspace, readerRoot])

  const callStudy = useCallback(
    async (method: string, params: Record<string, unknown>) =>
      api.call<any>('reader.call', {
        ...(workspace ? { workspace } : {}),
        method,
        params,
      }),
    [workspace],
  )

  useEffect(() => {
    activeDocRef.current = activeDoc
  }, [activeDoc])

  const recordSetRevision = useCallback((payload: any, fallbackSetId?: string | null) => {
    const resolvedId = String(payload?.studySet?.id ?? payload?.id ?? fallbackSetId ?? '')
    const rev = payload?.studySet?.revision ?? payload?.revision
    if (resolvedId && typeof rev === 'number' && Number.isFinite(rev)) {
      revisionBySetRef.current.set(resolvedId, rev)
    }
  }, [])

  const getSetRevision = useCallback((setId?: string | null): number => {
    if (setId) {
      const tracked = revisionBySetRef.current.get(String(setId))
      if (typeof tracked === 'number') return tracked
    }
    return latestRevisionRef.current
  }, [])

  useEffect(() => {
    const rev = Number(activeStudySet?.revision ?? 0)
    latestRevisionRef.current = rev
    if (activeStudySet?.id) {
      revisionBySetRef.current.set(String(activeStudySet.id), rev)
    }
    activeStudySetIdRef.current = activeStudySet?.id ? String(activeStudySet.id) : null
    activeStudySetRef.current = activeStudySet
  }, [activeStudySet])

  useEffect(() => {
    if (!active) {
      setChannelTraceDrawer(null)
      setBotComposer(null)
      setAiGeneratorTab(null)
      setAddDocPickerOpen(false)
      setAccessOpen(false)
      setExportOpen(false)
      if (flyBurstTimerRef.current) {
        window.clearTimeout(flyBurstTimerRef.current)
        flyBurstTimerRef.current = 0
      }
      setFlyBurst(null)
    }
  }, [active])

  useEffect(() => {
    if (!channelTraceDrawer) return
    const dismissDrawer = () => setChannelTraceDrawer(null)
    window.addEventListener('aexus:open-library-folder', dismissDrawer)
    window.addEventListener('aexus:jump-chat-message', dismissDrawer)
    window.addEventListener('aexus:jump-mission-page', dismissDrawer)
    return () => {
      window.removeEventListener('aexus:open-library-folder', dismissDrawer)
      window.removeEventListener('aexus:jump-chat-message', dismissDrawer)
      window.removeEventListener('aexus:jump-mission-page', dismissDrawer)
    }
  }, [channelTraceDrawer])

  useEffect(() => {
    setBotComposer(null)
    setAiGeneratorTab(null)
    setChannelTraceDrawer(null)
    if (aiHighlightTimerRef.current) {
      window.clearTimeout(aiHighlightTimerRef.current)
      aiHighlightTimerRef.current = 0
    }
    setAiHighlightCardIds([])
    if (recentExcerptTimerRef.current) {
      window.clearTimeout(recentExcerptTimerRef.current)
      recentExcerptTimerRef.current = 0
    }
    setRecentExcerptCardId(null)
  }, [activeStudySet?.id])

  useEffect(() => {
    latestSplitRef.current = splitRatio
    if (dragging) return
    stageRef.current?.style.setProperty('--studio-split', `${splitRatio}%`)
  }, [splitRatio, dragging])

  useEffect(
    () => () => {
      if (splitRafRef.current) cancelAnimationFrame(splitRafRef.current)
    },
    [],
  )

  const enqueueMutation = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const result = mutationQueueRef.current.then(task, task)
    mutationQueueRef.current = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }, [])

  const commitStudySetIfActive = useCallback(
    (incoming: any, expectedSetId?: string | null): boolean => {
      const check = reconcileIncomingStudySet({
        incomingSet: incoming,
        expectedSetId,
        activeStudySetId: activeStudySetIdRef.current,
        studySets: [],
      })
      if (!check.resolvedSet) return false
      recordSetRevision(check.resolvedSet, expectedSetId)
      setStudySets((prev) =>
        reconcileIncomingStudySet({
          incomingSet: check.resolvedSet,
          expectedSetId,
          activeStudySetId: activeStudySetIdRef.current,
          studySets: prev,
        }).nextStudySets,
      )
      if (!check.matchedActive) return false
      if (typeof check.resolvedSet.revision === 'number') {
        latestRevisionRef.current = check.resolvedSet.revision
      }
      activeStudySetRef.current = check.resolvedSet
      setActiveStudySet(check.resolvedSet)
      return true
    },
    [recordSetRevision],
  )

  const syncStudyFromServer = useCallback(
    async (setId: string) => {
      const full = await callStudy('study.get', { setId })
      commitStudySetIfActive(full, setId)
      return full
    },
    [callStudy, commitStudySetIfActive],
  )

  const refreshCollections = useCallback(async (ws: string) => {
    const epoch = ++collectionsEpochRef.current
    const scope = ws ? { workspace: ws } : {}
    const [setsResult, docsResult] = await Promise.all([
      api
        .call<StudyListResult>('reader.call', { ...scope, method: 'study.list', params: {} })
        .catch(() => ({ sets: [] }) as StudyListResult),
      api
        .call<DocumentListResult>('reader.call', { ...scope, method: 'document.list', params: {} })
        .catch(() => ({ documents: [] }) as DocumentListResult),
    ])
    const nextSets = Array.isArray(setsResult?.sets)
      ? setsResult.sets.filter((set) => set && !(set as { deletedAt?: string | null }).deletedAt)
      : []
    const nextDocs = Array.isArray(docsResult?.documents) ? docsResult.documents : []
    if (epoch === collectionsEpochRef.current) {
      setStudySets(nextSets)
      setDocuments(nextDocs)
    }
    return { sets: nextSets, documents: nextDocs }
  }, [])

  useEffect(() => {
    let alive = true
    const epoch = ++initEpochRef.current
    let openedSessionId: string | null = null
    const current = () => alive && epoch === initEpochRef.current

    const initialize = async () => {
      navigationEpochRef.current += 1
      lastRuntimeJumpRef.current = null
      loadingRef.current = true
      setLoading(true)
      setError('')
      setNotice('')
      setActiveCardId(null)
      setSelectedCardIds([])
      setJumpTarget(null)
      setChannelTraceDrawer(null)
      activeDocRef.current = null
      setActiveDoc(null)
      setActiveStudySet(null)
      setLayoutMode(target.studySetId || !isSinglePaneTarget ? 'split' : 'reader')
      setEditMode(false)
      needsReaderReloadRef.current = false
      try {
        const opened = await api.call<ReaderSessionView>('reader.open', {
          ...(target.workspace ? { workspace: target.workspace } : {}),
          ...(target.path ? { path: target.path } : {}),
          ...(target.documentId ? { documentId: target.documentId } : {}),
          ...(target.studySetId ? { studySetId: target.studySetId } : {}),
        })
        const openedSession = (opened as { id?: unknown; sessionId?: unknown } | null) ?? null
        if (!current()) {
          const staleId =
            typeof openedSession?.sessionId === 'string'
              ? openedSession.sessionId
              : typeof openedSession?.id === 'string'
                ? openedSession.id
                : ''
          if (staleId) {
            void api.call('reader.close', { id: staleId }).catch(() => {})
          }
          return
        }

        const sessionId =
          typeof openedSession?.id === 'string'
            ? openedSession.id
            : typeof openedSession?.sessionId === 'string'
              ? openedSession.sessionId
              : ''
        if (sessionId) {
          openedSessionId = sessionId
          readerSessionIdRef.current = sessionId
        }

        const resolvedWorkspace = opened?.workspace || target.workspace || ''
        setWorkspace(resolvedWorkspace)

        const callInWorkspace = async (method: string, params: Record<string, unknown>) =>
          api.call<any>('reader.call', {
            ...(resolvedWorkspace ? { workspace: resolvedWorkspace } : {}),
            method,
            params,
          })

        const needsReaderRoot = !cachedReaderRoot && !target.externalSourcePath
        const rootPromise = needsReaderRoot
          ? api
              .call<ReaderStatusResult>('reader.status')
              .then((status) => {
                const root = typeof status?.root === 'string' ? status.root : ''
                if (root) cachedReaderRoot = root
                return root
              })
              .catch(() => '')
          : Promise.resolve(cachedReaderRoot)

        let doc: any | null = opened?.document ?? null
        let studySet: any | null = opened?.studySet ?? null
        let nextMode: LayoutMode = 'split'

        if (isSinglePaneTarget && !target.studySetId) {
          if (cachedReaderRoot) setReaderRoot(cachedReaderRoot)
          else void rootPromise.then((root) => { if (current() && root) setReaderRoot(root) })
          nextMode = 'reader'
        } else if (target.studySetId) {
          const [root, collections, fetchedSet] = await Promise.all([
            rootPromise,
            refreshCollections(resolvedWorkspace),
            !studySet?.id || !Array.isArray(studySet?.cards)
              ? callInWorkspace('study.get', { setId: target.studySetId }).catch(() => null)
              : Promise.resolve(studySet),
          ])
          void collections
          if (!current()) return
          if (root) setReaderRoot(root)
          if (fetchedSet) studySet = fetchedSet
          const linked = hasDocuments(studySet?.documents) ? studySet!.documents : []
          const preferredDocId = target.documentId || (linked.length > 0 && linked[0]?.id ? String(linked[0].id) : '')
          if (!doc && preferredDocId) {
            try {
              doc = await callInWorkspace('document.get', { id: preferredDocId })
              nextMode = 'split'
            } catch {
              nextMode = 'map'
            }
          } else {
            nextMode = doc ? 'split' : 'map'
          }
        } else {
          const [root, { sets }] = await Promise.all([
            rootPromise,
            refreshCollections(resolvedWorkspace),
          ])
          if (!current()) return
          if (root) setReaderRoot(root)
          const docId = typeof doc?.id === 'string' ? doc.id : ''
          const docTitle = typeof doc?.title === 'string' ? doc.title.trim().toLowerCase() : ''
          const titleMatch = docTitle
            ? sets.find((summary) => {
                const title =
                  typeof summary.title === 'string' ? summary.title.trim().toLowerCase() : ''
                return title.length > 0 && (title === docTitle || title.includes(docTitle))
              })
            : undefined
          const boundMatch = sets.find((summary) =>
            studyReferencesDocument(summary as any, docId),
          )
          const candidate = boundMatch ?? titleMatch
          if (candidate) {
            try {
              const full = await callInWorkspace('study.get', { setId: candidate.id })
              if (studyReferencesDocument(full, docId)) studySet = full
            } catch {
              /* A document can still open without a study set. */
            }
          }
          nextMode = studySet || !isSinglePaneTarget ? 'split' : 'reader'
        }

        if (!current()) return
        latestRevisionRef.current = Number(studySet?.revision ?? 0)
        if (studySet?.id) {
          revisionBySetRef.current.set(String(studySet.id), Number(studySet?.revision ?? 0))
        }
        activeStudySetIdRef.current = studySet?.id ? String(studySet.id) : null
        activeStudySetRef.current = studySet
        activeDocRef.current = doc
        setActiveDoc(doc)
        setActiveStudySet(studySet)
        setLayoutMode(nextMode)
        if (
          target.cardId &&
          Array.isArray(studySet?.cards) &&
          studySet.cards.some((c: any) => c?.id === target.cardId)
        ) {
          setActiveCardId(target.cardId)
          setSelectedCardIds([target.cardId])
          setFocusCardSeq((n) => n + 1)
        }
        if (
          doc &&
          (typeof target.page === 'number' || (typeof target.quote === 'string' && target.quote.trim()))
        ) {
          setJumpTarget({
            ...(typeof target.page === 'number' ? { page: target.page } : {}),
            ...(typeof target.quote === 'string' && target.quote.trim()
              ? { quote: target.quote.trim() }
              : {}),
            ...(target.cardId ? { cardId: target.cardId } : {}),
            seq: Date.now(),
          })
        }
      } catch (cause) {
        if (current()) setError(cause instanceof Error ? cause.message : String(cause))
      } finally {
        if (current()) {
          loadingRef.current = false
          setLoading(false)
        }
      }
    }

    void initialize()
    return () => {
      alive = false
      const sessionId = openedSessionId ?? readerSessionIdRef.current
      if (sessionId) {
        if (readerSessionIdRef.current === sessionId) readerSessionIdRef.current = null
        void api.call('reader.close', { id: sessionId }).catch(() => {})
      }
    }
  }, [
    target.workspace,
    target.path,
    target.documentId,
    target.studySetId,
    refreshCollections,
    reloadNonce,
  ])

  useEffect(() => {
    if (
      !target.cardId ||
      !activeStudySet ||
      !Array.isArray(activeStudySet.cards) ||
      !activeStudySet.cards.some((c: any) => c?.id === target.cardId)
    ) {
      return
    }
    setActiveCardId(target.cardId)
    setSelectedCardIds([target.cardId])
    setFocusCardSeq((n) => n + 1)
  }, [target.cardId, activeStudySet])

  // Live CLI / Agent sync: whenever Core broadcasts reader:changed for this workspace,
  // automatically refresh the active Study Set if its revision advanced (zero flicker when unchanged!)
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = api.onEvent((event) => {
      if (event.channel !== 'reader:changed') return
      const payload = (event.payload ?? {}) as { workspace?: string; setId?: string }
      const currentSetId = activeStudySetIdRef.current
      if (!currentSetId) return
      if (payload.setId && payload.setId !== currentSetId) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (!alive) return
        const sid = activeStudySetIdRef.current
        if (!sid) return
        void callStudy('study.get', { setId: sid })
          .then((fresh: any) => {
            if (!alive || !fresh?.id || String(fresh.id) !== activeStudySetIdRef.current) return
            const nextRev = Number(fresh.revision ?? 0)
            revisionBySetRef.current.set(String(fresh.id), nextRev)
            if (nextRev > latestRevisionRef.current) {
              latestRevisionRef.current = nextRev
              activeStudySetRef.current = fresh
              setActiveStudySet(fresh)
            }
          })
          .catch(() => {})
      }, 110)
    })
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      off()
    }
  }, [callStudy])

  const handleBotTaskCompleted = useCallback(
    (task: LibraryAgentTask) => {
      const targetSetId = task.appliedArtifacts?.studySetId || activeStudySetIdRef.current
      const touched = [
        ...(task.appliedArtifacts?.createdCardIds ?? []),
        ...(task.appliedArtifacts?.updatedCardIds ?? []),
      ].filter(Boolean)
      if (targetSetId) {
        void callStudy('study.get', { setId: targetSetId })
          .then((fresh: any) => {
            if (!fresh?.id) return
            if (!activeStudySetIdRef.current) {
              activeStudySetIdRef.current = String(fresh.id)
            }
            const applied = commitStudySetIfActive(fresh, targetSetId)
            void refreshCollections(workspace)
            onDataChanged?.()
            if (applied && touched.length > 0) {
              setAiHighlightCardIds(touched)
              setActiveCardId(touched[0])
              setSelectedCardIds([touched[0]])
              setFocusCardSeq((n) => n + 1)
              if (aiHighlightTimerRef.current) window.clearTimeout(aiHighlightTimerRef.current)
              aiHighlightTimerRef.current = window.setTimeout(() => {
                setAiHighlightCardIds([])
              }, 3800)
            }
          })
          .catch(() => {})
      }
      if (task.appliedArtifacts?.summary) {
        emitAmbientFeedback({
          icon: 'sparkle',
          tone: 'success',
          label: task.appliedArtifacts.summary,
          detail: task.employeeTitle || undefined,
        })
      }
    },
    [callStudy, onDataChanged, refreshCollections, workspace],
  )

  const botBridge = useLibraryAgentTasks({
    studySetId: activeStudySet?.id,
    documentId: activeDoc?.id,
    active,
    onTaskCompleted: handleBotTaskCompleted,
  })

  useEffect(
    () => () => {
      if (aiHighlightTimerRef.current) window.clearTimeout(aiHighlightTimerRef.current)
      if (recentExcerptTimerRef.current) window.clearTimeout(recentExcerptTimerRef.current)
      if (flyBurstTimerRef.current) window.clearTimeout(flyBurstTimerRef.current)
    },
    [],
  )

  const handleAskAgentOnSelection = useCallback(
    async (
      draft: ExcerptDraft,
      opts: {
        employeeId: string
        action: LibraryAgentAction
        target: LibraryAgentWriteBackTarget
        prompt?: string
      },
    ) => {
      const created = await botBridge.dispatchTask({
        action: opts.action,
        employeeId: opts.employeeId,
        prompt: opts.prompt,
        source: {
          kind: 'reader-selection',
          workspace: workspace || undefined,
          documentId: activeDoc?.id ? String(activeDoc.id) : undefined,
          documentTitle: activeDoc?.title ? String(activeDoc.title) : undefined,
          studySetId: activeStudySet?.id ? String(activeStudySet.id) : undefined,
          studySetTitle: activeStudySet?.title ? String(activeStudySet.title) : undefined,
          page: draft.locator?.page,
          locator: draft.locator,
          excerpt: draft.text,
          selection: draft.selection,
        },
        writeBack: {
          mode: opts.target === 'chat-only' ? 'none' : 'auto',
          target: opts.target,
          parentCardId: draft.parentId ?? undefined,
          color: draft.color,
          createExcerptCard: opts.target !== 'chat-only',
        },
      })
      const createdSetId = created.source.studySetId || created.appliedArtifacts?.studySetId
      if (createdSetId) {
        void callStudy('study.get', { setId: createdSetId })
          .then((fresh: any) => {
            if (!fresh?.id) return
            if (!activeStudySetIdRef.current) {
              activeStudySetIdRef.current = String(fresh.id)
            }
            if (commitStudySetIfActive(fresh, createdSetId) && created.appliedArtifacts?.sourceCardId) {
              setActiveCardId(created.appliedArtifacts.sourceCardId)
              setFocusCardSeq((n) => n + 1)
            }
            onDataChanged?.()
          })
          .catch(() => {})
      }
    },
    [activeDoc, activeStudySet, botBridge, callStudy, onDataChanged, workspace],
  )

  const handleAskAgentOnHighlight = useCallback(
    (cardId: string, anchorRect: DOMRect) => {
      const card = Array.isArray(activeStudySet?.cards)
        ? activeStudySet.cards.find((c: any) => String(c.id) === cardId)
        : null
      setBotComposer({
        title: card?.title || lt('Ask AI Team about Excerpt', '派 AI 员工精读此摘录'),
        subtitle: activeDoc?.title ? String(activeDoc.title) : undefined,
        source: {
          kind: 'mindmap-node',
          workspace: workspace || undefined,
          documentId: activeDoc?.id ? String(activeDoc.id) : undefined,
          documentTitle: activeDoc?.title ? String(activeDoc.title) : undefined,
          studySetId: activeStudySet?.id ? String(activeStudySet.id) : undefined,
          studySetTitle: activeStudySet?.title ? String(activeStudySet.title) : undefined,
          cardId,
          excerpt: typeof card?.text === 'string' ? card.text : undefined,
        },
        defaultAction: 'pdf.explain',
        defaultTarget: 'card-comment',
        defaultCardId: cardId,
        anchorRect,
      })
    },
    [activeDoc, activeStudySet, workspace],
  )

  const handleOpenAiGuide = useCallback(
    (opts?: { chapterTitle?: string; page?: number; anchorRect?: DOMRect }) => {
      if (!activeDoc?.id) return
      const isChapter = Boolean(opts?.chapterTitle)
      setBotComposer({
        title: isChapter
          ? lt(`AI Chapter Guide: ${opts!.chapterTitle}`, `AI 章节导读：${opts!.chapterTitle}`)
          : lt(`AI Document Guide: ${activeDoc.title || 'Document'}`, `整本 AI 导读：${activeDoc.title || '当前文献'}`),
        subtitle: lt(
          'Decompose TOC & core theses into an interactive MindMap skeleton',
          '由 AI 团队拆解目录结构与核心论点，自动构建可交互脑图骨架',
        ),
        source: {
          kind: 'reader-document',
          workspace: workspace || undefined,
          documentId: String(activeDoc.id),
          documentTitle: activeDoc.title ? String(activeDoc.title) : undefined,
          studySetId: activeStudySet?.id ? String(activeStudySet.id) : undefined,
          studySetTitle: activeStudySet?.title ? String(activeStudySet.title) : undefined,
          ...(opts?.page ? { page: opts.page, pageRange: { from: opts.page, to: opts.page + 6 } } : {}),
          ...(opts?.chapterTitle ? { chapterTitle: opts.chapterTitle } : {}),
        },
        defaultAction: isChapter ? 'pdf.chapter-guide' : 'pdf.book-outline',
        defaultTarget: 'outline-skeleton',
        anchorRect: opts?.anchorRect ?? null,
      })
    },
    [activeDoc, activeStudySet, workspace],
  )

  const handleAskAgentCards = useCallback(
    (opts: {
      action: LibraryAgentAction
      cardIds: string[]
      employeeId?: string
      openComposer?: boolean
      anchorRect?: DOMRect
    }) => {
      if (!activeStudySet?.id || !opts.cardIds.length) return
      const isMulti = opts.cardIds.length >= 2
      const firstCard = Array.isArray(activeStudySet.cards)
        ? activeStudySet.cards.find((c: any) => String(c.id) === opts.cardIds[0])
        : null
      const source: LibraryAgentTask['source'] = {
        kind: isMulti ? 'mindmap-selection' : 'mindmap-node',
        workspace: workspace || undefined,
        studySetId: String(activeStudySet.id),
        studySetTitle: activeStudySet.title ? String(activeStudySet.title) : undefined,
        documentId: activeDoc?.id ? String(activeDoc.id) : undefined,
        documentTitle: activeDoc?.title ? String(activeDoc.title) : undefined,
        ...(isMulti ? { cardIds: opts.cardIds } : { cardId: opts.cardIds[0] }),
        ...(typeof firstCard?.text === 'string' && !isMulti ? { excerpt: firstCard.text } : {}),
      }

      if (!opts.openComposer) {
        const ready = sortReadyEmployees(employees)
        const empId = opts.employeeId || pickDefaultBotId(ready)
        if (empId) {
          const target: LibraryAgentWriteBackTarget =
            opts.action === 'mindmap.cluster'
              ? 'mindmap-cluster'
              : opts.action === 'mindmap.cloze'
                ? 'cloze-cards'
                : opts.action === 'mindmap.critique' || opts.action === 'pdf.explain'
                  ? 'card-comment'
                  : 'mindmap-children'
          void botBridge.dispatchTask({
            action: opts.action,
            employeeId: empId,
            source,
            writeBack: {
              mode: 'auto',
              target,
              ...(isMulti ? {} : { cardId: opts.cardIds[0], parentCardId: opts.cardIds[0] }),
            },
          })
          return
        }
      }

      setBotComposer({
        title: isMulti
          ? lt(`AI Collaborate on ${opts.cardIds.length} Cards`, `AI 协同处理选中的 ${opts.cardIds.length} 张卡片`)
          : firstCard?.title || lt('MindMap Node AI Action', '脑图节点 AI 协作'),
        subtitle: activeStudySet.title ? String(activeStudySet.title) : undefined,
        source,
        defaultAction: opts.action,
        defaultEmployeeId: opts.employeeId,
        defaultCardId: isMulti ? undefined : opts.cardIds[0],
        defaultParentCardId: isMulti ? undefined : opts.cardIds[0],
        anchorRect: opts.anchorRect ?? null,
      })
    },
    [activeDoc, activeStudySet, botBridge, employees, workspace],
  )

  const handleLocateBotTask = useCallback(
    (task: LibraryAgentTask) => {
      const targetCard =
        task.appliedArtifacts?.createdCardIds?.[0] ||
        task.appliedArtifacts?.updatedCardIds?.[0] ||
        task.appliedArtifacts?.sourceCardId ||
        task.source.cardId
      if (targetCard) {
        if (layoutMode === 'reader') setLayoutMode('split')
        setActiveCardId(targetCard)
        setSelectedCardIds([targetCard])
        setFocusCardSeq((n) => n + 1)
        setAiHighlightCardIds([targetCard])
        if (aiHighlightTimerRef.current) window.clearTimeout(aiHighlightTimerRef.current)
        aiHighlightTimerRef.current = window.setTimeout(() => setAiHighlightCardIds([]), 3200)
      }
      if (task.source.page && activeDocRef.current?.id === task.source.documentId) {
        setJumpTarget({ page: task.source.page, seq: Date.now() })
      }
    },
    [layoutMode],
  )

  const highlights = useMemo<HighlightOverlayItem[]>(() => {
    if (!activeDoc?.id) return []
    const cards = Array.isArray(activeStudySet?.cards) ? activeStudySet.cards : []
    const items: HighlightOverlayItem[] = []
    for (const card of cards) {
      const style = (card?.annotation?.style as HighlightOverlayItem['style']) || 'highlight'
      const visible = card?.annotation?.visible !== false
      const color = typeof card.color === 'string' ? card.color : 'yellow'
      const parts = Array.isArray(card?.excerptParts) ? card.excerptParts : []
      if (parts.length > 1) {
        for (const part of parts) {
          if (part?.source?.documentId !== activeDoc.id) continue
          items.push({
            cardId: String(card.id),
            color,
            style,
            visible,
            title: typeof card.title === 'string' ? card.title : undefined,
            note: typeof card.note === 'string' ? card.note : undefined,
            text: typeof part.text === 'string' ? part.text : card.text,
            page: part.source?.locator?.page,
            section: part.source?.locator?.section,
            start: part.source?.selection?.start,
            end: part.source?.selection?.end,
            rects: part.source?.selection?.rects,
          })
        }
        continue
      }
      if (card?.source?.documentId !== activeDoc.id) continue
      const latestAiComment = Array.isArray(card.comments)
        ? [...card.comments]
            .reverse()
            .find((cm: any) => cm && !cm.deletedAt && typeof cm.text === 'string' && cm.text.trim())
        : undefined
      items.push({
        cardId: String(card.id),
        color,
        style,
        visible,
        title: typeof card.title === 'string' ? card.title : undefined,
        note: typeof card.note === 'string' ? card.note : undefined,
        aiSummary: typeof latestAiComment?.text === 'string' ? latestAiComment.text : undefined,
        text: typeof card.editedText === 'string' ? card.editedText : card.text,
        page: card.source?.locator?.page,
        section: card.source?.locator?.section,
        start: card.source?.selection?.start,
        end: card.source?.selection?.end,
        rects: card.source?.selection?.rects,
      })
    }
    return items
  }, [activeDoc?.id, activeStudySet])

  const selectedCardForMerge = useMemo(() => {
    if (!activeCardId) return null
    const cards = Array.isArray(activeStudySet?.cards) ? activeStudySet.cards : []
    const found = cards.find((c: any) => String(c.id) === activeCardId)
    if (!found) return null
    return {
      id: String(found.id),
      title: String(found.title || lt('Untitled', '未命名')),
      canAppendExcerpt: Boolean(found.source && !found.reference),
    }
  }, [activeCardId, activeStudySet])

  // Ensure a study set exists and targetDoc is bound inside an enqueued mutation
  const ensureStudyAndDocBound = useCallback(
    async (preferredSetId?: string | null, preferredDoc?: any | null) => {
      const docTarget = preferredDoc ?? activeDoc
      if (!docTarget) throw new Error(lt('No active document.', '当前未打开文档。'))
      let studyId = preferredSetId || activeStudySetIdRef.current
      if (!studyId) {
        const created = await callStudy('study.create', {
          title: docTarget.title || lt('Study Notes', '精读笔记'),
        })
        studyId = created?.id ? String(created.id) : created?.setId ? String(created.setId) : ''
        if (!studyId) throw new Error(lt('Unable to create a study set.', '无法创建学习集。'))
        if (!activeStudySetIdRef.current) {
          activeStudySetIdRef.current = studyId
        }
        if (Array.isArray(created?.cards)) {
          recordSetRevision(created, studyId)
          commitStudySetIfActive(created, studyId)
        } else {
          await syncStudyFromServer(studyId)
        }
      }
      const setId = studyId
      let currentSet =
        activeStudySetRef.current?.id === setId
          ? activeStudySetRef.current
          : await callStudy('study.get', { setId })
      if (currentSet?.revision !== undefined) {
        recordSetRevision(currentSet, setId)
        if (activeStudySetIdRef.current === setId) {
          latestRevisionRef.current = Number(currentSet.revision)
        }
      }
      const linkedIds = Array.isArray(currentSet?.documentIds) ? currentSet.documentIds : []
      const linkedPaths = (hasDocuments(currentSet?.documents) ? currentSet.documents : [])
        .map((item: any) => (typeof item?.path === 'string' ? item.path : ''))
        .filter(Boolean)
      if (
        docTarget.path &&
        !linkedPaths.includes(docTarget.path) &&
        !linkedIds.includes(docTarget.id)
      ) {
        const added = await callStudy('study.documents.add', {
          setId,
          expectedRevision: getSetRevision(setId),
          paths: [docTarget.path],
        })
        const nextRev = Number(added?.revision ?? getSetRevision(setId) + 1)
        revisionBySetRef.current.set(setId, nextRev)
        if (activeStudySetIdRef.current === setId) {
          latestRevisionRef.current = nextRev
        }
        if (Array.isArray(added?.cards)) {
          currentSet = added
          if (activeStudySetIdRef.current === setId) {
            activeStudySetRef.current = added
          }
        }
      }
      return { setId, currentSet, docTarget }
    },
    [activeDoc, callStudy, commitStudySetIfActive, getSetRevision, recordSetRevision, syncStudyFromServer],
  )

  const createExcerpt = useCallback(
    async (draft: ExcerptDraft) => {
      const originDoc = activeDoc
      const originSetId = activeStudySetIdRef.current
      if (!originDoc) return
      setError('')
      setNotice('')
      try {
        await enqueueMutation(async () => {
          let resolvedSetId = originSetId
          const createCard = async () => {
            const { setId, currentSet, docTarget } = await ensureStudyAndDocBound(resolvedSetId, originDoc)
            resolvedSetId = setId
            const created = await callStudy('study.card.create', {
              setId,
              expectedRevision: getSetRevision(setId),
              documentId: docTarget.id,
              expectedSourceVersion: docTarget.sourceVersion,
              captureId: crypto.randomUUID(),
              text: draft.text,
              locator: draft.locator,
              ...(draft.selection ? { selection: draft.selection } : {}),
              color: draft.color,
              ...(draft.annotationStyle ? { annotationStyle: draft.annotationStyle } : {}),
              ...(draft.parentId ? { parentId: draft.parentId } : {}),
              inMap: true,
              ...(draft.note ? { note: draft.note } : {}),
            })

            const prevCardIds = new Set(
              (Array.isArray(currentSet?.cards) ? currentSet.cards : []).map((c: any) =>
                String(c.id),
              ),
            )
            const fullAfter = Array.isArray(created?.cards)
              ? created
              : await callStudy('study.get', { setId })
            const inserted =
              created?.card ??
              (Array.isArray(fullAfter?.cards)
                ? fullAfter.cards.find((c: any) => c?.id && !prevCardIds.has(String(c.id)))
                : null)
            let finalSet = fullAfter
            let finalRev = Number(fullAfter?.revision ?? getSetRevision(setId))
            revisionBySetRef.current.set(setId, finalRev)
            if (flashcardsEnabled && inserted?.id && draft.cloze && draft.text.trim()) {
              const clozeText = buildAutoCloze(draft.text)
              if (clozeText) {
                try {
                  const updatedCloze = await callStudy('study.review.configure', {
                    setId,
                    expectedRevision: finalRev,
                    cardId: String(inserted.id),
                    enabled: true,
                    frontMode: 'emphasis',
                    cloze: clozeText,
                    revealMode: 'sequential',
                  })
                  if (updatedCloze?.cards) {
                    finalSet = updatedCloze
                    finalRev = Number(updatedCloze.revision ?? finalRev)
                  }
                } catch {
                  /* keep created card even if cloze patch fails */
                }
              }
            }
            const applied = commitStudySetIfActive(finalSet, setId)
            if (applied && inserted?.id) {
              const nextId = String(inserted.id)
              if (draft.sourceAnchor && mapPaneRef.current && motionAllowed()) {
                const scale = getRootZoomScale()
                const mapRect = mapPaneRef.current.getBoundingClientRect()
                if (mapRect.width / scale > 40 && mapRect.height / scale > 40) {
                  const startX = draft.sourceAnchor.x / scale
                  const startY = draft.sourceAnchor.y / scale
                  const targetX = (mapRect.left + mapRect.width * 0.42) / scale
                  const targetY = (mapRect.top + mapRect.height * 0.44) / scale
                  const burstId = Date.now()
                  setFlyBurst({
                    id: burstId,
                    x: startX,
                    y: startY,
                    dx: targetX - startX,
                    dy: targetY - startY,
                    color: resolveStudyColorHex(draft.color),
                    label: sliceUtf16Safe(draft.text || lt('Excerpt', '摘录'), 26),
                  })
                  if (flyBurstTimerRef.current) window.clearTimeout(flyBurstTimerRef.current)
                  flyBurstTimerRef.current = window.setTimeout(() => {
                    flyBurstTimerRef.current = 0
                    setFlyBurst((cur) => (cur?.id === burstId ? null : cur))
                  }, 520)
                }
              }
              setActiveCardId(nextId)
              setRecentExcerptCardId(nextId)
              setFocusCardSeq((s) => s + 1)
              if (recentExcerptTimerRef.current) window.clearTimeout(recentExcerptTimerRef.current)
              recentExcerptTimerRef.current = window.setTimeout(() => {
                recentExcerptTimerRef.current = 0
                setRecentExcerptCardId((cur) => (cur === nextId ? null : cur))
              }, 1100)
            }
          }

          try {
            await createCard()
          } catch (cause) {
            if (!isConflictError(cause)) throw cause
            const sid = resolvedSetId || activeStudySetIdRef.current
            if (sid) await syncStudyFromServer(sid)
            await createCard()
          }
        })
        void refreshCollections(workspace)
        onDataChanged?.()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        throw cause
      }
    },
    [
      activeDoc,
      callStudy,
      commitStudySetIfActive,
      enqueueMutation,
      ensureStudyAndDocBound,
      getSetRevision,
      refreshCollections,
      syncStudyFromServer,
      workspace,
      onDataChanged,
    ],
  )

  const appendExcerpt = useCallback(
    async (draft: ExcerptDraft, targetCardId: string) => {
      const originDoc = activeDoc
      const originSetId = activeStudySetIdRef.current
      if (!originDoc || !targetCardId) return
      setError('')
      setNotice('')
      try {
        await enqueueMutation(async () => {
          let resolvedSetId = originSetId
          const doAppend = async () => {
            const { setId, docTarget } = await ensureStudyAndDocBound(resolvedSetId, originDoc)
            resolvedSetId = setId
            const updated = await callStudy('study.excerpt.append', {
              setId,
              cardId: targetCardId,
              expectedRevision: getSetRevision(setId),
              documentId: docTarget.id,
              expectedSourceVersion: docTarget.sourceVersion,
              captureId: crypto.randomUUID(),
              text: draft.text,
              locator: draft.locator,
              ...(draft.selection ? { selection: draft.selection } : {}),
            })
            const fullAfter = Array.isArray(updated?.cards)
              ? updated
              : await callStudy('study.get', { setId })
            if (commitStudySetIfActive(fullAfter, setId)) {
              setActiveCardId(targetCardId)
            }
          }
          try {
            await doAppend()
          } catch (cause) {
            if (!isConflictError(cause)) throw cause
            const sid = resolvedSetId || activeStudySetIdRef.current
            if (sid) await syncStudyFromServer(sid)
            await doAppend()
          }
        })
        setNotice(lt('Merged excerpt into selected card.', '已将摘录并入当前卡片。'))
        void refreshCollections(workspace)
        onDataChanged?.()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        throw cause
      }
    },
    [
      activeDoc,
      callStudy,
      commitStudySetIfActive,
      enqueueMutation,
      ensureStudyAndDocBound,
      getSetRevision,
      refreshCollections,
      syncStudyFromServer,
      workspace,
      onDataChanged,
    ],
  )

  const importTocToMap = useCallback(async () => {
    const originDoc = activeDoc
    const originSetId = activeStudySetIdRef.current
    if (!originDoc) return
    setError('')
    setNotice('')
    try {
      let importedCount = 0
      await enqueueMutation(async () => {
        let resolvedSetId = originSetId
        const doImport = async () => {
          const { setId, docTarget } = await ensureStudyAndDocBound(resolvedSetId, originDoc)
          resolvedSetId = setId
          let tocRes = await callStudy('toc.list', { id: docTarget.id }).catch(() => null)
          let resolvedIds: string[] = Array.isArray(tocRes?.toc)
            ? tocRes.toc
                .filter((n: any) => n?.id && !n?.unresolved)
                .map((n: any) => String(n.id))
            : []
          if (resolvedIds.length === 0) {
            const generated = await callStudy('toc.generate', {
              id: docTarget.id,
              expectedRevision: Number(tocRes?.revision ?? docTarget.revision ?? 1),
              strategy: 'numbered',
            })
            tocRes = generated
            resolvedIds = Array.isArray(generated?.toc)
              ? generated.toc
                  .filter((n: any) => n?.id && !n?.unresolved)
                  .map((n: any) => String(n.id))
              : []
          }
          const updated = await callStudy('study.toc.import', {
            setId,
            expectedRevision: getSetRevision(setId),
            documentId: docTarget.id,
            ...(resolvedIds.length > 0 ? { nodeIds: resolvedIds } : {}),
          })
          const fullAfter = Array.isArray(updated?.cards)
            ? updated
            : await callStudy('study.get', { setId })
          importedCount = Number(fullAfter?.lastOutlineImport?.chapters ?? resolvedIds.length)
          commitStudySetIfActive(fullAfter, setId)
        }
        try {
          await doImport()
        } catch (cause) {
          if (!isConflictError(cause)) throw cause
          const sid = resolvedSetId || activeStudySetIdRef.current
          if (sid) await syncStudyFromServer(sid)
          await doImport()
        }
      })
      if (layoutMode === 'reader') setLayoutMode('split')
      setNotice(
        importedCount > 0
          ? lt(
              `Generated ${importedCount} chapter nodes in MindMap.`,
              `已将 ${importedCount} 个目录章节导入脑图骨架。`,
            )
          : lt('Document outline imported into MindMap.', '已将文档目录导入脑图。'),
      )
      void refreshCollections(workspace)
      onDataChanged?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [
    activeDoc,
    callStudy,
    commitStudySetIfActive,
    enqueueMutation,
    ensureStudyAndDocBound,
    getSetRevision,
    layoutMode,
    refreshCollections,
    syncStudyFromServer,
    workspace,
    onDataChanged,
  ])

  const handleOpenCoReading = useCallback(
    (anchor: CoReadingAnchor, mode?: 'pdf.explain' | 'pdf.reproduce') => {
      setCoReadingAnchor(anchor)
      setCoReadingInitialAction(mode ?? null)
      setLayoutMode('coread')
    },
    [],
  )

  const handlePinToMargin = useCallback(
    async (opts: {
      cardId?: string
      anchor?: CoReadingAnchor | null
      text: string
      employeeTitle?: string
      actionLabel?: string
    }): Promise<string | undefined> => {
      const cleanBody = opts.text.trim()
      if (!cleanBody) return undefined
      const originDoc = activeDoc
      const originSetId = activeStudySetIdRef.current
      const pinPrefix = `📌 [${opts.employeeTitle || 'AI'} · ${opts.actionLabel || lt('Co-Read', '伴读结论')}] `
      const marginNote = sliceUtf16Safe(`${pinPrefix}${cleanBody}`, 4000)
      let pinnedId: string | undefined

      await enqueueMutation(async () => {
        let resolvedSetId = originSetId
        const doPin = async () => {
          const { setId, currentSet, docTarget } = await ensureStudyAndDocBound(resolvedSetId, originDoc)
          resolvedSetId = setId
          let targetCardId = opts.cardId
          if (
            targetCardId &&
            Array.isArray(currentSet?.cards) &&
            !currentSet.cards.some((c: any) => String(c.id) === targetCardId)
          ) {
            targetCardId = undefined
          }
          if (!targetCardId && docTarget && opts.anchor && (opts.anchor.excerpt?.trim() || opts.anchor.selection?.rects?.length)) {
            const created = await callStudy('study.card.create', {
              setId,
              expectedRevision: getSetRevision(setId),
              documentId: docTarget.id,
              expectedSourceVersion: docTarget.sourceVersion,
              captureId: crypto.randomUUID(),
              text: sliceUtf16Safe((opts.anchor.excerpt ?? '').trim(), 12000),
              locator: opts.anchor.locator ?? { page: opts.anchor.page ?? 1 },
              ...(opts.anchor.selection ? { selection: opts.anchor.selection } : {}),
              color: opts.anchor.color ?? 'purple',
              inMap: true,
              note: marginNote,
            })
            const fullAfter = Array.isArray(created?.cards)
              ? created
              : await callStudy('study.get', { setId })
            targetCardId = created?.card?.id ? String(created.card.id) : undefined
            if (commitStudySetIfActive(fullAfter, setId)) {
              pinnedId = targetCardId
            }
            return
          }
          if (targetCardId) {
            const updated = await callStudy('study.card.update', {
              setId,
              expectedRevision: getSetRevision(setId),
              cardId: targetCardId,
              note: marginNote,
            })
            if (commitStudySetIfActive(updated, setId)) {
              pinnedId = targetCardId
            }
          }
        }
        try {
          await doPin()
        } catch (cause) {
          if (!isConflictError(cause)) throw cause
          const sid = resolvedSetId || activeStudySetIdRef.current
          if (sid) await syncStudyFromServer(sid)
          await doPin()
        }
      })

      if (pinnedId) {
        setActiveCardId(pinnedId)
        setCoReadingAnchor((cur) => (cur ? { ...cur, cardId: pinnedId } : cur))
        const targetPage = opts.anchor?.page ?? opts.anchor?.locator?.page
        if (typeof targetPage === 'number') {
          setJumpTarget({
            page: targetPage,
            pageOffset: opts.anchor?.selection?.rects?.[0]?.y,
            cardId: pinnedId,
            seq: Date.now(),
          })
        }
        setNotice(
          targetPage
            ? lt(`Pinned conclusion to Page ${targetPage} margin`, `已将伴读结论钉在 P.${targetPage} 原坐标页边`)
            : lt('Pinned conclusion to PDF margin', '已将伴读结论钉为页边批注'),
        )
        void refreshCollections(workspace)
        onDataChanged?.()
      }
      return pinnedId
    },
    [
      activeDoc,
      callStudy,
      enqueueMutation,
      ensureStudyAndDocBound,
      onDataChanged,
      refreshCollections,
      setNotice,
      syncStudyFromServer,
      workspace,
    ],
  )

  const jumpToSource = useCallback(
    async (card: any, preferredDomain?: JumpSourceDomain) => {
      const route = resolveCardJumpRoute(card, preferredDomain, {
        layoutMode,
        hasActiveDoc: Boolean(activeDocRef.current),
      })
      if (route.kind === 'none') return

      if (route.kind === 'channel') {
        const { channelTrace } = route
        const postId = String(channelTrace.channelPostId)
        const chanId = String(channelTrace.channelId)
        markPendingTraceFlash('channel:' + chanId, postId)
        const rawQuote =
          typeof card?.trace?.quote === 'string'
            ? sliceUtf16Safe(card.trace.quote.replace(/\s+/g, ' ').trim(), 240)
            : ''
        const rawOffset =
          typeof card?.trace?.quoteOffset === 'number' &&
          Number.isFinite(card.trace.quoteOffset) &&
          card.trace.quoteOffset >= 0
            ? Math.floor(card.trace.quoteOffset)
            : 0
        setChannelTraceDrawer({
          id: postId,
          channelId: chanId,
          ...(rawQuote ? { quote: rawQuote, quoteOffset: rawOffset } : {}),
        })
        return
      }

      if (route.kind === 'chat') {
        const { crossJump } = route
        const stampedPayload = JSON.stringify({
          ...crossJump.eventDetail,
          requestId: `chat_jump_${Date.now()}_${++crossModuleJumpSeq}`,
        })
        let storageWritten = false
        try {
          sessionStorage.setItem(crossJump.storageKey, stampedPayload)
          storageWritten = true
        } catch {
          /* ignore storage quota errors */
        }
        await api.call('view.open', crossJump.viewOpenArgs).catch(() => {})
        let alreadyConsumedByMount = false
        if (storageWritten) {
          try {
            alreadyConsumedByMount = sessionStorage.getItem(crossJump.storageKey) !== stampedPayload
          } catch {
            alreadyConsumedByMount = false
          }
        }
        if (!alreadyConsumedByMount) {
          window.dispatchEvent(
            new CustomEvent(crossJump.eventName, {
              detail: { ...crossJump.eventDetail, requestId: crossModuleJumpSeq },
            }),
          )
        }
        return
      }

      if (route.kind === 'mission') {
        const { crossJump } = route
        try {
          sessionStorage.setItem('aexus.missionTargetPageId', crossJump.pageId)
          if (crossJump.blockId) {
            sessionStorage.setItem('aexus.missionTargetBlockId', crossJump.blockId)
          } else {
            sessionStorage.removeItem('aexus.missionTargetBlockId')
          }
        } catch {
          /* ignore storage quota errors */
        }
        await api.call('view.open', crossJump.viewOpenArgs).catch(() => {})
        window.dispatchEvent(new CustomEvent(crossJump.eventName, { detail: crossJump.eventDetail }))
        return
      }

      const epoch = ++navigationEpochRef.current
      const { sourceDocId, hasDocLocator } = route
      if (sourceDocId && sourceDocId !== activeDocRef.current?.id) {
        try {
          const doc = await callStudy('document.get', { id: sourceDocId })
          if (epoch !== navigationEpochRef.current) return
          activeDocRef.current = doc
          setActiveDoc(doc)
          setLayoutMode((mode) => (mode === 'map' ? 'split' : mode))
        } catch (cause) {
          if (epoch !== navigationEpochRef.current) return
          setError(cause instanceof Error ? cause.message : String(cause))
          return
        }
      } else if (layoutMode === 'map' && hasDocLocator && (sourceDocId || activeDocRef.current)) {
        setLayoutMode('split')
      }
      if (epoch !== navigationEpochRef.current) return
      if (typeof card?.id === 'string') setActiveCardId(card.id)
      const firstRectY = card?.source?.selection?.rects?.[0]?.y
      const targetPage =
        typeof card?.source?.locator?.page === 'number'
          ? card.source.locator.page
          : typeof card?.trace?.page === 'number'
            ? card.trace.page
            : undefined
      const targetQuote =
        typeof card?.trace?.quote === 'string' && card.trace.quote.trim()
          ? card.trace.quote.trim()
          : !card?.source?.selection?.rects?.length
            ? sliceUtf16Safe(String(card?.editedText || card?.text || card?.title || '').trim(), 180)
            : undefined
      setJumpTarget({
        page: targetPage,
        section: card?.source?.locator?.section ?? card?.trace?.section,
        pageOffset: typeof firstRectY === 'number' ? firstRectY : undefined,
        ...(targetQuote ? { quote: targetQuote } : {}),
        ...(typeof card?.id === 'string' ? { cardId: card.id } : {}),
        seq: Date.now(),
      })
    },
    [callStudy, layoutMode],
  )

  const handleSelectHighlight = useCallback((cardId: string) => {
    setActiveCardId(cardId)
    setFocusCardSeq((s) => s + 1)
  }, [])

  const updateHighlightCard = useCallback(
    async (
      cardId: string,
      patch: { color?: string; style?: 'highlight' | 'underline' | 'strike' | 'box' },
    ) => {
      const setId = activeStudySetIdRef.current
      if (!setId || !cardId) return
      setError('')
      try {
        await enqueueMutation(async () => {
          const runUpdate = async () => {
            if (patch.color) {
              const res = await callStudy('study.card.update', {
                setId,
                expectedRevision: getSetRevision(setId),
                cardId,
                color: patch.color,
              })
              commitStudySetIfActive(res, setId)
            }
            if (patch.style) {
              const res = await callStudy('study.annotation.update', {
                setId,
                expectedRevision: getSetRevision(setId),
                cardId,
                style: patch.style,
              })
              commitStudySetIfActive(res, setId)
            }
          }
          try {
            await runUpdate()
          } catch (cause) {
            if (!isConflictError(cause)) throw cause
            await syncStudyFromServer(setId)
            await runUpdate()
          }
        })
        onDataChanged?.()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [callStudy, commitStudySetIfActive, enqueueMutation, getSetRevision, onDataChanged, syncStudyFromServer],
  )

  const removeHighlightCard = useCallback(
    async (cardId: string) => {
      const setId = activeStudySetIdRef.current
      if (!setId || !cardId) return
      setError('')
      try {
        await enqueueMutation(async () => {
          const runRemove = async () => {
            const res = await callStudy('study.card.remove', {
              setId,
              expectedRevision: getSetRevision(setId),
              cardId,
              mode: 'promote',
            })
            if (commitStudySetIfActive(res, setId) && activeCardId === cardId) {
              setActiveCardId(null)
            }
          }
          try {
            await runRemove()
          } catch (cause) {
            if (!isConflictError(cause)) throw cause
            await syncStudyFromServer(setId)
            await runRemove()
          }
        })
        void refreshCollections(workspace)
        onDataChanged?.()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [
      activeCardId,
      callStudy,
      commitStudySetIfActive,
      enqueueMutation,
      getSetRevision,
      onDataChanged,
      refreshCollections,
      syncStudyFromServer,
      workspace,
    ],
  )

  const switchDocument = useCallback(
    async (documentId: string): Promise<any | null> => {
      if (!documentId) return activeDocRef.current
      if (documentId === activeDocRef.current?.id) return activeDocRef.current
      const epoch = ++navigationEpochRef.current
      setError('')
      try {
        const doc = await callStudy('document.get', { id: documentId })
        if (epoch !== navigationEpochRef.current) return activeDocRef.current
        activeDocRef.current = doc
        setActiveDoc(doc)
        setActiveCardId(null)
        setJumpTarget(null)
        setLayoutMode((prev) => (prev === 'map' ? 'split' : prev))
        return doc
      } catch (cause) {
        if (epoch !== navigationEpochRef.current) return activeDocRef.current
        setError(cause instanceof Error ? cause.message : String(cause))
        return null
      }
    },
    [callStudy],
  )

  const attachLibraryDocumentToSet = useCallback(
    async (docItem: any) => {
      const targetSetId = activeStudySet?.id ? String(activeStudySet.id) : activeStudySetIdRef.current
      if (!targetSetId || !docItem?.path) return
      setAddDocPickerOpen(false)
      setError('')
      try {
        let applied = false
        await enqueueMutation(async () => {
          const runAttach = async () => {
            const updated = await callStudy('study.documents.add', {
              setId: targetSetId,
              expectedRevision: getSetRevision(targetSetId),
              paths: [docItem.path],
            })
            const fullAfter = Array.isArray(updated?.cards)
              ? updated
              : await callStudy('study.get', { setId: targetSetId })
            applied = commitStudySetIfActive(fullAfter, targetSetId)
          }
          try {
            await runAttach()
          } catch (cause) {
            if (!isConflictError(cause)) throw cause
            await syncStudyFromServer(targetSetId)
            await runAttach()
          }
        })
        if (applied && docItem.id) await switchDocument(String(docItem.id))
        void refreshCollections(workspace)
        onDataChanged?.()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [
      activeStudySet?.id,
      callStudy,
      commitStudySetIfActive,
      enqueueMutation,
      getSetRevision,
      refreshCollections,
      switchDocument,
      syncStudyFromServer,
      workspace,
      onDataChanged,
    ],
  )

  const detachDocumentFromSet = useCallback(
    async (docId: string) => {
      const targetSetId = activeStudySet?.id ? String(activeStudySet.id) : activeStudySetIdRef.current
      if (!targetSetId || !docId) return
      setError('')
      try {
        let nextDocToOpen: string | null = null
        await enqueueMutation(async () => {
          const runDetach = async () => {
            const updated = await callStudy('study.documents.remove', {
              setId: targetSetId,
              expectedRevision: getSetRevision(targetSetId),
              documentIds: [docId],
            })
            const fullAfter = Array.isArray(updated?.cards)
              ? updated
              : await callStudy('study.get', { setId: targetSetId })
            if (!commitStudySetIfActive(fullAfter, targetSetId)) return
            const remaining = hasDocuments(fullAfter?.documents) ? fullAfter.documents : []
            if (activeDocRef.current?.id === docId && remaining[0]?.id) {
              nextDocToOpen = String(remaining[0].id)
            }
          }
          try {
            await runDetach()
          } catch (cause) {
            if (!isConflictError(cause)) throw cause
            await syncStudyFromServer(targetSetId)
            await runDetach()
          }
        })
        if (nextDocToOpen) await switchDocument(nextDocToOpen)
        void refreshCollections(workspace)
        onDataChanged?.()
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [
      activeStudySet?.id,
      callStudy,
      commitStudySetIfActive,
      enqueueMutation,
      getSetRevision,
      refreshCollections,
      switchDocument,
      syncStudyFromServer,
      workspace,
      onDataChanged,
    ],
  )

  const switchStudySet = useCallback(
    async (setId: string): Promise<any | null> => {
      if (!setId) return activeStudySetRef.current
      const epoch = ++navigationEpochRef.current
      activeStudySetIdRef.current = String(setId)
      setError('')
      setAddDocPickerOpen(false)
      setBotComposer(null)
      try {
        const full = await callStudy('study.get', { setId })
        recordSetRevision(full, setId)
        if (epoch !== navigationEpochRef.current) return activeStudySetRef.current
        latestRevisionRef.current = Number(full?.revision ?? 0)
        activeStudySetIdRef.current = full?.id ? String(full.id) : setId
        activeStudySetRef.current = full
        setActiveStudySet(full)
        setActiveCardId(null)
        setSelectedCardIds([])
        setJumpTarget(null)
        const curDoc = activeDocRef.current
        const linked = hasDocuments(full?.documents) ? full.documents : []
        const currentStillLinked =
          curDoc?.id && linked.some((d: any) => String(d?.id) === String(curDoc.id))
        if (!currentStillLinked && linked[0]?.id) {
          const doc = await callStudy('document.get', { id: linked[0].id }).catch(() => null)
          if (doc && epoch === navigationEpochRef.current) {
            activeDocRef.current = doc
            setActiveDoc(doc)
          }
        }
        return full
      } catch (cause) {
        if (epoch !== navigationEpochRef.current) return activeStudySetRef.current
        activeStudySetIdRef.current = activeStudySetRef.current?.id
          ? String(activeStudySetRef.current.id)
          : null
        setError(cause instanceof Error ? cause.message : String(cause))
        return null
      }
    },
    [callStudy],
  )

  // Consume StudioTarget jump fields ({ cardId, page, quote, jumpSeq }), READER_TARGET_JUMP_EVENT & sessionStorage('aexus.readerTargetJump')
  const pendingFocusCardRef = useRef<string | null>(null)
  const handledTargetJumpKeyRef = useRef<string>('')
  const lastRuntimeJumpRef = useRef<{ sig: string; at: number } | null>(null)

  const formatReaderJumpSig = (d: ReaderJumpDetail): string =>
    `${d.studySetId ?? ''}|${d.documentId ?? ''}|${d.cardId ?? ''}|${d.page ?? ''}|${d.quote ?? ''}`

  const consumeReaderJumpTarget = useCallback(
    async (incoming?: ReaderJumpDetail | null) => {
      const detail = incoming ?? capturedReaderJumpDetail
      capturedReaderJumpDetail = null
      if (!detail) return
      const targetSetId = typeof detail.studySetId === 'string' && detail.studySetId.trim() ? detail.studySetId.trim() : ''
      const targetDocId = typeof detail.documentId === 'string' && detail.documentId.trim() ? detail.documentId.trim() : ''
      const targetCardId = typeof detail.cardId === 'string' && detail.cardId.trim() ? detail.cardId.trim() : ''
      const targetPage = typeof detail.page === 'number' && Number.isFinite(detail.page) ? detail.page : undefined
      const targetQuote = typeof detail.quote === 'string' && detail.quote.trim() ? detail.quote.trim() : undefined

      if (targetCardId) {
        pendingFocusCardRef.current = targetCardId
      }

      if (targetSetId && targetSetId !== activeStudySetIdRef.current) {
        await switchStudySet(targetSetId)
      }

      let resolvedDoc = activeDocRef.current
      if (targetDocId && targetDocId !== activeDocRef.current?.id) {
        const switched = await switchDocument(targetDocId)
        resolvedDoc = switched ?? activeDocRef.current
      }

      if (targetSetId || targetCardId) {
        const hasLinkedDocs =
          hasDocuments(activeStudySetRef.current?.documents) &&
          activeStudySetRef.current.documents.length > 0
        setLayoutMode((prev) => {
          if (prev === 'reader' || prev === 'coread') {
            return resolvedDoc ? 'split' : 'map'
          }
          if (!resolvedDoc && !hasLinkedDocs) {
            return 'map'
          }
          return prev
        })
      }

      const curSet = activeStudySetRef.current
      if (targetCardId && Array.isArray(curSet?.cards) && curSet.cards.some((c: any) => String(c?.id) === targetCardId)) {
        pendingFocusCardRef.current = null
        setActiveCardId(targetCardId)
        setSelectedCardIds([targetCardId])
        setFocusCardSeq((n) => n + 1)
      }

      if (targetPage !== undefined || targetQuote) {
        setJumpTarget({
          ...(targetPage !== undefined ? { page: targetPage } : {}),
          ...(targetQuote ? { quote: targetQuote } : {}),
          ...(targetCardId ? { cardId: targetCardId } : {}),
          seq: Date.now(),
        })
      }
    },
    [switchDocument, switchStudySet],
  )

  useEffect(() => {
    const pendingCard = pendingFocusCardRef.current
    if (
      pendingCard &&
      activeStudySet &&
      Array.isArray(activeStudySet.cards) &&
      activeStudySet.cards.some((c: any) => String(c?.id) === pendingCard)
    ) {
      pendingFocusCardRef.current = null
      const hasDoc = Boolean(activeDocRef.current)
      setLayoutMode((prev) =>
        prev === 'reader' || prev === 'coread' ? (hasDoc ? 'split' : 'map') : prev,
      )
      setActiveCardId(pendingCard)
      setSelectedCardIds([pendingCard])
      setFocusCardSeq((n) => n + 1)
    }
  }, [activeDoc, activeStudySet])

  useEffect(() => {
    if (loading) return
    const hasTargetJump =
      Boolean(target.cardId) ||
      typeof target.page === 'number' ||
      Boolean(target.quote?.trim()) ||
      typeof target.jumpSeq === 'number'
    if (hasTargetJump) {
      const detail: ReaderJumpDetail = {
        documentId: target.documentId,
        studySetId: target.studySetId,
        cardId: target.cardId,
        page: target.page,
        quote: target.quote,
      }
      const sig = formatReaderJumpSig(detail)
      const jumpKey = `${target.jumpSeq ?? 0}|${sig}`
      if (handledTargetJumpKeyRef.current !== jumpKey) {
        handledTargetJumpKeyRef.current = jumpKey
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        const duplicateOfRuntimeEvent =
          lastRuntimeJumpRef.current &&
          lastRuntimeJumpRef.current.sig === sig &&
          now - lastRuntimeJumpRef.current.at < 80
        if (!duplicateOfRuntimeEvent) {
          void consumeReaderJumpTarget(detail)
        }
      }
    } else {
      void consumeReaderJumpTarget()
    }
  }, [
    consumeReaderJumpTarget,
    loading,
    target.documentId,
    target.studySetId,
    target.cardId,
    target.page,
    target.quote,
    target.jumpSeq,
  ])

  useEffect(() => {
    const onReaderJump = (event: Event) => {
      try {
        sessionStorage.removeItem(READER_TARGET_JUMP_KEY)
      } catch {
        /* ignore */
      }
      capturedReaderJumpDetail = null
      const detail = (event as CustomEvent<ReaderJumpDetail | undefined>).detail ?? null
      if (!detail) return
      if (loadingRef.current) {
        capturedReaderJumpDetail = { ...detail }
        return
      }
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      lastRuntimeJumpRef.current = { sig: formatReaderJumpSig(detail), at: now }
      void consumeReaderJumpTarget(detail)
    }
    window.addEventListener(READER_TARGET_JUMP_EVENT, onReaderJump)
    return () => {
      window.removeEventListener(READER_TARGET_JUMP_EVENT, onReaderJump)
    }
  }, [consumeReaderJumpTarget])

  const createStudySet = useCallback(
    async (title: string, description?: string) => {
      setError('')
      await enqueueMutation(async () => {
        const created = await callStudy('study.create', {
          title,
          ...(description ? { description } : {}),
        })
        const setId = created?.id || created?.setId
        if (!setId) throw new Error(lt('Unable to create a study set.', '无法创建学习集。'))
        let full = Array.isArray(created?.cards) ? created : await callStudy('study.get', { setId })
        if (activeDoc?.path) {
          try {
            const linked = (hasDocuments(full?.documents) ? full.documents : []).some(
              (item: any) => item?.path === activeDoc.path,
            )
            if (!linked) {
              const added = await callStudy('study.documents.add', {
                setId,
                expectedRevision: Number(full?.revision ?? 0),
                paths: [activeDoc.path],
              })
              if (added?.id) full = added
            }
          } catch {
            /* Binding the open document is best-effort. */
          }
        }
        latestRevisionRef.current = Number(full?.revision ?? 0)
        revisionBySetRef.current.set(String(setId), Number(full?.revision ?? 0))
        activeStudySetIdRef.current = String(setId)
        activeStudySetRef.current = full
        setActiveStudySet(full)
      })
      void refreshCollections(workspace)
      onDataChanged?.()
    },
    [activeDoc?.path, callStudy, enqueueMutation, refreshCollections, workspace, onDataChanged],
  )

  const currentCopySourcePath =
    target.externalSourcePath ||
    (activeDoc?.path ? joinWorkspacePath(workspace, activeDoc.path) : '')
  const alreadySavedCopy = Boolean(
    currentCopySourcePath && savedCopySourceKey === currentCopySourcePath,
  )

  const saveCopyToLibrary = useCallback(async () => {
    if (savingCopy || alreadySavedCopy || !currentCopySourcePath) return
    setSavingCopy(true)
    setError('')
    setNotice('')
    try {
      await api.call('reader.open', { path: currentCopySourcePath, importToLibrary: true })
      setSavedCopySourceKey(currentCopySourcePath)
      setNotice(lt('Saved a copy to the Study Library.', '已存入精读书库。'))
      void refreshCollections('')
      onDataChanged?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSavingCopy(false)
    }
  }, [savingCopy, alreadySavedCopy, currentCopySourcePath, refreshCollections, onDataChanged])

  const openFileEditor = useCallback(async () => {
    if (!editableAsset || editorLoading) return
    const seq = ++editorReadSeqRef.current
    setEditorLoading(true)
    setError('')
    setNotice('')
    try {
      const res = await api.call<{ content?: string; hash?: string; binary?: boolean }>('assets.file', {
        id: editableAsset.assetRoot,
        operation: 'read',
        path: editableAsset.path,
      })
      if (seq !== editorReadSeqRef.current) return
      if (res?.binary) {
        setError(lt('Binary files cannot be edited as text.', '二进制文件不支持文本编辑。'))
        return
      }
      const text = typeof res?.content === 'string' ? res.content : ''
      setEditorDraft(text)
      setEditorBase(text)
      setEditorHash(typeof res?.hash === 'string' ? res.hash : undefined)
      setEditMode(true)
    } catch (cause) {
      if (seq === editorReadSeqRef.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (seq === editorReadSeqRef.current) setEditorLoading(false)
    }
  }, [editableAsset, editorLoading])

  const saveFileEdits = useCallback(async (opts?: { notifyIfClean?: boolean }): Promise<boolean> => {
    if (!editableAsset || editorSaving) return false
    if (editorDraft === editorBase) {
      if (opts?.notifyIfClean) {
        emitAmbientFeedback({
          icon: 'check',
          tone: 'success',
          label: uiText('All changes saved'),
          detail: editableAsset.path.split('/').pop(),
        })
      }
      return true
    }
    const assetRef = editableAsset
    const savedText = editorDraft
    setEditorSaving(true)
    setError('')
    try {
      const writeRes = await api.call<{ hash?: string }>('assets.file', {
        id: assetRef.assetRoot,
        operation: 'write',
        path: assetRef.path,
        content: savedText,
        ...(editorHash ? { hash: editorHash } : {}),
      })
      const nextHash = typeof writeRes?.hash === 'string' ? writeRes.hash : undefined
      setEditorBase(savedText)
      setEditorHash(nextHash)
      needsReaderReloadRef.current = true
      emitAmbientFeedback({
        source: 'library',
        icon: 'check',
        tone: 'success',
        label: uiText('File saved'),
        detail: assetRef.path.split('/').pop(),
      })
      onDataChanged?.()
      if (!nextHash) {
        const seqAtSave = ++editorReadSeqRef.current
        void api
          .call<{ hash?: string }>('assets.file', {
            id: assetRef.assetRoot,
            operation: 'read',
            path: assetRef.path,
          })
          .then((fresh) => {
            if (seqAtSave !== editorReadSeqRef.current || !fresh?.hash) return
            if (editorDraftRef.current === savedText) {
              setEditorHash(fresh.hash)
            }
          })
          .catch(() => {})
      }
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      return false
    } finally {
      setEditorSaving(false)
    }
  }, [editableAsset, editorBase, editorDraft, editorHash, editorSaving, onDataChanged])

  useEffect(() => {
    if (!active || !editMode) return
    const onSaveKey = (event: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(stageRef.current, active) || event.defaultPrevented || event.isComposing) return
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void saveFileEdits({ notifyIfClean: true })
      }
    }
    window.addEventListener('keydown', onSaveKey)
    return () => window.removeEventListener('keydown', onSaveKey)
  }, [active, editMode, saveFileEdits])

  const reloadFileEdits = useCallback(async () => {
    if (!editableAsset || editorLoading || editorSaving) return
    setEditorLoading(true)
    setError('')
    try {
      const fresh = await api.call<{ content?: string; hash?: string }>('assets.file', {
        id: editableAsset.assetRoot,
        operation: 'read',
        path: editableAsset.path,
      })
      const text = typeof fresh?.content === 'string' ? fresh.content : ''
      setEditorDraft(text)
      setEditorBase(text)
      setEditorHash(typeof fresh?.hash === 'string' ? fresh.hash : undefined)
      setNotice(lt('Reloaded latest file content.', '已重新加载最新文件内容。'))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setEditorLoading(false)
    }
  }, [editableAsset, editorLoading, editorSaving])

  const exitFileEditor = useCallback(async () => {
    if (editorDirty) {
      const ok = await saveFileEdits()
      if (!ok) return
    }
    setEditMode(false)
    if (needsReaderReloadRef.current) {
      needsReaderReloadRef.current = false
      setReloadNonce((n) => n + 1)
    }
  }, [editorDirty, saveFileEdits])

  const handleBackToShelf = useCallback(async () => {
    if (editMode && editorDirty) {
      const ok = await saveFileEdits()
      if (!ok) return
    }
    onBackToShelf()
  }, [editMode, editorDirty, onBackToShelf, saveFileEdits])

  const handleSelectParentTrail = useCallback(
    async (trailIndex: number) => {
      if (editMode && editorDirty) {
        const ok = await saveFileEdits()
        if (!ok) return
      }
      if (!parentTrail || trailIndex >= parentTrail.length - 1 || !onSelectParentTrail) {
        onBackToShelf()
        return
      }
      onSelectParentTrail(trailIndex)
    },
    [editMode, editorDirty, onBackToShelf, onSelectParentTrail, parentTrail, saveFileEdits],
  )

  useEffect(() => {
    if (!registerBackHandler) return
    registerBackHandler(() => {
      void handleBackToShelf()
    })
    return () => {
      registerBackHandler(null)
    }
  }, [handleBackToShelf, registerBackHandler])

  const parentFolderLabel =
    parentTrail && parentTrail.length > 0 ? parentTrail[parentTrail.length - 1]?.label || '' : ''

  const setStageRef = useCallback((node: HTMLDivElement | null) => {
    stageRef.current = node
    if (node) node.style.setProperty('--studio-split', `${latestSplitRef.current}%`)
  }, [])

  const applySplitToStage = useCallback((ratio: number, snapped = false) => {
    latestSplitRef.current = ratio
    pendingSplitRef.current = ratio
    if (splitRafRef.current) return
    splitRafRef.current = requestAnimationFrame(() => {
      splitRafRef.current = 0
      const pending = pendingSplitRef.current
      if (pending === null) return
      stageRef.current?.style.setProperty('--studio-split', `${pending.toFixed(2)}%`)
      if (splitReadoutRef.current) {
        const leftPct = Math.round(pending)
        splitReadoutRef.current.textContent = `${leftPct}% · ${100 - leftPct}%`
        splitReadoutRef.current.dataset.snapped = snapped ? 'true' : 'false'
      }
    })
  }, [])

  const finishSplitDrag = useCallback(() => {
    const state = splitDragRef.current
    splitDragRef.current = null
    if (state?.el) {
      try {
        if (state.el.hasPointerCapture(state.pointerId)) {
          state.el.releasePointerCapture(state.pointerId)
        }
      } catch {
        /* ignore released pointer */
      }
    }
    if (splitRafRef.current) {
      cancelAnimationFrame(splitRafRef.current)
      splitRafRef.current = 0
    }
    const ratio = clampRatio(latestSplitRef.current)
    stageRef.current?.style.setProperty('--studio-split', `${ratio}%`)
    pendingSplitRef.current = null
    setSplitRatio(ratio)
    setDragging(false)
  }, [])

  const startSplitDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      const rect = stageRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        /* ignore synthetic pointer events */
      }
      splitDragRef.current = { pointerId: event.pointerId, rect, el: event.currentTarget }
      pendingSplitRef.current = splitRatio
      setDragging(true)
    },
    [splitRatio],
  )

  const moveSplitDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = splitDragRef.current
      if (!state || state.pointerId !== event.pointerId) return
      let ratio = clampRatio(((event.clientX - state.rect.left) / state.rect.width) * 100)
      let snapped = false
      if (!event.altKey) {
        for (const snap of [38.2, 50, 61.8]) {
          if (Math.abs(ratio - snap) <= 1.1) {
            ratio = snap
            snapped = true
            break
          }
        }
      }
      applySplitToStage(ratio, snapped)
    },
    [applySplitToStage],
  )

  const endSplitDrag = useCallback(
    (_event: ReactPointerEvent<HTMLDivElement>) => {
      if (!splitDragRef.current) return
      finishSplitDrag()
    },
    [finishSplitDrag],
  )

  useEffect(() => {
    if (!dragging) return
    const onAbort = () => finishSplitDrag()
    const onVisibility = () => {
      if (document.hidden) finishSplitDrag()
    }
    window.addEventListener('pointerup', onAbort)
    window.addEventListener('pointercancel', onAbort)
    window.addEventListener('blur', onAbort)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pointerup', onAbort)
      window.removeEventListener('pointercancel', onAbort)
      window.removeEventListener('blur', onAbort)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [dragging, finishSplitDrag])

  useEffect(() => {
    if (!active || editMode || (layoutMode !== 'split' && layoutMode !== 'coread')) {
      if (splitDragRef.current || dragging) finishSplitDrag()
    }
  }, [active, dragging, editMode, finishSplitDrag, layoutMode])

  useEffect(() => {
    if (!addDocPickerOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(docPickerRef.current, active)) return
      if (e.key === 'Escape') {
        e.preventDefault()
        setAddDocPickerOpen(false)
      }
    }
    const onDown = (e: MouseEvent) => {
      const targetEl = e.target as Node | null
      if (
        targetEl &&
        !docPickerRef.current?.contains(targetEl) &&
        !addDocBtnRef.current?.contains(targetEl)
      ) {
        setAddDocPickerOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [addDocPickerOpen, docPickerRef])

  const toggleAddDocPicker = useCallback(() => {
    setAddDocPickerOpen((open) => {
      if (!open && addDocBtnRef.current) {
        const scale = parseFloat(getComputedStyle(document.documentElement).zoom) || 1
        const r = addDocBtnRef.current.getBoundingClientRect()
        const viewW = window.innerWidth / scale
        const left = Math.max(12, Math.min(r.left / scale, viewW - 284))
        setDocPickerPos({ top: r.bottom / scale + 6, left })
      }
      return !open
    })
  }, [])

  const linkedStudyDocs = useMemo(
    () => (hasDocuments(activeStudySet?.documents) ? activeStudySet!.documents : []),
    [activeStudySet],
  )

  const unboundLibraryDocs = useMemo(() => {
    const boundIds = new Set(linkedStudyDocs.map((d: any) => String(d.id)))
    return documents.filter((d) => d?.id && !boundIds.has(String(d.id)))
  }, [documents, linkedStudyDocs])

  const switcherDocuments = useMemo(() => {
    const combined = new Map<string, any>()
    for (const item of linkedStudyDocs) if (item?.id) combined.set(String(item.id), item)
    for (const item of documents) {
      if (item?.id && !combined.has(String(item.id))) combined.set(String(item.id), item)
    }
    return [...combined.values()]
  }, [linkedStudyDocs, documents])

  const showDocumentSwitcher = linkedStudyDocs.length > 1 || documents.length > 1

  const titleText = activeDoc?.title || activeStudySet?.title || lt('Study Studio', '精读工作台')

  const accessResourceIds = activeStudySet
    ? [`study:${activeStudySet.id}`]
    : activeDoc
      ? [`document:${activeDoc.id}`]
      : undefined

  const layoutOptions: Array<{ mode: LayoutMode; en: string; zh: string }> = [
    { mode: 'reader', en: 'Reader', zh: '阅读' },
    { mode: 'split', en: 'Split Studio', zh: '分屏脑图' },
    { mode: 'coread', en: 'Co-Read', zh: 'AI 伴读' },
    { mode: 'map', en: 'MindMap', zh: '全屏脑图' },
  ]

  const effectiveLayoutMode: LayoutMode = isStudyMode ? layoutMode : layoutMode === 'coread' ? 'coread' : 'reader'

  useEffect(() => {
    if (target.openCoRead && active) {
      setLayoutMode('coread')
    }
  }, [target.openCoRead, target.jumpSeq, active])

  const handlePushActiveDocToMission = useCallback(async () => {
    const title = String(activeDoc?.title || target.path || lt('Document', '精读文献'))
    const snippet =
      (coReadingAnchor?.excerpt && coReadingAnchor.excerpt.trim()) ||
      (typeof activeDoc?.excerpt === 'string' && activeDoc.excerpt.trim()) ||
      (typeof activeDoc?.summary === 'string' && activeDoc.summary.trim()) ||
      title
    await pushEntityToMission({
      title,
      snippet,
      sourceRef: {
        kind: 'reader',
        ...(activeDoc?.id ? { documentId: String(activeDoc.id) } : {}),
        ...(activeStudySet?.id ? { studySetId: String(activeStudySet.id) } : {}),
        ...(target.path ? { assetPath: target.path } : {}),
        ...(typeof coReadingAnchor?.page === 'number' ? { page: coReadingAnchor.page } : {}),
        title,
      },
    }).catch(() => {})
  }, [activeDoc, activeStudySet?.id, coReadingAnchor, target.path])

  useEffect(() => {
    if (!active || !activeDoc) return
    const docTitle = String(activeDoc.title || target.path || lt('Document', '精读文献'))
    recordHubHistoryLocation({
      kind: 'reader',
      ...(activeDoc.id ? { documentId: String(activeDoc.id) } : {}),
      ...(activeStudySet?.id ? { studySetId: String(activeStudySet.id) } : {}),
      ...(target.path ? { assetPath: target.path } : {}),
      ...(effectiveLayoutMode === 'coread' ? { openCoRead: true } : {}),
      title: docTitle,
    })
    return registerHubContextActions('library-studio', [
      {
        id: 'library-studio:toggle-coread',
        title: effectiveLayoutMode === 'coread' ? lt('Close AI Co-Reading', '收起 AI 伴读栏') : lt('Open AI Co-Reading beside document', '打开侧边 AI 伴读栏'),
        subtitle: docTitle,
        keywords: 'coread bot ai 伴读 追问',
        icon: 'sparkle',
        run: () => setLayoutMode((cur) => (cur === 'coread' ? (isStudyMode ? 'split' : 'reader') : 'coread')),
      },
      {
        id: 'library-studio:push-mission',
        title: lt('Push current document to Records', '将当前文献推入 Records 议题'),
        subtitle: docTitle,
        keywords: 'mission brief task 议题 简报',
        icon: 'notebook',
        run: () => handlePushActiveDocToMission(),
      },
    ])
  }, [active, activeDoc, activeStudySet?.id, effectiveLayoutMode, handlePushActiveDocToMission, isStudyMode, target.path])

  const handleMindMapSelectCard = useCallback((card: any) => setActiveCardId(card?.id ?? null), [])
  const handleMindMapStudySetChanged = useCallback((updatedSet: any) => {
    commitStudySetIfActive(updatedSet)
    void refreshCollections(workspace)
    onDataChanged?.()
  }, [commitStudySetIfActive, refreshCollections, workspace, onDataChanged])
  const handleMindMapSwitchStudySet = useCallback((setId: string) => {
    void switchStudySet(setId)
  }, [switchStudySet])
  const handleMindMapOpenExport = useCallback(() => {
    setAccessOpen(false)
    setExportOpen(true)
  }, [])
  const handleMindMapOpenAiGenerator = useCallback((initialTab?: 'document' | 'channel') => {
    setAiGeneratorTab(initialTab ?? (activeDoc?.id ? 'document' : 'channel'))
  }, [activeDoc?.id])

  const docPaneStyle =
    effectiveLayoutMode === 'reader'
      ? { flex: '1 1 100%', width: '100%' }
      : {
          flex: '0 0 var(--studio-split, 50%)',
          width: 'var(--studio-split, 50%)',
        }

  return (
    <section
      className="library-studio-root"
      data-study-mode={isStudyMode ? 'true' : 'false'}
      aria-label={isStudyMode ? lt('Study Studio', '精读工作台') : lt('Document Reader', '文档阅读器')}
    >
      <header className="library-studio-topbar">
        <div className="library-studio-topbar-left">
          {onToggleSidebar && (
            <button
              type="button"
              className={`library-studio-btn library-studio-sidebar-toggle${sidebarCollapsed ? ' is-collapsed' : ''}`}
              data-library-sidebar-toggle="true"
              aria-expanded={!sidebarCollapsed}
              aria-pressed={!sidebarCollapsed}
              title={
                sidebarCollapsed
                  ? lt('Expand sidebar ⌘\\', '展开侧边栏 ⌘\\')
                  : lt('Collapse sidebar ⌘\\', '收起侧边栏 ⌘\\')
              }
              aria-label={
                sidebarCollapsed
                  ? lt('Expand sidebar', '展开侧边栏')
                  : lt('Collapse sidebar', '收起侧边栏')
              }
              onClick={onToggleSidebar}
            >
              {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
            </button>
          )}
          {hasReturnToConversation && onBackToConversation && (
            <button
              type="button"
              className="library-studio-btn"
              title={lt('Back to conversation', '返回会话')}
              aria-label={lt('Back to conversation', '返回会话')}
              onClick={onBackToConversation}
            >
              <Icon name="arrow-left" />
              <span className="studio-back-label">{lt('Back to conversation', '返回会话')}</span>
            </button>
          )}
          <button
            type="button"
            className="library-studio-btn library-studio-back-btn"
            data-studio-back-parent="true"
            title={
              parentFolderLabel
                ? lt(`Back to ${parentFolderLabel}`, `返回上一级 · ${parentFolderLabel}`)
                : lt('Back to Library', '返回上一级')
            }
            aria-label={lt('Back to Library', '返回资源库')}
            onClick={() => void handleBackToShelf()}
          >
            <Icon name="arrow-left" />
            <span className="studio-back-label">{lt('Back', '返回上一级')}</span>
          </button>
          <nav
            className="library-breadcrumbs library-studio-breadcrumbs"
            aria-label={lt('Folder path', '目录路径')}
          >
            {parentTrail &&
              parentTrail.length > 0 &&
              parentTrail.map((crumb, idx) => {
                const isImmediateParent = idx === parentTrail.length - 1
                return (
                  <span
                    key={`${crumb.id}-${idx}`}
                    className={`library-studio-crumb-item${isImmediateParent ? ' is-parent' : ' is-ancestor'}`}
                  >
                    <button
                      type="button"
                      className="library-crumb"
                      data-studio-crumb-index={idx}
                      title={crumb.label}
                      onClick={() => void handleSelectParentTrail(idx)}
                    >
                      {crumb.label}
                    </button>
                    <span className="library-crumb-sep" aria-hidden="true">
                      /
                    </span>
                  </span>
                )
              })}
            <span id="document-title" className="studio-doc-title" title={titleText}>
              {titleText}
            </span>
          </nav>
          {isStudyMode && activeStudySet && linkedStudyDocs.length <= 1 && unboundLibraryDocs.length > 0 && !editMode && (
            <button
              ref={addDocBtnRef}
              type="button"
              data-add-doc-to-set="true"
              aria-expanded={addDocPickerOpen}
              className="library-studio-btn library-studio-add-doc-inline"
              title={lt('Add document to this Study Set', '添加文档到当前学习集')}
              aria-label={lt('Add document to this Study Set', '添加文档到当前学习集')}
              onClick={toggleAddDocPicker}
            >
              <Plus size={13} />
            </button>
          )}
          {isStudyMode && showDocumentSwitcher && !activeStudySet && !editMode && (
            <select
              className="library-studio-doc-select"
              aria-label={lt('Switch document', '切换文档')}
              value={activeDoc?.id ?? ''}
              onChange={(event) => void switchDocument(event.target.value)}
            >
              <option value="">{lt('Select document…', '选择文档…')}</option>
              {switcherDocuments.map((doc) => (
                <option key={String(doc.id)} value={String(doc.id)}>
                  {typeof doc.title === 'string' && doc.title ? doc.title : String(doc.path ?? doc.id)}
                </option>
              ))}
            </select>
          )}
        </div>

        {isStudyMode && !editMode && (
          <div className="library-studio-topbar-center" role="group" aria-label={lt('Layout', '布局')}>
            {layoutOptions.map((option) => (
              <button
                key={option.mode}
                type="button"
                className={`library-studio-mode${layoutMode === option.mode ? ' is-active' : ''}`}
                data-studio-layout={option.mode}
                aria-pressed={layoutMode === option.mode}
                onClick={() => setLayoutMode(option.mode)}
              >
                {lt(option.en, option.zh)}
              </button>
            ))}
          </div>
        )}

        <div className="library-studio-topbar-right">
          {!editMode && !isStudyMode && readerStats && readerStats.words > 0 && (
            <span
              className="studio-reader-stats"
              title={lt(
                `${readerStats.words.toLocaleString()} words · ${readerStats.lines.toLocaleString()} lines · ${readerStats.chars.toLocaleString()} chars`,
                `${readerStats.words.toLocaleString()} 词 · ${readerStats.lines.toLocaleString()} 行 · ${readerStats.chars.toLocaleString()} 字`,
              )}
            >
              <span>{lt(`${readerStats.words.toLocaleString()}w`, `${readerStats.words.toLocaleString()} 词`)}</span>
              <i aria-hidden="true">·</i>
              <span>{lt(`${readerStats.lines.toLocaleString()}L`, `${readerStats.lines.toLocaleString()} 行`)}</span>
            </span>
          )}
          {canEditFile &&
            (editMode ? (
              <button
                type="button"
                className="library-studio-btn"
                data-studio-preview="true"
                disabled={editorSaving}
                title={lt('Switch back to Reader view', '切回阅读视图')}
                aria-label={lt('Reader', '阅读视图')}
                onClick={() => void exitFileEditor()}
              >
                <Eye size={14} />
                <span>{lt('Reader', '阅读视图')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="library-studio-btn"
                data-studio-edit="true"
                disabled={loading || editorLoading}
                title={lt('Edit this file directly', '直接编辑此文件')}
                aria-label={lt('Edit file', '编辑文件')}
                onClick={() => void openFileEditor()}
              >
                <Pencil size={14} />
                <span>{lt('Edit', '编辑')}</span>
              </button>
            ))}
          {isExternal && !editMode && (
            <button
              type="button"
              className={alreadySavedCopy ? 'library-studio-btn' : 'library-studio-btn library-studio-btn-primary'}
              title={
                alreadySavedCopy
                  ? lt('Saved to Study Library', '已存入精读书库')
                  : lt('Save Copy to Study Library', '存入精读书库')
              }
              aria-label={
                alreadySavedCopy
                  ? lt('Saved to Study Library', '已存入精读书库')
                  : lt('Save Copy to Study Library', '存入精读书库')
              }
              disabled={savingCopy || alreadySavedCopy || !currentCopySourcePath}
              onClick={() => void saveCopyToLibrary()}
            >
              <Icon name={savingCopy ? 'loading' : alreadySavedCopy ? 'check' : 'cloud-upload'} />
              <span className="studio-save-label-full">
                {alreadySavedCopy
                  ? lt('Saved to Study Library', '已存入精读书库')
                  : lt('Save Copy to Study Library', '存入精读书库')}
              </span>
              <span className="studio-save-label-compact" aria-hidden="true">
                {alreadySavedCopy
                  ? lt('Saved', '已存入')
                  : lt('Save to Study', '存入书库')}
              </span>
            </button>
          )}
          {!isStudyMode && activeDoc && !editMode && (
            <button
              type="button"
              className={`library-studio-btn is-ai-guide${effectiveLayoutMode === 'coread' ? ' is-active' : ''}`}
              data-studio-toggle-coread="true"
              aria-pressed={effectiveLayoutMode === 'coread'}
              title={lt('Toggle AI Co-Reading companion beside this document', '展开/收起侧边 AI 伴读栏')}
              onClick={() => setLayoutMode((cur) => (cur === 'coread' ? 'reader' : 'coread'))}
            >
              <Sparkles size={14} />
              <span>{lt('AI Co-Read', 'AI 伴读')}</span>
            </button>
          )}
          {activeDoc && !editMode && (
            <div
              className="library-paper-tone-switcher"
              role="group"
              data-paper-tone-switcher="true"
              aria-label={lt('Reader paper tone', '阅读纸张色调')}
            >
              {READER_PAPER_TONES.map((tone) => (
                <button
                  key={tone}
                  type="button"
                  data-paper-tone-option={tone}
                  aria-pressed={localPaperTone === tone}
                  className={`library-paper-tone-btn${localPaperTone === tone ? ' is-active' : ''}`}
                  onClick={() => handlePaperToneChange(tone)}
                >
                  <span className={`library-paper-tone-dot is-${tone}`} aria-hidden="true" />
                  <span>
                    {tone === 'pure'
                      ? lt('Pure', '纯白')
                      : tone === 'sepia'
                        ? lt('Sepia', '羊皮纸')
                        : lt('Night', '夜间')}
                  </span>
                </button>
              ))}
            </div>
          )}
          {isStudyMode && activeStudySet && !editMode && (
            <button
              type="button"
              className={`library-studio-btn${flashcardsEnabled ? ' is-active' : ''}`}
              data-studio-flashcards-toggle="true"
              aria-pressed={flashcardsEnabled}
              title={lt(
                'Opt in to FSRS spaced-repetition & cloze flashcards in this Study Set',
                '在本学习集中按需开启 FSRS 间隔复习与挖空闪卡（默认关闭）',
              )}
              onClick={toggleFlashcardsEnabled}
            >
              <Layers size={14} />
              <span className="studio-btn-label-collapsible">
                {flashcardsEnabled ? lt('Flashcards On', '闪卡已开') : lt('Flashcards', '闪卡')}
              </span>
            </button>
          )}
          {activeDoc && !editMode && (
            <button
              type="button"
              className="library-studio-btn"
              data-studio-push-mission="true"
              title={lt('Push this document to Records Today Brief', '一键将当前文献推入 Records 今日简报')}
              onClick={() => void handlePushActiveDocToMission()}
            >
              <NotebookText size={14} />
              <span>{lt('Records', '推入议题')}</span>
            </button>
          )}
          {!isStudyMode && activeDoc && !editMode && (
            <button
              type="button"
              className="library-studio-btn"
              data-studio-ask-bot="true"
              aria-label={lt('Ask Bot', '派给 Bot')}
              title={lt('Ask an AI employee to summarize or review this document', '派 AI 员工提炼摘要或审阅此文档')}
              onClick={(e) =>
                setBotComposer({
                  title: String(activeDoc.title || target.path || 'Document'),
                  subtitle: lt('Document AI Analysis', '文档 AI 协同'),
                  source: target.editableAsset
                    ? {
                        kind: 'library-file',
                        assetRoot: target.editableAsset.assetRoot,
                        assetPath: target.editableAsset.path,
                        fileName: String(activeDoc.title || target.editableAsset.path),
                      }
                    : {
                        kind: 'reader-document',
                        workspace: workspace || undefined,
                        documentId: String(activeDoc.id),
                        documentTitle: String(activeDoc.title || ''),
                      },
                  defaultAction: target.editableAsset ? 'file.summarize' : 'pdf.book-outline',
                  defaultTarget: target.editableAsset ? 'chat-only' : 'outline-skeleton',
                  anchorRect: e.currentTarget.getBoundingClientRect(),
                })
              }
            >
              <Sparkles size={14} />
              <span className="studio-btn-label-collapsible">{lt('Ask Bot', '派给 Bot')}</span>
            </button>
          )}
          {isStudyMode && activeDoc && !editMode && (
            <button
              type="button"
              className="library-studio-btn is-ai-guide"
              data-studio-ai-guide="true"
              aria-label={lt('AI Guide', 'AI 导读')}
              title={lt(
                'Let AI Team decompose this document into an interactive MindMap skeleton',
                '一键把当前 PDF 的目录结构与核心论点由 AI 团队拆解成可交互脑图骨架',
              )}
              onClick={(e) =>
                handleOpenAiGuide({ anchorRect: e.currentTarget.getBoundingClientRect() })
              }
            >
              <Sparkles size={14} />
              <span className="studio-btn-label-collapsible">{lt('AI Guide', 'AI 导读')}</span>
            </button>
          )}
          {!editMode && (
            <LibraryBotActivityDock
              tasks={botBridge.tasks}
              employees={employees}
              activeCount={botBridge.activeCount}
              awaitingCount={botBridge.awaitingCount}
              onApplyTask={async (taskId) => {
                const updated = await botBridge.applyTask(taskId)
                if (updated) handleBotTaskCompleted(updated)
              }}
              onCancelTask={botBridge.cancelTask}
              onDismissTask={botBridge.dismissTask}
              onLocateTask={handleLocateBotTask}
              onOpenBotChat={onOpenBotChat}
              onQuickDispatch={
                activeDoc
                  ? (rect) => handleOpenAiGuide({ anchorRect: rect })
                  : undefined
              }
            />
          )}
          {activeStudySet && !editMode && (
            <button
              type="button"
              className="library-studio-btn"
              data-studio-export="true"
              aria-label={lt('Export', '导出')}
              title={lt('Export Study Set / Send to Records', '导出学习集 / 生成 Records 笔记页')}
              onClick={() => {
                setAccessOpen(false)
                setExportOpen(true)
              }}
            >
              <Download size={14} />
              <span className="studio-btn-label-collapsible">{lt('Export', '导出')}</span>
            </button>
          )}
          {isStudyMode && !editMode && (
            <button
              type="button"
              className="library-studio-btn"
              data-reader-access="true"
              aria-label={lt('Authorized People', '授权人员')}
              title={lt('Authorized People', '授权人员')}
              onClick={() => {
                setExportOpen(false)
                setAccessOpen(true)
              }}
            >
              <Icon name="person" />
              <span className="studio-btn-label-collapsible">
                {lt('Authorized People', '授权人员')}
              </span>
            </button>
          )}
        </div>
        <div
          ref={progressTrackRef}
          className="reading-progress-track library-studio-reading-progress"
          data-active="false"
          aria-hidden="true"
        >
          <span ref={progressFillRef} className="reading-progress-fill" />
        </div>
      </header>

      {error && (
        <div className="library-studio-banner is-error" role="alert">
          <Icon name="warning" />
          <span>{error}</span>
          <button type="button" aria-label={lt('Dismiss', '关闭')} onClick={() => setError('')}>
            <Icon name="close" />
          </button>
        </div>
      )}

      {editMode ? (
        <div className="library-studio-editor" data-studio-editor="true">
          <div className="library-studio-editor-bar">
            <div className="library-studio-editor-status">
              <span
                className="library-studio-editor-dot"
                data-state={editorSaving ? 'saving' : editorDirty ? 'dirty' : 'saved'}
                aria-hidden="true"
              />
              <strong title={editableAsset?.path}>{editableAsset?.path || titleText}</strong>
              <span className="library-studio-editor-state-copy">
                {editorSaving
                  ? lt('Saving…', '正在保存…')
                  : editorDirty
                    ? lt('Unsaved changes', '有未保存更改')
                    : lt('All changes saved', '已保存')}
              </span>
            </div>
            <div className="library-studio-editor-stats" aria-label={lt('Document statistics', '文档统计')}>
              <span>{lt(`${editorStats.words.toLocaleString()} words`, `${editorStats.words.toLocaleString()} 词`)}</span>
              <i aria-hidden="true">·</i>
              <span>{lt(`${editorStats.lines.toLocaleString()} lines`, `${editorStats.lines.toLocaleString()} 行`)}</span>
              <i className="is-chars-sep" aria-hidden="true">·</i>
              <span className="is-chars-stat">
                {lt(`${editorStats.chars.toLocaleString()} chars`, `${editorStats.chars.toLocaleString()} 字符`)}
              </span>
            </div>
            <div className="library-studio-editor-actions">
              <button
                type="button"
                className="library-studio-btn"
                disabled={editorLoading || editorSaving}
                onClick={() => void reloadFileEdits()}
              >
                <RotateCcw size={13} />
                <span>{lt('Reload', '还原')}</span>
              </button>
              <button
                type="button"
                className="library-studio-btn library-studio-btn-primary"
                data-studio-editor-save="true"
                disabled={!editorDirty || editorSaving || editorLoading}
                onClick={() => void saveFileEdits()}
              >
                <Save size={13} />
                <span>{editorSaving ? lt('Saving…', '保存中…') : lt('Save', '保存')}</span>
                <kbd className="studio-save-kbd" aria-hidden="true">{isMacPlatform ? '⌘S' : 'Ctrl+S'}</kbd>
              </button>
            </div>
          </div>
          <textarea
            className="library-studio-editor-textarea"
            aria-label={lt('File editor', '文件编辑器')}
            spellCheck={false}
            disabled={editorLoading || editorSaving}
            value={editorDraft}
            onChange={(event) => setEditorDraft(event.target.value)}
            onScroll={(event) => {
              const el = event.currentTarget
              const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
              updateReadProgress(maxScroll > 40 ? el.scrollTop / maxScroll : 0, maxScroll > 40)
            }}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault()
                event.stopPropagation()
                void saveFileEdits({ notifyIfClean: true })
              }
            }}
          />
        </div>
      ) : loading ? (
        <div className="library-studio-state" role="status">
          <Icon name="loading" />
          <p>{isStudyMode ? lt('Opening Study Studio…', '正在打开精读工作台…') : lt('Opening file…', '正在打开文件…')}</p>
        </div>
      ) : !activeDoc && !activeStudySet ? (
        <div className="library-studio-state">
          <Icon name="book" />
          <p>{error || lt('Select a document or study set to begin.', '请选择文档或学习集开始。')}</p>
          <button
            type="button"
            className="library-studio-btn"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            {lt('Retry', '重试')}
          </button>
        </div>
      ) : (
        <StudioErrorBoundary onRecover={() => setReloadNonce((n) => n + 1)}>
        <StudyFlashcardsContext.Provider value={flashcardsEnabled}>
        <div
          className={`library-studio-stage${dragging ? ' is-dragging-split' : ''}`}
          data-split-dragging={dragging ? 'true' : undefined}
          ref={setStageRef}
        >
          <div
            className="library-studio-doc"
            data-paper-tone={localPaperTone}
            hidden={effectiveLayoutMode === 'map'}
            style={effectiveLayoutMode === 'map' ? { ...docPaneStyle, display: 'none' } : docPaneStyle}
          >
              {/* Multi-Document Study Set Tab Strip (only consumes a row when 2+ docs are linked) */}
              {isStudyMode && activeStudySet && linkedStudyDocs.length > 1 && (
                <div
                  className="library-studio-doctabs"
                  data-studio-doctabs="true"
                  role="tablist"
                  aria-label={lt('Study set documents', '学习集关联文档')}
                >
                  {linkedStudyDocs.map((docItem: any) => {
                    const isCurrent = activeDoc?.id === docItem.id
                    return (
                      <div
                        key={docItem.id}
                        className={`library-studio-doctab${isCurrent ? ' is-active' : ''}`}
                      >
                        <button
                          type="button"
                          role="tab"
                          data-doc-tab={docItem.id}
                          aria-selected={isCurrent}
                          className="library-studio-doctab-btn"
                          title={docItem.title || docItem.path}
                          onClick={() => void switchDocument(String(docItem.id))}
                        >
                          <FileText size={12} />
                          <span>{docItem.title || docItem.path}</span>
                        </button>
                        {linkedStudyDocs.length > 1 && (
                          <button
                            type="button"
                            className="library-studio-doctab-close"
                            title={lt('Unlink document from study set', '从学习集中移出该文档')}
                            aria-label={lt('Unlink document', '移出文档')}
                            onClick={(e) => {
                              e.stopPropagation()
                              void detachDocumentFromSet(String(docItem.id))
                            }}
                          >
                            <X size={11} />
                          </button>
                        )}
                      </div>
                    )
                  })}
                  {unboundLibraryDocs.length > 0 && (
                    <div className="library-studio-doctab-add-wrap">
                      <button
                        ref={addDocBtnRef}
                        type="button"
                        data-add-doc-to-set="true"
                        aria-expanded={addDocPickerOpen}
                        className="library-studio-doctab-add"
                        title={lt('Add document to this Study Set', '添加文档到当前学习集')}
                        aria-label={lt('Add document to this Study Set', '添加文档到当前学习集')}
                        onClick={toggleAddDocPicker}
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Unclipped Fixed-Position Multi-Document Picker (portaled to escape container-type: inline-size) */}
              {active &&
                activeStudySet &&
                addDocPickerOpen &&
                unboundLibraryDocs.length > 0 &&
                createPortal(
                  <div
                    ref={docPickerRef}
                    className="library-studio-docpicker"
                    role="menu"
                    style={{
                      position: 'fixed',
                      top: docPickerPos.top,
                      left: docPickerPos.left,
                      zIndex: 1350,
                    }}
                  >
                    <header>
                      <strong>{lt('Add Book to Study Set', '关联书库文档到学习集')}</strong>
                      <button
                        type="button"
                        onClick={() => setAddDocPickerOpen(false)}
                        aria-label={lt('Close', '关闭')}
                      >
                        <X size={12} />
                      </button>
                    </header>
                    <div className="library-studio-docpicker-list">
                      {unboundLibraryDocs.map((d) => (
                        <button
                          key={d.id}
                          type="button"
                          role="menuitem"
                          data-docpicker-item={d.id}
                          onClick={() => void attachLibraryDocumentToSet(d)}
                        >
                          <FileText size={13} />
                          <span>{d.title || d.path}</span>
                        </button>
                      ))}
                    </div>
                  </div>,
                  libraryPortalRoot(addDocBtnRef.current),
                )}

              <NativeStudyDocumentPane
                active={active && effectiveLayoutMode !== 'map'}
                workspace={workspace}
                studySetId={activeStudySet?.id ? String(activeStudySet.id) : undefined}
                document={activeDoc}
                paperTone={localPaperTone}
                onPaperToneChange={handlePaperToneChange}
                highlights={isStudyMode ? highlights : EMPTY_HIGHLIGHTS}
                activeCardId={isStudyMode ? activeCardId : null}
                selectedCardForMerge={isStudyMode ? selectedCardForMerge : null}
                jumpTarget={jumpTarget}
                onSelectHighlight={isStudyMode ? handleSelectHighlight : undefined}
                onCreateExcerpt={isStudyMode ? createExcerpt : undefined}
                onAppendExcerpt={isStudyMode ? appendExcerpt : undefined}
                onUpdateHighlightCard={isStudyMode ? updateHighlightCard : undefined}
                onRemoveHighlightCard={isStudyMode ? removeHighlightCard : undefined}
                onImportTocToMap={isStudyMode ? importTocToMap : undefined}
                onReadProgress={updateReadProgress}
                onContentStats={setReaderStats}
                employees={employees}
                busyEmployeeIds={botBridge.busyEmployeeIds}
                onAskAgentOnSelection={isStudyMode ? handleAskAgentOnSelection : undefined}
                onAskAgentOnHighlight={isStudyMode ? handleAskAgentOnHighlight : undefined}
                onOpenAiGuide={isStudyMode ? handleOpenAiGuide : undefined}
                onOpenCoReading={activeDoc ? handleOpenCoReading : undefined}
              />
          </div>
          {((isStudyMode && effectiveLayoutMode === 'split') || effectiveLayoutMode === 'coread') && (
            <div
              className={`library-studio-splitter${dragging ? ' is-dragging' : ''}`}
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-valuemin={20}
              aria-valuemax={80}
              aria-valuenow={Math.round(splitRatio)}
              aria-label={lt('Resize panes', '调整分屏')}
              title={lt('Drag or double-click to reset 50/50 split', '拖拽调节宽度，双击重置 50/50 分屏')}
              onPointerDown={startSplitDrag}
              onPointerMove={moveSplitDrag}
              onPointerUp={endSplitDrag}
              onPointerCancel={endSplitDrag}
              onLostPointerCapture={endSplitDrag}
              onDoubleClick={() => {
                applySplitToStage(50)
                setSplitRatio(50)
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  const next = clampRatio(splitRatio + (e.key === 'ArrowRight' ? 4 : -4))
                  applySplitToStage(next)
                  setSplitRatio(next)
                }
              }}
            >
              <span className="library-studio-splitter-grip" aria-hidden="true" />
              {dragging && (
                <span ref={splitReadoutRef} className="library-studio-split-readout" aria-hidden="true">
                  {Math.round(splitRatio)}% · {100 - Math.round(splitRatio)}%
                </span>
              )}
            </div>
          )}
          {isStudyMode && (
            <div
              ref={mapPaneRef}
              className="library-studio-map"
              hidden={effectiveLayoutMode === 'reader' || effectiveLayoutMode === 'coread'}
              style={
                effectiveLayoutMode === 'reader' || effectiveLayoutMode === 'coread'
                  ? { display: 'none' }
                  : undefined
              }
            >
              <NativeMindMapPane
                workspace={workspace}
                active={active && effectiveLayoutMode !== 'reader' && effectiveLayoutMode !== 'coread'}
                studySet={activeStudySet}
                studySets={studySets}
                activeCardId={activeCardId}
                focusCardSeq={focusCardSeq}
                recentExcerptCardId={recentExcerptCardId}
                onSelectCard={handleMindMapSelectCard}
                onSelectionChange={setSelectedCardIds}
                onJumpToSource={(card, preferredDomain) => void jumpToSource(card, preferredDomain)}
                onRefreshStudySet={syncStudyFromServer}
                onStudySetChanged={handleMindMapStudySetChanged}
                onSwitchStudySet={handleMindMapSwitchStudySet}
                onCreateStudySet={createStudySet}
                onOpenExport={handleMindMapOpenExport}
                onOpenAiGenerator={handleMindMapOpenAiGenerator}
                employees={employees}
                aiHighlightCardIds={aiHighlightCardIds}
                onAskAgentCards={handleAskAgentCards}
              />
            </div>
          )}
          {effectiveLayoutMode === 'coread' && (
            <div className="library-studio-map">
              <CoReadingCompanionPane
                workspace={workspace}
                active={active && effectiveLayoutMode === 'coread'}
                document={activeDoc}
                studySet={activeStudySet}
                activeCardId={activeCardId}
                anchor={coReadingAnchor}
                employees={employees}
                busyEmployeeIds={botBridge.busyEmployeeIds}
                tasks={botBridge.tasks}
                initialAction={coReadingInitialAction}
                onConsumeInitialAction={() => setCoReadingInitialAction(null)}
                onDispatchTask={async (input) => {
                  const created = await botBridge.dispatchTask(input)
                  const createdSetId = created.source.studySetId || created.appliedArtifacts?.studySetId
                  if (createdSetId) {
                    void callStudy('study.get', { setId: createdSetId })
                      .then((fresh: any) => {
                        if (!fresh?.id) return
                        if (!activeStudySetIdRef.current) {
                          activeStudySetIdRef.current = String(fresh.id)
                        }
                        if (commitStudySetIfActive(fresh, createdSetId) && created.appliedArtifacts?.sourceCardId) {
                          setActiveCardId(created.appliedArtifacts.sourceCardId)
                          setCoReadingAnchor((cur) =>
                            cur ? { ...cur, cardId: created.appliedArtifacts?.sourceCardId } : cur,
                          )
                        }
                        onDataChanged?.()
                      })
                      .catch(() => {})
                  }
                  return created
                }}
                onCancelTask={botBridge.cancelTask}
                onApplyTask={async (taskId) => {
                  const updated = await botBridge.applyTask(taskId)
                  if (updated) handleBotTaskCompleted(updated)
                  return updated
                }}
                onPinToMargin={isStudyMode ? handlePinToMargin : undefined}
                onLocateAnchor={(loc) => {
                  if (loc.cardId) setActiveCardId(loc.cardId)
                  if (typeof loc.page === 'number') {
                    setJumpTarget({
                      page: loc.page,
                      pageOffset: loc.pageOffset,
                      cardId: loc.cardId,
                      quote: loc.quote,
                      seq: Date.now(),
                    })
                  }
                }}
                onSwitchToMindMap={() => setLayoutMode(isStudyMode ? 'split' : 'reader')}
                onOpenBotChat={onOpenBotChat}
                onClearAnchor={() => setCoReadingAnchor(null)}
              />
            </div>
          )}
        </div>
        </StudyFlashcardsContext.Provider>
        </StudioErrorBoundary>
      )}

      {active &&
        flyBurst &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            key={flyBurst.id}
            className="nsp-fly-card"
            data-fly-excerpt="true"
            aria-hidden="true"
            style={{
              left: flyBurst.x,
              top: flyBurst.y,
              ['--fly-dx' as string]: `${Math.round(flyBurst.dx)}px`,
              ['--fly-dy' as string]: `${Math.round(flyBurst.dy)}px`,
              ['--fly-color' as string]: flyBurst.color,
            }}
          >
            <span className="nsp-fly-dot" />
            <span>{flyBurst.label}</span>
          </div>,
          libraryPortalRoot(stageRef.current),
        )}

      {active && accessOpen && !exportOpen && (
        <LibraryAccessDialog
          target="reader"
          workspace={workspace}
          initialResourceIds={accessResourceIds}
          onClose={() => setAccessOpen(false)}
          onSaved={() => onDataChanged?.()}
        />
      )}

      {active && exportOpen && activeStudySet && !accessOpen && (
        <StudyExportModal
          workspace={workspace}
          studySet={activeStudySet}
          activeDocument={activeDoc}
          selectedCardIds={
            selectedCardIds.length > 0
              ? selectedCardIds
              : activeCardId
                ? [activeCardId]
                : undefined
          }
          onClose={() => setExportOpen(false)}
          onExported={(msg) => setNotice(msg)}
        />
      )}
      {active && botComposer && (
        <LibraryBotComposerPopover
          request={botComposer}
          employees={employees}
          groups={botBridge.groups}
          busyEmployeeIds={botBridge.busyEmployeeIds}
          onDispatch={async (input) => {
            const created = await botBridge.dispatchTask(input)
            const createdSetId = created.source.studySetId || created.appliedArtifacts?.studySetId
            if (createdSetId && createdSetId !== activeStudySetIdRef.current) {
              void switchStudySet(createdSetId)
            }
            return created
          }}
          onOpenBotChat={onOpenBotChat}
          onClose={() => setBotComposer(null)}
        />
      )}
      {active && aiGeneratorTab && (
        <MindMapAiGeneratorPopover
          workspace={workspace}
          activeDocument={activeDoc}
          studySet={activeStudySet}
          employees={employees}
          busyEmployeeIds={botBridge.busyEmployeeIds}
          initialTab={aiGeneratorTab}
          onDispatch={async (input) => {
            const created = await botBridge.dispatchTask(input)
            const createdSetId = created.source.studySetId || created.appliedArtifacts?.studySetId
            if (createdSetId && createdSetId !== activeStudySetIdRef.current) {
              void switchStudySet(createdSetId)
            }
            return created
          }}
          onClose={() => setAiGeneratorTab(null)}
        />
      )}
      {active && channelTraceDrawer && (
        <ChannelPostDetail
          id={channelTraceDrawer.id}
          channelId={channelTraceDrawer.channelId}
          presentation="drawer"
          quote={
            channelTraceDrawer.quote
              ? { text: channelTraceDrawer.quote, offset: channelTraceDrawer.quoteOffset ?? 0 }
              : undefined
          }
          onClose={() => setChannelTraceDrawer(null)}
          onLocateInStream={() => {
            const snap = channelTraceDrawer
            setChannelTraceDrawer(null)
            void jumpToSource(
              {
                id: activeCardId ?? snap.id,
                trace: {
                  conversation: 'channel:' + snap.channelId,
                  messageId: snap.id,
                  ...(snap.quote ? { quote: snap.quote, quoteOffset: snap.quoteOffset ?? 0 } : {}),
                },
              },
              'chat',
            )
          }}
          onChanged={(post) => {
            if (!post) setChannelTraceDrawer(null)
          }}
          onAuthor={(sourceId) => {
            const chanId = channelTraceDrawer.channelId
            setChannelTraceDrawer(null)
            void api
              .call('view.open', {
                kind: 'messages',
                channelId: chanId,
                ...(sourceId ? { sourceId } : {}),
              })
              .catch(() => {})
          }}
        />
      )}
    </section>
  )
}
