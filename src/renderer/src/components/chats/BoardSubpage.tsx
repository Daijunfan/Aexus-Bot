import { pastedFiles, readNativeClipboardImage, stageComposerFile, type ChatsDraftFile } from './composer-attachments'
import { WebAiReplyDocument, WebAiRoundAttachment } from './WebAiRoundAttachment'
import { createPortal } from 'react-dom'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
} from 'react'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import type { ChatBoardQuickSlot, ChatComposerChoice, ChatInteractiveAction, ChatProviderId, ChatSkill, ChatSkillRef, ChatStatusSnapshot } from '../../../../shared/chats'
import {
  CHAT_BOARD_PRESETS,
  QUICK_DISPATCH_PROVIDER_IDS,
  formatProviderModeLabel,
  getProviderProfile,
  getProviderShortLabel,
  resolveSafeChatGptModel,
  supportsBoardTaskMode,
} from '../../../../shared/chats-capabilities'
import { skillAccentHex, skillMatchesQuery } from '../../../../shared/chats-skills'
import { translate as uiText, useI18n } from '../../i18n'
import { isImeComposing } from '../../utils/clientPlatform'
import { Icon } from '../Icon'
import { api } from '../../api'
import { MessageImages } from '../../chat/MessageImage'
import { MessageFile } from '../../chat/MessageAttachments'
import { useComposerHeight } from '../../chat/useComposerHeight'
import { useSelectionMotion } from '../../chat/useSelectionMotion'
import { useDialogFocus } from '../../office/useDialogFocus'
import { BoardEditorModal } from './BoardEditorModal'
import { BoardQuickLaunchModal, formatQuickSlotChip, quickSlotTotalCount } from './BoardQuickLaunchModal'
import { ChatsAccessModal } from './ChatsAccessModal'
import type { CategoryCandidate, ChatsCategory } from './ChatsCategories'
import type { BoardSidebarBridge, BoardSidebarSnapshot } from './chatsUnifiedBridge'
import { ChatSkillBadges, ChatSkillChips, skillToRef } from './ChatSkillBadges'
import { ChatsSkillModal, type ChatSkillModalDraft } from './ChatsSkillModal'
import { NativeComposerChips } from './NativeComposerPicker'
import { useChatSkills } from './useChatSkills'
import {
  BoardFocusModal,
  BoardPhotoLightbox,
  BoardSynthesisModal,
  BoardSynthesisPanel,
} from './BoardOverlays'
import { BoardTargetAvatar } from './BoardTargetAvatar'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import { WebAiMarkdown } from './WebAiMarkdown'
import {
  formatLocalizedChatError,
  isErrorAutoRecovered,
  loadDismissedErrorKeys,
  persistDismissedErrorKeys,
} from './chatErrorUtils'
import {
  CitationsBar,
  ImageGenLiveCard,
  InteractiveActionsBar,
  ResearchStateCard,
  ThinkingBlock,
  ToolCallCard,
} from './WebAiTranscript'
import {
  boardAccentHex,
  displayBoardName,
  formatBoardLatency,
  formatBoardLength,
  formatBoardMarkdown,
  useChatsBoard,
  type BoardDefinition,
  type BoardGridCols,
  type BoardPatch,
  type BoardQuotedRef,
  type BoardTarget,
  type BoardTargetStatus,
  type BoardTurn,
} from './useChatsBoard'
import '../../styles/native-composer.css'
import '../../styles/chats-board.css'

const INTERNAL_IMAGE_GEN_TOOL_RE = /image_gen|dalle|t2uay3k\.sj1|picture_v2|create_image|image_generation/i

function getWebPageZoom(): number {
  if (api.mode !== 'web' || typeof document === 'undefined') return 1
  const raw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-zoom') || '1')
  return Number.isFinite(raw) && raw > 0 ? raw : 1
}

export interface BoardSubpageProps {
  active: boolean
  viewActive?: boolean
  hideSidebar?: boolean
  bridgeRef?: MutableRefObject<BoardSidebarBridge | null>
  onSidebarSnapshot?: (snapshot: BoardSidebarSnapshot) => void
  onEnsureVisible?: () => void
  status: ChatStatusSnapshot | null
  groups: ChatGroupView[]
  theme?: 'light' | 'dark'
  sidebarCollapsed?: boolean
  onToggleSidebar?: (next?: boolean) => void
  onRefreshStatus: () => Promise<void>
  onOpenWebChat: (id: string) => void
  onOpenBotChat?: (groupId: string) => void
  category?: ChatsCategory
  onShowAll?: () => void
  onCatalog?: (items: CategoryCandidate[]) => void
  onOrganize?: (id: string) => void
  themeToggle?: ReactNode
}

const BOARD_PROMPT_PRESETS: ReadonlyArray<{ id: string; labelZh: string; labelEn: string; textZh: string; textEn: string }> = [
  {
    id: 'compare',
    labelZh: '对比优缺点',
    labelEn: 'Pros & Cons',
    textZh: '请从优缺点、适用场景与潜在坑点三个维度对比分析：',
    textEn: 'Compare the pros, cons, ideal use cases, and pitfalls of: ',
  },
  {
    id: 'code-review',
    labelZh: '代码评审',
    labelEn: 'Code Review',
    textZh: '请逐行评审以下方案/代码，指出 Bug、边界条件、性能瓶颈与改进建议：\n',
    textEn: 'Review the following design/code for bugs, edge cases, performance risks, and fixes:\n',
  },
  {
    id: 'five-points',
    labelZh: '提炼 5 要点',
    labelEn: 'Top 5 Points',
    textZh: '请用最精炼的 5 条核心结论回答，每条不超过两句话：',
    textEn: 'Answer in at most 5 concise, high-signal bullet points: ',
  },
  {
    id: 'critique',
    labelZh: '反向挑刺',
    labelEn: 'Red-Team Critique',
    textZh: '请扮演严格审稿人，专门找出以下观点的逻辑漏洞、隐含假设与反例：\n',
    textEn: 'Act as a strict reviewer and expose logical flaws, hidden assumptions, and counterexamples in:\n',
  },
]

function fileIconName(file: ChatsDraftFile): string {
  const lower = (file.name || '').toLowerCase()
  if (lower.endsWith('.pdf')) return 'file-pdf'
  if (/\.(?:ts|tsx|js|jsx|py|rs|go|java|cpp|c|h|sh|json|yaml|yml|css|html|sql)$/i.test(lower)) return 'file-code'
  if (/\.(?:md|txt|csv|log)$/i.test(lower)) return 'file-text'
  return 'file'
}

function statusLabel(status: BoardTargetStatus, isZh: boolean, statusText?: string, muted?: boolean): string {
  if (muted && status === 'idle') return isZh ? '已静音' : 'Muted'
  if (statusText === 'staggered_queue') return isZh ? '错峰排队中' : 'Staggered'
  if (statusText === 'delay_fallback_retry') return isZh ? '延迟兜底重试' : 'Delayed retry'
  if (status === 'streaming' && statusText === 'provider_reconnecting') return isZh ? '官网重连中' : 'Reconnecting'
  if (status === 'streaming' && statusText === 'provider_creating_image') return isZh ? '正在生图' : 'Creating image'
  if (status === 'streaming' && statusText === 'provider_delayed') return isZh ? '官网已收件' : 'Awaiting provider'
  if (status === 'streaming' && statusText === 'provider_document_preparing') return isZh ? '正在读取文档' : 'Reading document'
  if (status === 'streaming' && (statusText === 'waiting_reply' || statusText === 'Waiting for reply…')) return isZh ? '等待回复' : 'Waiting for reply'
  if (status === 'streaming' && (statusText === 'Starting…' || statusText === 'Preparing…')) return isZh ? '正在准备' : 'Preparing'
  if (status === 'streaming' && statusText === 'thinking') return isZh ? '思考中' : 'Thinking'
  if (status === 'streaming' && statusText && !/^\w+_\w+$/.test(statusText)) {
    const localized = uiText(statusText)
    if (!isZh && /[\u4e00-\u9fa5]/.test(localized)) return 'Streaming'
    return localized
  }
  switch (status) {
    case 'sending':
      return statusText === 'Retrying…' ? (isZh ? '重试中' : 'Retrying') : (isZh ? '发送中' : 'Sending')
    case 'streaming':
      return isZh ? '生成中' : 'Streaming'
    case 'done':
      return isZh ? '完成' : 'Done'
    case 'stopped':
      return isZh ? '已停止' : 'Stopped'
    case 'error':
      return isZh ? '失败' : 'Error'
    default:
      return isZh ? '就绪' : 'Idle'
  }
}

function openExternalUrl(url: string): void {
  try {
    window.open(url, '_blank', 'noopener,noreferrer')
  } catch {
    // ignore
  }
}

function renderHighlightedText(text: string, query: string): ReactNode {
  const q = query.trim()
  if (!q) return text
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'))
  if (parts.length <= 1) return text
  const lowerQ = q.toLowerCase()
  return parts.map((part, idx) =>
    part.toLowerCase() === lowerQ ? (
      <mark key={idx} className="chats-board-search-mark">
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

function busySkeletonCaption(status: BoardTargetStatus, statusText: string | undefined, isZh: boolean): string {
  if (statusText === 'staggered_queue') {
    return isZh ? '同厂商安全错峰排队中 (≥500ms)…' : 'Paced in same-vendor queue (≥500ms)…'
  }
  if (statusText === 'delay_fallback_retry') {
    return isZh ? '触发延迟兜底，自动重试中…' : 'Delay fallback triggered — retrying…'
  }
  if (status === 'sending') {
    if (statusText === 'Retrying…') return isZh ? '正在重试…' : 'Retrying…'
    return isZh ? '正在发送提问…' : 'Sending prompt…'
  }
  if (statusText === 'thinking') return isZh ? '思考中…' : 'Thinking…'
  if (statusText === 'provider_reconnecting') return isZh ? '官网重连中…' : 'Reconnecting…'
  if (statusText === 'provider_document_preparing') return isZh ? '正在读取文档…' : 'Reading document…'
  return isZh ? '等待回复…' : 'Waiting for reply…'
}

const BoardBusySkeleton = memo(function BoardBusySkeleton({
  status,
  statusText,
  isZh,
}: {
  status: BoardTargetStatus
  statusText?: string
  isZh: boolean
}) {
  const [startedAt] = useState(() => Date.now())
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const id = window.setInterval(() => {
      setElapsed(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    }, 1000)
    return () => window.clearInterval(id)
  }, [startedAt])

  const caption = busySkeletonCaption(status, statusText, isZh)
  return (
    <div className="chats-board-busy-skeleton" role="status" aria-live="polite" data-board-busy-skeleton="true">
      <div className="chats-board-busy-caption">
        <span className="chats-board-busy-dot" aria-hidden="true" />
        <span>{caption}</span>
        {elapsed > 0 && <span className="chats-board-busy-elapsed">{elapsed}s</span>}
      </div>
      <div className="chats-board-shimmer-bars" aria-hidden="true">
        <span className="chats-board-shimmer-bar" style={{ width: '88%' }} />
        <span className="chats-board-shimmer-bar" style={{ width: '72%' }} />
        <span className="chats-board-shimmer-bar" style={{ width: '48%' }} />
      </div>
    </div>
  )
})

const BoardCard = memo(function BoardCard({
  target,
  turns,
  totalTargetsCount,
  turnNumberById,
  fastestKeyByTurn,
  latestSharedTurnId,
  latestSharedTurnNum,
  latestSharedTurnTargetKeys,
  isZh,
  muted,
  boardStreaming = false,
  isTurnIsolated = false,
  modelsLoading = false,
  connected = true,
  providerReady = false,
  dismissedErrors,
  onDismissError,
  compactPrompt = false,
  searchQuery = '',
  confirmingResearchKey,
  triggeringActionKey,
  onRetry,
  onStop,
  onToggleMute,
  onToggleWinner,
  onQuoteReply,
  onCritiqueReply,
  onLoadModels,
  onSwitchModel,
  onRemove,
  onExpand,
  onImageClick,
  onOpenChat,
  onConfirmResearch,
  onTriggerAction,
  onDeleteTurn,
  highlighted = false,
  theme = 'light',
}: {
  target: BoardTarget
  turns: BoardTurn[]
  totalTargetsCount: number
  turnNumberById: Map<string, number>
  fastestKeyByTurn?: Map<string, string>
  latestSharedTurnId?: string
  latestSharedTurnNum?: number
  latestSharedTurnTargetKeys?: readonly string[]
  isZh: boolean
  highlighted?: boolean
  theme?: 'light' | 'dark'
  muted: boolean
  boardStreaming?: boolean
  isTurnIsolated?: boolean
  modelsLoading?: boolean
  connected?: boolean
  providerReady?: boolean
  dismissedErrors?: Set<string>
  onDismissError?: (key: string) => void
  compactPrompt?: boolean
  searchQuery?: string
  confirmingResearchKey: string | null
  triggeringActionKey: string | null
  onImageClick: (src: string, alt: string) => void
  onRetry: (targetKey: string, prompt: string, turnId: string) => void
  onStop: (targetKey: string, turnId?: string) => void
  onToggleMute: (targetKey: string) => void
  onToggleWinner?: (turnId: string, targetKey: string) => void
  onQuoteReply?: (target: BoardTarget, turn: BoardTurn, turnNum: number, text: string) => void
  onCritiqueReply?: (turnId: string, sourceKey: string) => void
  onLoadModels?: (characterId: string, providerId: string, refresh?: boolean) => Promise<unknown>
  onSwitchModel?: (characterId: string, modelId: string, modelLabel: string) => void
  onRemove?: (targetKey: string) => void
  onExpand: (targetKey: string) => void
  onOpenChat: (target: BoardTarget) => void
  onConfirmResearch: (targetKey: string, turnId: string) => void
  onTriggerAction: (targetKey: string, turnId: string, roundId: string, action: ChatInteractiveAction) => void
  onDeleteTurn: (turnId: string) => void
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const modelBtnRef = useRef<HTMLButtonElement>(null)
  const modelMenuRef = useRef<HTMLDivElement>(null)
  const lastTurnScrollSig = useRef<string>('')
  const pendingAutoFrameTurnRef = useRef<string | null>(null)
  const userScrolledRef = useRef(false)
  const [hasOverflowBelow, setHasOverflowBelow] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null)
  const [expandedPrompts, setExpandedPrompts] = useState<Record<string, boolean>>({})
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmDeleteTurnId, setConfirmDeleteTurnId] = useState<string | null>(null)
  const [modelMenuPos, setModelMenuPos] = useState<{ x: number; y: number } | null>(null)
  const [modelMenuError, setModelMenuError] = useState('')

  useEffect(() => {
    if (!menuOpen) {
      setConfirmDeleteTurnId(null)
      return
    }
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [menuOpen])

  useEffect(() => {
    if (!modelMenuPos) return
    const onPointerDown = (e: MouseEvent) => {
      const node = e.target as Node
      if (modelMenuRef.current?.contains(node) || modelBtnRef.current?.contains(node)) return
      setModelMenuPos(null)
    }
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setModelMenuPos(null)
      }
    }
    const onScroll = (e: Event) => {
      if (modelMenuRef.current && e.target instanceof Node && modelMenuRef.current.contains(e.target)) return
      setModelMenuPos(null)
    }
    const onDismiss = () => setModelMenuPos(null)
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onDismiss)
    }
  }, [modelMenuPos])

  const relevantTurns = useMemo(
    () =>
      turns
        .filter((turn) => target.key in turn.results)
        .map((turn) => ({ turn, result: turn.results[target.key] })),
    [target.key, turns],
  )

  const lastDoneTurnIdx = useMemo(() => {
    for (let i = relevantTurns.length - 1; i >= 0; i--) {
      const r = relevantTurns[i].result
      if (r.status === 'done' && r.text?.trim()) return i
    }
    return -1
  }, [relevantTurns])

  const latest = relevantTurns.length > 0 ? relevantTurns[relevantTurns.length - 1] : undefined
  const isLatestWinner = Boolean(latest && latest.turn.winnerKey === target.key)
  const latestDismissKey = latest ? `board:${latest.turn.id}:${target.key}` : ''
  const latestErrorSuppressed = Boolean(
    latest &&
      latest.result.status === 'error' &&
      (dismissedErrors?.has(latestDismissKey) ||
        (latest.result.error &&
          isErrorAutoRecovered({
            rawError: latest.result.error,
            hasBody: Boolean(latest.result.text?.trim()),
            status: latest.result.status,
            connected,
            providerReady,
            hasLaterDone: false,
          }))),
  )
  const currentStatus: BoardTargetStatus = latestErrorSuppressed
    ? latest?.result.text?.trim()
      ? 'done'
      : 'idle'
    : (latest?.result.status ?? 'idle')
  const isBusy = currentStatus === 'sending' || currentStatus === 'streaming'
  const showVendorPill = target.name.trim().toLowerCase() !== target.vendorLabel.trim().toLowerCase()
  const canSwitchModel = Boolean(
    target.kind === 'web' && target.supportsModelSwitch && onSwitchModel,
  )

  const syncOverflow = useCallback(() => {
    const el = bodyRef.current
    if (!el) return
    const overflowBelow = el.scrollHeight - el.clientHeight - el.scrollTop > 18
    setHasOverflowBelow((prev) => (prev === overflowBelow ? prev : overflowBelow))
  }, [])

  const markManualScroll = useCallback(() => {
    userScrolledRef.current = true
    pendingAutoFrameTurnRef.current = null
  }, [])

  // Smart Top-of-Turn Scroll:
  // - Single-turn: always stays at scrollTop=0 (line 1 never clipped, manual scroll never hijacked).
  // - Multi-turn: accurately frames the start of a newly added turn relative to bodyRef via
  //   getBoundingClientRect(), tracks it while growing from empty skeleton until its top reaches the
  //   top of the viewport (then locks so line 1 never scrolls away), and yields IMMEDIATELY on manual scroll!
  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    const sig = `${relevantTurns.length}:${latest?.turn.id ?? ''}`
    if (sig !== lastTurnScrollSig.current) {
      lastTurnScrollSig.current = sig
      userScrolledRef.current = false
      if (relevantTurns.length <= 1) {
        pendingAutoFrameTurnRef.current = null
        el.scrollTop = 0
      } else if (latest) {
        pendingAutoFrameTurnRef.current = latest.turn.id
      }
    }

    const frameTurnId = pendingAutoFrameTurnRef.current
    if (!frameTurnId || userScrolledRef.current || relevantTurns.length <= 1) {
      syncOverflow()
      return
    }

    const rafId = window.requestAnimationFrame(() => {
      const scroller = bodyRef.current
      if (!scroller || userScrolledRef.current || pendingAutoFrameTurnRef.current !== frameTurnId) return
      const turnEl = scroller.querySelector<HTMLElement>(`[data-board-turn="${frameTurnId}"]`)
      if (!turnEl) {
        syncOverflow()
        return
      }
      const zoom = getWebPageZoom()
      const turnTop = scroller.scrollTop + (turnEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / zoom
      const idealTop = Math.max(0, turnTop - 8)
      scroller.scrollTop = idealTop
      const reachedTop = scroller.scrollTop >= idealTop - 2
      if (reachedTop || !isBusy) {
        pendingAutoFrameTurnRef.current = null
      }
      syncOverflow()
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [relevantTurns.length, latest?.turn.id, latest?.result.text, latest?.result.thinkingText, latest?.result.status, isBusy, syncOverflow])

  useEffect(() => {
    const inner = innerRef.current
    const scroller = bodyRef.current
    if (!inner || !scroller || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      syncOverflow()
    })
    ro.observe(inner)
    ro.observe(scroller)
    return () => ro.disconnect()
  }, [syncOverflow])

  const handleCopy = useCallback(async () => {
    const text = latest?.result.text?.trim()
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      return
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }, [latest?.result.text])

  const handleCopyTurn = useCallback(async (turnId: string, text: string) => {
    if (!text.trim()) return
    try {
      await navigator.clipboard.writeText(text.trim())
      setCopiedTurnId(turnId)
      setTimeout(() => setCopiedTurnId((cur) => (cur === turnId ? null : cur)), 1400)
    } catch {
      // ignore
    }
  }, [])

  const handleRetry = useCallback(() => {
    if (!latest) return
    onRetry(target.key, latest.turn.prompt, latest.turn.id)
  }, [latest, onRetry, target.key])

  const requestCardModels = useCallback(
    (refresh = false) => {
      if (!onLoadModels) return
      setModelMenuError('')
      void onLoadModels(target.id, target.vendorId, refresh).catch((cause) => {
        setModelMenuError(cause instanceof Error ? cause.message : String(cause))
      })
    },
    [onLoadModels, target.id, target.vendorId],
  )

  const scrollToBottom = useCallback(() => {
    const el = bodyRef.current
    if (!el) return
    markManualScroll()
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [markManualScroll])

  const singleTurnEntry = relevantTurns.length === 1 ? relevantTurns[0] : undefined
  const singleTurnBusy = Boolean(
    singleTurnEntry && (singleTurnEntry.result.status === 'sending' || singleTurnEntry.result.status === 'streaming'),
  )
  const singleTurnErrorOnly = Boolean(
    singleTurnEntry &&
      !singleTurnEntry.result.text?.trim() &&
      (singleTurnEntry.result.status === 'error' || singleTurnEntry.result.status === 'stopped') &&
      Boolean(singleTurnEntry.result.error) &&
      !latestErrorSuppressed,
  )
  const showDockedSingleFooter = Boolean(singleTurnEntry && !singleTurnErrorOnly)
  const skippedLatestTargetedTurn = Boolean(
    !isTurnIsolated &&
      latestSharedTurnId &&
      latestSharedTurnTargetKeys &&
      latestSharedTurnTargetKeys.length < totalTargetsCount &&
      latest &&
      !latestSharedTurnTargetKeys.includes(target.key),
  )

  const renderTurnFooter = (
    turn: BoardTurn,
    result: BoardTurn['results'][string],
    turnNum: number,
    turnBusy: boolean,
    docked: boolean,
  ) => {
    const latencyLabel = formatBoardLatency(result.latencyMs)
    const lengthLabel = formatBoardLength(result.text, isZh)
    const isWinner = turn.winnerKey === target.key
    const isFastest = Boolean(result.status === 'done' && fastestKeyByTurn?.get(turn.id) === target.key)
    return (
      <div className={`chats-board-turn-footer ${docked ? 'chats-board-card-dock' : ''}`}>
        <div className="chats-board-turn-mini-actions">
          {result.text && (
            <button
              type="button"
              className={`chats-board-mini-icon-btn ${copiedTurnId === turn.id ? 'is-copied' : ''}`}
              title={copiedTurnId === turn.id ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制此轮回复' : 'Copy this turn')}
              aria-label={isZh ? '复制此轮回复' : 'Copy this turn'}
              onClick={() => void handleCopyTurn(turn.id, result.text)}
            >
              <Icon name={copiedTurnId === turn.id ? 'check' : 'copy'} />
            </button>
          )}
          {result.text && onToggleWinner && (
            <button
              type="button"
              className={`chats-board-mini-icon-btn ${isWinner ? 'is-winner-btn' : ''}`}
              data-board-card-star={`${target.key}:${turn.id}`}
              aria-pressed={isWinner}
              title={isWinner ? (isZh ? '已选为最佳 — 点击取消' : 'Best pick — click to unstar') : (isZh ? '标为本轮最佳回答' : 'Star as best answer')}
              aria-label={isZh ? '标为最佳回答' : 'Star as best answer'}
              onClick={() => onToggleWinner(turn.id, target.key)}
            >
              <Icon name={isWinner ? 'star-full' : 'star'} />
            </button>
          )}
          {result.text && onQuoteReply && (
            <button
              type="button"
              className="chats-board-mini-icon-btn"
              data-board-card-quote={`${target.key}:${turn.id}`}
              title={isZh ? '引用此回答到输入框继续追问' : 'Quote this reply into composer for follow-up'}
              aria-label={isZh ? '引用追问' : 'Quote for follow-up'}
              onClick={() => onQuoteReply(target, turn, turnNum, result.text)}
            >
              <Icon name="reply" />
            </button>
          )}
          {result.text && totalTargetsCount >= 2 && onCritiqueReply && !turnBusy && (
            <button
              type="button"
              className="chats-board-mini-icon-btn"
              data-board-card-critique={`${target.key}:${turn.id}`}
              disabled={boardStreaming}
              title={
                boardStreaming
                  ? isZh ? '等待当前生成完成后可发起评审' : 'Wait for active replies to finish'
                  : isZh ? '让本讨论板其他 AI 评审并挑刺此回答' : 'Have peer AIs fact-check & critique this answer'
              }
              aria-label={isZh ? '让其他 AI 评审挑刺' : 'Peer critique this answer'}
              onClick={() => onCritiqueReply(turn.id, target.key)}
            >
              <Icon name="git-compare" />
            </button>
          )}
          {!turnBusy && (
            <button
              type="button"
              className="chats-board-mini-icon-btn"
              title={isZh ? '重试此轮' : 'Retry this turn'}
              aria-label={isZh ? '重试此轮' : 'Retry this turn'}
              onClick={() => onRetry(target.key, turn.prompt, turn.id)}
            >
              <Icon name="refresh" />
            </button>
          )}
        </div>
        {docked && hasOverflowBelow && (
          <button
            type="button"
            className="chats-board-dock-more-btn"
            data-board-card-more={target.key}
            title={isZh ? '向下滚动查看更多内容' : 'Scroll down to read more'}
            aria-label={isZh ? '向下滚动查看更多内容' : 'Scroll down to read more'}
            onClick={scrollToBottom}
          >
            <Icon name="chevron-down" />
            <span>{isZh ? '更多' : 'More'}</span>
          </button>
        )}
        <div className="chats-board-telemetry">
          {isFastest && (
            <span className="chats-board-fastest-tag" title={isZh ? '本轮最快响应' : 'Fastest reply in this turn'}>
              <Icon name="zap" />
            </span>
          )}
          {result.status === 'done' && lengthLabel && (
            <span className="chats-board-metric">{lengthLabel}</span>
          )}
          {result.status === 'done' && latencyLabel && (
            <div className="chats-board-latency">{latencyLabel}</div>
          )}
        </div>
      </div>
    )
  }

  return (
    <article
      className={`chats-board-card ${muted ? 'is-muted' : ''} ${isLatestWinner ? 'is-winner' : ''} ${highlighted ? 'is-highlighted' : ''} ${skippedLatestTargetedTurn ? 'is-turn-unincluded' : ''}`}
      data-board-card={target.key}
      data-status={currentStatus}
      data-muted={muted ? 'true' : undefined}
      data-winner={isLatestWinner ? 'true' : undefined}
      data-turn-skipped={skippedLatestTargetedTurn ? 'true' : undefined}
      style={{ '--board-vendor-color': target.accentColor } as React.CSSProperties}
    >
      <header
        className="chats-board-card-header is-compact-stack"
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement | null)?.closest('button')) return
          onExpand(target.key)
        }}
      >
        <div className="chats-board-card-header-top">
          <div className="chats-board-card-identity">
            <BoardTargetAvatar target={target} status={currentStatus} />
            <div className="chats-board-card-copy">
              <div className="chats-board-card-name-row">
                <strong className="chats-board-card-name" title={target.name}>
                  {target.name}
                </strong>
                {isLatestWinner && (
                  <span className="chats-board-card-crown" title={isZh ? '本轮最佳回答' : 'Best pick for latest turn'}>
                    <Icon name="star-full" />
                  </span>
                )}
              </div>
              <div className="chats-board-card-meta-line">
                {showVendorPill && <span className="chats-board-vendor-text">{target.vendorLabel}</span>}
                {target.modeLabel && (
                  <span className="chats-board-mode-badge" data-board-card-mode={target.providerMode}>
                    {target.modeLabel}
                  </span>
                )}
                {canSwitchModel ? (() => {
                  const explicitModelLabel =
                    target.vendorId === 'claude' ? target.rawModel || target.model : target.model || target.rawModel
                  return (
                    <button
                      ref={modelBtnRef}
                      type="button"
                      className={`chats-board-card-model-btn ${modelMenuPos ? 'is-open' : ''}`}
                      data-board-card-model-btn={target.key}
                      data-model-default={!explicitModelLabel ? 'true' : undefined}
                      aria-haspopup="menu"
                      aria-expanded={Boolean(modelMenuPos)}
                      title={
                        explicitModelLabel
                          ? isZh
                            ? `当前模型：${explicitModelLabel}（点击切换）`
                            : `Model: ${explicitModelLabel} (click to switch)`
                          : isZh
                            ? '点击切换此 AI 的模型'
                            : 'Click to switch model for this AI'
                      }
                      onClick={(e) => {
                        e.stopPropagation()
                        if (modelMenuPos) {
                          setModelMenuPos(null)
                          return
                        }
                        const zoom = getWebPageZoom()
                        const rect = e.currentTarget.getBoundingClientRect()
                        const menuW = 224
                        const viewW = window.innerWidth / zoom
                        const viewH = window.innerHeight / zoom
                        const x = Math.min(rect.left / zoom, Math.max(8, viewW - menuW - 8))
                        const y = Math.min(rect.bottom / zoom + 4, Math.max(8, viewH - 260))
                        setModelMenuPos({ x, y })
                        if ((target.availableModels?.length ?? 0) === 0) {
                          requestCardModels(false)
                        }
                      }}
                    >
                      <span className="chats-board-card-model-label">
                        {explicitModelLabel || (isZh ? '模型' : 'Model')}
                      </span>
                      <Icon name="chevron-down" />
                    </button>
                  )
                })() : target.model ? (
                  <span className="chats-board-card-model" title={target.model}>
                    {target.model}
                  </span>
                ) : null}
                <span className={`chats-board-status-pill is-${muted && currentStatus === 'idle' ? 'muted' : currentStatus}`} role="status">
                  <span className="chats-board-status-dot" aria-hidden="true" />
                  <span>{statusLabel(currentStatus, isZh, latest?.result.statusText, muted)}</span>
                </span>
                {skippedLatestTargetedTurn && latestSharedTurnNum && (
                  <span
                    className="chats-board-skipped-turn-badge"
                    title={isZh ? `第 #${latestSharedTurnNum} 轮为定向提问，未发送给此 AI` : `Turn #${latestSharedTurnNum} was targeted to other AIs`}
                  >
                    {isZh ? `未参与 #${latestSharedTurnNum}` : `Skipped #${latestSharedTurnNum}`}
                  </span>
                )}
              </div>
            </div>
          </div>
          <div className="chats-board-card-actions" ref={menuRef}>
            {isBusy && (
              <button
                type="button"
                className="chats-board-icon-btn is-danger"
                data-board-card-stop={target.key}
                title={isZh ? '停止此 AI' : 'Stop this AI'}
                aria-label={isZh ? '停止此 AI' : 'Stop this AI'}
                onClick={() => onStop(target.key, latest?.turn.id)}
              >
                <Icon name="debug-stop" />
              </button>
            )}
            <button
              type="button"
              className={muted ? 'chats-board-pause-pill is-paused' : 'chats-board-icon-btn is-included'}
              data-board-card-mute={target.key}
              aria-pressed={muted}
              title={
                muted
                  ? isZh
                    ? '已暂停群发 — 点击恢复参与'
                    : 'Paused from broadcast — click to include'
                  : isZh
                    ? '已参与群发 — 点击暂停'
                    : 'Included in broadcast — click to pause'
              }
              aria-label={muted ? (isZh ? '恢复参与群发' : 'Include in broadcast') : (isZh ? '暂停参与群发' : 'Pause from broadcast')}
              onClick={() => onToggleMute(target.key)}
            >
              <Icon name={muted ? 'bell-slash' : 'bell'} />
              {muted && <span>{isZh ? '已暂停' : 'Paused'}</span>}
            </button>
            <button
              type="button"
              className="chats-board-icon-btn"
              data-board-card-expand={target.key}
              title={isZh ? '全屏精读 / 双栏对比' : 'Focus reader & split compare'}
              aria-label={isZh ? '全屏专注阅读' : 'Expand card'}
              onClick={() => onExpand(target.key)}
            >
              <Icon name="screen-full" />
            </button>
            <div className="chats-board-menu-wrap">
              <button
                type="button"
                className={`chats-board-icon-btn ${menuOpen ? 'is-active' : ''}`}
                data-board-card-menu={target.key}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title={isZh ? '更多操作' : 'More actions'}
                aria-label={isZh ? '更多操作' : 'More actions'}
                onClick={() => setMenuOpen((v) => !v)}
              >
                <Icon name="ellipsis" />
              </button>
              {menuOpen && (
                <div className="chats-board-dropdown-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="chats-board-dropdown-item"
                    data-board-card-open={target.key}
                    onClick={() => {
                      setMenuOpen(false)
                      onOpenChat(target)
                    }}
                  >
                    <Icon name="arrow-up-right" />
                    <span>{isZh ? '打开完整单聊' : 'Open full chat'}</span>
                  </button>
                  {latest?.result.text && (
                    <button
                      type="button"
                      role="menuitem"
                      className="chats-board-dropdown-item"
                      onClick={() => {
                        void handleCopy()
                        setMenuOpen(false)
                      }}
                    >
                      <Icon name={copied ? 'check' : 'copy'} />
                      <span>{copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制最新回复' : 'Copy latest')}</span>
                    </button>
                  )}
                  {latest && !isBusy && (
                    <button
                      type="button"
                      role="menuitem"
                      className="chats-board-dropdown-item"
                      onClick={() => {
                        setMenuOpen(false)
                        handleRetry()
                      }}
                    >
                      <Icon name="refresh" />
                      <span>{isZh ? '重试此 AI' : 'Retry'}</span>
                    </button>
                  )}
                  {(onRemove || (latest && !isBusy)) && (
                    <>
                      <div className="chats-board-dropdown-sep" role="separator" />
                      {latest && !isBusy && (
                        <button
                          type="button"
                          role="menuitem"
                          className={`chats-board-dropdown-item is-danger ${confirmDeleteTurnId === latest.turn.id ? 'is-confirming' : ''}`}
                          data-board-card-delete-turn={latest.turn.id}
                          onClick={(e) => {
                            e.stopPropagation()
                            if (confirmDeleteTurnId !== latest.turn.id) {
                              setConfirmDeleteTurnId(latest.turn.id)
                              return
                            }
                            setConfirmDeleteTurnId(null)
                            setMenuOpen(false)
                            onDeleteTurn(latest.turn.id)
                          }}
                        >
                          <Icon name={confirmDeleteTurnId === latest.turn.id ? 'check' : 'trash'} />
                          <span>
                            {confirmDeleteTurnId === latest.turn.id
                              ? isZh
                                ? '再次点击确认删除此轮'
                                : 'Click again to delete turn'
                              : isZh
                                ? '删除最新一轮记录'
                                : 'Delete latest turn'}
                          </span>
                        </button>
                      )}
                      {onRemove && (
                        <button
                          type="button"
                          role="menuitem"
                          className="chats-board-dropdown-item is-danger"
                          data-board-card-remove={target.key}
                          onClick={() => {
                            setMenuOpen(false)
                            onRemove(target.key)
                          }}
                        >
                          <Icon name="close" />
                          <span>{isZh ? '从此讨论板移除' : 'Remove from board'}</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {modelMenuPos &&
        canSwitchModel &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={modelMenuRef}
            className="chats-board-context-portal"
            data-theme={theme}
            style={{ left: modelMenuPos.x, top: modelMenuPos.y }}
          >
            <div className="chats-board-dropdown-menu is-context-menu is-model-menu" role="menu" data-board-model-menu={target.key}>
              <div className="chats-board-model-menu-head">
                <span>{isZh ? `${target.vendorLabel} 模型` : `${target.vendorLabel} Model`}</span>
                {onLoadModels && (
                  <button
                    type="button"
                    className="chats-board-mini-icon-btn"
                    disabled={modelsLoading}
                    title={isZh ? '刷新可用模型' : 'Refresh models'}
                    aria-label={isZh ? '刷新可用模型' : 'Refresh models'}
                    onClick={() => requestCardModels(true)}
                  >
                    <Icon name="refresh" />
                  </button>
                )}
              </div>
              {modelsLoading && !(target.availableModels?.length) ? (
                <div className="chats-board-model-menu-state">
                  <span>{isZh ? '正在读取模型列表…' : 'Loading models…'}</span>
                </div>
              ) : modelMenuError && !(target.availableModels?.length) ? (
                <div className="chats-board-model-menu-state is-error">
                  <span>{modelMenuError}</span>
                  <button type="button" className="chats-board-link-btn" onClick={() => requestCardModels(true)}>
                    {isZh ? '重试' : 'Retry'}
                  </button>
                </div>
              ) : !(target.availableModels?.length) ? (
                <div className="chats-board-model-menu-state">
                  <span>{isZh ? '暂无可切换模型' : 'No models available'}</span>
                </div>
              ) : (
                target.availableModels.map((opt) => {
                  const isSelected =
                    Boolean(target.rawModel && (opt.id === target.rawModel || opt.name === target.rawModel)) ||
                    Boolean(opt.selected && !target.rawModel)
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      className={`chats-board-dropdown-item ${isSelected ? 'is-selected-model' : ''}`}
                      onClick={() => {
                        setModelMenuPos(null)
                        onSwitchModel?.(target.id, opt.id, opt.name)
                      }}
                    >
                      <Icon name={isSelected ? 'check' : 'cpu'} />
                      <span className="chats-board-model-opt-name">{opt.name}</span>
                    </button>
                  )
                })
              )}
            </div>
          </div>,
          document.body,
        )}

      <div
        ref={bodyRef}
        className={`chats-board-card-body ${hasOverflowBelow ? 'has-overflow-below' : ''}`}
        onScroll={syncOverflow}
        onWheel={markManualScroll}
        onTouchStart={markManualScroll}
        onPointerDown={(e) => {
          const el = bodyRef.current
          if (el && e.clientX >= el.getBoundingClientRect().right - 16) markManualScroll()
        }}
      >
        <div ref={innerRef} className="chats-board-card-body-inner">
          {relevantTurns.length === 0 ? (
            <div className="chats-board-card-idle">
              <span>
                {isTurnIsolated
                  ? isZh ? '此轮未发给该 AI' : 'Not included in this turn'
                  : muted
                    ? isZh ? '已临时静音（点击右上角取消静音或用 @ 单独点名）' : 'Muted (unmute above or @mention to target)'
                    : isZh ? '等待广播提问…' : 'Ready for broadcast…'}
              </span>
            </div>
          ) : (
            relevantTurns.map(({ turn, result }, idx) => {
              const turnNum = turnNumberById.get(turn.id) ?? idx + 1
              const isTargetedTurn = totalTargetsCount > 1 && turn.targetKeys.length < totalTargetsCount
              const isSharedBroadcast = totalTargetsCount >= 2 && turn.targetKeys.length >= 2
              const collapseBroadcastPrompt =
                isSharedBroadcast && !turn.images?.length && !expandedPrompts[turn.id] && Boolean(turn.prompt)
              const hideRedundantSingleDivider =
                collapseBroadcastPrompt &&
                relevantTurns.length === 1 &&
                turn.id === latestSharedTurnId &&
                !isTargetedTurn &&
                !turn.appliedPrefix &&
                !turn.skills?.length &&
                !turn.quotedRef &&
                !turn.turnKind
              const turnBusy = result.status === 'sending' || result.status === 'streaming'
              const hasLaterDone = idx < lastDoneTurnIdx
              const dismissKey = `board:${turn.id}:${target.key}`
              const errorDismissed = Boolean(dismissedErrors?.has(dismissKey))
              const errorRecovered = Boolean(
                result.error &&
                  isErrorAutoRecovered({
                    rawError: result.error,
                    hasBody: Boolean(result.text?.trim()),
                    status: result.status,
                    connected,
                    providerReady,
                    hasLaterDone,
                  }),
              )
              if (
                !turnBusy &&
                !result.text?.trim() &&
                (result.status === 'error' || result.status === 'stopped') &&
                ((errorRecovered && hasLaterDone) || errorDismissed)
              ) {
                return null
              }
              const showTurnError = Boolean(
                (result.status === 'error' || result.status === 'stopped') &&
                  result.error &&
                  !errorRecovered &&
                  !errorDismissed,
              )
              const isPromptCompact =
                !collapseBroadcastPrompt && compactPrompt && !expandedPrompts[turn.id] && !turn.images?.length && Boolean(turn.prompt)
              const togglePromptExpand = () => {
                if (turn.images?.length) return
                setExpandedPrompts((prev) => ({ ...prev, [turn.id]: !prev[turn.id] }))
              }
              const visibleToolCalls = (result.toolCalls ?? []).filter(
                (call) => !INTERNAL_IMAGE_GEN_TOOL_RE.test(call.name || ''),
              )
              const cardRoundStatus = turnBusy
                ? 'streaming'
                : result.status === 'stopped'
                  ? 'interrupted'
                  : result.status === 'error'
                    ? 'error'
                    : 'done'
              const liveImageGen = turnBusy
                ? result.imageGen ?? (result.statusText === 'provider_creating_image' ? { status: 'generating' as const } : undefined)
                : undefined
              const showLiveImageGen = Boolean(
                liveImageGen && !(liveImageGen.status === 'done' && /!\[[^\]]*\]\(/.test(result.text || '')),
              )
              const isWinner = turn.winnerKey === target.key
              return (
                <div key={turn.id} className={`chats-board-turn ${isWinner ? 'is-winner-turn' : ''}`} data-board-turn={turn.id}>
                  {hideRedundantSingleDivider ? null : collapseBroadcastPrompt ? (
                    <button
                      type="button"
                      className="chats-board-turn-divider"
                      onClick={togglePromptExpand}
                      title={`${turn.prompt} (${isZh ? '点击展开此轮完整提问' : 'Click to expand prompt'})`}
                    >
                      <span className="chats-board-turn-num">#{turnNum}</span>
                      {turn.turnKind === 'peer-review' && (
                        <span className="chats-board-kind-pill">
                          <Icon name="git-compare" />
                          <span>{isZh ? '互审' : 'Peer Review'}</span>
                        </span>
                      )}
                      {turn.turnKind === 'critique' && (
                        <span className="chats-board-kind-pill">
                          <Icon name="git-compare" />
                          <span>{isZh ? '挑刺' : 'Critique'}</span>
                        </span>
                      )}
                      {isTargetedTurn && (
                        <span className="chats-board-targeted-badge">
                          {isZh ? '@点名' : '@Targeted'}
                        </span>
                      )}
                      {turn.quotedRef && (
                        <span className="chats-board-quote-ref-pill">
                          <Icon name="reply" />
                          <span>{turn.quotedRef.sourceName} #{turn.quotedRef.turnNum}</span>
                        </span>
                      )}
                      {turn.appliedPrefix && (
                        <span className="chats-board-turn-prefix-dot" title={turn.appliedPrefix} aria-hidden="true">
                          <Icon name="lightbulb" />
                        </span>
                      )}
                      {turn.prompt && (
                        <span className="chats-board-turn-divider-preview">
                          {renderHighlightedText(turn.prompt, searchQuery)}
                        </span>
                      )}
                      <span className="chats-board-turn-divider-rule" aria-hidden="true" />
                    </button>
                  ) : (
                    <div
                      className={`chats-board-turn-prompt${isPromptCompact ? ' is-compact' : ''}${(compactPrompt || isSharedBroadcast) && !turn.images?.length ? ' is-collapsible' : ''}`}
                      role={(compactPrompt || isSharedBroadcast) && !turn.images?.length ? 'button' : undefined}
                      tabIndex={(compactPrompt || isSharedBroadcast) && !turn.images?.length ? 0 : undefined}
                      onClick={(compactPrompt || isSharedBroadcast) && !turn.images?.length ? togglePromptExpand : undefined}
                      onKeyDown={
                        (compactPrompt || isSharedBroadcast) && !turn.images?.length
                          ? (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                togglePromptExpand()
                              }
                            }
                          : undefined
                      }
                      title={
                        isPromptCompact
                          ? `${turn.prompt} (${isZh ? '点击展开完整提问' : 'Click to expand'})`
                          : turn.appliedPrefix
                            ? `${turn.appliedPrefix}\n\n${turn.prompt}`
                            : turn.prompt
                      }
                    >
                      <span className="chats-board-turn-num">#{turnNum}</span>
                      {turn.turnKind === 'peer-review' && (
                        <span className="chats-board-kind-pill">
                          <Icon name="git-compare" />
                          <span>{isZh ? '互审' : 'Peer Review'}</span>
                        </span>
                      )}
                      {turn.turnKind === 'critique' && (
                        <span className="chats-board-kind-pill">
                          <Icon name="git-compare" />
                          <span>{isZh ? '挑刺' : 'Critique'}</span>
                        </span>
                      )}
                      {isTargetedTurn && (
                        <span className="chats-board-targeted-badge">
                          {isZh ? '@点名' : '@Targeted'}
                        </span>
                      )}
                      {turn.quotedRef && (
                        <span className="chats-board-quote-ref-pill">
                          <Icon name="reply" />
                          <span>{turn.quotedRef.sourceName} #{turn.quotedRef.turnNum}</span>
                        </span>
                      )}
                      {turn.appliedPrefix && (
                        <span className="chats-board-turn-prefix-dot" title={turn.appliedPrefix} aria-hidden="true">
                          <Icon name="lightbulb" />
                        </span>
                      )}
                      {Boolean(turn.skills?.length) && (
                        <ChatSkillBadges skills={turn.skills} isZh={isZh} compact theme={theme} />
                      )}
                      {turn.prompt && <span>{renderHighlightedText(turn.prompt, searchQuery)}</span>}
                      {!!turn.images?.length && (
                        <div className="chats-board-sent-images">
                          {target.kind === 'bot' && result.sentMessageId && result.uploadedImages ? (
                            <>
                              <MessageImages
                                group={target.id}
                                messageId={result.sentMessageId}
                                paths={turn.images.filter((f) => f.isImage).map((f) => result.uploadedImages?.[f.id]).filter((s): s is string => !!s)}
                              />
                              {turn.images
                                .filter((f) => !f.isImage)
                                .map((file) => (
                                  <span key={file.id} className="attachment-pill">
                                    <Icon name={fileIconName(file)} />
                                    <span>{file.name}</span>
                                  </span>
                                ))}
                            </>
                          ) : (
                            turn.images.map((file) =>
                              target.kind === 'web' && result.roundId ? (
                                <WebAiRoundAttachment
                                  key={file.id}
                                  id={target.id}
                                  roundId={result.roundId}
                                  file={file}
                                  isZh={isZh}
                                  onImageClick={onImageClick}
                                />
                              ) : (
                                <span key={file.id} className="attachment-pill">
                                  {file.preview ? <img src={file.preview} alt="" /> : <Icon name={fileIconName(file)} />}
                                  <span>{file.name}</span>
                                </span>
                              ),
                            )
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="chats-board-turn-reply">
                    {turnBusy &&
                      !result.text &&
                      !result.thinkingText &&
                      !visibleToolCalls.length &&
                      !showLiveImageGen && (
                        <BoardBusySkeleton status={result.status} statusText={result.statusText} isZh={isZh} />
                      )}
                    {result.thinkingText && (
                      <ThinkingBlock text={result.thinkingText} streaming={turnBusy && !result.text} isZh={isZh} />
                    )}
                    {visibleToolCalls.length > 0 && (
                      <ToolCallCard calls={visibleToolCalls} isZh={isZh} roundStatus={cardRoundStatus} />
                    )}
                    {target.kind === 'web' && result.researchState && (
                      <>
                        <ResearchStateCard
                          characterId={target.id}
                          state={result.researchState}
                          isZh={isZh}
                          confirming={confirmingResearchKey === `${turn.id}:${target.key}`}
                          onConfirm={() => onConfirmResearch(target.key, turn.id)}
                        />
                        {(result.researchState.stage === 'clarifying' || result.researchState.stage === 'plan_ready') && (
                          <button
                            type="button"
                            className="chats-research-btn is-secondary"
                            onClick={() => onOpenChat(target)}
                          >
                            <Icon name="comment-discussion" />
                            {isZh ? '打开单聊继续研究' : 'Continue research in chat'}
                          </button>
                        )}
                      </>
                    )}
                    {showLiveImageGen && liveImageGen && (
                      <ImageGenLiveCard
                        imageGen={liveImageGen}
                        isZh={isZh}
                        compact
                        onImageClick={onImageClick}
                      />
                    )}
                    {result.text && (
                      <WebAiMarkdown
                        text={result.text}
                        onImageClick={onImageClick}
                        streaming={result.status === 'streaming'}
                      />
                    )}
                    {target.kind === 'web' && result.roundId && !!result.interactiveActions?.length && (
                      <InteractiveActionsBar
                        characterId={target.id}
                        roundId={result.roundId}
                        actions={result.interactiveActions}
                        hasPlanReadyCard={result.researchState?.stage === 'plan_ready'}
                        busyKey={triggeringActionKey}
                        isZh={isZh}
                        onTrigger={(_cid, rid, action) => onTriggerAction(target.key, turn.id, rid, action)}
                      />
                    )}
                    {!!result.citations?.length && (
                      <CitationsBar citations={result.citations} isZh={isZh} onOpen={openExternalUrl} />
                    )}
                    {target.kind === 'web' && result.roundId && !!result.replyDocuments?.length && (
                      <div className="chats-reply-documents">
                        {result.replyDocuments.map((file) => (
                          <WebAiReplyDocument key={file.id} id={target.id} roundId={result.roundId!} file={file} isZh={isZh} />
                        ))}
                      </div>
                    )}
                    {target.kind === 'bot' && !!result.attachments?.length && (
                      <>
                        <MessageImages
                          group={target.id}
                          messageId={result.replyMessageId}
                          paths={result.attachments.filter((file) => file.kind === 'image').map((file) => file.path)}
                        />
                        {result.attachments
                          .filter((file) => file.kind === 'file')
                          .map((file) => (
                            <MessageFile
                              key={file.path}
                              conversation={'group:' + target.id}
                              file={file}
                              messageId={result.replyMessageId}
                            />
                          ))}
                      </>
                    )}
                    {showTurnError && (
                      <div className="chats-board-error-banner" role="alert">
                        <div className="chats-board-error-head">
                          <Icon name="warning" />
                          <span className="chats-board-error-text">
                            {formatLocalizedChatError(result.error, isZh, target.vendorLabel || target.name)}
                          </span>
                          {onDismissError && (
                            <button
                              type="button"
                              className="chats-board-error-dismiss"
                              data-board-dismiss-error="true"
                              title={isZh ? '关闭提示' : 'Dismiss'}
                              aria-label={isZh ? '关闭提示' : 'Dismiss'}
                              onClick={() => onDismissError(dismissKey)}
                            >
                              <Icon name="close" />
                            </button>
                          )}
                        </div>
                        <div className="chats-board-error-ops">
                          <button type="button" className="chats-board-inline-btn" onClick={() => onRetry(target.key, turn.prompt, turn.id)}>
                            {isZh ? '重试' : 'Retry'}
                          </button>
                          <button type="button" className="chats-board-inline-btn" onClick={() => onOpenChat(target)}>
                            {isZh ? '去单聊' : 'Open chat'}
                          </button>
                        </div>
                      </div>
                    )}
                    {!showDockedSingleFooter && !(showTurnError && !result.text?.trim()) && renderTurnFooter(turn, result, turnNum, turnBusy, false)}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
      {showDockedSingleFooter && singleTurnEntry &&
        renderTurnFooter(
          singleTurnEntry.turn,
          singleTurnEntry.result,
          turnNumberById.get(singleTurnEntry.turn.id) ?? 1,
          singleTurnBusy,
          true,
        )}
      {!showDockedSingleFooter && hasOverflowBelow && (
        <button
          type="button"
          className="chats-board-scroll-more-bar"
          title={isZh ? '滚动查看更多内容' : 'Scroll to read more'}
          aria-label={isZh ? '滚动查看更多内容' : 'Scroll to read more'}
          onClick={scrollToBottom}
        >
          <Icon name="chevron-down" />
          <span>{isZh ? '更多' : 'More'}</span>
        </button>
      )}
    </article>
  )
})

export const BoardSubpage = memo(function BoardSubpage({
  active,
  viewActive,
  hideSidebar = false,
  bridgeRef,
  onSidebarSnapshot,
  onEnsureVisible,
  status,
  groups,
  theme = 'light',
  sidebarCollapsed = false,
  onToggleSidebar,
  onRefreshStatus,
  onOpenWebChat,
  onOpenBotChat,
  category,
  onShowAll,
  onCatalog,
  onOrganize,
  themeToggle,
}: BoardSubpageProps) {
  const catalogActive = viewActive ?? active
  const { language } = useI18n()
  const isZh = language === 'zh-CN'

  const {
    boards,
    activeBoard,
    webTargets,
    botTargets,
    allTargets,
    selectedTargets,
    enabledTargets,
    mutedKeySet,
    sameVendorGroups,
    targetsByKey,
    activeTurns,
    activeSynthesis,
    isStreaming,
    streamingBoardIds,
    turnCountsByBoard,
    catalogError,
    historyLoaded,
    triggeringActionKey,
    confirmingResearchKey,
    loadCharacters,
    refreshBoards,
    ensureBoardPersisted,
    createBoard,
    updateBoard,
    duplicateBoard,
    togglePinBoard,
    toggleMuteTarget,
    deleteBoard,
    selectBoard,
    sendPrompt,
    quickLaunchSend,
    applyBoardModeKind,
    toggleBoardTool,
    toggleTurnWinner,
    critiqueTarget,
    peerReviewTurn,
    retryTarget,
    retryFailed,
    stopTarget,
    stopAll,
    clearTurns,
    deleteTurn,
    newChatAll,
    loadingModelsForId,
    fetchTargetModels,
    setTargetModel,
    confirmTargetResearch,
    triggerTargetAction,
    synthesizeTurn,
    stopSynthesis,
    clearSynthesis,
  } = useChatsBoard(catalogActive, status, groups)

  const [client] = useState(() => (api.mode === 'web' ? sessionStorage.getItem('aexus-bot-client') : 'desktop'))
  const draftKey = `aexus.board-draft:${client}:${activeBoard.id}`
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const prompt = drafts[draftKey] ?? localStorage.getItem(draftKey) ?? ''
  const setPrompt = useCallback(
    (value: string) => {
      setDrafts((prev) => ({ ...prev, [draftKey]: value }))
      try {
        if (value) localStorage.setItem(draftKey, value)
        else localStorage.removeItem(draftKey)
      } catch {
        // ignore
      }
    },
    [draftKey],
  )
  const imageStorageKey = 'aexus.board-images:' + client
  const [boardImages, setBoardImages] = useState<Record<string, ChatsDraftFile[]>>(() => {
    try {
      return JSON.parse(localStorage.getItem(imageStorageKey) || '{}') || {}
    } catch {
      return {}
    }
  })
  const imageDrafts = useRef(boardImages)
  const attachments = boardImages[activeBoard.id] ?? []
  const updateAttachments = useCallback(
    (boardId: string, change: (files: ChatsDraftFile[]) => ChatsDraftFile[]) => {
      const next = { ...imageDrafts.current, [boardId]: change(imageDrafts.current[boardId] ?? []) }
      if (!next[boardId].length) delete next[boardId]
      imageDrafts.current = next
      setBoardImages(next)
      try {
        localStorage.setItem(imageStorageKey, JSON.stringify(next))
      } catch {
        // ignore
      }
    },
    [imageStorageKey],
  )
  const fileInput = useRef<HTMLInputElement>(null)
  const pendingUploads = useRef<Record<string, number>>({})
  const [uploadCounts, setUploadCounts] = useState<Record<string, number>>({})
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({})
  const [dragActive, setDragActive] = useState(false)
  const uploadingFiles = Boolean(uploadCounts[activeBoard.id])

  const addFiles = async (files: File[]) => {
    const boardId = activeBoard.id
    if (!files.length || (!selectedTargets.length && configuredSlotTotal === 0)) return
    if (selectedTargets.length > 0 && !shouldSpawnOnSend && selectedTargets.every((t) => t.transport === 'mac_ax')) {
      setUploadErrors((previous) => ({
        ...previous,
        [boardId]: isZh
          ? 'Mac 无障碍模式仅支持纯文字，请切换到原生/扩展会话后再添加附件。'
          : 'Mac Accessibility mode is text-only. Switch targets to native/extension sessions to attach files.',
      }))
      return
    }
    pendingUploads.current[boardId] = (pendingUploads.current[boardId] || 0) + 1
    setUploadCounts({ ...pendingUploads.current })
    setUploadErrors((previous) => ({ ...previous, [boardId]: '' }))
    try {
      for (const file of files) {
        const staged = await stageComposerFile(file)
        updateAttachments(boardId, (list) => [...list, staged])
      }
    } catch (cause) {
      setUploadErrors((previous) => ({ ...previous, [boardId]: (cause as Error).message }))
    } finally {
      pendingUploads.current[boardId]--
      setUploadCounts({ ...pendingUploads.current })
    }
  }

  const [photo, setPhoto] = useState<{ src: string; alt: string } | null>(null)
  const openPhoto = useCallback((src: string, alt: string) => setPhoto({ src, alt }), [])
  useDialogFocus('[data-board-photo]', Boolean(photo))
  useEffect(() => {
    if (!photo) return
    const dismiss = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setPhoto(null)
      }
    }
    window.addEventListener('keydown', dismiss, true)
    return () => window.removeEventListener('keydown', dismiss, true)
  }, [photo])

  const [boardSearch, setBoardSearch] = useState('')
  const [boardsSectionOpen, setBoardsSectionOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('aexus.board.sidebar.boardsOpen') !== '0'
    } catch {
      return true
    }
  })
  const [sessionsSectionOpen, setSessionsSectionOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem('aexus.board.sidebar.sessionsOpen') !== '0'
    } catch {
      return true
    }
  })
  const toggleBoardsSection = useCallback(() => {
    setBoardsSectionOpen((prev) => {
      const next = !prev
      try {
        localStorage.setItem('aexus.board.sidebar.boardsOpen', next ? '1' : '0')
      } catch {
        // ignore storage errors
      }
      return next
    })
  }, [])
  const toggleSessionsSection = useCallback(() => {
    setSessionsSectionOpen((prev) => {
      const next = !prev
      try {
        localStorage.setItem('aexus.board.sidebar.sessionsOpen', next ? '1' : '0')
      } catch {
        // ignore storage errors
      }
      return next
    })
  }, [])
  const [turnSearchOpen, setTurnSearchOpen] = useState(false)
  const [turnSearch, setTurnSearch] = useState('')
  const turnSearchInputRef = useRef<HTMLInputElement>(null)
  const [prefixEnabled, setPrefixEnabled] = useState(true)
  const [mentionedKeys, setMentionedKeys] = useState<string[]>([])
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0)
  const [slashPickerOpen, setSlashPickerOpen] = useState(false)
  const [slashQuery, setSlashQuery] = useState('')
  const [slashActiveIdx, setSlashActiveIdx] = useState(0)
  const [cloudAtChoices, setCloudAtChoices] = useState<Array<ChatComposerChoice & { providerLabel?: string }>>([])
  const [composerSelections, setComposerSelections] = useState<ChatComposerChoice[]>([])
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [forceFreshNextSend, setForceFreshNextSend] = useState(false)
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null)
  const [synthModalOpen, setSynthModalOpen] = useState(false)
  const [focusState, setFocusState] = useState<{ targetKey: string; split?: boolean; compareKey?: string | null } | null>(null)
  const [quotedRef, setQuotedRef] = useState<BoardQuotedRef | null>(null)
  const [focusedTurnId, setFocusedTurnId] = useState<string | null>(null)
  const [toast, setToast] = useState<string>('')
  const [editorState, setEditorState] = useState<{ mode: 'create' } | { mode: 'edit'; boardId: string } | null>(null)
  const [accessModalBoard, setAccessModalBoard] = useState<{ id: string; name: string } | null>(null)
  const { skills: localSkills, saveSkill, deleteSkill } = useChatSkills(active)
  const [selectedSkills, setSelectedSkills] = useState<ChatSkillRef[]>([])
  const [skillModalState, setSkillModalState] = useState<{ mode: 'browse' | 'create'; skillId?: string | null; initialDraft?: ChatSkillModalDraft | null } | null>(null)
  const [quickLaunchSlots, setQuickLaunchSlots] = useState<ChatBoardQuickSlot[]>([])
  const [quickLaunchOpen, setQuickLaunchOpen] = useState(false)
  const [quickModalDraftSlots, setQuickModalDraftSlots] = useState<ChatBoardQuickSlot[]>([])
  const [quickLaunching, setQuickLaunching] = useState(false)
  const boardDefaultSlots = useMemo(() => activeBoard.defaultSlots ?? [], [activeBoard.defaultSlots])
  const effectiveSlots = useMemo(
    () => (quickLaunchSlots.length > 0 ? quickLaunchSlots : boardDefaultSlots),
    [boardDefaultSlots, quickLaunchSlots],
  )
  useEffect(() => {
    if (quickLaunchOpen) {
      setQuickModalDraftSlots(effectiveSlots.map((s) => ({ ...s })))
    }
    // Only seed modal draft when opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickLaunchOpen])
  const chatGptEffortLabel = useMemo(() => {
    const cgptSlot = effectiveSlots.find((s) => s.providerId === 'chatgpt')
    const rawEffort = (cgptSlot?.effort || 'extra_high').toLowerCase().replace(/_/g, ' ').trim()
    if (rawEffort === 'extra high') return 'Extra High'
    if (rawEffort === 'high') return isZh ? '高推理' : 'High'
    if (rawEffort === 'medium') return isZh ? '中推理' : 'Medium'
    if (rawEffort === 'instant' || rawEffort === 'low') return isZh ? '快速' : 'Instant'
    return cgptSlot?.effort || 'Extra High'
  }, [effectiveSlots, isZh])
  const quickLaunchTotal = useMemo(() => quickSlotTotalCount(quickLaunchSlots), [quickLaunchSlots])
  const configuredSlotTotal = useMemo(() => quickSlotTotalCount(effectiveSlots), [effectiveSlots])
  const hasTaskModeProviders = useMemo(() => {
    if (effectiveSlots.some((s) => supportsBoardTaskMode(s.providerId))) return true
    return selectedTargets.some((t) => t.kind === 'web' && supportsBoardTaskMode(t.vendorId as ChatProviderId))
  }, [effectiveSlots, selectedTargets])
  const boardModeKind: 'chat' | 'task' = useMemo(() => {
    const taskCapableSlots = effectiveSlots.filter((s) => supportsBoardTaskMode(s.providerId))
    if (taskCapableSlots.length > 0) {
      return taskCapableSlots.some((s) => s.mode === 'task' || s.mode === 'work' || s.mode === 'builder') ? 'task' : 'chat'
    }
    const taskCapableTargets = selectedTargets.filter((t) => t.kind === 'web' && supportsBoardTaskMode(t.vendorId as ChatProviderId))
    if (taskCapableTargets.length > 0) {
      return taskCapableTargets.some((t) => t.providerMode === 'task' || t.providerMode === 'builder') ? 'task' : 'chat'
    }
    return 'chat'
  }, [effectiveSlots, selectedTargets])
  const hasChatGptInBoard = useMemo(
    () =>
      effectiveSlots.some((s) => s.providerId === 'chatgpt') ||
      selectedTargets.some((t) => t.kind === 'web' && t.vendorId === 'chatgpt'),
    [effectiveSlots, selectedTargets],
  )
  const shouldSpawnOnSend = useMemo(
    () =>
      quickLaunchTotal > 0 ||
      (configuredSlotTotal > 0 && (selectedTargets.length === 0 || Boolean(activeBoard.freshPerSend) || forceFreshNextSend)),
    [activeBoard.freshPerSend, configuredSlotTotal, forceFreshNextSend, quickLaunchTotal, selectedTargets.length],
  )
  const attachBoardSkill = useCallback((skill: ChatSkill) => {
    const ref = skillToRef(skill)
    setSelectedSkills((prev) =>
      prev.some((s) => s.slug.toLowerCase() === ref.slug.toLowerCase()) ? prev : [...prev, ref].slice(0, 10),
    )
  }, [])
  const removeBoardSkill = useCallback((skill: ChatSkillRef) => {
    setSelectedSkills((prev) => prev.filter((s) => s.slug.toLowerCase() !== skill.slug.toLowerCase()))
  }, [])
  const attachCloudSelection = useCallback((choice: ChatComposerChoice) => {
    const key = `${choice.trigger}:${choice.kind}:${choice.label.toLowerCase()}`
    setComposerSelections((prev) =>
      prev.some((s) => `${s.trigger}:${s.kind}:${s.label.toLowerCase()}` === key) ? prev : [...prev, choice].slice(0, 8),
    )
  }, [])
  const removeCloudSelection = useCallback((choice: ChatComposerChoice) => {
    const key = `${choice.trigger}:${choice.kind}:${choice.label.toLowerCase()}`
    setComposerSelections((prev) => prev.filter((s) => `${s.trigger}:${s.kind}:${s.label.toLowerCase()}` !== key))
  }, [])
  const [boardMenuOpen, setBoardMenuOpen] = useState(false)
  const [confirmToolbarAction, setConfirmToolbarAction] = useState<'clear' | 'new-chat' | null>(null)
  const [confirmDeleteBoardId, setConfirmDeleteBoardId] = useState<string | null>(null)
  const [narrowDrawerOpen, setNarrowDrawerOpen] = useState(false)
  const [dirContextMenu, setDirContextMenu] = useState<{ boardId: string; x: number; y: number } | null>(null)
  const [sharedPromptExpanded, setSharedPromptExpanded] = useState(false)
  const [dismissedErrorKeys, setDismissedErrorKeys] = useState<Set<string>>(() => loadDismissedErrorKeys())
  const handleDismissBoardError = useCallback((key: string) => {
    setDismissedErrorKeys((prev) => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      persistDismissedErrorKeys(next)
      return next
    })
  }, [])
  const boardConnected = Boolean(
    status?.nativeWebViewAvailable ||
      status?.extensionConnected ||
      ['fixture', 'live_devtools', 'headless_snapshot'].includes(status?.relayMode ?? ''),
  )
  const isTargetProviderReady = useCallback(
    (target: BoardTarget): boolean => {
      if (target.kind === 'bot') return true
      const nativeEntry = status?.nativeAuth?.[target.vendorId]
      if (nativeEntry) return nativeEntry.authenticated === true
      const prov = status?.providers.find((p) => p.id === target.vendorId)
      return prov?.status === 'ready'
    },
    [status],
  )
  const dirContextMenuRef = useRef<HTMLDivElement>(null)
  const boardMenuRef = useRef<HTMLDivElement>(null)
  const mentionPopoverRef = useRef<HTMLDivElement>(null)
  const slashPopoverRef = useRef<HTMLDivElement>(null)
  const presetsPopoverRef = useRef<HTMLDivElement>(null)
  const highlightTimerRef = useRef<number | null>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  useComposerHeight(composerRef, prompt, active, activeBoard.id)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2200)
  }, [])

  useEffect(() => {
    setPrefixEnabled(true)
    setMentionedKeys([])
    setSelectedSkills([])
    setComposerSelections([])
    setQuickLaunchSlots([])
    setForceFreshNextSend(false)
    setMentionPickerOpen(false)
    setSlashPickerOpen(false)
    setPresetsOpen(false)
    setTurnSearch('')
    setTurnSearchOpen(false)
    setBoardMenuOpen(false)
    setConfirmToolbarAction(null)
    setConfirmDeleteBoardId(null)
    setDirContextMenu(null)
    setSharedPromptExpanded(false)
    setQuotedRef(null)
    setFocusedTurnId(null)
  }, [activeBoard.id])

  useEffect(() => {
    if (!catalogActive) setDirContextMenu(null)
  }, [catalogActive])

  useEffect(() => {
    if (!dirContextMenu) return
    const onPointerDown = (e: MouseEvent) => {
      if (dirContextMenuRef.current && !dirContextMenuRef.current.contains(e.target as Node)) {
        setDirContextMenu(null)
      }
    }
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        setDirContextMenu(null)
      }
    }
    const onScroll = (e: Event) => {
      if (dirContextMenuRef.current && e.target instanceof Node && dirContextMenuRef.current.contains(e.target)) return
      setDirContextMenu(null)
    }
    const onDismiss = () => setDirContextMenu(null)
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('blur', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('blur', onDismiss)
    }
  }, [dirContextMenu])

  useEffect(() => {
    if (!boardMenuOpen) {
      setConfirmToolbarAction(null)
      return
    }
    const onPointerDown = (e: MouseEvent) => {
      if (boardMenuRef.current && !boardMenuRef.current.contains(e.target as Node)) {
        setBoardMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [boardMenuOpen])

  useEffect(() => {
    if (!mentionPickerOpen && !slashPickerOpen && !presetsOpen) return
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (
        mentionPopoverRef.current?.contains(target) ||
        slashPopoverRef.current?.contains(target) ||
        presetsPopoverRef.current?.contains(target) ||
        composerRef.current?.contains(target) ||
        target?.closest('[data-board-mention-btn="true"], [data-board-slash-btn="true"], [data-board-presets-btn="true"]')
      ) {
        return
      }
      setMentionPickerOpen(false)
      setSlashPickerOpen(false)
      setPresetsOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [mentionPickerOpen, presetsOpen, slashPickerOpen])

  // Load cached cloud-native @ apps/connectors from BOTH spawned targets AND configured fresh-spawn slot providers!
  useEffect(() => {
    if (!mentionPickerOpen) return
    const webReps = new Map<string, BoardTarget>()
    for (const t of selectedTargets) {
      if (t.kind === 'web' && !webReps.has(t.vendorId)) webReps.set(t.vendorId, t)
    }
    const providerIds = new Map<ChatProviderId, string>()
    for (const [vid, target] of webReps.entries()) {
      providerIds.set(vid as ChatProviderId, target.vendorLabel)
    }
    for (const slot of effectiveSlots) {
      if (!providerIds.has(slot.providerId)) {
        const prof = getProviderProfile(slot.providerId)
        providerIds.set(slot.providerId, getProviderShortLabel(prof, isZh))
      }
    }
    if (providerIds.size === 0) {
      setCloudAtChoices([])
      return
    }
    let cancelled = false
    void Promise.allSettled(
      [...providerIds.entries()].map(async ([pid, vendorLabel]) => {
        const out: Array<ChatComposerChoice & { providerLabel?: string }> = []
        const rep = webReps.get(pid)
        if (rep) {
          const raw = await api
            .call<ChatComposerChoice[] | { choices?: ChatComposerChoice[] }>('chats.composer-options', {
              id: rep.id,
              trigger: '@',
            })
            .catch(() => [])
          const list = Array.isArray(raw) ? raw : (raw?.choices ?? [])
          for (const c of list) out.push({ ...c, providerLabel: vendorLabel })
        }
        const connRes = await api
          .call<{ connectors?: Array<{ id: string; name: string; label?: string; description?: string; kind?: string }> }>('chats.connectors', {
            providerId: pid,
            ...(rep ? { characterId: rep.id } : {}),
          })
          .catch(() => null)
        for (const item of connRes?.connectors ?? []) {
          const rawLabel = (item.name || item.label || item.id || '').trim()
          if (!rawLabel) continue
          const displayLabel =
            pid === 'chatgpt' || pid === 'gemini'
              ? item.id === 'djf-mac'
                ? 'djf_mac'
                : item.id === 'djf-GPU'
                  ? 'djf_gpu'
                  : rawLabel
              : rawLabel
          out.push({
            trigger: '@',
            query: '',
            label: displayLabel,
            description: item.description,
            kind: item.kind === 'plugin' ? 'skill' : 'app',
            origin: 'apps-menu',
            providerLabel: vendorLabel,
          })
        }
        return out
      }),
    ).then((results) => {
      if (cancelled) return
      const byCompact = new Map<string, ChatComposerChoice & { providerLabel?: string }>()
      for (const item of results) {
        if (item.status !== 'fulfilled') continue
        for (const choice of item.value) {
          const compact = choice.label.toLowerCase().replace(/[-_\s]+/g, '')
          const k = `${choice.kind}:${compact}`
          const existing = byCompact.get(k)
          if (!existing) {
            byCompact.set(k, choice)
          } else if (choice.providerLabel && existing.providerLabel && !existing.providerLabel.includes(choice.providerLabel)) {
            byCompact.set(k, { ...existing, providerLabel: `${existing.providerLabel} · ${choice.providerLabel}` })
          }
        }
      }
      setCloudAtChoices([...byCompact.values()].slice(0, 28))
    })
    return () => {
      cancelled = true
    }
  }, [effectiveSlots, isZh, mentionPickerOpen, selectedTargets])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!confirmToolbarAction) return
    const timer = window.setTimeout(() => setConfirmToolbarAction(null), 3500)
    return () => window.clearTimeout(timer)
  }, [confirmToolbarAction])

  useEffect(() => {
    if (!confirmDeleteBoardId) return
    const timer = window.setTimeout(() => setConfirmDeleteBoardId(null), 3500)
    return () => window.clearTimeout(timer)
  }, [confirmDeleteBoardId])

  // Keyboard shortcuts while Board is active
  useEffect(() => {
    if (!active) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setTurnSearchOpen(true)
        requestAnimationFrame(() => turnSearchInputRef.current?.focus())
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey) {
        const digitMap: Record<string, BoardGridCols> = {
          Digit0: 'auto',
          Digit1: '1',
          Digit2: '2',
          Digit3: '3',
          '0': 'auto',
          '1': '1',
          '2': '2',
          '3': '3',
          ')': 'auto',
          '!': '1',
          '@': '2',
          '#': '3',
        }
        const nextCols = digitMap[e.code] ?? digitMap[e.key]
        if (!nextCols) return
        const target = e.target as HTMLElement | null
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
        e.preventDefault()
        updateBoard(activeBoard.id, { columns: nextCols })
      } else if (e.key === 'Escape') {
        if (boardMenuOpen) setBoardMenuOpen(false)
        else if (slashPickerOpen) setSlashPickerOpen(false)
        else if (mentionPickerOpen) setMentionPickerOpen(false)
        else if (presetsOpen) setPresetsOpen(false)
        else if (turnSearchOpen) {
          setTurnSearch('')
          setTurnSearchOpen(false)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, activeBoard.id, boardMenuOpen, mentionPickerOpen, presetsOpen, slashPickerOpen, turnSearchOpen, updateBoard])

  const cols: BoardGridCols = activeBoard.columns ?? 'auto'
  const columnSwitch = useRef<HTMLDivElement>(null)
  useSelectionMotion(columnSwitch, '[aria-pressed="true"]', cols)
  const activeAccentHex = boardAccentHex(activeBoard.accent)

  const sortedBoards = useMemo(() => {
    return [...boards].sort((a, b) => {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
      if (pinDiff) return pinDiff
      return a.createdAt - b.createdAt
    })
  }, [boards])

  useEffect(() => {
    if (!onCatalog) return
    onCatalog(
      sortedBoards.map((board) => {
        const count = board.targetKeys.filter((key) => targetsByKey.has(key)).length
        const slotCount = quickSlotTotalCount(board.defaultSlots ?? [])
        const displayCount = count > 0 ? count : slotCount
        const accent = boardAccentHex(board.accent)
        return {
          id: board.id,
          kind: 'board' as const,
          title: displayBoardName(board, isZh),
          description:
            displayCount > 0
              ? isZh
                ? `讨论板 · ${displayCount} 个 AI`
                : `Board · ${displayCount} ${displayCount === 1 ? 'AI' : 'AIs'}`
              : isZh
                ? '讨论板 · 暂未配置'
                : 'Board · Empty',
          avatar: (
            <span
              className="chats-board-cat-avatar"
              style={{
                background: `color-mix(in srgb, ${accent} 16%, transparent)`,
                color: accent,
              }}
            >
              <Icon name="layout" />
            </span>
          ),
        }
      }),
    )
  }, [isZh, onCatalog, sortedBoards, targetsByKey])

  const filteredBoards = useMemo(() => {
    const members = category ? new Set(category.members) : undefined
    const q = boardSearch.trim().toLowerCase()
    return sortedBoards.filter((board) => {
      if (members && !members.has(board.id)) return false
      if (!q) return true
      if (board.name.toLowerCase().includes(q)) return true
      if (board.description?.toLowerCase().includes(q)) return true
      if (board.systemPrefix?.toLowerCase().includes(q)) return true
      return board.targetKeys.some((key) => {
        const target = targetsByKey.get(key)
        return target
          ? target.name.toLowerCase().includes(q) || target.vendorLabel.toLowerCase().includes(q)
          : false
      })
    })
  }, [boardSearch, category, sortedBoards, targetsByKey])

  const matchSidebarTarget = useCallback((t: BoardTarget, q: string) => {
    return (
      t.name.toLowerCase().includes(q) ||
      t.vendorLabel.toLowerCase().includes(q) ||
      (t.model || '').toLowerCase().includes(q) ||
      (t.rawModel || '').toLowerCase().includes(q) ||
      (t.modeLabel || '').toLowerCase().includes(q) ||
      (t.character?.accountId || '').toLowerCase().includes(q)
    )
  }, [])

  const sidebarSelectedTargets = useMemo(() => {
    const q = boardSearch.trim().toLowerCase()
    if (!q) return selectedTargets
    const matched = selectedTargets.filter((t) => matchSidebarTarget(t, q))
    return matched.length > 0 ? matched : selectedTargets
  }, [boardSearch, matchSidebarTarget, selectedTargets])

  const filteredTurns = useMemo(() => {
    const q = turnSearch.trim().toLowerCase()
    if (!q) return activeTurns
    return activeTurns.filter((turn) => {
      if (turn.prompt.toLowerCase().includes(q)) return true
      return Object.values(turn.results).some(
        (r) => r.text.toLowerCase().includes(q) || (r.thinkingText || '').toLowerCase().includes(q),
      )
    })
  }, [activeTurns, turnSearch])

  // Highlight matching terms inside card reply text using the native CSS Custom Highlight API
  useEffect(() => {
    const cssHighlights = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights
    const HighlightCtor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    if (!cssHighlights || !HighlightCtor) return
    const q = turnSearch.trim().toLowerCase()
    const root = gridRef.current
    if (!q || !root) {
      cssHighlights.delete('board-search')
      return
    }
    const ranges: Range[] = []
    const replyNodes = root.querySelectorAll('.chats-board-turn-reply')
    replyNodes.forEach((replyEl) => {
      const walker = document.createTreeWalker(replyEl, NodeFilter.SHOW_TEXT)
      let node = walker.nextNode()
      while (node) {
        const value = node.nodeValue || ''
        const lower = value.toLowerCase()
        let idx = lower.indexOf(q)
        while (idx !== -1 && ranges.length < 300) {
          const range = document.createRange()
          range.setStart(node, idx)
          range.setEnd(node, idx + q.length)
          ranges.push(range)
          idx = lower.indexOf(q, idx + q.length)
        }
        node = walker.nextNode()
      }
    })
    if (ranges.length > 0) {
      cssHighlights.set('board-search', new HighlightCtor(...ranges))
    } else {
      cssHighlights.delete('board-search')
    }
    return () => {
      cssHighlights.delete('board-search')
    }
  }, [filteredTurns, turnSearch])

  const turnNumberById = useMemo(() => {
    const map = new Map<string, number>()
    activeTurns.forEach((turn, idx) => map.set(turn.id, idx + 1))
    return map
  }, [activeTurns])

  const fastestKeyByTurn = useMemo(() => {
    const map = new Map<string, string>()
    for (const turn of activeTurns) {
      let bestKey = ''
      let bestMs = Number.POSITIVE_INFINITY
      let doneCount = 0
      for (const key of turn.targetKeys) {
        const res = turn.results[key]
        if (res?.status === 'done' && typeof res.latencyMs === 'number' && res.latencyMs > 0) {
          doneCount += 1
          if (res.latencyMs < bestMs) {
            bestMs = res.latencyMs
            bestKey = key
          }
        }
      }
      if (doneCount >= 2 && bestKey) map.set(turn.id, bestKey)
    }
    return map
  }, [activeTurns])

  const displayedTurns = useMemo(() => {
    if (!focusedTurnId || turnSearch.trim()) return filteredTurns
    const match = filteredTurns.find((t) => t.id === focusedTurnId)
    return match ? [match] : filteredTurns
  }, [filteredTurns, focusedTurnId, turnSearch])

  const latestTurn = activeTurns.length > 0 ? activeTurns[activeTurns.length - 1] : undefined
  const latestSharedTurn = useMemo(() => {
    if (selectedTargets.length < 2) return undefined
    if (focusedTurnId && !turnSearch.trim()) {
      const exact = filteredTurns.find((t) => t.id === focusedTurnId)
      if (exact) return exact
    }
    for (let i = filteredTurns.length - 1; i >= 0; i -= 1) {
      if (filteredTurns[i].targetKeys.length >= 2) return filteredTurns[i]
    }
    return undefined
  }, [filteredTurns, focusedTurnId, selectedTargets.length, turnSearch])

  const sharedTurnReadyKeys = useMemo(() => {
    if (!latestSharedTurn) return []
    return latestSharedTurn.targetKeys.filter((k) => Boolean(latestSharedTurn.results[k]?.text?.trim()))
  }, [latestSharedTurn])

  const sharedTurnWinnerTarget = useMemo(
    () => (latestSharedTurn?.winnerKey ? targetsByKey.get(latestSharedTurn.winnerKey) : undefined),
    [latestSharedTurn?.winnerKey, targetsByKey],
  )

  const sharedTurnIndexInFiltered = useMemo(
    () => (latestSharedTurn ? filteredTurns.findIndex((t) => t.id === latestSharedTurn.id) : -1),
    [filteredTurns, latestSharedTurn],
  )

  useEffect(() => {
    setSharedPromptExpanded(false)
  }, [latestSharedTurn?.id])
  const latestProgress = useMemo(() => {
    if (!latestTurn) return null
    const values = Object.values(latestTurn.results)
    const total = values.length
    const done = values.filter((r) => r.status === 'done').length
    const failed = values.filter((r) => r.status === 'error' || r.status === 'stopped').length
    const busy = values.filter((r) => r.status === 'sending' || r.status === 'streaming').length
    const completedText = values.filter((r) => Boolean(r.text?.trim())).length
    return { total, done, failed, busy, completedText }
  }, [latestTurn])

  const effectiveSendTargets = useMemo(() => {
    if (mentionedKeys.length > 0) {
      return mentionedKeys.map((k) => targetsByKey.get(k)).filter((t): t is BoardTarget => Boolean(t))
    }
    return enabledTargets
  }, [enabledTargets, mentionedKeys, targetsByKey])

  const mentionCandidates = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase()
    return selectedTargets.filter((t) => {
      if (mentionedKeys.includes(t.key)) return false
      if (!q) return true
      return t.name.toLowerCase().includes(q) || t.vendorLabel.toLowerCase().includes(q)
    })
  }, [mentionQuery, mentionedKeys, selectedTargets])

  const skillMentionCandidates = useMemo(() => {
    const picked = new Set(selectedSkills.map((s) => s.slug.toLowerCase()))
    return localSkills.filter((skill) => !picked.has(skill.slug.toLowerCase()) && skillMatchesQuery(skill, mentionQuery))
  }, [localSkills, mentionQuery, selectedSkills])

  const cloudMentionCandidates = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase()
    const qCompact = q.replace(/[-_\s]+/g, '')
    const picked = new Set(
      composerSelections.map((c) => `${c.trigger}:${c.kind}:${c.label.toLowerCase().replace(/[-_\s]+/g, '')}`),
    )
    return cloudAtChoices.filter((c) => {
      const labelLow = c.label.toLowerCase()
      const labelCompact = labelLow.replace(/[-_\s]+/g, '')
      if (picked.has(`${c.trigger}:${c.kind}:${labelCompact}`)) return false
      if (!q) return true
      return (
        labelLow.includes(q) ||
        labelCompact.includes(qCompact) ||
        (c.description || '').toLowerCase().includes(q) ||
        (c.providerLabel || '').toLowerCase().includes(q)
      )
    })
  }, [cloudAtChoices, composerSelections, mentionQuery])

  type BoardMentionOption =
    | { kind: 'skill'; key: string; skill: ChatSkill }
    | { kind: 'cloud'; key: string; choice: ChatComposerChoice & { providerLabel?: string } }
    | { kind: 'target'; key: string; target: BoardTarget }

  const flatMentionOptions = useMemo<BoardMentionOption[]>(() => {
    const list: BoardMentionOption[] = []
    for (const skill of skillMentionCandidates) list.push({ kind: 'skill', key: `skill:${skill.id}`, skill })
    for (const choice of cloudMentionCandidates) {
      list.push({ kind: 'cloud', key: `cloud:${choice.kind}:${choice.label}`, choice })
    }
    for (const target of mentionCandidates) list.push({ kind: 'target', key: `target:${target.key}`, target })
    return list
  }, [cloudMentionCandidates, mentionCandidates, skillMentionCandidates])

  useEffect(() => {
    setMentionActiveIdx(0)
  }, [mentionQuery, mentionPickerOpen])

  type BoardSlashCommand = {
    id: string
    command: string
    label: string
    description: string
    icon: string
    badge?: string
    run: (cleanPrompt: string) => void
  }

  const handleApplyBoardModeKind = useCallback(
    (kind: 'chat' | 'task') => {
      if (quickLaunchSlots.length > 0) {
        setQuickLaunchSlots((prev) =>
          prev.map((slot) => ({
            ...slot,
            mode:
              slot.providerId === 'chatgpt'
                ? 'chat'
                : kind === 'task'
                  ? slot.providerId === 'gemini' || slot.providerId === 'fixture'
                    ? 'task'
                    : slot.providerId === 'grok'
                      ? 'builder'
                      : 'chat'
                  : 'chat',
          })),
        )
      }
      void applyBoardModeKind(kind)
      showToast(
        kind === 'task'
          ? hasChatGptInBoard
            ? isZh
              ? '已切换任务模式（Gemini/Grok 任务，ChatGPT 保持聊天模式）'
              : 'Switched to Task mode (ChatGPT stays in Chat mode)'
            : isZh
              ? '已切换为任务模式'
              : 'Switched to Task mode'
          : isZh
            ? '已切换为聊天模式'
            : 'Switched to Chat mode',
      )
    },
    [applyBoardModeKind, hasChatGptInBoard, isZh, quickLaunchSlots.length, showToast],
  )

  const handleToggleBoardToolCmd = useCallback(
    (toolId: string, labelZh: string, labelEn: string) => {
      void toggleBoardTool(toolId).then((enabled) => {
        if (quickLaunchSlots.length > 0) {
          setQuickLaunchSlots((prev) =>
            prev.map((slot) => {
              const cur = new Set(slot.tools ?? [])
              if (enabled) cur.add(toolId)
              else cur.delete(toolId)
              return { ...slot, tools: [...cur] }
            }),
          )
        }
        showToast(
          enabled
            ? isZh
              ? `已开启「${labelZh}」`
              : `Enabled ${labelEn}`
            : isZh
              ? `已关闭「${labelZh}」`
              : `Disabled ${labelEn}`,
        )
      })
    },
    [isZh, quickLaunchSlots.length, showToast, toggleBoardTool],
  )

  const boardSlashCommands = useMemo<BoardSlashCommand[]>(() => {
    const q = slashQuery.trim().toLowerCase()
    const base: BoardSlashCommand[] = [
      {
        id: 'chat',
        command: '/chat',
        label: isZh ? '聊天模式' : 'Chat Mode',
        description: isZh ? '全部成员切为标准聊天模式' : 'Switch all slots to standard Chat mode',
        icon: 'comment-discussion',
        badge: boardModeKind === 'chat' ? (isZh ? '当前' : 'Active') : undefined,
        run: () => handleApplyBoardModeKind('chat'),
      },
      {
        id: 'task',
        command: '/task',
        label: isZh ? '任务模式 (Work)' : 'Task / Work Mode',
        description: isZh ? 'Gemini 切任务模式、Grok 切 Builder（ChatGPT 保持聊天）' : 'Gemini Task + Grok Builder (ChatGPT stays Chat)',
        icon: 'checklist',
        badge: boardModeKind === 'task' ? (isZh ? '当前' : 'Active') : undefined,
        run: () => handleApplyBoardModeKind('task'),
      },
      {
        id: 'fresh',
        command: '/fresh',
        label: isZh ? '新开全新对话' : 'Spawn Fresh Batch',
        description: isZh ? '下一条消息按配置重新新建一组干净会话' : 'Spawn a fresh set of web chats on the next send',
        icon: 'sparkle',
        badge: forceFreshNextSend || activeBoard.freshPerSend ? (isZh ? '已开启' : 'Armed') : undefined,
        run: () => {
          setForceFreshNextSend((v) => {
            const next = !v
            showToast(
              next
                ? isZh
                  ? '下条消息将重新新建一组全新会话'
                  : 'Next send will spawn a brand-new set of chats'
                : isZh
                  ? '已取消单次新开，将继续在当前新建会话中追问'
                  : 'Will continue on current spawned chats',
            )
            return next
          })
        },
      },
      {
        id: 'config',
        command: '/config',
        label: isZh ? '修改群发配置' : 'Configure Slots',
        description: isZh ? '调整厂商、并发数、聊天/任务模式、模型与推理强度' : 'Edit providers, counts, modes, models & effort',
        icon: 'sliders',
        run: () => setEditorState({ mode: 'edit', boardId: activeBoard.id }),
      },
      {
        id: 'search',
        command: '/search',
        label: isZh ? '联网搜索' : 'Web Search',
        description: isZh ? '为兼容会话切换联网搜索能力' : 'Toggle live web search across compatible slots',
        icon: 'globe',
        run: () => handleToggleBoardToolCmd('web_search', '联网搜索', 'Web Search'),
      },
      {
        id: 'research',
        command: '/research',
        label: isZh ? '深度研究' : 'Deep Research',
        description: isZh ? '切换深度研究模式' : 'Toggle Deep Research across compatible slots',
        icon: 'search-fuzzy',
        run: () => handleToggleBoardToolCmd('deep_research', '深度研究', 'Deep Research'),
      },
      {
        id: 'think',
        command: '/think',
        label: isZh ? '深度思考' : 'Deep Think',
        description: isZh ? '切换深度推理思考模式' : 'Toggle Deep Think reasoning',
        icon: 'lightbulb',
        run: () => handleToggleBoardToolCmd('think', '深度思考', 'Deep Think'),
      },
      {
        id: 'image',
        command: '/image',
        label: isZh ? '图像生成' : 'Image Gen',
        description: isZh ? '切换网页端图像生成工具' : 'Toggle image generation tool',
        icon: 'file-media',
        run: () => handleToggleBoardToolCmd('image', '图像生成', 'Image Gen'),
      },
      {
        id: 'canvas',
        command: '/canvas',
        label: isZh ? '画布协作' : 'Canvas',
        description: isZh ? '切换 Canvas 画布模式' : 'Toggle Canvas mode',
        icon: 'layout',
        run: () => handleToggleBoardToolCmd('canvas', '画布协作', 'Canvas'),
      },
      {
        id: 'temp',
        command: '/temp',
        label: isZh ? '临时无痕对话' : 'Temp Chat',
        description: isZh ? '切换临时无痕会话（不写入官网历史）' : 'Toggle incognito Temp Chat mode',
        icon: 'eye-closed',
        run: () => handleToggleBoardToolCmd('temp_chat', '临时无痕对话', 'Temp Chat'),
      },
      ...BOARD_PROMPT_PRESETS.map((preset) => ({
        id: `tpl-${preset.id}`,
        command: `/${preset.id === 'code-review' ? 'review' : preset.id === 'five-points' ? 'points' : preset.id}`,
        label: isZh ? preset.labelZh : preset.labelEn,
        description: isZh ? preset.textZh.trim() : preset.textEn.trim(),
        icon: 'notebook',
        run: (cleanPrompt: string) => {
          const snippet = isZh ? preset.textZh : preset.textEn
          setPrompt(cleanPrompt.trim() ? `${snippet}${cleanPrompt.trim()}` : snippet)
        },
      })),
      ...(isStreaming
        ? [
            {
              id: 'stop',
              command: '/stop',
              label: isZh ? '停止全部生成' : 'Stop All',
              description: isZh ? '立即中止本板所有正在生成的回复' : 'Stop every active generation on this Board',
              icon: 'debug-stop',
              run: () => void stopAll(),
            },
          ]
        : []),
      ...(activeTurns.length > 0 && !isStreaming
        ? [
            {
              id: 'clear',
              command: '/clear',
              label: isZh ? '清空本板记录' : 'Clear History',
              description: isZh ? '清空当前讨论板的对比记录' : 'Clear turns from this Board',
              icon: 'clear-all',
              run: () => {
                clearTurns()
                showToast(isZh ? '已清空讨论板记录' : 'Cleared board history')
              },
            },
          ]
        : []),
    ]
    if (!q) return base
    return base.filter(
      (item) =>
        item.command.slice(1).includes(q) ||
        item.id.includes(q) ||
        (item.id === 'task' && ('work'.includes(q) || '任务'.includes(q))) ||
        (item.id === 'chat' && '聊天'.includes(q)) ||
        (item.id === 'fresh' && ('new'.includes(q) || '新开'.includes(q))) ||
        (item.id === 'config' && ('slots'.includes(q) || '配置'.includes(q))) ||
        item.label.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q),
    )
  }, [
    activeBoard.freshPerSend,
    activeBoard.id,
    activeTurns.length,
    boardModeKind,
    clearTurns,
    forceFreshNextSend,
    handleApplyBoardModeKind,
    handleToggleBoardToolCmd,
    isStreaming,
    isZh,
    setPrompt,
    showToast,
    slashQuery,
    stopAll,
  ])

  useEffect(() => {
    setSlashActiveIdx(0)
  }, [slashQuery, slashPickerOpen])

  const editingBoard = useMemo<BoardDefinition | undefined>(() => {
    if (!editorState || editorState.mode !== 'edit') return undefined
    return boards.find((b) => b.id === editorState.boardId)
  }, [boards, editorState])

  const focusedTarget = useMemo(
    () => (focusState?.targetKey ? targetsByKey.get(focusState.targetKey) : undefined),
    [focusState?.targetKey, targetsByKey],
  )

  const handleOpenSplitCompare = useCallback(() => {
    if (selectedTargets.length < 2) return
    const fallbackWinnerKey = [...activeTurns].reverse().find((t) => t.winnerKey && targetsByKey.has(t.winnerKey))?.winnerKey ?? null
    const primaryKey =
      (latestSharedTurn?.winnerKey && targetsByKey.has(latestSharedTurn.winnerKey) ? latestSharedTurn.winnerKey : null) ??
      fallbackWinnerKey ??
      sharedTurnReadyKeys[0] ??
      selectedTargets[0]?.key
    const secondaryKey =
      sharedTurnReadyKeys.find((k) => k !== primaryKey) ??
      selectedTargets.find((t) => t.key !== primaryKey)?.key ??
      null
    if (primaryKey) {
      setFocusState({ targetKey: primaryKey, split: true, compareKey: secondaryKey })
    }
  }, [activeTurns, latestSharedTurn?.winnerKey, selectedTargets, sharedTurnReadyKeys, targetsByKey])

  const handleQuoteReply = useCallback(
    (target: BoardTarget, turn: BoardTurn, turnNum: number, text: string) => {
      const clean = text.trim()
      if (!clean) return
      const plainExcerpt = clean
        .replace(/[`*_~#>]+/g, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 96)
      setQuotedRef({
        sourceKey: target.key,
        sourceName: target.name,
        sourceVendor: target.vendorLabel,
        turnId: turn.id,
        turnNum,
        excerpt: plainExcerpt,
        fullText: clean,
        intent: 'build',
      })
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
    },
    [],
  )

  const handleCritiqueReply = useCallback(
    (turnId: string, sourceKey: string) => {
      if (isStreaming) {
        showToast(isZh ? '请先等待当前回答生成完成' : 'Wait for active replies to finish first')
        return
      }
      const source = targetsByKey.get(sourceKey)
      setFocusedTurnId(null)
      void critiqueTarget(turnId, sourceKey, isZh).then((res) => {
        if (res.ok && source) {
          showToast(
            isZh
              ? `已派发其他 AI 评审并挑刺「${source.name}」的回答`
              : `Dispatched peer AIs to critique ${source.name}'s answer`,
          )
        } else if (!res.ok && res.reason === 'peers_muted') {
          showToast(
            isZh
              ? '其他成员均已暂停，请先取消静音至少一位其他 AI 再发起评审'
              : 'All peer AIs are paused — unmute at least one peer to run critique',
          )
        } else if (!res.ok && res.reason === 'no_peers') {
          showToast(isZh ? '至少需要 2 位 AI 成员才能互相评审' : 'Add at least 2 AI members to run peer critique')
        }
      })
    },
    [critiqueTarget, isStreaming, isZh, showToast, targetsByKey],
  )

  const handlePeerReview = useCallback(
    (turnId: string) => {
      if (isStreaming) {
        showToast(isZh ? '请先等待当前回答生成完成' : 'Wait for active replies to finish first')
        return
      }
      setFocusedTurnId(null)
      void peerReviewTurn(turnId, isZh).then((res) => {
        if (res.ok) {
          showToast(
            isZh
              ? '已发起多模型互审：各 AI 将交叉挑刺并给出升级结论'
              : 'Started cross-AI peer review round',
          )
        } else if (res.reason === 'all_muted') {
          showToast(isZh ? '当前所有成员均已暂停，请先取消静音再互审' : 'All members are paused — unmute at least one AI first')
        } else {
          showToast(isZh ? '至少需要 2 份有效回答才能发起多模型互审' : 'Need at least 2 completed answers to run peer review')
        }
      })
    },
    [isStreaming, isZh, peerReviewTurn, showToast],
  )

  const handleSwitchTargetModel = useCallback(
    (characterId: string, modelId: string, modelLabel: string) => {
      void setTargetModel(characterId, modelId)
        .then(() => {
          showToast(isZh ? `已切换模型为 ${modelLabel}` : `Switched model to ${modelLabel}`)
        })
        .catch((cause) => {
          showToast((cause as Error).message || (isZh ? '切换模型失败' : 'Model switch failed'))
        })
    },
    [isZh, setTargetModel, showToast],
  )

  const [launchpadMoreProviders, setLaunchpadMoreProviders] = useState(false)

  const toggleLaunchpadProviderSlot = useCallback(
    (providerId: ChatProviderId) => {
      const current = quickLaunchSlots.length > 0 ? quickLaunchSlots : boardDefaultSlots
      const hasAny = current.some((s) => s.providerId === providerId)
      const cgptModels = status?.providers.find((p) => p.id === 'chatgpt')?.models
      const next = hasAny
        ? current.filter((s) => s.providerId !== providerId)
        : [
            ...current,
            providerId === 'chatgpt'
              ? {
                  providerId,
                  mode: 'chat',
                  count: 1,
                  model: resolveSafeChatGptModel(cgptModels),
                  effort: 'extra_high',
                }
              : { providerId, mode: 'chat', count: 1 },
          ]
      setQuickLaunchSlots(next)
      updateBoard(activeBoard.id, { defaultSlots: next })
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
    },
    [activeBoard.id, boardDefaultSlots, quickLaunchSlots, status?.providers, updateBoard],
  )

  const applyLaunchpadPreset = useCallback(
    (presetId: string) => {
      const preset = CHAT_BOARD_PRESETS.find((p) => p.id === presetId)
      if (!preset) return
      const cgptModels = status?.providers.find((p) => p.id === 'chatgpt')?.models
      const nextSlots: ChatBoardQuickSlot[] = preset.slots.map((s) => ({
        ...s,
        ...(s.providerId === 'chatgpt'
          ? {
              mode: 'chat',
              model: s.model || resolveSafeChatGptModel(cgptModels),
              effort: s.effort || 'extra_high',
            }
          : {}),
      }))
      setQuickLaunchSlots(nextSlots)
      updateBoard(activeBoard.id, { defaultSlots: nextSlots, accent: preset.accent })
      showToast(
        isZh
          ? `已配置「${preset.nameZh}」，直接输入提问一键新建并发送`
          : `Armed "${preset.nameEn}" — type below to spawn & send`,
      )
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
    },
    [activeBoard.id, isZh, showToast, status?.providers, updateBoard],
  )

  const handleOpenChat = useCallback(
    (target: BoardTarget) => {
      if (target.kind === 'web') {
        onOpenWebChat(target.id)
      } else if (onOpenBotChat) {
        onOpenBotChat(target.id)
      }
    },
    [onOpenBotChat, onOpenWebChat],
  )

  const handleSend = useCallback(() => {
    const text = prompt.trim()
    const files = imageDrafts.current[activeBoard.id] ?? []
    const outgoingSkills = selectedSkills.slice()
    const outgoingSelections = composerSelections.slice()
    const spawnSlots = effectiveSlots.slice()
    const willSpawn = shouldSpawnOnSend && spawnSlots.length > 0
    if (
      (!text && !files.length && !outgoingSkills.length) ||
      pendingUploads.current[activeBoard.id] ||
      quickLaunching ||
      !historyLoaded
    ) {
      return
    }
    if (!willSpawn) {
      if (
        (files.length && effectiveSendTargets.every((t) => t.transport === 'mac_ax')) ||
        !effectiveSendTargets.length
      ) {
        return
      }
    }
    const override = mentionedKeys.length > 0 ? mentionedKeys.slice() : undefined
    const outgoingQuote = quotedRef
    const prevQuickSlots = quickLaunchSlots.slice()
    const prevForceFresh = forceFreshNextSend
    setPrompt('')
    setMentionedKeys([])
    setSelectedSkills([])
    setComposerSelections([])
    setQuotedRef(null)
    setFocusedTurnId(null)
    setMentionPickerOpen(false)
    setSlashPickerOpen(false)
    setPresetsOpen(false)
    setForceFreshNextSend(false)
    updateAttachments(activeBoard.id, () => [])
    setUploadErrors((previous) => ({ ...previous, [activeBoard.id]: '' }))
    if (willSpawn) {
      setQuickLaunchSlots([])
      setQuickLaunching(true)
      void quickLaunchSend({
        slots: spawnSlots,
        prompt: text,
        images: files,
        skills: outgoingSkills,
        composerSelections: outgoingSelections,
        quotedRef: outgoingQuote ?? undefined,
        replaceTargets: true,
        includeExisting: false,
        usePrefix: prefixEnabled,
      })
        .then((res) => {
          const createdCount = res?.createdCharacters?.length ?? quickSlotTotalCount(spawnSlots)
          showToast(
            isZh
              ? `已自动新建 ${createdCount} 个会话并按同厂商 ≥500ms 安全间隔群发`
              : `Auto-spawned ${createdCount} fresh session(s) with ≥500ms same-vendor pacing`,
          )
        })
        .catch((cause) => {
          setPrompt(text)
          setSelectedSkills(outgoingSkills)
          setComposerSelections(outgoingSelections)
          if (outgoingQuote) setQuotedRef(outgoingQuote)
          if (prevQuickSlots.length) setQuickLaunchSlots(prevQuickSlots)
          if (prevForceFresh) setForceFreshNextSend(true)
          if (files.length) updateAttachments(activeBoard.id, () => files)
          setUploadErrors((prev) => ({ ...prev, [activeBoard.id]: (cause as Error).message || String(cause) }))
        })
        .finally(() => setQuickLaunching(false))
      return
    }
    void sendPrompt(text, {
      usePrefix: prefixEnabled,
      images: files,
      targetKeysOverride: override,
      skills: outgoingSkills,
      composerSelections: outgoingSelections,
      quotedRef: outgoingQuote ?? undefined,
    })
  }, [
    activeBoard.id,
    composerSelections,
    effectiveSendTargets,
    effectiveSlots,
    forceFreshNextSend,
    historyLoaded,
    isZh,
    mentionedKeys,
    prefixEnabled,
    prompt,
    quickLaunchSend,
    quickLaunchSlots,
    quickLaunching,
    quotedRef,
    selectedSkills,
    sendPrompt,
    setPrompt,
    shouldSpawnOnSend,
    showToast,
    updateAttachments,
  ])

  const stripActiveTriggerToken = useCallback(
    (source: string, trigger: '@' | '/'): string => {
      const el = composerRef.current
      const caret = el && typeof el.selectionStart === 'number' ? el.selectionStart : source.length
      const before = source.slice(0, caret)
      const after = source.slice(caret)
      const re =
        trigger === '@'
          ? /(?:^|[\s(])@[\p{L}\p{N}_-]{0,80}$/u
          : /(?:^|[\s(])\/[\p{L}\p{N}_-]{0,60}$/u
      const replaced = before.replace(re, (m) => (m.startsWith(' ') || m.startsWith('\n') || m.startsWith('(') ? m[0] : ''))
      return `${replaced}${after}`
    },
    [],
  )

  const syncComposerTriggers = useCallback(
    (value: string, caretOverride?: number) => {
      const caret = typeof caretOverride === 'number' ? caretOverride : value.length
      const before = value.slice(0, caret)
      const atMatch = /(?:^|[\s(])@([\p{L}\p{N}_-]{0,80})$/u.exec(before)
      if (atMatch) {
        setMentionQuery(atMatch[1] || '')
        setMentionPickerOpen(true)
        setSlashPickerOpen(false)
        setSlashQuery('')
        setPresetsOpen(false)
        return
      }
      const slashMatch = /(?:^|[\s(])\/([\p{L}\p{N}_-]{0,60})$/u.exec(before)
      if (slashMatch) {
        setSlashQuery(slashMatch[1] || '')
        setSlashPickerOpen(true)
        setMentionPickerOpen(false)
        setMentionQuery('')
        setPresetsOpen(false)
        return
      }
      if (mentionPickerOpen) {
        setMentionPickerOpen(false)
        setMentionQuery('')
      }
      if (slashPickerOpen) {
        setSlashPickerOpen(false)
        setSlashQuery('')
      }
    },
    [mentionPickerOpen, slashPickerOpen],
  )

  const handleComposerChange = useCallback(
    (value: string, caret?: number) => {
      setPrompt(value)
      syncComposerTriggers(value, caret)
    },
    [setPrompt, syncComposerTriggers],
  )

  const pickMentionSkill = useCallback(
    (skill: ChatSkill) => {
      attachBoardSkill(skill)
      setPrompt(stripActiveTriggerToken(prompt, '@'))
      setMentionPickerOpen(false)
      setMentionQuery('')
      composerRef.current?.focus()
    },
    [attachBoardSkill, prompt, setPrompt, stripActiveTriggerToken],
  )

  const pickCloudChoice = useCallback(
    (choice: ChatComposerChoice) => {
      attachCloudSelection(choice)
      setPrompt(stripActiveTriggerToken(prompt, '@'))
      setMentionPickerOpen(false)
      setMentionQuery('')
      composerRef.current?.focus()
    },
    [attachCloudSelection, prompt, setPrompt, stripActiveTriggerToken],
  )

  const pickMentionTarget = useCallback(
    (target: BoardTarget) => {
      setMentionedKeys((prev) => (prev.includes(target.key) ? prev : [...prev, target.key]))
      setPrompt(stripActiveTriggerToken(prompt, '@'))
      setMentionPickerOpen(false)
      setMentionQuery('')
      composerRef.current?.focus()
    },
    [prompt, setPrompt, stripActiveTriggerToken],
  )

  const pickMentionOption = useCallback(
    (opt: BoardMentionOption) => {
      if (opt.kind === 'skill') pickMentionSkill(opt.skill)
      else if (opt.kind === 'cloud') pickCloudChoice(opt.choice)
      else pickMentionTarget(opt.target)
    },
    [pickCloudChoice, pickMentionSkill, pickMentionTarget],
  )

  const pickSlashCommand = useCallback(
    (cmd: BoardSlashCommand) => {
      const cleaned = stripActiveTriggerToken(prompt, '/')
      setPrompt(cleaned)
      setSlashPickerOpen(false)
      setSlashQuery('')
      cmd.run(cleaned)
      requestAnimationFrame(() => composerRef.current?.focus())
    },
    [prompt, setPrompt, stripActiveTriggerToken],
  )

  const handleComposerKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (isImeComposing(e)) return
      if (slashPickerOpen) {
        if (e.key === 'Escape') {
          e.preventDefault()
          setSlashPickerOpen(false)
          setSlashQuery('')
          return
        }
        if (e.key === 'ArrowDown' && boardSlashCommands.length > 0) {
          e.preventDefault()
          setSlashActiveIdx((idx) => (idx + 1) % boardSlashCommands.length)
          return
        }
        if (e.key === 'ArrowUp' && boardSlashCommands.length > 0) {
          e.preventDefault()
          setSlashActiveIdx((idx) => (idx - 1 + boardSlashCommands.length) % boardSlashCommands.length)
          return
        }
        if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) && boardSlashCommands.length > 0) {
          e.preventDefault()
          const chosen = boardSlashCommands[Math.min(slashActiveIdx, boardSlashCommands.length - 1)]
          if (chosen) pickSlashCommand(chosen)
          return
        }
      }
      if (mentionPickerOpen) {
        if (e.key === 'Escape') {
          e.preventDefault()
          setMentionPickerOpen(false)
          setMentionQuery('')
          return
        }
        if (e.key === 'ArrowDown' && flatMentionOptions.length > 0) {
          e.preventDefault()
          setMentionActiveIdx((idx) => (idx + 1) % flatMentionOptions.length)
          return
        }
        if (e.key === 'ArrowUp' && flatMentionOptions.length > 0) {
          e.preventDefault()
          setMentionActiveIdx((idx) => (idx - 1 + flatMentionOptions.length) % flatMentionOptions.length)
          return
        }
        if ((e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) && flatMentionOptions.length > 0) {
          e.preventDefault()
          const chosen = flatMentionOptions[Math.min(mentionActiveIdx, flatMentionOptions.length - 1)]
          if (chosen) pickMentionOption(chosen)
          return
        }
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleSend()
      }
    },
    [
      boardSlashCommands,
      flatMentionOptions,
      handleSend,
      mentionActiveIdx,
      mentionPickerOpen,
      pickMentionOption,
      pickSlashCommand,
      slashActiveIdx,
      slashPickerOpen,
    ],
  )

  const handleExportMarkdown = useCallback(
    async (downloadFile = false) => {
      if (!activeTurns.length) return
      const md = formatBoardMarkdown(activeBoard, activeTurns, targetsByKey, isZh, activeSynthesis)
      if (downloadFile) {
        const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `${activeBoard.name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.md`
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        showToast(isZh ? '已导出 Markdown 对比报告' : 'Exported Markdown report')
        return
      }
      try {
        await navigator.clipboard.writeText(md)
        showToast(isZh ? '已复制完整 Markdown 对比' : 'Copied Markdown comparison')
      } catch {
        showToast(isZh ? '复制失败，请按住 Shift 点击下载' : 'Copy failed; Shift+click to download')
      }
    },
    [activeBoard, activeSynthesis, activeTurns, isZh, showToast, targetsByKey],
  )

  const handleNewChatAll = useCallback(async () => {
    const count = await newChatAll()
    if (count > 0) {
      showToast(isZh ? `已为 ${count} 个 Web AI 开启全新对话上下文` : `Started fresh chat context for ${count} Web AIs`)
    } else {
      showToast(isZh ? '当前没有启用的 Web AI 成员' : 'No active Web AI members')
    }
  }, [isZh, newChatAll, showToast])

  const handleStageDragOver = useCallback((e: DragEvent<HTMLElement>) => {
    if (Array.from(e.dataTransfer.types).includes('Files')) {
      e.preventDefault()
      setDragActive(true)
    }
  }, [])

  const handleStageDragLeave = useCallback((e: DragEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragActive(false)
    }
  }, [])

  const handleStageDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault()
      setDragActive(false)
      const files = Array.from(e.dataTransfer.files ?? [])
      if (files.length) void addFiles(files)
    },
    [addFiles],
  )

  const handleRefresh = useCallback(() => {
    void loadCharacters()
    void onRefreshStatus()
  }, [loadCharacters, onRefreshStatus])

  const [editingTitleBoardId, setEditingTitleBoardId] = useState<string | null>(null)
  const [editingTitleDraft, setEditingTitleDraft] = useState('')
  const inlineTitleInputRef = useRef<HTMLInputElement | null>(null)

  const handleInstantCreateBoard = useCallback(() => {
    void loadCharacters()
    setBoardSearch('')
    setEditorState(null)
    setEditingTitleBoardId(null)
    createBoard()
  }, [createBoard, loadCharacters])

  const openEditModal = useCallback(
    (boardId: string) => {
      void loadCharacters()
      setEditorState({ mode: 'edit', boardId })
    },
    [loadCharacters],
  )

  const beginInlineTitleEdit = useCallback(
    (boardId: string, currentName: string) => {
      setEditingTitleBoardId(boardId)
      setEditingTitleDraft(currentName)
      requestAnimationFrame(() => {
        inlineTitleInputRef.current?.focus()
        inlineTitleInputRef.current?.select()
      })
    },
    [],
  )

  const commitInlineTitleEdit = useCallback(() => {
    if (!editingTitleBoardId) return
    const next = editingTitleDraft.trim()
    if (next) updateBoard(editingTitleBoardId, { name: next })
    setEditingTitleBoardId(null)
  }, [editingTitleBoardId, editingTitleDraft, updateBoard])

  const handleSaveEditor = useCallback(
    (patch: BoardPatch) => {
      if (!editorState) return
      if (editorState.mode === 'create') {
        createBoard(patch)
      } else {
        const prev = boards.find((b) => b.id === editorState.boardId)
        const slotsChanged =
          patch.defaultSlots !== undefined &&
          JSON.stringify(prev?.defaultSlots ?? []) !== JSON.stringify(patch.defaultSlots)
        updateBoard(editorState.boardId, patch)
        if (slotsChanged && editorState.boardId === activeBoard.id) {
          setQuickLaunchSlots([])
          if (selectedTargets.length > 0 && (patch.defaultSlots?.length ?? 0) > 0) {
            setForceFreshNextSend(true)
            showToast(
              isZh
                ? '已更新发送方案 — 下条消息将按新配置新建会话并群发'
                : 'Dispatch config saved — next send will spawn fresh chats with the new slots',
            )
          }
        }
      }
      setEditorState(null)
    },
    [activeBoard.id, boards, createBoard, editorState, isZh, selectedTargets.length, showToast, updateBoard],
  )

  const handleDeleteFromEditor = useCallback(() => {
    if (!editorState || editorState.mode !== 'edit') return
    deleteBoard(editorState.boardId)
    setEditorState(null)
  }, [deleteBoard, editorState])

  const handleRemoveTarget = useCallback(
    (targetKey: string) => {
      updateBoard(activeBoard.id, {
        targetKeys: activeBoard.targetKeys.filter((k) => k !== targetKey),
      })
      setMentionedKeys((prev) => prev.filter((k) => k !== targetKey))
    },
    [activeBoard.id, activeBoard.targetKeys, updateBoard],
  )

  const jumpToCard = useCallback((targetKey: string) => {
    const cardEl = gridRef.current?.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(targetKey)}"]`)
    const scroller = gridRef.current?.closest<HTMLElement>('.chats-board-grid-scroll')
    if (cardEl && scroller) {
      const zoom = getWebPageZoom()
      const jumpBar = scroller.querySelector<HTMLElement>('.chats-board-single-jump-bar')
      const topClearance = jumpBar ? jumpBar.getBoundingClientRect().height / zoom + 66 : 64
      const targetTop =
        scroller.scrollTop +
        (cardEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / zoom -
        topClearance
      scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
    } else if (cardEl) {
      cardEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
    setHighlightedKey(targetKey)
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedKey((cur) => (cur === targetKey ? null : cur))
    }, 1000)
  }, [])

  const handleRosterChipClick = useCallback(
    (targetKey: string, solo: boolean) => {
      if (mentionedKeys.length > 0 && !solo) {
        setMentionedKeys((prev) =>
          prev.includes(targetKey) ? prev.filter((k) => k !== targetKey) : [...prev, targetKey],
        )
        return
      }
      if (solo) {
        const otherKeys = selectedTargets.filter((t) => t.key !== targetKey).map((t) => t.key)
        const alreadySolo = otherKeys.length > 0 && otherKeys.every((k) => mutedKeySet.has(k)) && !mutedKeySet.has(targetKey)
        updateBoard(activeBoard.id, { mutedKeys: alreadySolo ? [] : otherKeys })
        const picked = targetsByKey.get(targetKey)
        if (picked) {
          showToast(
            alreadySolo
              ? isZh ? '已恢复全部 AI 成员参与群发' : 'Restored all AI members for broadcast'
              : isZh ? `仅向「${picked.name}」发送（再次 Alt+点击恢复全员）` : `Solo mode: ${picked.name} only (Alt+click to restore all)`,
          )
        }
        return
      }
      toggleMuteTarget(targetKey)
    },
    [activeBoard.id, isZh, mentionedKeys.length, mutedKeySet, selectedTargets, showToast, targetsByKey, toggleMuteTarget, updateBoard],
  )

  const activeBoardDisplayName = displayBoardName(activeBoard, isZh)

  const axFiles = !shouldSpawnOnSend && attachments.length > 0 && effectiveSendTargets.some((t) => t.transport === 'mac_ax')
  const composerEnabled = selectedTargets.length > 0 || configuredSlotTotal > 0
  const canSend =
    historyLoaded &&
    !quickLaunching &&
    (!axFiles || effectiveSendTargets.some((t) => t.transport !== 'mac_ax')) &&
    !uploadingFiles &&
    (prompt.trim().length > 0 || attachments.length > 0 || selectedSkills.length > 0) &&
    (shouldSpawnOnSend ? configuredSlotTotal > 0 : effectiveSendTargets.length > 0)
  const hasPrefix = Boolean(activeBoard.systemPrefix?.trim())
  const mutedCount = selectedTargets.length - enabledTargets.length

  useEffect(() => {
    if (!onSidebarSnapshot) return
    onSidebarSnapshot({
      boards: sortedBoards,
      activeBoardId: activeBoard.id,
      targetsByKey,
      streamingBoardIds,
      turnCountsByBoard,
      catalogReady: true,
    })
  }, [onSidebarSnapshot, sortedBoards, activeBoard.id, targetsByKey, streamingBoardIds, turnCountsByBoard])

  useEffect(() => {
    if (!bridgeRef) return
    bridgeRef.current = {
      selectBoard,
      createBoard: () => {
        onEnsureVisible?.()
        handleInstantCreateBoard()
      },
      openEditModal: (id) => {
        onEnsureVisible?.()
        openEditModal(id)
      },
      openQuickLaunch: () => {
        onEnsureVisible?.()
        setQuickLaunchOpen(true)
      },
      togglePin: togglePinBoard,
      openContextMenu: (boardId, clientX, clientY) => {
        setConfirmDeleteBoardId(null)
        const zoom = getWebPageZoom()
        const menuW = 188
        const menuH = 196
        const viewW = window.innerWidth / zoom
        const viewH = window.innerHeight / zoom
        const x = Math.min(clientX / zoom, Math.max(8, viewW - menuW - 8))
        const y = Math.min(clientY / zoom, Math.max(8, viewH - menuH - 8))
        setDirContextMenu({ boardId, x, y })
      },
      openSession: (target) => {
        if (target.kind === 'web' && target.character) onOpenWebChat(target.character.id)
        else if (target.kind === 'bot' && target.group) onOpenBotChat?.(target.group.id)
      },
      refresh: handleRefresh,
    }
    return () => {
      bridgeRef.current = null
    }
  }, [
    bridgeRef,
    selectBoard,
    onEnsureVisible,
    handleInstantCreateBoard,
    openEditModal,
    togglePinBoard,
    onOpenWebChat,
    onOpenBotChat,
    handleRefresh,
  ])

  return (
    <div
      className={`chats-board-layout${hideSidebar ? ' is-unified-stage' : ''}`}
      data-board-id={activeBoard.id}
      data-narrow-drawer={narrowDrawerOpen ? 'open' : 'closed'}
      style={{ '--board-accent': activeAccentHex } as React.CSSProperties}
    >
      {/* Left Sidebar: User-Created Boards Directory (collapses into compact single-row bar at <=760px) */}
      {!hideSidebar && (
      <aside className="chats-board-sidebar" aria-label={isZh ? '自定义讨论板列表' : 'Custom boards sidebar'}>
        <div className="chats-board-narrow-bar" data-board-narrow-bar="true">
          <div className="chats-board-narrow-pills" role="tablist" aria-label={isZh ? '快速切换讨论板' : 'Quick switch boards'}>
            {boards.map((board) => {
              const isCurrent = board.id === activeBoard.id
              const spawnedCount = board.targetKeys.filter((k) => targetsByKey.has(k)).length
              const slotCount = quickSlotTotalCount(board.defaultSlots ?? [])
              const memberCount = spawnedCount > 0 ? spawnedCount : slotCount
              return (
                <button
                  key={board.id}
                  type="button"
                  role="tab"
                  aria-selected={isCurrent}
                  className={`chats-board-narrow-pill ${isCurrent ? 'is-active' : ''}`}
                  data-board-narrow-item={board.id}
                  style={{ '--board-item-accent': boardAccentHex(board.accent) } as React.CSSProperties}
                  onClick={() => {
                    selectBoard(board.id)
                    setNarrowDrawerOpen(false)
                  }}
                >
                  <span className="chats-board-narrow-pill-name">{displayBoardName(board, isZh)}</span>
                  <span className="chats-board-narrow-pill-count">{memberCount}</span>
                </button>
              )
            })}
          </div>
          <div className="chats-board-narrow-ops">
            <button
              type="button"
              className="chats-board-row-btn"
              title={isZh ? '立即新建讨论板' : 'Create new board'}
              aria-label={isZh ? '立即新建讨论板' : 'Create new board'}
              onClick={() => {
                setNarrowDrawerOpen(false)
                handleInstantCreateBoard()
              }}
            >
              <Icon name="add" />
            </button>
            <button
              type="button"
              className={`chats-board-row-btn ${narrowDrawerOpen ? 'is-active' : ''}`}
              data-board-narrow-drawer-toggle="true"
              aria-expanded={narrowDrawerOpen}
              title={narrowDrawerOpen ? (isZh ? '收起讨论板管理' : 'Close board manager') : (isZh ? '展开讨论板搜索与管理' : 'Expand board search & manage')}
              aria-label={narrowDrawerOpen ? (isZh ? '收起讨论板管理' : 'Close board manager') : (isZh ? '展开讨论板搜索与管理' : 'Expand board search & manage')}
              onClick={() => setNarrowDrawerOpen((v) => !v)}
            >
              <Icon name={narrowDrawerOpen ? 'chevron-up' : 'list-selection'} />
            </button>
          </div>
        </div>
        <div className="chats-board-dir-header">
          <div className="chats-board-dir-heading">
            <span className="chats-board-dir-icon" aria-hidden="true">
              <Icon name="layout" />
            </span>
            <h2>{isZh ? '讨论板' : 'Boards'}</h2>
          </div>
          <div className="chats-board-dir-tools">
            {themeToggle}
            {onToggleSidebar && !sidebarCollapsed && (
              <button
                type="button"
                className="chats-board-row-btn"
                data-board-collapse-sidebar="true"
                title={isZh ? '收起侧栏进入宽屏对比 (⌘\\)' : 'Collapse sidebar for wide comparison (⌘\\)'}
                aria-label={isZh ? '收起侧栏' : 'Collapse sidebar'}
                onClick={() => onToggleSidebar(true)}
              >
                <Icon name="layout-sidebar-left-off" />
              </button>
            )}
            <button
              type="button"
              className="chats-board-row-btn"
              title={isZh ? '刷新可用 AI 会话' : 'Refresh available AI sessions'}
              aria-label={isZh ? '刷新可用 AI 会话' : 'Refresh available AI sessions'}
              onClick={handleRefresh}
            >
              <Icon name="refresh" />
            </button>
            <button
              type="button"
              className="chats-board-mini-action"
              onClick={handleInstantCreateBoard}
              title={isZh ? '立即新建讨论板' : 'Create new board instantly'}
              data-board-create="true"
            >
              <Icon name="add" />
              <span>{isZh ? '新建' : 'New'}</span>
            </button>
          </div>
        </div>

        <div className="chats-board-dir-search-wrap">
          <label className="chats-board-search">
            <Icon name="search" />
            <input
              type="search"
              value={boardSearch}
              onChange={(e) => setBoardSearch(e.target.value)}
              placeholder={isZh ? '搜索讨论板或新建配置…' : 'Search boards or slots…'}
            />
          </label>
        </div>

        {catalogError && (
          <div className="chats-board-sidebar-error" role="alert">
            {catalogError}
          </div>
        )}

        <div className="chats-board-sidebar-body" data-board-sidebar-body="true">
          <section
            className={`chats-board-sidebar-group is-boards ${boardsSectionOpen ? 'is-open' : 'is-collapsed'}`}
            data-board-sidebar-section="boards"
            aria-label={isZh ? '讨论板列表' : 'Boards'}
          >
            <div className="chats-board-accordion-head">
              <button
                type="button"
                className="chats-board-accordion-toggle"
                data-board-section-toggle="boards"
                aria-expanded={boardsSectionOpen}
                onClick={toggleBoardsSection}
              >
                <span className="chats-board-accordion-chevron" aria-hidden="true">
                  <Icon name={boardsSectionOpen ? 'chevron-down' : 'chevron-right'} />
                </span>
                <span className="chats-board-accordion-label">{isZh ? '讨论板' : 'Boards'}</span>
                <span className="chats-board-dir-count">{filteredBoards.length}</span>
                {!boardsSectionOpen && (
                  <span className="chats-board-accordion-summary" title={activeBoardDisplayName}>
                    {activeBoardDisplayName}
                  </span>
                )}
              </button>
            </div>
            {boardsSectionOpen && (
              <div className="chats-board-directory-scroll" role="listbox" aria-label={isZh ? '我的自定义讨论板' : 'User boards'}>
          {filteredBoards.length === 0 ? (
            <div className="chats-board-dir-empty">
              <p>
                {boardSearch.trim()
                  ? (isZh ? '没有匹配的讨论板' : 'No matching boards')
                  : category
                    ? (isZh ? '此分类还没有讨论板' : 'No boards in this category')
                    : (isZh ? '暂无讨论板' : 'No boards yet')}
              </p>
              <button
                type="button"
                className="chats-board-link-btn"
                onClick={() => {
                  setBoardSearch('')
                  if (category) onShowAll?.()
                }}
              >
                {category && !boardSearch.trim()
                  ? (isZh ? '查看全部讨论板' : 'Show all boards')
                  : (isZh ? '清除筛选' : 'Clear filters')}
              </button>
            </div>
          ) : (
            filteredBoards.map((board) => {
              const isCurrent = board.id === activeBoard.id
              const memberTargets = board.targetKeys
                .map((key) => targetsByKey.get(key))
                .filter((t): t is BoardTarget => Boolean(t))
              const slotList = board.defaultSlots ?? []
              const slotCount = quickSlotTotalCount(slotList)
              const memberCount = memberTargets.length > 0 ? memberTargets.length : slotCount
              const isBoardStreaming = streamingBoardIds.has(board.id)
              const turnCount = turnCountsByBoard[board.id] ?? 0
              const itemAccent = boardAccentHex(board.accent)
              const subtitle =
                board.description?.trim() ||
                (slotList.length > 0
                  ? slotList
                      .slice(0, 3)
                      .map((s) => formatQuickSlotChip(s, isZh))
                      .join(' · ') + (slotList.length > 3 ? ` +${slotList.length - 3}` : '')
                  : memberTargets.length > 0
                    ? memberTargets
                        .slice(0, 3)
                        .map((t) => [t.name, t.character?.accountId].filter(Boolean).join(' · '))
                        .join(' · ') + (memberTargets.length > 3 ? ` +${memberTargets.length - 3}` : '')
                    : isZh
                      ? '点击配置新建群发方案'
                      : 'Configure fresh-spawn slots')

              return (
                <div
                  key={board.id}
                  className={`chats-board-dir-item ${isCurrent ? 'is-active' : ''}`}
                  style={{ '--board-item-accent': itemAccent } as React.CSSProperties}
                  role="option"
                  aria-selected={isCurrent}
                  data-board-item={board.id}
                  onClick={() => {
                    selectBoard(board.id)
                    setNarrowDrawerOpen(false)
                  }}
                  onDoubleClick={() => openEditModal(board.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setConfirmDeleteBoardId(null)
                    const zoom = getWebPageZoom()
                    const menuW = 188
                    const menuH = 168
                    const viewW = window.innerWidth / zoom
                    const viewH = window.innerHeight / zoom
                    const x = Math.min(e.clientX / zoom, Math.max(8, viewW - menuW - 8))
                    const y = Math.min(e.clientY / zoom, Math.max(8, viewH - menuH - 8))
                    setDirContextMenu({ boardId: board.id, x, y })
                  }}
                >
                  <div className="chats-board-dir-meta">
                    <div className="chats-board-dir-top">
                      <span className="chats-board-dir-name" title={displayBoardName(board, isZh)}>
                        {displayBoardName(board, isZh)}
                      </span>
                      {isBoardStreaming && <i className="chats-board-dir-live-dot" aria-hidden="true" />}
                      {board.pinned && (
                        <span className="chats-board-dir-pin-mark" title={isZh ? '已置顶' : 'Pinned'}>
                          <Icon name="pinned" />
                        </span>
                      )}
                      {Boolean(board.systemPrefix?.trim()) && (
                        <span className="chats-board-dir-prefix-mark" title={isZh ? '已配置公共前缀指令' : 'Has shared prompt prefix'}>
                          <Icon name="lightbulb" />
                        </span>
                      )}
                      <span className="chats-board-list-count" title={isZh ? `${memberCount} 个 AI 成员` : `${memberCount} AI members`}>
                        {memberCount}
                      </span>
                    </div>
                    <div className="chats-board-dir-sub" title={subtitle}>
                      {memberTargets.length > 0 ? (
                        <span className="chats-board-dir-avatars" aria-hidden="true">
                          {memberTargets.slice(0, 4).map((mt) => (
                            <span key={mt.key} className="chats-board-dir-mini-av">
                              <BoardTargetAvatar target={mt} />
                            </span>
                          ))}
                        </span>
                      ) : slotList.length > 0 ? (
                        <span className="chats-board-dir-avatars" aria-hidden="true">
                          {slotList.slice(0, 4).map((s, idx) => (
                            <span key={`${s.providerId}:${s.mode || 'chat'}:${idx}`} className="chats-board-dir-mini-av">
                              <WebAiProviderAvatar providerId={s.providerId} size={14} />
                            </span>
                          ))}
                        </span>
                      ) : null}
                      <span className="chats-board-dir-sub-text">{subtitle}</span>
                      {turnCount > 0 && (
                        <span className="chats-board-dir-turns">
                          {turnCount}
                          {isZh ? '轮' : 't'}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="chats-board-dir-actions">
                    {onOrganize && (
                      <button
                        type="button"
                        className="chats-board-row-btn"
                        title={isZh ? '加入分类' : 'Add to category'}
                        aria-label={isZh ? '加入分类' : 'Add to category'}
                        data-board-organize={board.id}
                        onClick={(e) => {
                          e.stopPropagation()
                          onOrganize(board.id)
                        }}
                      >
                        <Icon name="tag" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="chats-board-row-btn"
                      title={isZh ? '自定义此讨论板' : 'Customize board'}
                      aria-label={isZh ? '自定义此讨论板' : 'Customize board'}
                      data-board-customize={board.id}
                      onClick={(e) => {
                        e.stopPropagation()
                        openEditModal(board.id)
                      }}
                    >
                      <Icon name="sliders" />
                    </button>
                    <button
                      type="button"
                      className={`chats-board-row-btn ${board.pinned ? 'is-pinned' : ''}`}
                      title={board.pinned ? (isZh ? '取消置顶' : 'Unpin') : (isZh ? '置顶' : 'Pin')}
                      aria-label={board.pinned ? (isZh ? '取消置顶' : 'Unpin') : (isZh ? '置顶' : 'Pin')}
                      onClick={(e) => {
                        e.stopPropagation()
                        togglePinBoard(board.id)
                      }}
                    >
                      <Icon name="pinned" />
                    </button>
                    <button
                      type="button"
                      className="chats-board-row-btn"
                      title={isZh ? '复制此讨论板' : 'Duplicate board'}
                      aria-label={isZh ? '复制此讨论板' : 'Duplicate board'}
                      onClick={(e) => {
                        e.stopPropagation()
                        duplicateBoard(board.id, isZh ? '副本' : 'Copy')
                      }}
                    >
                      <Icon name="copy" />
                    </button>
                    {boards.length > 1 && (
                      <button
                        type="button"
                        className={`chats-board-row-btn is-danger ${confirmDeleteBoardId === board.id ? 'is-confirming' : ''}`}
                        title={
                          confirmDeleteBoardId === board.id
                            ? (isZh ? '再次点击确认删除' : 'Click again to confirm delete')
                            : (isZh ? '删除讨论板' : 'Delete board')
                        }
                        aria-label={
                          confirmDeleteBoardId === board.id
                            ? (isZh ? '再次点击确认删除' : 'Click again to confirm delete')
                            : (isZh ? '删除讨论板' : 'Delete board')
                        }
                        onClick={(e) => {
                          e.stopPropagation()
                          if (confirmDeleteBoardId !== board.id) {
                            setConfirmDeleteBoardId(board.id)
                            return
                          }
                          setConfirmDeleteBoardId(null)
                          deleteBoard(board.id)
                        }}
                      >
                        <Icon name={confirmDeleteBoardId === board.id ? 'check' : 'trash'} />
                        {confirmDeleteBoardId === board.id && (
                          <span className="chats-board-confirm-tag">{isZh ? '确认' : 'Sure?'}</span>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              )
            })
          )}
              </div>
            )}
          </section>

          {selectedTargets.length > 0 ? (
            <section
              className={`chats-board-sidebar-group chats-board-roster-panel ${sessionsSectionOpen ? 'is-open' : 'is-collapsed'}`}
              data-board-sidebar-roster="true"
              data-board-sidebar-section="sessions"
              aria-label={isZh ? '本板会话' : 'Board Sessions'}
            >
              <div className="chats-board-accordion-head">
                <button
                  type="button"
                  className="chats-board-accordion-toggle"
                  data-board-section-toggle="sessions"
                  aria-expanded={sessionsSectionOpen}
                  onClick={toggleSessionsSection}
                >
                  <span className="chats-board-accordion-chevron" aria-hidden="true">
                    <Icon name={sessionsSectionOpen ? 'chevron-down' : 'chevron-right'} />
                  </span>
                  <span className="chats-board-accordion-label">{isZh ? '本板会话' : 'Board Sessions'}</span>
                  <span className="chats-board-dir-count">
                    {mutedCount > 0 ? `${enabledTargets.length}/${selectedTargets.length}` : selectedTargets.length}
                  </span>
                </button>
                <button
                  type="button"
                  className="chats-board-row-btn"
                  title={isZh ? '管理 AI 会话' : 'Manage AI sessions'}
                  aria-label={isZh ? '管理 AI 会话' : 'Manage AI sessions'}
                  onClick={() => openEditModal(activeBoard.id)}
                >
                  <Icon name="add" />
                </button>
              </div>
              {sessionsSectionOpen && (
                <div className="chats-board-roster-list">
                  {sidebarSelectedTargets.map((t) => {
                    const isMuted = mutedKeySet.has(t.key)
                    const latestRes = latestTurn?.results[t.key]
                    const st: BoardTargetStatus = latestRes?.status ?? 'idle'
                    const isWin = Boolean(latestTurn && latestTurn.winnerKey === t.key)
                    const explicitModel = t.vendorId === 'claude' ? t.rawModel || t.model : t.model || t.rawModel
                    return (
                      <div
                        key={t.key}
                        className={`chats-board-roster-row ${isMuted ? 'is-muted' : ''} ${isWin ? 'is-winner' : ''}`}
                        data-board-roster-item={t.key}
                        onClick={() => jumpToCard(t.key)}
                        onDoubleClick={() => setFocusState({ targetKey: t.key, split: false })}
                        title={isZh ? `点击定位「${t.name}」· 双击全屏精读` : `Click to focus ${t.name} · Double-click for reader`}
                      >
                        <span className="chats-board-roster-av">
                          <BoardTargetAvatar target={t} status={st} />
                          <i className={`chats-board-roster-dot is-${isMuted && st === 'idle' ? 'muted' : st}`} aria-hidden="true" />
                        </span>
                        <div className="chats-board-roster-copy">
                          <div className="chats-board-roster-name-line">
                            <span className="chats-board-roster-name">{t.name}</span>
                            {isWin && (
                              <span className="chats-board-roster-star" aria-hidden="true">
                                <Icon name="star-full" />
                              </span>
                            )}
                          </div>
                          {(explicitModel || t.modeLabel) && (
                            <span className="chats-board-roster-meta">
                              {[t.modeLabel, explicitModel].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className={`chats-board-row-btn chats-board-roster-mute-btn ${isMuted ? 'is-muted-active' : ''}`}
                          title={isMuted ? (isZh ? '恢复参与群发' : 'Include in broadcast') : (isZh ? '暂停参与群发' : 'Pause from broadcast')}
                          aria-label={isMuted ? (isZh ? '恢复参与群发' : 'Include in broadcast') : (isZh ? '暂停参与群发' : 'Pause from broadcast')}
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleMuteTarget(t.key)
                          }}
                        >
                          <Icon name={isMuted ? 'bell-slash' : 'bell'} />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          ) : (
            <section
              className={`chats-board-sidebar-group chats-board-roster-panel is-launch-slots ${sessionsSectionOpen ? 'is-open' : 'is-collapsed'}`}
              data-board-sidebar-slots="true"
              data-board-sidebar-section="sessions"
              aria-label={isZh ? '默认新建配置' : 'Fresh Launch Slots'}
            >
              <div className="chats-board-accordion-head">
                <button
                  type="button"
                  className="chats-board-accordion-toggle"
                  data-board-section-toggle="sessions"
                  aria-expanded={sessionsSectionOpen}
                  onClick={toggleSessionsSection}
                >
                  <span className="chats-board-accordion-chevron" aria-hidden="true">
                    <Icon name={sessionsSectionOpen ? 'chevron-down' : 'chevron-right'} />
                  </span>
                  <span className="chats-board-accordion-label">{isZh ? '待新建会话' : 'Fresh Slots'}</span>
                  <span className="chats-board-dir-count">{configuredSlotTotal}</span>
                </button>
                <button
                  type="button"
                  className="chats-board-link-btn"
                  data-board-sidebar-edit-slots="true"
                  onClick={() => openEditModal(activeBoard.id)}
                >
                  {isZh ? '修改配置' : 'Configure'}
                </button>
              </div>
              {sessionsSectionOpen && (
                <div className="chats-board-roster-list">
                  {effectiveSlots.length > 0 ? (
                    effectiveSlots.map((slot, idx) => {
                      const profile = getProviderProfile(slot.providerId)
                      const providerLabel = getProviderShortLabel(profile, isZh)
                      const modeLabel = formatProviderModeLabel(slot.providerId, slot.mode || 'chat', isZh, true)
                      const detail = [
                        modeLabel,
                        slot.model,
                        slot.effort === 'extra_high' ? 'Extra High' : slot.effort,
                      ]
                        .filter(Boolean)
                        .join(' · ')
                      return (
                        <button
                          key={`${slot.providerId}:${slot.mode || 'chat'}:${idx}`}
                          type="button"
                          className="chats-board-roster-row is-slot-preview"
                          data-board-sidebar-slot={`${slot.providerId}:${slot.mode || 'chat'}`}
                          onClick={() => openEditModal(activeBoard.id)}
                        >
                          <span className="chats-board-roster-av">
                            <WebAiProviderAvatar providerId={slot.providerId} size={20} />
                          </span>
                          <div className="chats-board-roster-copy">
                            <span className="chats-board-roster-name">{providerLabel}</span>
                            <span className="chats-board-roster-meta">{detail}</span>
                          </div>
                          <span className="chats-board-slot-count-pill">×{slot.count}</span>
                        </button>
                      )
                    })
                  ) : (
                    <div className="chats-board-slots-empty">
                      <span>{isZh ? '仅向新建网页端对话群发，点击右侧或下方配置。' : 'Spawns fresh web chats only. Pick a preset or configure slots.'}</span>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      </aside>
      )}

      {/* Right Main Stage */}
      <main
        className={`chats-board-stage ${dragActive ? 'is-drag-active' : ''}`}
        onDragOver={handleStageDragOver}
        onDragLeave={handleStageDragLeave}
        onDrop={handleStageDrop}
      >
        {dragActive && (
          <div className="chats-board-drop-overlay" aria-hidden="true">
            <div className="chats-board-drop-card">
              <Icon name="upload" />
              <strong>{isZh ? '松开即可添加文件到本次群发' : 'Drop files to attach to this broadcast'}</strong>
              <span>{isZh ? '支持图片、PDF、代码与常见文档' : 'Supports images, PDFs, code & documents'}</span>
            </div>
          </div>
        )}

        <header className="chats-stage-toolbar chats-board-toolbar">
          <div className="chats-board-toolbar-left">
            <div className="chats-board-toolbar-heading" key={activeBoard.id}>
              {editingTitleBoardId === activeBoard.id ? (
                <input
                  ref={inlineTitleInputRef}
                  type="text"
                  className="chats-board-inline-title-input"
                  value={editingTitleDraft}
                  aria-label={isZh ? '讨论板名称' : 'Board name'}
                  onChange={(e) => setEditingTitleDraft(e.target.value)}
                  onBlur={commitInlineTitleEdit}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      commitInlineTitleEdit()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setEditingTitleBoardId(null)
                    }
                  }}
                />
              ) : (
                <h2
                  className="chats-board-toolbar-title is-editable"
                  title={isZh ? `${activeBoardDisplayName}（点击重命名）` : `${activeBoardDisplayName} (click to rename)`}
                  onClick={() => beginInlineTitleEdit(activeBoard.id, activeBoardDisplayName)}
                >
                  {activeBoardDisplayName}
                </h2>
              )}
              {activeBoard.description && (
                <span className="chats-board-toolbar-desc" title={activeBoard.description}>
                  {activeBoard.description}
                </span>
              )}
            </div>
            <button
              type="button"
              className="chats-board-count-badge is-interactive"
              onClick={() => openEditModal(activeBoard.id)}
              title={
                sameVendorGroups.length > 0
                  ? isZh
                    ? `点击管理 AI 成员 · 同厂商多会话（${sameVendorGroups.map(([v, c]) => `${v}×${c}`).join('、')}）已启用 ≥0.5s 错峰发送保护`
                    : `Click to customize AI members · Shared-vendor sessions (${sameVendorGroups.map(([v, c]) => `${v}×${c}`).join(', ')}) use >=0.5s staggered dispatch`
                  : isZh
                    ? '点击管理此讨论板的 AI 成员'
                    : 'Click to customize AI members'
              }
            >
              <span>
                {selectedTargets.length > 0
                  ? mutedCount > 0
                    ? `${enabledTargets.length}/${selectedTargets.length} ${isZh ? '启用' : 'active'}`
                    : `${selectedTargets.length} ${isZh ? '个新会话' : selectedTargets.length === 1 ? 'Chat' : 'Chats'}`
                  : configuredSlotTotal > 0
                    ? isZh
                      ? `待新建 ${configuredSlotTotal} 个`
                      : `${configuredSlotTotal} fresh ready`
                    : isZh
                      ? '未配置'
                      : 'Unconfigured'}
              </span>
            </button>
            {hasPrefix && (
              <button
                type="button"
                className="chats-board-prefix-pill"
                onClick={() => openEditModal(activeBoard.id)}
                title={activeBoard.systemPrefix}
              >
                <Icon name="lightbulb" />
                <span>{isZh ? '预设指令' : 'Prefix'}</span>
              </button>
            )}
          </div>

          <div className="chats-board-toolbar-right">
            {latestProgress && latestProgress.total > 0 && (latestProgress.busy > 0 || latestProgress.failed > 0) && (
              <span className="chats-board-progress-pill" role="status">
                {isZh
                  ? `完成 ${latestProgress.done}/${latestProgress.total}`
                  : `${latestProgress.done}/${latestProgress.total} done`}
              </span>
            )}

            {latestProgress && latestProgress.failed > 0 && !isStreaming && (
              <button
                type="button"
                className="chats-board-toolbar-btn is-warn"
                data-board-retry-failed="true"
                onClick={() => void retryFailed()}
                title={isZh ? '一键重试本轮失败或中断的 AI' : 'Retry all failed/stopped AIs in latest turn'}
              >
                <Icon name="refresh" />
                <span>
                  <span className="chats-board-retry-word">{isZh ? '重试 ' : 'Retry '}</span>
                  ({latestProgress.failed})
                </span>
              </button>
            )}

            {latestTurn && latestProgress && latestProgress.completedText > 0 && selectedTargets.some((t) => t.kind === 'web') && (
              <button
                type="button"
                className="chats-board-toolbar-btn is-synth"
                data-board-synthesize="true"
                onClick={() => setSynthModalOpen(true)}
                aria-label={isZh ? 'AI 汇总' : 'Synthesize'}
                title={isZh ? '汇总对比本轮全部 AI 回答并提炼结论' : 'Synthesize & compare all AI answers from latest turn'}
              >
                <Icon name="git-merge" />
                <span className="chats-board-btn-label">{isZh ? 'AI 汇总' : 'Synthesize'}</span>
              </button>
            )}

            {selectedTargets.length >= 2 && (
              <div ref={columnSwitch} className="chats-board-cols-switch" role="group" aria-label={isZh ? '布局列数' : 'Grid columns'}>
                {(['auto', '1', '2', '3'] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`chats-board-cols-btn ${cols === option ? 'is-active' : ''}`}
                    aria-pressed={cols === option}
                    onClick={() => updateBoard(activeBoard.id, { columns: option })}
                  >
                    {option === 'auto' ? (isZh ? '自动' : 'Auto') : `${option}×`}
                  </button>
                ))}
              </div>
            )}

            <button
              type="button"
              className={`chats-board-toolbar-btn is-quick${quickLaunchTotal > 0 ? ' is-armed' : ''}`}
              onClick={() => setQuickLaunchOpen(true)}
              aria-label={isZh ? '一键群发' : 'Quick Spawn'}
              title={
                isZh
                  ? '无需提前建会话：一键选择厂商、模式（如 Gemini Chat/Work、Grok Chat/Builder）与数量自动新建并群发'
                  : 'Auto-spawn sessions by provider, cloud-native mode & count on send'
              }
              data-board-quick-launch-btn="true"
            >
              <Icon name="zap" />
              <span className="chats-board-btn-label">{quickLaunchTotal > 0 ? (isZh ? `自动新建 (${quickLaunchTotal})` : `Auto-Spawn (${quickLaunchTotal})`) : (isZh ? '一键群发' : 'Quick Spawn')}</span>
            </button>

            <span className="chats-board-toolbar-sep" aria-hidden="true" />

            <div className="chats-board-toolbar-utils">
              {activeTurns.length > 0 && (
                <button
                  type="button"
                  className={`chats-board-icon-btn ${turnSearchOpen ? 'is-active' : ''}`}
                  data-board-search-toggle="true"
                  title={isZh ? '搜索讨论记录 (⌘F)' : 'Search board turns (⌘F)'}
                  aria-label={isZh ? '搜索讨论记录' : 'Search board turns'}
                  onClick={() => {
                    setTurnSearchOpen((v) => {
                      const next = !v
                      if (!next) setTurnSearch('')
                      else requestAnimationFrame(() => turnSearchInputRef.current?.focus())
                      return next
                    })
                  }}
                >
                  <Icon name="search" />
                </button>
              )}

              <button
                type="button"
                className={`chats-board-toolbar-btn is-access is-quiet-util${(activeBoard.accessCount ?? 0) > 0 ? ' has-grants' : ''}`}
                onClick={() => {
                  void ensureBoardPersisted(activeBoard).finally(() => {
                    setAccessModalBoard({ id: activeBoard.id, name: activeBoardDisplayName })
                  })
                }}
                aria-label={isZh ? '员工授权' : 'Access'}
                title={isZh ? '设置可访问此 Board 的员工权限（独立于单聊与私有员工）' : 'Manage employee access for this Board (independent of 1:1 sessions)'}
                data-board-access-trigger="true"
              >
                <Icon name="shield" />
                <span className="chats-board-btn-label">{isZh ? '授权' : 'Access'}</span>
                {(activeBoard.accessCount ?? 0) > 0 && (
                  <em className="chats-access-trigger-badge">{activeBoard.accessCount}</em>
                )}
              </button>

              <button
                type="button"
                className="chats-board-toolbar-btn is-customize is-quiet-util"
                onClick={() => openEditModal(activeBoard.id)}
                aria-label={isZh ? '自定义讨论板' : 'Customize'}
                title={isZh ? '自定义讨论板名称、AI 成员与预设指令' : 'Customize board name, AI members & prefix'}
                data-board-toolbar-customize="true"
              >
                <Icon name="sliders" />
                <span className="chats-board-btn-label">{isZh ? '自定义' : 'Customize'}</span>
              </button>

              {(Boolean(onOrganize) || activeTurns.length > 0 || enabledTargets.some((t) => t.kind === 'web')) && (
                <div className="chats-board-menu-wrap" ref={boardMenuRef}>
                  <button
                    type="button"
                    className={`chats-board-icon-btn ${boardMenuOpen ? 'is-active' : ''}`}
                    data-board-more-menu="true"
                    aria-haspopup="menu"
                    aria-expanded={boardMenuOpen}
                    title={isZh ? '讨论板操作' : 'Board actions'}
                    aria-label={isZh ? '讨论板操作' : 'Board actions'}
                    onClick={() => setBoardMenuOpen((v) => !v)}
                  >
                    <Icon name="ellipsis" />
                  </button>
                {boardMenuOpen && (
                  <div className="chats-board-dropdown-menu is-toolbar-menu" role="menu">
                    {onOrganize && (
                      <button
                        type="button"
                        role="menuitem"
                        className="chats-board-dropdown-item"
                        data-board-toolbar-organize="true"
                        onClick={() => {
                          setBoardMenuOpen(false)
                          onOrganize(activeBoard.id)
                        }}
                      >
                        <Icon name="tag" />
                        <span>{isZh ? '加入分类' : 'Add to category'}</span>
                      </button>
                    )}
                    {activeTurns.length > 0 && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="chats-board-dropdown-item"
                          data-board-export="true"
                          onClick={() => {
                            void handleExportMarkdown(false)
                            setBoardMenuOpen(false)
                          }}
                        >
                          <Icon name="copy" />
                          <span>{isZh ? '复制 Markdown 对比' : 'Copy Markdown'}</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="chats-board-dropdown-item"
                          onClick={() => {
                            void handleExportMarkdown(true)
                            setBoardMenuOpen(false)
                          }}
                        >
                          <Icon name="desktop-download" />
                          <span>{isZh ? '下载 .md 报告' : 'Download .md'}</span>
                        </button>
                      </>
                    )}
                    {enabledTargets.some((t) => t.kind === 'web') && (
                      <button
                        type="button"
                        role="menuitem"
                        className={`chats-board-dropdown-item ${confirmToolbarAction === 'new-chat' ? 'is-confirming' : ''}`}
                        data-board-new-chat="true"
                        disabled={isStreaming}
                        title={isStreaming ? (isZh ? '请先停止当前正在生成的回复' : uiText('Stop active replies first')) : undefined}
                        onClick={() => {
                          if (isStreaming) return
                          if (confirmToolbarAction !== 'new-chat') {
                            setConfirmToolbarAction('new-chat')
                            return
                          }
                          setConfirmToolbarAction(null)
                          setBoardMenuOpen(false)
                          void handleNewChatAll()
                        }}
                      >
                        <Icon name="new-file" />
                        <span>
                          {confirmToolbarAction === 'new-chat'
                            ? (isZh ? '再次点击确认全部新对话' : 'Click again to confirm')
                            : (isZh ? '全部开启新对话' : 'New Chat All')}
                        </span>
                      </button>
                    )}
                    {activeTurns.length > 0 && (
                      <>
                        <div className="chats-board-dropdown-sep" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className={`chats-board-dropdown-item is-danger ${confirmToolbarAction === 'clear' ? 'is-confirming' : ''}`}
                          data-board-clear="true"
                          disabled={isStreaming}
                          title={isStreaming ? (isZh ? '请先停止当前正在生成的回复' : uiText('Stop active replies first')) : undefined}
                          onClick={() => {
                            if (isStreaming) return
                            if (confirmToolbarAction !== 'clear') {
                              setConfirmToolbarAction('clear')
                              return
                            }
                            setConfirmToolbarAction(null)
                            setBoardMenuOpen(false)
                            clearTurns()
                          }}
                        >
                          <Icon name="clear-all" />
                          <span>
                            {confirmToolbarAction === 'clear'
                              ? (isZh ? '再次点击确认清屏' : 'Click again to confirm')
                              : (isZh ? '清空讨论记录' : 'Clear')}
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
              )}
            </div>
          </div>
        </header>

        {turnSearchOpen && (
          <div className="chats-board-turn-search-bar" data-board-turn-search="true">
            <Icon name="search" />
            <input
              ref={turnSearchInputRef}
              type="search"
              value={turnSearch}
              onChange={(e) => setTurnSearch(e.target.value)}
              placeholder={isZh ? '按关键词筛选所有轮次的提问、正文与思考过程…' : 'Filter turns by prompt, answer, or reasoning…'}
            />
            <span className="chats-board-turn-search-count">
              {filteredTurns.length}/{activeTurns.length}
            </span>
            <button
              type="button"
              className="chats-board-mini-icon-btn"
              aria-label={isZh ? '关闭搜索' : 'Close search'}
              onClick={() => {
                setTurnSearch('')
                setTurnSearchOpen(false)
              }}
            >
              <Icon name="close" />
            </button>
          </div>
        )}

        <div className="chats-board-grid-scroll">
          {activeSynthesis && (
            <BoardSynthesisPanel
              synthesis={activeSynthesis}
              isZh={isZh}
              onImageClick={openPhoto}
              onStop={() => void stopSynthesis()}
              onClear={clearSynthesis}
              onOpenModal={() => setSynthModalOpen(true)}
            />
          )}

          {selectedTargets.length === 0 ? (
            <div className="chats-board-empty-stage">
              <div className="chats-thread-empty chats-board-empty-card chats-board-launchpad" data-board-launchpad="true">
                <div className="chats-board-launchpad-hero">
                  <div className="chats-board-launchpad-copy">
                    <h3>{activeBoardDisplayName}</h3>
                    <p>
                      {activeBoard.description ||
                        (configuredSlotTotal > 0
                          ? isZh
                            ? `已就绪 ${configuredSlotTotal} 个全新网页端会话方案 — 直接在下方一键发送，同厂商自动 ≥0.5s 错峰兜底`
                            : `${configuredSlotTotal} fresh web chats armed — hit Send below to spawn & broadcast safely (≥0.5s same-vendor pacing)`
                          : isZh
                            ? '讨论板只与新建网页端对话交互，选择下方预设或点选厂商即可一键群发'
                            : 'Boards spawn fresh web chats only — pick a preset or providers below to broadcast in one click.')}
                    </p>
                  </div>
                </div>

                {effectiveSlots.length > 0 ? (
                  <div className="chats-board-launchpad-armed" data-board-launchpad-armed="true">
                    {effectiveSlots.map((slot, idx) => (
                      <span
                        key={`${slot.providerId}:${slot.mode || 'chat'}:${idx}`}
                        className="chats-board-quick-armed-chip is-launchpad"
                        data-board-launchpad-slot={`${slot.providerId}:${slot.mode || 'chat'}`}
                      >
                        <WebAiProviderAvatar providerId={slot.providerId} size={15} />
                        <span>{formatQuickSlotChip(slot, isZh)}</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <>
                    <div className="chats-board-launchpad-presets" data-board-launchpad-presets="true">
                      {CHAT_BOARD_PRESETS.slice(0, 5).map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className="chats-board-launchpad-preset-btn"
                          data-board-launchpad-preset={preset.id}
                          title={isZh ? preset.descZh : preset.descEn}
                          onClick={() => applyLaunchpadPreset(preset.id)}
                        >
                          <span className="chats-board-launchpad-preset-icons" aria-hidden="true">
                            {preset.slots.slice(0, 3).map((s, idx) => (
                              <WebAiProviderAvatar key={`${s.providerId}:${idx}`} providerId={s.providerId} size={15} />
                            ))}
                          </span>
                          <span>{isZh ? preset.nameZh : preset.nameEn}</span>
                        </button>
                      ))}
                    </div>

                    <div className="chats-board-launchpad-pills">
                      {(launchpadMoreProviders
                        ? QUICK_DISPATCH_PROVIDER_IDS.slice(0, 8)
                        : QUICK_DISPATCH_PROVIDER_IDS.slice(0, 4)
                      ).map((pid) => {
                        const profile = getProviderProfile(pid)
                        const label = getProviderShortLabel(profile, isZh)
                        const armed = effectiveSlots.some((s) => s.providerId === pid)
                        return (
                          <button
                            key={pid}
                            type="button"
                            className={`chats-board-launchpad-pill is-provider ${armed ? 'is-armed' : ''}`}
                            data-board-launchpad-provider={pid}
                            aria-pressed={armed}
                            onClick={() => toggleLaunchpadProviderSlot(pid)}
                          >
                            <WebAiProviderAvatar providerId={pid} size={17} />
                            <span>{label}</span>
                            {armed && <Icon name="check" />}
                          </button>
                        )
                      })}
                      {!launchpadMoreProviders && QUICK_DISPATCH_PROVIDER_IDS.length > 4 && (
                        <button
                          type="button"
                          className="chats-board-launchpad-pill is-more"
                          onClick={() => setLaunchpadMoreProviders(true)}
                          aria-label={isZh ? '显示更多 AI 厂商' : 'Show more AI providers'}
                        >
                          <span>+{QUICK_DISPATCH_PROVIDER_IDS.slice(4, 8).length}</span>
                        </button>
                      )}
                    </div>
                  </>
                )}

                <div className="chats-board-empty-actions">
                  <button
                    type="button"
                    className="chats-board-primary-btn"
                    data-board-empty-config="true"
                    onClick={() => openEditModal(activeBoard.id)}
                  >
                    <Icon name="sliders" />
                    <span>{isZh ? '自定义发送方案' : 'Configure Slots'}</span>
                  </button>
                  <button
                    type="button"
                    className="chats-board-secondary-btn"
                    data-board-empty-quick="true"
                    onClick={() => setQuickLaunchOpen(true)}
                  >
                    <Icon name="zap" />
                    <span>{isZh ? '快捷模式配额' : 'Quick Spawn'}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {latestSharedTurn && (latestSharedTurn.prompt || Boolean(latestSharedTurn.images?.length)) && (
                <div
                  className={`chats-board-shared-prompt-bar${sharedPromptExpanded ? ' is-expanded' : ''}`}
                  data-board-shared-prompt="true"
                  role="button"
                  tabIndex={0}
                  onClick={() => setSharedPromptExpanded((v) => !v)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setSharedPromptExpanded((v) => !v)
                    }
                  }}
                  title={latestSharedTurn.prompt || (isZh ? '（附件提问）' : '(Attachment prompt)')}
                >
                  {filteredTurns.length > 1 && !turnSearch.trim() ? (
                    <div className="chats-board-turn-stepper" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="chats-board-step-btn"
                        disabled={sharedTurnIndexInFiltered <= 0}
                        title={isZh ? '查看上一轮' : 'Previous turn'}
                        aria-label={isZh ? '查看上一轮' : 'Previous turn'}
                        onClick={() => {
                          if (sharedTurnIndexInFiltered > 0) {
                            setFocusedTurnId(filteredTurns[sharedTurnIndexInFiltered - 1].id)
                          }
                        }}
                      >
                        <Icon name="chevron-left" />
                      </button>
                      <button
                        type="button"
                        className={`chats-board-turn-num is-clickable ${focusedTurnId ? 'is-focused-turn' : ''}`}
                        data-board-turn-scope-toggle="true"
                        title={
                          focusedTurnId
                            ? isZh
                              ? '当前仅展示这一轮 — 点击恢复显示全部轮次'
                              : 'Focused on this turn — click to show all turns'
                            : isZh
                              ? '点击仅聚焦当前这一轮对比'
                              : 'Click to isolate this turn across all cards'
                        }
                        onClick={() => setFocusedTurnId((cur) => (cur ? null : latestSharedTurn.id))}
                      >
                        #{turnNumberById.get(latestSharedTurn.id) ?? activeTurns.length}/{activeTurns.length}
                        {focusedTurnId ? (isZh ? ' · 单轮' : ' · 1t') : ''}
                      </button>
                      <button
                        type="button"
                        className="chats-board-step-btn"
                        disabled={sharedTurnIndexInFiltered < 0 || sharedTurnIndexInFiltered >= filteredTurns.length - 1}
                        title={isZh ? '查看下一轮' : 'Next turn'}
                        aria-label={isZh ? '查看下一轮' : 'Next turn'}
                        onClick={() => {
                          if (sharedTurnIndexInFiltered >= 0 && sharedTurnIndexInFiltered < filteredTurns.length - 1) {
                            const nextTurn = filteredTurns[sharedTurnIndexInFiltered + 1]
                            setFocusedTurnId(nextTurn.id === filteredTurns[filteredTurns.length - 1].id && !focusedTurnId ? null : nextTurn.id)
                          }
                        }}
                      >
                        <Icon name="chevron-right" />
                      </button>
                    </div>
                  ) : (
                    <span className="chats-board-turn-num">
                      #{turnNumberById.get(latestSharedTurn.id) ?? activeTurns.length}
                    </span>
                  )}
                  {latestSharedTurn.turnKind === 'peer-review' && (
                    <span className="chats-board-kind-pill">
                      <Icon name="git-compare" />
                      <span>{isZh ? '互审' : 'Peer Review'}</span>
                    </span>
                  )}
                  {latestSharedTurn.turnKind === 'critique' && (
                    <span className="chats-board-kind-pill">
                      <Icon name="git-compare" />
                      <span>{isZh ? '挑刺' : 'Critique'}</span>
                    </span>
                  )}
                  {latestSharedTurn.targetKeys.length < selectedTargets.length && (
                    <span className="chats-board-targeted-badge">
                      {isZh
                        ? `@点名 ${latestSharedTurn.targetKeys.length}/${selectedTargets.length}`
                        : `@Targeted ${latestSharedTurn.targetKeys.length}/${selectedTargets.length}`}
                    </span>
                  )}
                  {latestSharedTurn.appliedPrefix && (
                    <span className="chats-board-turn-prefix-dot" title={latestSharedTurn.appliedPrefix}>
                      <Icon name="lightbulb" />
                    </span>
                  )}
                  {Boolean(latestSharedTurn.skills?.length) && (
                    <ChatSkillBadges skills={latestSharedTurn.skills} isZh={isZh} theme={theme} compact />
                  )}
                  <span className="chats-board-shared-prompt-text">
                    {latestSharedTurn.prompt
                      ? renderHighlightedText(latestSharedTurn.prompt, turnSearch.trim())
                      : isZh ? '（附件提问）' : '(Attachment prompt)'}
                  </span>
                  {!!latestSharedTurn.images?.length && (
                    <span className="chats-board-shared-prompt-att">
                      <Icon name="attach" />
                      <span>{latestSharedTurn.images.length}</span>
                    </span>
                  )}
                  <div className="chats-board-shared-ops" onClick={(e) => e.stopPropagation()}>
                    {sharedTurnWinnerTarget && (
                      <span
                        className="chats-board-winner-chip"
                        title={isZh ? `本轮已标为最佳：${sharedTurnWinnerTarget.name}` : `Best pick: ${sharedTurnWinnerTarget.name}`}
                      >
                        <Icon name="star-full" />
                        <span>{sharedTurnWinnerTarget.name}</span>
                      </span>
                    )}
                    {sharedTurnReadyKeys.length >= 2 && (
                      <>
                        <button
                          type="button"
                          className="chats-board-prompt-action-btn"
                          data-board-split-compare="true"
                          title={isZh ? '双栏并排精读对比两个 AI 的完整回答' : 'Open head-to-head 2-up split reader'}
                          onClick={handleOpenSplitCompare}
                        >
                          <Icon name="layout" />
                          <span>{isZh ? '双栏对比' : 'Split'}</span>
                        </button>
                        <button
                          type="button"
                          className="chats-board-prompt-action-btn is-critique"
                          data-board-peer-critique="true"
                          disabled={isStreaming}
                          title={isZh ? '一键发起多模型互审：让各 AI 交叉挑刺并给出升级版结论' : 'Run 1-click cross-AI peer review & debate'}
                          onClick={() => handlePeerReview(latestSharedTurn.id)}
                        >
                          <Icon name="git-compare" />
                          <span>{isZh ? '互相挑刺' : 'Critique'}</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="chats-icon-btn chats-board-shared-save-skill"
                      data-board-save-prompt-skill="true"
                      title={isZh ? '保存此提问为通用 Skill（全厂商 @ 复用）' : 'Save prompt as Universal @Skill (All LLMs)'}
                      aria-label={isZh ? '保存此提问为通用 Skill' : 'Save prompt as Universal Skill'}
                      onClick={() => {
                        setSkillModalState({
                          mode: 'create',
                          initialDraft: { instructions: latestSharedTurn.prompt.trim() },
                        })
                      }}
                    >
                      <Icon name="sparkle" />
                    </button>
                  </div>
                  {latestProgress && latestProgress.total > 0 && latestProgress.busy > 0 && (
                    <div className="chats-board-prompt-progress" aria-hidden="true">
                      <span
                        className="chats-board-prompt-progress-fill"
                        style={{
                          width: `${Math.max(10, Math.round(((latestProgress.done + latestProgress.failed) / latestProgress.total) * 100))}%`,
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
              {cols === '1' && selectedTargets.length >= 2 && (
                <div className="chats-board-single-jump-bar" data-board-single-jump="true" role="navigation" aria-label={isZh ? '快速定位 AI 卡片' : 'Quick jump to AI'}>
                  {selectedTargets.map((t) => {
                    const latestRes = latestTurn?.results[t.key]
                    const st: BoardTargetStatus = latestRes?.status ?? 'idle'
                    const isWin = Boolean(latestTurn && latestTurn.winnerKey === t.key)
                    const isMuted = mutedKeySet.has(t.key)
                    return (
                      <button
                        key={t.key}
                        type="button"
                        className={`chats-board-single-jump-pill ${highlightedKey === t.key ? 'is-active' : ''} ${isMuted ? 'is-muted' : ''}`}
                        onClick={() => jumpToCard(t.key)}
                      >
                        <BoardTargetAvatar target={t} status={st} />
                        <span>{t.name}</span>
                        {isWin && <Icon name="star-full" />}
                      </button>
                    )
                  })}
                </div>
              )}
              <div ref={gridRef} className="chats-board-grid" data-cols={cols} data-count={selectedTargets.length}>
                {selectedTargets.map((target) => (
                  <BoardCard
                    key={target.key}
                    target={target}
                    turns={displayedTurns}
                    totalTargetsCount={selectedTargets.length}
                    turnNumberById={turnNumberById}
                    fastestKeyByTurn={fastestKeyByTurn}
                    latestSharedTurnId={latestSharedTurn?.id}
                    latestSharedTurnNum={latestSharedTurn ? (turnNumberById.get(latestSharedTurn.id) ?? activeTurns.length) : undefined}
                    latestSharedTurnTargetKeys={latestSharedTurn?.targetKeys}
                    isZh={isZh}
                    highlighted={highlightedKey === target.key}
                    theme={theme}
                    muted={mutedKeySet.has(target.key)}
                    boardStreaming={isStreaming}
                    isTurnIsolated={Boolean(focusedTurnId && activeTurns.length > 0)}
                    modelsLoading={loadingModelsForId === target.id}
                    connected={boardConnected}
                    providerReady={isTargetProviderReady(target)}
                    dismissedErrors={dismissedErrorKeys}
                    onDismissError={handleDismissBoardError}
                    compactPrompt={selectedTargets.length >= 3}
                    searchQuery={turnSearch.trim()}
                    confirmingResearchKey={confirmingResearchKey}
                    triggeringActionKey={triggeringActionKey}
                    onImageClick={openPhoto}
                    onOpenChat={handleOpenChat}
                    onRetry={(key, p, turnId) => void retryTarget(key, p, turnId)}
                    onStop={(key, turnId) => void stopTarget(key, turnId)}
                    onToggleMute={toggleMuteTarget}
                    onToggleWinner={toggleTurnWinner}
                    onQuoteReply={handleQuoteReply}
                    onCritiqueReply={handleCritiqueReply}
                    onLoadModels={fetchTargetModels}
                    onSwitchModel={handleSwitchTargetModel}
                    onRemove={handleRemoveTarget}
                    onExpand={(key) => setFocusState({ targetKey: key, split: false })}
                    onConfirmResearch={(key, turnId) => void confirmTargetResearch(key, turnId)}
                    onTriggerAction={(key, turnId, roundId, action) => void triggerTargetAction(key, turnId, roundId, action)}
                    onDeleteTurn={deleteTurn}
                  />
                ))}
              </div>
            </>
          )}
        </div>

        <div className="chats-board-composer-wrap">
          {toast && (
            <div className="chats-board-toast" role="status">
              <Icon name="check" />
              <span>{toast}</span>
            </div>
          )}
          {quotedRef && (
            <div className="chats-board-quote-strip" data-board-quote-strip="true">
              <div className="chats-board-quote-strip-main">
                <span className="chats-board-quote-strip-badge">
                  <Icon name="reply" />
                  <span>
                    {isZh ? `引用 ${quotedRef.sourceName} #${quotedRef.turnNum}` : `Quoted ${quotedRef.sourceName} #${quotedRef.turnNum}`}
                  </span>
                </span>
                <span className="chats-board-quote-strip-excerpt" title={quotedRef.fullText}>
                  {quotedRef.excerpt}
                </span>
              </div>
              <div className="chats-board-quote-strip-ops">
                {(['build', 'critique', 'verify'] as const).map((intentId) => (
                  <button
                    key={intentId}
                    type="button"
                    className={`chats-board-quote-intent-btn ${quotedRef.intent === intentId ? 'is-active' : ''}`}
                    data-board-quote-intent={intentId}
                    onClick={() => setQuotedRef((prev) => (prev ? { ...prev, intent: intentId } : null))}
                  >
                    {intentId === 'build'
                      ? isZh ? '深化' : 'Build'
                      : intentId === 'critique'
                        ? isZh ? '挑刺' : 'Critique'
                        : isZh ? '核查' : 'Verify'}
                  </button>
                ))}
                <button
                  type="button"
                  className="chats-board-mini-icon-btn"
                  aria-label={isZh ? '取消引用' : 'Clear quote'}
                  onClick={() => setQuotedRef(null)}
                >
                  <Icon name="close" />
                </button>
              </div>
            </div>
          )}

          {quickLaunchTotal > 0 && (
            <div className="chats-board-quick-armed-strip" data-board-quick-armed-strip="true">
              <span className="chats-board-quick-armed-label">
                <Icon name="zap" />
                <span>{isZh ? `发送时自动新建 ${quickLaunchTotal} 个会话：` : `Auto-spawn ${quickLaunchTotal} on send:`}</span>
              </span>
              {quickLaunchSlots.map((slot) => {
                const key = `${slot.providerId}:${slot.mode || 'chat'}`
                return (
                  <span key={key} className="chats-board-quick-armed-chip" data-quick-armed-chip={key}>
                    <span>{formatQuickSlotChip(slot, isZh)}</span>
                    <button
                      type="button"
                      aria-label={isZh ? '移除此配额' : 'Remove slot'}
                      onClick={() =>
                        setQuickLaunchSlots((prev) =>
                          prev.filter((item) => `${item.providerId}:${item.mode || 'chat'}` !== key),
                        )
                      }
                    >
                      <Icon name="close" />
                    </button>
                  </span>
                )
              })}
              <button type="button" className="chats-board-link-btn" onClick={() => setQuickLaunchOpen(true)}>
                {isZh ? '调整' : 'Edit'}
              </button>
              <button type="button" className="chats-board-link-btn" onClick={() => setQuickLaunchSlots([])}>
                {isZh ? '清空' : 'Clear'}
              </button>
              <span
                className="chats-board-quick-safety-pill is-subtle"
                title={isZh ? '同一 LLM 厂商下任意两个会话自动保持 ≥ 500ms (±10ms) 安全发送间隔' : 'Same-vendor sessions strictly paced ≥ 500ms (±10ms)'}
              >
                <Icon name="shield" />
                <span>{isZh ? '同厂商 ≥500ms' : '≥500ms/vendor'}</span>
              </span>
            </div>
          )}

          {selectedSkills.length > 0 && (
            <ChatSkillChips
              skills={selectedSkills}
              isZh={isZh}
              onRemove={removeBoardSkill}
              onInspect={(skill) => setSkillModalState({ mode: 'browse', skillId: skill.id })}
            />
          )}

          {composerSelections.length > 0 && (
            <NativeComposerChips
              selections={composerSelections}
              isZh={isZh}
              onRemove={removeCloudSelection}
            />
          )}

          {(hasPrefix || mentionedKeys.length > 0) && (
            <div className="chats-board-meta-strip">
              {hasPrefix && (
                <div className={`chats-board-meta-prefix ${prefixEnabled ? 'is-on' : 'is-off'}`}>
                  <button
                    type="button"
                    className="chats-board-prefix-toggle"
                    onClick={() => setPrefixEnabled((v) => !v)}
                    title={isZh ? '点击切换本次是否附加公共前置指令' : 'Toggle shared prefix for this broadcast'}
                  >
                    <Icon name="lightbulb" />
                    <span>{prefixEnabled ? (isZh ? '前缀已启用' : 'Prefix active') : (isZh ? '本次跳过前缀' : 'Prefix paused')}</span>
                  </button>
                  <span className="chats-board-prefix-preview" title={activeBoard.systemPrefix}>
                    {activeBoard.systemPrefix}
                  </span>
                  <button type="button" className="chats-board-link-btn" onClick={() => openEditModal(activeBoard.id)}>
                    {isZh ? '编辑' : 'Edit'}
                  </button>
                </div>
              )}
              {hasPrefix && mentionedKeys.length > 0 && <span className="chats-board-meta-divider" aria-hidden="true" />}
              {mentionedKeys.length > 0 && (
                <div className="chats-board-meta-mentions" data-board-mention-strip="true">
                  <span className="chats-board-mention-label">
                    {isZh ? '仅发给：' : 'Target only:'}
                  </span>
                  {mentionedKeys.map((key) => {
                    const t = targetsByKey.get(key)
                    if (!t) return null
                    return (
                      <span key={key} className="chats-board-mention-chip" style={{ '--board-vendor-color': t.accentColor } as React.CSSProperties}>
                        <span>@{t.name}</span>
                        <button
                          type="button"
                          aria-label={isZh ? `移除 @${t.name}` : `Remove @${t.name}`}
                          onClick={() => setMentionedKeys((prev) => prev.filter((k) => k !== key))}
                        >
                          <Icon name="close" />
                        </button>
                      </span>
                    )
                  })}
                  <button type="button" className="chats-board-link-btn" onClick={() => setMentionedKeys([])}>
                    {isZh ? '恢复全员广播' : 'All members'}
                  </button>
                </div>
              )}
            </div>
          )}

          {mentionPickerOpen && (
            <div ref={mentionPopoverRef} className="chats-board-popover" data-board-mention-picker="true" role="listbox">
              <div className="chats-board-popover-head">
                <span>{isZh ? '通用 @Skill · 云端原生 @ · 成员点名' : 'Universal @Skills · Cloud @ · Mentions'}</span>
                <div className="native-composer-header-actions">
                  {prompt.replace(/(?:^|[\s(])@[^\s]*$/, '').trim().length > 0 && (
                    <button
                      type="button"
                      className="native-composer-skill-action is-save-draft"
                      data-board-at-save-draft-skill="true"
                      title={isZh ? '将当前草稿保存为全厂商通用 Skill' : 'Save current draft as a Universal @Skill'}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const cleanDraft = prompt.replace(/(?:^|[\s(])@[^\s]*$/, '').trim()
                        setMentionPickerOpen(false)
                        setSkillModalState({ mode: 'create', initialDraft: { instructions: cleanDraft } })
                      }}
                    >
                      <Icon name="sparkle" />
                      <span>{isZh ? '存草稿' : 'Save Draft'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="native-composer-skill-action is-primary"
                    data-board-at-create-skill="true"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setMentionPickerOpen(false)
                      setSkillModalState({ mode: 'create' })
                    }}
                  >
                    <Icon name="add" />
                    <span>{isZh ? '新建' : 'New'}</span>
                  </button>
                  <button
                    type="button"
                    className="native-composer-skill-action"
                    data-board-at-manage-skills="true"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setMentionPickerOpen(false)
                      setSkillModalState({ mode: 'browse' })
                    }}
                  >
                    <Icon name="sliders" />
                    <span>{isZh ? '管理' : 'Manage'}</span>
                  </button>
                </div>
              </div>
              {skillMentionCandidates.length > 0 && (
                <div className="native-composer-group is-local-skills" data-at-source="local">
                  <div className="native-composer-group-title is-local">
                    <span>{isZh ? '本软件 · 通用 Skill（全厂商同步复用）' : 'Aexus Universal Skills (All LLMs)'}</span>
                    <span className="native-composer-source-pill is-local">{isZh ? '本软件负责' : 'Aexus Local'}</span>
                  </div>
                  {skillMentionCandidates.map((skill, idx) => {
                    const isActive = idx === mentionActiveIdx
                    return (
                      <button
                        key={`skill:${skill.id}`}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        data-board-skill-option={skill.slug}
                        data-at-source="local"
                        className={`chats-board-popover-item is-local-skill-option${isActive ? ' is-keyboard-active' : ''}`}
                        style={{ '--skill-accent': skillAccentHex(skill.accent) } as React.CSSProperties}
                        onMouseEnter={() => setMentionActiveIdx(idx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pickMentionSkill(skill)}
                      >
                        <span className="native-composer-skill-orb" aria-hidden="true">
                          <Icon name={skill.icon || 'sparkle'} />
                        </span>
                        <span className="chats-board-popover-name">
                          {skill.name}
                          <span className="native-composer-option-slug">@{skill.slug}</span>
                          {skill.description && <small className="chats-board-popover-desc">{skill.description}</small>}
                        </span>
                        <span className="native-composer-item-badge is-local">{isZh ? '本软件通用' : 'Aexus'}</span>
                      </button>
                    )
                  })}
                </div>
              )}
              {cloudMentionCandidates.length > 0 && (
                <div className="native-composer-group is-cloud-native" data-at-source="cloud">
                  <div className="native-composer-group-title is-cloud">
                    <span>{isZh ? '云端原生 @ 应用与工具' : 'Cloud-Native @ Apps & Tools'}</span>
                    <span className="native-composer-source-pill is-cloud">{isZh ? '网页端原生' : 'Cloud Native'}</span>
                  </div>
                  {cloudMentionCandidates.map((choice, cIdx) => {
                    const flatIdx = skillMentionCandidates.length + cIdx
                    const isActive = flatIdx === mentionActiveIdx
                    return (
                      <button
                        key={`cloud:${choice.kind}:${choice.label}`}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        data-at-source="cloud"
                        data-board-cloud-option={choice.label}
                        className={`chats-board-popover-item is-cloud-option${isActive ? ' is-keyboard-active' : ''}`}
                        onMouseEnter={() => setMentionActiveIdx(flatIdx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pickCloudChoice(choice)}
                      >
                        <span className="native-composer-chip-cloud-orb" aria-hidden="true">
                          <Icon name="plug" />
                        </span>
                        <span className="chats-board-popover-name">
                          @{choice.label}
                          {choice.description && <small className="chats-board-popover-desc">{choice.description}</small>}
                        </span>
                        {choice.providerLabel && (
                          <span className="chats-board-vendor-pill is-compact">{choice.providerLabel}</span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
              {mentionCandidates.length > 0 && (
                <div className="native-composer-group is-cloud-native" data-at-source="board-member">
                  <div className="native-composer-group-title is-cloud">
                    <span>{isZh ? 'Board 定向 @ 点名成员' : 'Target Specific Board AIs'}</span>
                    <span className="native-composer-source-pill is-cloud">{isZh ? '仅点名成员' : 'Target Only'}</span>
                  </div>
                  {mentionCandidates.map((t, tIdx) => {
                    const flatIdx = skillMentionCandidates.length + cloudMentionCandidates.length + tIdx
                    const isActive = flatIdx === mentionActiveIdx
                    return (
                      <button
                        key={t.key}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        data-at-source="board-member"
                        className={`chats-board-popover-item is-cloud-option${isActive ? ' is-keyboard-active' : ''}`}
                        style={{ '--board-vendor-color': t.accentColor } as React.CSSProperties}
                        onMouseEnter={() => setMentionActiveIdx(flatIdx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pickMentionTarget(t)}
                      >
                        <BoardTargetAvatar target={t} />
                        <span className="chats-board-popover-name">{t.name}</span>
                        {t.name.trim().toLowerCase() !== t.vendorLabel.trim().toLowerCase() && (
                          <span className="chats-board-vendor-pill is-compact">{t.vendorLabel}</span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
              {flatMentionOptions.length === 0 && (
                <div className="chats-at-empty">
                  {isZh ? '没有匹配的通用 Skill 或成员，点击上方「新建」或「存草稿」立即创建一个。' : 'No matching universal skills or AIs — click "New" or "Save Draft" above to create one.'}
                </div>
              )}
            </div>
          )}

          {slashPickerOpen && (
            <div ref={slashPopoverRef} className="chats-board-popover is-slash-palette" data-board-slash-palette="true" role="listbox">
              <div className="chats-board-popover-head">
                <span>{isZh ? '/ 快捷指令 · 模式与工具' : '/ Slash Commands · Modes & Tools'}</span>
                <span className="chats-board-popover-hint">{isZh ? '↑↓ 选择 · Enter / Tab 执行' : '↑↓ Navigate · Enter / Tab'}</span>
              </div>
              {boardSlashCommands.length === 0 ? (
                <div className="chats-at-empty">
                  {isZh ? '没有匹配的斜杠指令' : 'No matching slash commands'}
                </div>
              ) : (
                <div className="chats-board-slash-list">
                  {boardSlashCommands.map((cmd, idx) => {
                    const isActive = idx === slashActiveIdx
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        data-board-slash-cmd={cmd.id}
                        className={`chats-board-popover-item is-slash-item${isActive ? ' is-keyboard-active' : ''}`}
                        onMouseEnter={() => setSlashActiveIdx(idx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => pickSlashCommand(cmd)}
                      >
                        <span className="chats-board-slash-icon" aria-hidden="true">
                          <Icon name={cmd.icon} />
                        </span>
                        <span className="chats-board-slash-cmd">{cmd.command}</span>
                        <span className="chats-board-popover-name">
                          {cmd.label}
                          <small className="chats-board-popover-desc">{cmd.description}</small>
                        </span>
                        {cmd.badge && <span className="chats-board-vendor-pill is-compact">{cmd.badge}</span>}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {presetsOpen && (
            <div ref={presetsPopoverRef} className="chats-board-popover is-presets" data-board-presets-popover="true">
              <div className="chats-board-popover-head">
                <span>{isZh ? '快捷群发指令模板' : 'Quick Broadcast Templates'}</span>
              </div>
              {BOARD_PROMPT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="chats-board-popover-item"
                  onClick={() => {
                    const snippet = isZh ? preset.textZh : preset.textEn
                    setPrompt(prompt ? `${snippet}${prompt}` : snippet)
                    setPresetsOpen(false)
                    composerRef.current?.focus()
                  }}
                >
                  <Icon name="notebook" />
                  <div className="chats-board-preset-copy">
                    <strong>{isZh ? preset.labelZh : preset.labelEn}</strong>
                    <small>{isZh ? preset.textZh.trim() : preset.textEn.trim()}</small>
                  </div>
                </button>
              ))}
            </div>
          )}

          {!!attachments.length && (
            <div className="attachment-strip chats-board-draft-images">
              {attachments.map((file) => (
                <span key={file.id} className="attachment-pill" data-attachment-name={file.name}>
                  {file.preview ? <img src={file.preview} alt="" /> : <Icon name={fileIconName(file)} />}
                  <span>{file.name}</span>
                  <button
                    type="button"
                    className="chats-icon-btn chats-attachment-remove-btn"
                    aria-label={(isZh ? '移除 ' : 'Remove ') + file.name}
                    onClick={() => updateAttachments(activeBoard.id, (list) => list.filter((item) => item.id !== file.id))}
                  >
                    <Icon name="close" />
                  </button>
                </span>
              ))}
            </div>
          )}
          {axFiles && (
            <span className="chats-reply-status" role="status">
              {isZh
                ? 'Mac 无障碍成员仅支持纯文字，已自动跳过该成员的附件上传。'
                : 'Mac Accessibility members support text only; attachments will be skipped for them.'}
            </span>
          )}
          {uploadingFiles && (
            <span className="chats-reply-status" role="status">
              {isZh ? '正在上传附件…' : 'Adding attachments…'}
            </span>
          )}
          {uploadErrors[activeBoard.id] && (
            <span className="chats-round-error" role="alert">
              {uploadErrors[activeBoard.id]}
            </span>
          )}
          <div className="chats-composer chats-board-composer">
            {(configuredSlotTotal > 0 || hasTaskModeProviders) && (
              <div className="chats-board-composer-dock" data-board-composer-dock="true">
                {hasTaskModeProviders && (
                  <div
                    className="chats-board-mode-switch"
                    role="group"
                    data-board-mode-switch="true"
                    aria-label={isZh ? '聊天模式或任务模式' : 'Chat or Task Mode'}
                  >
                    <button
                      type="button"
                      className={`chats-board-mode-opt${boardModeKind === 'chat' ? ' is-active' : ''}`}
                      data-board-mode-opt="chat"
                      aria-pressed={boardModeKind === 'chat'}
                      onClick={() => handleApplyBoardModeKind('chat')}
                    >
                      <Icon name="comment-discussion" />
                      <span>{isZh ? '聊天模式' : 'Chat'}</span>
                    </button>
                    <button
                      type="button"
                      className={`chats-board-mode-opt${boardModeKind === 'task' ? ' is-active' : ''}`}
                      data-board-mode-opt="task"
                      aria-pressed={boardModeKind === 'task'}
                      title={
                        hasChatGptInBoard
                          ? isZh
                            ? 'Gemini/Grok 切任务模式（ChatGPT 保持聊天模式）'
                            : 'Gemini/Grok Task mode (ChatGPT stays Chat)'
                          : isZh
                            ? '切换为任务模式 (Work)'
                            : 'Switch to Task / Work mode'
                      }
                      onClick={() => handleApplyBoardModeKind('task')}
                    >
                      <Icon name="checklist" />
                      <span>{isZh ? '任务模式' : 'Task'}</span>
                    </button>
                  </div>
                )}
                {hasChatGptInBoard && (
                  <span
                    className="chats-board-dock-pill is-gpt-guard"
                    data-board-gpt-guard="true"
                    title={isZh ? `ChatGPT 使用聊天模式 + ${chatGptEffortLabel} 推理（保留 Pro 配额）` : `ChatGPT uses Chat mode + ${chatGptEffortLabel} (Pro reserved)`}
                  >
                    <WebAiProviderAvatar providerId="chatgpt" size={13} />
                    <span>{isZh ? `GPT · 聊天 · ${chatGptEffortLabel}` : `GPT · Chat · ${chatGptEffortLabel}`}</span>
                  </span>
                )}
                {configuredSlotTotal > 0 && (
                  <button
                    type="button"
                    className="chats-board-dock-pill is-config"
                    data-board-dock-config="true"
                    onClick={() => openEditModal(activeBoard.id)}
                    title={isZh ? '修改默认新建发送方案' : 'Edit fresh-spawn slot config'}
                  >
                    <Icon name="sliders" />
                    <span>
                      {effectiveSlots
                        .slice(0, 2)
                        .map((s) => formatQuickSlotChip(s, isZh))
                        .join(' + ')}
                      {effectiveSlots.length > 2 ? ` +${effectiveSlots.length - 2}` : ''}
                    </span>
                  </button>
                )}
                {selectedTargets.length > 0 && configuredSlotTotal > 0 && (
                  <button
                    type="button"
                    className={`chats-board-dock-pill is-fresh${forceFreshNextSend || activeBoard.freshPerSend ? ' is-active' : ''}`}
                    data-board-dock-fresh="true"
                    aria-pressed={forceFreshNextSend || Boolean(activeBoard.freshPerSend)}
                    title={
                      isZh
                        ? '点击切换：下条消息是否重新新建一组全新会话发送'
                        : 'Toggle spawning a brand-new set of fresh chats on next send'
                    }
                    onClick={() => {
                      if (activeBoard.freshPerSend) {
                        updateBoard(activeBoard.id, { freshPerSend: false })
                        setForceFreshNextSend(false)
                      } else {
                        setForceFreshNextSend((v) => !v)
                      }
                    }}
                  >
                    <Icon name="sparkle" />
                    <span>
                      {activeBoard.freshPerSend
                        ? isZh ? '每次新开' : 'Always Fresh'
                        : forceFreshNextSend
                          ? isZh ? '下条新开' : 'Fresh Next'
                          : isZh ? '新开一轮' : 'Fresh Batch'}
                    </span>
                  </button>
                )}
                {sameVendorGroups.length > 0 && (
                  <span
                    className="chats-board-dock-pill is-safety"
                    data-board-dock-safety="true"
                    title={isZh ? '同厂商多会话自动保持 ≥500ms (±10ms) 错峰发送 + 瞬时限流延迟重试兜底' : 'Same-vendor sessions strictly paced ≥500ms (±10ms) with delayed retry fallback'}
                  >
                    <Icon name="shield" />
                    <span>{isZh ? '≥0.5s 延迟兜底' : '≥0.5s paced'}</span>
                  </span>
                )}
              </div>
            )}
            <input
              type="file"
              multiple
              hidden
              ref={fileInput}
              onChange={(e) => {
                const files = Array.from(e.target.files ?? [])
                e.target.value = ''
                void addFiles(files)
              }}
            />
            <textarea
              ref={composerRef}
              className="chats-board-composer-input"
              rows={1}
              value={prompt}
              onChange={(e) => handleComposerChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
              onSelect={(e) => {
                const el = e.currentTarget
                if (mentionPickerOpen || slashPickerOpen) {
                  syncComposerTriggers(el.value, el.selectionStart ?? el.value.length)
                }
              }}
              onPaste={(event) => {
                const files = pastedFiles(event.clipboardData)
                if (files.length) {
                  event.preventDefault()
                  void addFiles(files)
                  return
                }
                const plain = event.clipboardData.getData('text/plain')
                if (!plain) {
                  void readNativeClipboardImage().then((nativeImg) => {
                    if (nativeImg) void addFiles([nativeImg])
                  })
                }
              }}
              onKeyDown={handleComposerKeyDown}
              disabled={!composerEnabled}
              placeholder={
                shouldSpawnOnSend && configuredSlotTotal > 0
                  ? isZh
                    ? `一键新建 ${configuredSlotTotal} 个网页端会话并群发…（输入 @ 挂载技能/云端工具 · 输入 / 切模式与工具）`
                    : `One-click spawn & send to ${configuredSlotTotal} fresh web chats… (@ skills/tools · / commands)`
                  : selectedTargets.length === 0
                    ? isZh
                      ? '先在上方选择预设或配置新建方案，再直接一键群发…'
                      : 'Pick a preset or configure fresh slots above, then send…'
                    : effectiveSendTargets.length === 0
                      ? isZh
                        ? '当前全部成员已静音，取消静音或输入 @ 点名提问…'
                        : 'All members are muted. Unmute or type @ to target specific AIs…'
                      : mentionedKeys.length > 0
                        ? isZh
                          ? `定向发给 ${effectiveSendTargets.length} 个 @点名 AI…`
                          : `Send to ${effectiveSendTargets.length} @mentioned AI(s)…`
                        : isZh
                          ? `向「${activeBoardDisplayName}」的 ${effectiveSendTargets.length} 个新会话同步发送…（@ 技能与点名 · / 模式与工具）`
                          : `Broadcast to ${effectiveSendTargets.length} fresh ${effectiveSendTargets.length === 1 ? 'chat' : 'chats'} in "${activeBoardDisplayName}"… (@ skills · / commands)`
              }
            />
            <div className="chats-board-composer-bar">
              <div className="chats-board-composer-tools">
                <button
                  type="button"
                  className="chats-icon-btn"
                  aria-label={isZh ? '添加文件或图片' : 'Attach files or images'}
                  title={isZh ? '添加文件或图片（支持拖拽）' : 'Attach files or images (drag & drop supported)'}
                  disabled={!composerEnabled}
                  onClick={() => fileInput.current?.click()}
                >
                  <Icon name="attach" />
                </button>
                <button
                  type="button"
                  className={`chats-icon-btn ${mentionPickerOpen ? 'is-active' : ''}`}
                  data-board-mention-btn="true"
                  aria-label={isZh ? '@ 调用通用技能、云端原生工具或点名 AI' : '@ Universal skills, cloud tools or target AIs'}
                  title={isZh ? '@ 调用通用技能、云端原生工具或点名 AI' : '@ Universal skills, cloud tools or target AIs'}
                  onClick={() => {
                    setPresetsOpen(false)
                    setSlashPickerOpen(false)
                    if (mentionPickerOpen) {
                      setMentionPickerOpen(false)
                      composerRef.current?.focus()
                      return
                    }
                    const el = composerRef.current
                    const caret = el?.selectionStart ?? prompt.length
                    const before = prompt.slice(0, caret)
                    const after = prompt.slice(caret)
                    const needsSpace = before.length > 0 && !/[\s(（]$/.test(before)
                    const insert = needsSpace ? ' @' : '@'
                    const nextVal = `${before}${insert}${after}`
                    const nextCaret = caret + insert.length
                    setPrompt(nextVal)
                    setMentionQuery('')
                    setMentionPickerOpen(true)
                    requestAnimationFrame(() => {
                      const target = composerRef.current
                      if (!target) return
                      target.focus()
                      target.setSelectionRange(nextCaret, nextCaret)
                    })
                  }}
                >
                  <span className="chats-board-at-glyph">@</span>
                </button>
                <button
                  type="button"
                  className={`chats-icon-btn ${slashPickerOpen ? 'is-active' : ''}`}
                  data-board-slash-btn="true"
                  aria-label={isZh ? '/ 斜杠指令（聊天/任务模式、工具、模板）' : '/ Slash commands (Chat/Task mode, tools, templates)'}
                  title={isZh ? '/ 斜杠指令（聊天/任务模式、工具、模板）' : '/ Slash commands (Chat/Task mode, tools, templates)'}
                  onClick={() => {
                    setMentionPickerOpen(false)
                    setPresetsOpen(false)
                    if (slashPickerOpen) {
                      setSlashPickerOpen(false)
                      composerRef.current?.focus()
                      return
                    }
                    const el = composerRef.current
                    const caret = el?.selectionStart ?? prompt.length
                    const before = prompt.slice(0, caret)
                    const after = prompt.slice(caret)
                    const needsSpace = before.length > 0 && !/[\s(（]$/.test(before)
                    const insert = needsSpace ? ' /' : '/'
                    const nextVal = `${before}${insert}${after}`
                    const nextCaret = caret + insert.length
                    setPrompt(nextVal)
                    setSlashQuery('')
                    setSlashPickerOpen(true)
                    requestAnimationFrame(() => {
                      const target = composerRef.current
                      if (!target) return
                      target.focus()
                      target.setSelectionRange(nextCaret, nextCaret)
                    })
                  }}
                >
                  <span className="chats-board-at-glyph">/</span>
                </button>
                <button
                  type="button"
                  className="chats-icon-btn"
                  data-board-skills-btn="true"
                  aria-label={isZh ? '管理本地技能库 (@Skill)' : 'Manage local @Skills'}
                  title={isZh ? '管理本地技能库 (@Skill)' : 'Manage local @Skills'}
                  onClick={() => {
                    setMentionPickerOpen(false)
                    setSlashPickerOpen(false)
                    setPresetsOpen(false)
                    setSkillModalState({ mode: localSkills.length ? 'browse' : 'create' })
                  }}
                >
                  <Icon name="sparkle" />
                </button>
                <button
                  type="button"
                  className={`chats-icon-btn ${configuredSlotTotal > 0 ? 'is-active' : ''}`}
                  data-board-composer-quick-btn="true"
                  aria-label={isZh ? '配置新建会话厂商、模式与并发数' : 'Configure fresh-spawn providers, modes & counts'}
                  title={isZh ? '配置新建会话厂商、聊天/任务模式、模型与并发数' : 'Configure fresh-spawn providers, Chat/Task modes, models & counts'}
                  onClick={() => {
                    setMentionPickerOpen(false)
                    setSlashPickerOpen(false)
                    setPresetsOpen(false)
                    setQuickLaunchOpen(true)
                  }}
                >
                  <Icon name="zap" />
                </button>
                <button
                  type="button"
                  className={`chats-icon-btn ${presetsOpen ? 'is-active' : ''}`}
                  data-board-presets-btn="true"
                  aria-label={isZh ? '快捷群发模板' : 'Prompt templates'}
                  title={isZh ? '快捷群发模板' : 'Prompt templates'}
                  disabled={!composerEnabled}
                  onClick={() => {
                    setMentionPickerOpen(false)
                    setSlashPickerOpen(false)
                    setPresetsOpen((v) => !v)
                  }}
                >
                  <Icon name="notebook" />
                </button>
              </div>
              <div className="chats-board-composer-right">
                {shouldSpawnOnSend && configuredSlotTotal > 0 ? (
                  <span className="chats-board-composer-target-hint is-quick" data-board-composer-spawn-hint="true">
                    <Icon name="zap" />
                    <span>{isZh ? `一键新建 ${configuredSlotTotal} 会话` : `Spawn ${configuredSlotTotal} fresh`}</span>
                  </span>
                ) : selectedTargets.length > 0 ? (
                  <div className="chats-board-composer-roster" data-board-composer-roster="true">
                    <div className="chats-board-roster-chips" role="group" aria-label={isZh ? '发送对象快捷开关（点击暂停/恢复，Alt+点击独发）' : 'Quick toggle broadcast recipients (click to mute, Alt+click to solo)'}>
                      {selectedTargets.slice(0, 5).map((t) => {
                        const isArmed =
                          mentionedKeys.length > 0 ? mentionedKeys.includes(t.key) : !mutedKeySet.has(t.key)
                        return (
                          <button
                            key={t.key}
                            type="button"
                            className={`chats-board-roster-chip ${isArmed ? 'is-armed' : 'is-paused'}`}
                            data-board-roster-chip={t.key}
                            aria-pressed={isArmed}
                            title={
                              isArmed
                                ? isZh
                                  ? `${t.name}（已启用 · 点击暂停，Alt+点击仅发给它）`
                                  : `${t.name} (Active · Click to pause, Alt+click to solo)`
                                : isZh
                                  ? `${t.name}（已暂停 · 点击恢复参与）`
                                  : `${t.name} (Paused · Click to include)`
                            }
                            onClick={(e) => handleRosterChipClick(t.key, e.altKey || e.shiftKey)}
                          >
                            <BoardTargetAvatar target={t} />
                          </button>
                        )
                      })}
                      {selectedTargets.length > 5 && (
                        <button
                          type="button"
                          className="chats-board-roster-overflow"
                          data-board-roster-overflow="true"
                          title={isZh ? `共 ${selectedTargets.length} 个新会话，点击调整配置` : `${selectedTargets.length} fresh sessions — click to configure`}
                          onClick={() => openEditModal(activeBoard.id)}
                        >
                          +{selectedTargets.length - 5}
                        </button>
                      )}
                      <button
                        type="button"
                        className="chats-board-roster-add-btn"
                        data-board-roster-config="true"
                        title={isZh ? '修改新建发送方案' : 'Configure fresh-spawn slots'}
                        aria-label={isZh ? '修改新建发送方案' : 'Configure fresh-spawn slots'}
                        onClick={() => openEditModal(activeBoard.id)}
                      >
                        <Icon name="sliders" />
                      </button>
                    </div>
                    {effectiveSendTargets.length > 0 && (
                      <span className="chats-board-composer-target-hint">
                        {mentionedKeys.length > 0
                          ? `@ ${effectiveSendTargets.length} AI`
                          : mutedCount > 0
                            ? `${effectiveSendTargets.length}/${selectedTargets.length}`
                            : `${effectiveSendTargets.length} ${isZh ? 'AI' : effectiveSendTargets.length === 1 ? 'AI' : 'AIs'}`}
                      </span>
                    )}
                  </div>
                ) : null}
                {isStreaming && (
                  <button
                    type="button"
                    className="chats-board-send-btn is-stop"
                    onClick={() => void stopAll()}
                    title={isZh ? '停止全部' : 'Stop all'}
                    aria-label={isZh ? '停止全部' : 'Stop all'}
                  >
                    <Icon name="debug-stop" />
                  </button>
                )}
                {(!isStreaming || prompt.trim() || attachments.length > 0 || selectedSkills.length > 0) && (
                  <button
                    type="button"
                    className="chats-board-send-btn"
                    data-board-send-btn="true"
                    disabled={!canSend}
                    onClick={handleSend}
                    title={isZh ? '一键发送 (Enter)' : 'Send (Enter)'}
                    aria-label={isZh ? '一键发送' : 'Send'}
                  >
                    <Icon name="arrow-up" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </main>

      {photo && <BoardPhotoLightbox photo={photo} isZh={isZh} onClose={() => setPhoto(null)} />}

      {synthModalOpen && latestTurn && (
        <BoardSynthesisModal
          theme={theme}
          isZh={isZh}
          webTargets={selectedTargets.filter((t) => t.kind === 'web')}
          selectedTargets={selectedTargets}
          turns={activeTurns}
          latestTurn={latestTurn}
          onStart={({ synthesizerKey, mode, customPrompt }) =>
            void synthesizeTurn({ turnId: latestTurn.id, synthesizerKey, mode, customPrompt, isZh })
          }
          onClose={() => setSynthModalOpen(false)}
        />
      )}

      {focusedTarget && focusState && (
        <BoardFocusModal
          theme={theme}
          isZh={isZh}
          target={focusedTarget}
          targets={selectedTargets}
          turns={displayedTurns}
          turnNumberById={turnNumberById}
          initialSplit={focusState.split}
          initialCompareKey={focusState.compareKey}
          muted={mutedKeySet.has(focusedTarget.key)}
          mutedKeys={mutedKeySet}
          connected={boardConnected}
          providerReady={isTargetProviderReady(focusedTarget)}
          isTargetProviderReady={isTargetProviderReady}
          boardStreaming={isStreaming}
          dismissedErrors={dismissedErrorKeys}
          onDismissError={handleDismissBoardError}
          confirmingResearchKey={confirmingResearchKey}
          triggeringActionKey={triggeringActionKey}
          onSelectTarget={(key) => setFocusState((prev) => (prev ? { ...prev, targetKey: key } : { targetKey: key }))}
          onToggleMute={toggleMuteTarget}
          onToggleWinner={toggleTurnWinner}
          onQuoteReply={handleQuoteReply}
          onCritiqueReply={handleCritiqueReply}
          onQuickSend={(text, keys) => {
            setFocusedTurnId(null)
            void sendPrompt(text, { usePrefix: prefixEnabled, targetKeysOverride: keys })
          }}
          onImageClick={openPhoto}
          onOpenExternal={openExternalUrl}
          onRetry={(key, p, turnId) => void retryTarget(key, p, turnId)}
          onStop={(key, turnId) => void stopTarget(key, turnId)}
          onOpenChat={handleOpenChat}
          onConfirmResearch={(key, turnId) => void confirmTargetResearch(key, turnId)}
          onTriggerAction={(key, turnId, roundId, action) => void triggerTargetAction(key, turnId, roundId, action)}
          onClose={() => setFocusState(null)}
        />
      )}

      {editorState && (
        <BoardEditorModal
          mode={editorState.mode}
          initial={editorState.mode === 'edit' ? editingBoard : undefined}
          defaultName={
            editorState.mode === 'create'
              ? isZh
                ? `讨论板 ${boards.length + 1}`
                : `Board ${boards.length + 1}`
              : (editingBoard?.name ?? 'Board')
          }
          theme={theme}
          isZh={isZh}
          status={status}
          canDelete={editorState.mode === 'edit' && boards.length > 1}
          onSave={handleSaveEditor}
          onDelete={handleDeleteFromEditor}
          onClose={() => setEditorState(null)}
        />
      )}

      {dirContextMenu &&
        (() => {
          const ctxBoard = boards.find((b) => b.id === dirContextMenu.boardId)
          if (!ctxBoard) return null
          const menuNode = (
            <div
              ref={dirContextMenuRef}
              className="chats-board-context-portal"
              data-theme={theme}
              style={{ left: dirContextMenu.x, top: dirContextMenu.y }}
            >
              <div className="chats-board-dropdown-menu is-context-menu" role="menu" data-board-context-menu={ctxBoard.id}>
                {onOrganize && (
                  <button
                    type="button"
                    role="menuitem"
                    className="chats-board-dropdown-item"
                    data-board-ctx-organize={ctxBoard.id}
                    onClick={() => {
                      setDirContextMenu(null)
                      onOrganize(ctxBoard.id)
                    }}
                  >
                    <Icon name="tag" />
                    <span>{isZh ? '加入分类' : 'Add to category'}</span>
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="chats-board-dropdown-item"
                  onClick={() => {
                    setDirContextMenu(null)
                    onEnsureVisible?.()
                    openEditModal(ctxBoard.id)
                  }}
                >
                  <Icon name="sliders" />
                  <span>{isZh ? '自定义讨论板' : 'Customize'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="chats-board-dropdown-item"
                  onClick={() => {
                    setDirContextMenu(null)
                    onEnsureVisible?.()
                    void ensureBoardPersisted(ctxBoard).finally(() => {
                      setAccessModalBoard({ id: ctxBoard.id, name: displayBoardName(ctxBoard, isZh) })
                    })
                  }}
                >
                  <Icon name="shield" />
                  <span>{isZh ? '员工授权' : 'Employee Access'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="chats-board-dropdown-item"
                  onClick={() => {
                    setDirContextMenu(null)
                    togglePinBoard(ctxBoard.id)
                  }}
                >
                  <Icon name="pinned" />
                  <span>{ctxBoard.pinned ? (isZh ? '取消置顶' : 'Unpin') : (isZh ? '置顶' : 'Pin')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="chats-board-dropdown-item"
                  onClick={() => {
                    setDirContextMenu(null)
                    duplicateBoard(ctxBoard.id, isZh ? '副本' : 'Copy')
                  }}
                >
                  <Icon name="copy" />
                  <span>{isZh ? '复制讨论板' : 'Duplicate'}</span>
                </button>
                {boards.length > 1 && (
                  <>
                    <div className="chats-board-dropdown-sep" role="separator" />
                    <button
                      type="button"
                      role="menuitem"
                      className={`chats-board-dropdown-item is-danger ${confirmDeleteBoardId === ctxBoard.id ? 'is-confirming' : ''}`}
                      onClick={() => {
                        if (confirmDeleteBoardId !== ctxBoard.id) {
                          setConfirmDeleteBoardId(ctxBoard.id)
                          return
                        }
                        setConfirmDeleteBoardId(null)
                        setDirContextMenu(null)
                        deleteBoard(ctxBoard.id)
                      }}
                    >
                      <Icon name={confirmDeleteBoardId === ctxBoard.id ? 'check' : 'trash'} />
                      <span>
                        {confirmDeleteBoardId === ctxBoard.id
                          ? (isZh ? '再次点击确认删除' : 'Click again to confirm')
                          : (isZh ? '删除讨论板' : 'Delete')}
                      </span>
                    </button>
                  </>
                )}
              </div>
            </div>
          )
          return typeof document !== 'undefined' ? createPortal(menuNode, document.body) : menuNode
        })()}
      {accessModalBoard && (
        <ChatsAccessModal
          mode="board"
          targetId={accessModalBoard.id}
          targetName={accessModalBoard.name}
          onClose={() => setAccessModalBoard(null)}
          onSaved={() => void refreshBoards()}
        />
      )}
      {skillModalState && (
        <ChatsSkillModal
          theme={theme}
          isZh={isZh}
          skills={localSkills}
          initialMode={skillModalState.mode}
          initialSkillId={skillModalState.skillId}
          initialDraft={skillModalState.initialDraft}
          onSave={saveSkill}
          onDelete={deleteSkill}
          onPickSkill={(skill) => {
            attachBoardSkill(skill)
            requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
          }}
          onClose={() => setSkillModalState(null)}
        />
      )}
      {quickLaunchOpen && (
        <BoardQuickLaunchModal
          theme={theme}
          isZh={isZh}
          status={status}
          slots={quickModalDraftSlots}
          onChangeSlots={(nextSlots) => {
            setQuickModalDraftSlots(nextSlots)
            setQuickLaunchSlots(nextSlots)
          }}
          onSaveAsDefault={(nextSlots) => {
            setQuickModalDraftSlots(nextSlots)
            setQuickLaunchSlots(nextSlots)
            updateBoard(activeBoard.id, { defaultSlots: nextSlots })
            if (selectedTargets.length > 0 && nextSlots.length > 0) {
              setForceFreshNextSend(true)
            }
          }}
          onClose={() => {
            setQuickLaunchOpen(false)
            requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
          }}
        />
      )}
    </div>
  )
})
