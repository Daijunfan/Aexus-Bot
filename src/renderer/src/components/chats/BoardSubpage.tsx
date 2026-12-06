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
  type ReactNode,
} from 'react'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import type { ChatBoardQuickSlot, ChatInteractiveAction, ChatSkill, ChatSkillRef, ChatStatusSnapshot } from '../../../../shared/chats'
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
import { ChatSkillBadges, ChatSkillChips, skillToRef } from './ChatSkillBadges'
import { ChatsSkillModal, type ChatSkillModalDraft } from './ChatsSkillModal'
import { useChatSkills } from './useChatSkills'
import {
  BoardFocusModal,
  BoardPhotoLightbox,
  BoardSynthesisModal,
  BoardSynthesisPanel,
} from './BoardOverlays'
import { BoardTargetAvatar } from './BoardTargetAvatar'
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
  formatBoardMarkdown,
  useChatsBoard,
  type BoardDefinition,
  type BoardGridCols,
  type BoardPatch,
  type BoardTarget,
  type BoardTargetStatus,
  type BoardTurn,
} from './useChatsBoard'
import '../../styles/chats-board.css'

const INTERNAL_IMAGE_GEN_TOOL_RE = /image_gen|dalle|t2uay3k\.sj1|picture_v2|create_image|image_generation/i

export interface BoardSubpageProps {
  active: boolean
  status: ChatStatusSnapshot | null
  groups: ChatGroupView[]
  theme?: 'light' | 'dark'
  onRefreshStatus: () => Promise<void>
  onOpenWebChat: (id: string) => void
  onOpenBotChat?: (groupId: string) => void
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
  latestSharedTurnId,
  isZh,
  muted,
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
  onRemove,
  onExpand,
  onImageClick,
  onOpenChat,
  onConfirmResearch,
  onTriggerAction,
  onDeleteTurn,
  theme = 'light',
}: {
  target: BoardTarget
  turns: BoardTurn[]
  totalTargetsCount: number
  turnNumberById: Map<string, number>
  latestSharedTurnId?: string
  isZh: boolean
  theme?: 'light' | 'dark'
  muted: boolean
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
  const followBottom = useRef(true)
  const [showJumpBottom, setShowJumpBottom] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null)
  const [expandedPrompts, setExpandedPrompts] = useState<Record<string, boolean>>({})
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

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
  const hasSubRow = showVendorPill || Boolean(target.model) || Boolean(target.modeLabel)

  useEffect(() => {
    const el = bodyRef.current
    if (!el || !followBottom.current) return
    el.scrollTop = el.scrollHeight
  }, [relevantTurns.length, latest?.result.text, latest?.result.thinkingText, latest?.result.status])

  useEffect(() => {
    const inner = innerRef.current
    const scroller = bodyRef.current
    if (!inner || !scroller || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (followBottom.current) {
        scroller.scrollTop = scroller.scrollHeight
      }
    })
    ro.observe(inner)
    return () => ro.disconnect()
  }, [])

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

  const scrollToBottom = useCallback(() => {
    const el = bodyRef.current
    if (!el) return
    followBottom.current = true
    setShowJumpBottom(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [])

  return (
    <article
      className={`chats-board-card ${muted ? 'is-muted' : ''}`}
      data-board-card={target.key}
      data-status={currentStatus}
      data-muted={muted ? 'true' : undefined}
      style={{ '--board-vendor-color': target.accentColor } as React.CSSProperties}
    >
      <header className="chats-board-card-header is-compact-stack">
        <div className="chats-board-card-header-top">
          <div className="chats-board-card-identity">
            <BoardTargetAvatar target={target} status={currentStatus} />
            <div className="chats-board-card-copy">
              <strong className="chats-board-card-name" title={target.name}>
                {target.name}
              </strong>
              <div className="chats-board-card-meta-line">
                {showVendorPill && <span className="chats-board-vendor-text">{target.vendorLabel}</span>}
                {target.modeLabel && (
                  <span className="chats-board-mode-badge" data-board-card-mode={target.providerMode}>
                    {target.modeLabel}
                  </span>
                )}
                {target.model && (
                  <span className="chats-board-card-model" title={target.model}>
                    {target.model}
                  </span>
                )}
                <span className={`chats-board-status-pill is-${muted && currentStatus === 'idle' ? 'muted' : currentStatus}`} role="status">
                  <span className="chats-board-status-dot" aria-hidden="true" />
                  <span>{statusLabel(currentStatus, isZh, latest?.result.statusText, muted)}</span>
                </span>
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
              <Icon name={muted ? 'bell-slash' : 'check'} />
              {muted && <span>{isZh ? '已暂停' : 'Paused'}</span>}
            </button>
            <button
              type="button"
              className="chats-board-icon-btn"
              data-board-card-expand={target.key}
              title={isZh ? '全屏专注阅读' : 'Expand card'}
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
                  {onRemove && (
                    <>
                      <div className="chats-board-dropdown-sep" role="separator" />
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
                        <Icon name="trash" />
                        <span>{isZh ? '从此讨论板移除' : 'Remove from board'}</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      <div
        ref={bodyRef}
        className="chats-board-card-body"
        onScroll={(e) => {
          const node = e.currentTarget
          const nearBottom = node.scrollHeight - node.clientHeight - node.scrollTop < 48
          followBottom.current = nearBottom
          setShowJumpBottom(!nearBottom && node.scrollHeight - node.clientHeight > 120)
        }}
      >
        <div ref={innerRef} className="chats-board-card-body-inner">
          {relevantTurns.length === 0 ? (
            <div className="chats-board-card-idle">
              <span>
                {muted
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
              const latencyLabel = formatBoardLatency(result.latencyMs)
              return (
                <div key={turn.id} className="chats-board-turn" data-board-turn={turn.id}>
                  {collapseBroadcastPrompt ? (
                    <button
                      type="button"
                      className="chats-board-turn-divider"
                      onClick={togglePromptExpand}
                      title={`${turn.prompt} (${isZh ? '点击展开此轮完整提问' : 'Click to expand prompt'})`}
                    >
                      <span className="chats-board-turn-num">#{turnNum}</span>
                      {isTargetedTurn && (
                        <span className="chats-board-targeted-badge">
                          {isZh ? '@点名' : '@Targeted'}
                        </span>
                      )}
                      {turn.appliedPrefix && (
                        <span className="chats-board-turn-prefix-dot" title={turn.appliedPrefix} aria-hidden="true">
                          <Icon name="lightbulb" />
                        </span>
                      )}
                      {turn.id !== latestSharedTurnId && turn.prompt && (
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
                      {isTargetedTurn && (
                        <span className="chats-board-targeted-badge">
                          {isZh ? '@点名' : '@Targeted'}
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
                    <div className="chats-board-turn-footer">
                      <div className="chats-board-turn-mini-actions">
                        {result.text && (
                          <button
                            type="button"
                            className="chats-board-mini-icon-btn"
                            title={isZh ? '复制此轮回复' : 'Copy this turn'}
                            aria-label={isZh ? '复制此轮回复' : 'Copy this turn'}
                            onClick={() => void handleCopyTurn(turn.id, result.text)}
                          >
                            <Icon name={copiedTurnId === turn.id ? 'check' : 'copy'} />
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
                        {!turnBusy && (
                          <button
                            type="button"
                            className="chats-board-mini-icon-btn is-danger"
                            title={isZh ? '删除此轮记录' : 'Delete this turn'}
                            aria-label={isZh ? '删除此轮记录' : 'Delete this turn'}
                            onClick={() => onDeleteTurn(turn.id)}
                          >
                            <Icon name="trash" />
                          </button>
                        )}
                      </div>
                      {result.status === 'done' && latencyLabel && (
                        <div className="chats-board-latency">{latencyLabel}</div>
                      )}
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>
        {showJumpBottom && (
          <button
            type="button"
            className="chats-board-jump-bottom"
            title={isZh ? '回到底部' : 'Jump to bottom'}
            aria-label={isZh ? '回到底部' : 'Jump to bottom'}
            onClick={scrollToBottom}
          >
            <Icon name="arrow-down" />
          </button>
        )}
      </div>
    </article>
  )
})

export const BoardSubpage = memo(function BoardSubpage({
  active,
  status,
  groups,
  theme = 'light',
  onRefreshStatus,
  onOpenWebChat,
  onOpenBotChat,
  themeToggle,
}: BoardSubpageProps) {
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
    retryTarget,
    retryFailed,
    stopTarget,
    stopAll,
    clearTurns,
    deleteTurn,
    newChatAll,
    confirmTargetResearch,
    triggerTargetAction,
    synthesizeTurn,
    stopSynthesis,
    clearSynthesis,
  } = useChatsBoard(active, status, groups)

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
    if (!files.length || (!selectedTargets.length && quickLaunchSlots.length === 0)) return
    if (selectedTargets.length > 0 && quickLaunchSlots.length === 0 && selectedTargets.every((t) => t.transport === 'mac_ax')) {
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
      if (e.key === 'Escape') setPhoto(null)
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [photo])

  const [boardSearch, setBoardSearch] = useState('')
  const [turnSearchOpen, setTurnSearchOpen] = useState(false)
  const [turnSearch, setTurnSearch] = useState('')
  const turnSearchInputRef = useRef<HTMLInputElement>(null)
  const [prefixEnabled, setPrefixEnabled] = useState(true)
  const [mentionedKeys, setMentionedKeys] = useState<string[]>([])
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState('')
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [synthModalOpen, setSynthModalOpen] = useState(false)
  const [focusTargetKey, setFocusTargetKey] = useState<string | null>(null)
  const [toast, setToast] = useState<string>('')
  const [editorState, setEditorState] = useState<{ mode: 'create' } | { mode: 'edit'; boardId: string } | null>(null)
  const [accessModalBoard, setAccessModalBoard] = useState<{ id: string; name: string } | null>(null)
  const { skills: localSkills, saveSkill, deleteSkill } = useChatSkills(active)
  const [selectedSkills, setSelectedSkills] = useState<ChatSkillRef[]>([])
  const [skillModalState, setSkillModalState] = useState<{ mode: 'browse' | 'create'; skillId?: string | null; initialDraft?: ChatSkillModalDraft | null } | null>(null)
  const [quickLaunchSlots, setQuickLaunchSlots] = useState<ChatBoardQuickSlot[]>([])
  const [quickLaunchOpen, setQuickLaunchOpen] = useState(false)
  const [quickIncludeExisting, setQuickIncludeExisting] = useState(false)
  const [quickLaunching, setQuickLaunching] = useState(false)
  const quickLaunchTotal = useMemo(() => quickSlotTotalCount(quickLaunchSlots), [quickLaunchSlots])
  const attachBoardSkill = useCallback((skill: ChatSkill) => {
    const ref = skillToRef(skill)
    setSelectedSkills((prev) =>
      prev.some((s) => s.slug.toLowerCase() === ref.slug.toLowerCase()) ? prev : [...prev, ref].slice(0, 10),
    )
  }, [])
  const removeBoardSkill = useCallback((skill: ChatSkillRef) => {
    setSelectedSkills((prev) => prev.filter((s) => s.slug.toLowerCase() !== skill.slug.toLowerCase()))
  }, [])
  const [boardMenuOpen, setBoardMenuOpen] = useState(false)
  const [confirmToolbarAction, setConfirmToolbarAction] = useState<'clear' | 'new-chat' | null>(null)
  const [confirmDeleteBoardId, setConfirmDeleteBoardId] = useState<string | null>(null)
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
    setQuickLaunchSlots([])
    setQuickIncludeExisting(false)
    setMentionPickerOpen(false)
    setPresetsOpen(false)
    setTurnSearch('')
    setTurnSearchOpen(false)
    setBoardMenuOpen(false)
    setConfirmToolbarAction(null)
    setConfirmDeleteBoardId(null)
    setDirContextMenu(null)
    setSharedPromptExpanded(false)
  }, [activeBoard.id])

  useEffect(() => {
    if (!dirContextMenu) return
    const onPointerDown = (e: MouseEvent) => {
      if (dirContextMenuRef.current && !dirContextMenuRef.current.contains(e.target as Node)) {
        setDirContextMenu(null)
      }
    }
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setDirContextMenu(null)
    }
    const onDismiss = () => setDirContextMenu(null)
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onDismiss)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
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
  }, [active, activeBoard.id, boardMenuOpen, mentionPickerOpen, presetsOpen, turnSearchOpen, updateBoard])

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

  const filteredBoards = useMemo(() => {
    const q = boardSearch.trim().toLowerCase()
    if (!q) return sortedBoards
    return sortedBoards.filter((board) => {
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
  }, [boardSearch, sortedBoards, targetsByKey])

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

  const latestTurn = activeTurns.length > 0 ? activeTurns[activeTurns.length - 1] : undefined
  const latestSharedTurn = useMemo(() => {
    if (selectedTargets.length < 2) return undefined
    for (let i = filteredTurns.length - 1; i >= 0; i -= 1) {
      if (filteredTurns[i].targetKeys.length >= 2) return filteredTurns[i]
    }
    return undefined
  }, [filteredTurns, selectedTargets.length])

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

  const editingBoard = useMemo<BoardDefinition | undefined>(() => {
    if (!editorState || editorState.mode !== 'edit') return undefined
    return boards.find((b) => b.id === editorState.boardId)
  }, [boards, editorState])

  const focusedTarget = useMemo(
    () => (focusTargetKey ? targetsByKey.get(focusTargetKey) : undefined),
    [focusTargetKey, targetsByKey],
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
    const hasQuickLaunch = quickLaunchSlots.length > 0
    if (
      (!text && !files.length) ||
      pendingUploads.current[activeBoard.id] ||
      quickLaunching ||
      !historyLoaded
    ) {
      return
    }
    if (!hasQuickLaunch) {
      if (
        (files.length && effectiveSendTargets.every((t) => t.transport === 'mac_ax')) ||
        !effectiveSendTargets.length
      ) {
        return
      }
    }
    const override = mentionedKeys.length > 0 ? mentionedKeys.slice() : undefined
    const outgoingSkills = selectedSkills.slice()
    const outgoingQuickSlots = quickLaunchSlots.slice()
    const outgoingIncludeExisting = quickIncludeExisting
    setPrompt('')
    setMentionedKeys([])
    setSelectedSkills([])
    setMentionPickerOpen(false)
    setPresetsOpen(false)
    updateAttachments(activeBoard.id, () => [])
    setUploadErrors((previous) => ({ ...previous, [activeBoard.id]: '' }))
    if (hasQuickLaunch) {
      setQuickLaunchSlots([])
      setQuickLaunching(true)
      void quickLaunchSend({
        slots: outgoingQuickSlots,
        prompt: text,
        images: files,
        skills: outgoingSkills,
        includeExisting: outgoingIncludeExisting,
        usePrefix: prefixEnabled,
      })
        .then((res) => {
          const createdCount = res?.createdCharacters?.length ?? quickSlotTotalCount(outgoingQuickSlots)
          showToast(
            isZh
              ? `已自动新建 ${createdCount} 个会话并按同厂商 ≥500ms 安全间隔群发`
              : `Auto-spawned ${createdCount} session(s) and dispatched safely (≥500ms same-vendor lock)`,
          )
        })
        .catch((cause) => {
          setPrompt(text)
          setSelectedSkills(outgoingSkills)
          setQuickLaunchSlots(outgoingQuickSlots)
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
    })
  }, [
    activeBoard.id,
    effectiveSendTargets,
    historyLoaded,
    isZh,
    mentionedKeys,
    prefixEnabled,
    prompt,
    quickIncludeExisting,
    quickLaunchSend,
    quickLaunchSlots,
    quickLaunching,
    selectedSkills,
    sendPrompt,
    setPrompt,
    showToast,
    updateAttachments,
  ])

  const handleComposerChange = useCallback(
    (value: string) => {
      setPrompt(value)
      const match = /(?:^|\s)@([^\s@]{0,24})$/.exec(value)
      if (match) {
        setMentionQuery(match[1] || '')
        setMentionPickerOpen(true)
      } else if (mentionPickerOpen) {
        setMentionPickerOpen(false)
        setMentionQuery('')
      }
    },
    [mentionPickerOpen, setPrompt],
  )

  const pickMentionSkill = useCallback(
    (skill: ChatSkill) => {
      attachBoardSkill(skill)
      const stripped = prompt.replace(/(?:^|\s)@[^\s@]{0,24}$/, (m) => (m.startsWith(' ') ? ' ' : ''))
      setPrompt(stripped)
      setMentionPickerOpen(false)
      setMentionQuery('')
      composerRef.current?.focus()
    },
    [attachBoardSkill, prompt, setPrompt],
  )

  const pickMentionTarget = useCallback(
    (target: BoardTarget) => {
      setMentionedKeys((prev) => (prev.includes(target.key) ? prev : [...prev, target.key]))
      const stripped = prompt.replace(/(?:^|\s)@[^\s@]{0,24}$/, (m) => (m.startsWith(' ') ? ' ' : ''))
      setPrompt(stripped)
      setMentionPickerOpen(false)
      setMentionQuery('')
      composerRef.current?.focus()
    },
    [prompt, setPrompt],
  )

  const handleComposerKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (isImeComposing(e)) return
      if (mentionPickerOpen && e.key === 'Escape') {
        e.preventDefault()
        setMentionPickerOpen(false)
        setMentionQuery('')
        return
      }
      if (mentionPickerOpen && e.key === 'Tab') {
        if (skillMentionCandidates.length > 0) {
          e.preventDefault()
          pickMentionSkill(skillMentionCandidates[0])
          return
        }
        if (mentionCandidates.length > 0) {
          e.preventDefault()
          pickMentionTarget(mentionCandidates[0])
          return
        }
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        if (mentionPickerOpen && /@[^\s@]*$/.test(prompt)) {
          if (skillMentionCandidates.length > 0) {
            pickMentionSkill(skillMentionCandidates[0])
            return
          }
          if (mentionCandidates.length > 0) {
            pickMentionTarget(mentionCandidates[0])
            return
          }
        }
        handleSend()
      }
    },
    [handleSend, mentionCandidates, mentionPickerOpen, pickMentionSkill, pickMentionTarget, prompt, skillMentionCandidates],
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
        updateBoard(editorState.boardId, patch)
      }
      setEditorState(null)
    },
    [createBoard, editorState, updateBoard],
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

  const activeBoardDisplayName = displayBoardName(activeBoard, isZh)

  const axFiles = quickLaunchTotal === 0 && attachments.length > 0 && effectiveSendTargets.some((t) => t.transport === 'mac_ax')
  const composerEnabled = selectedTargets.length > 0 || quickLaunchTotal > 0
  const canSend =
    historyLoaded &&
    !quickLaunching &&
    (!axFiles || effectiveSendTargets.some((t) => t.transport !== 'mac_ax')) &&
    !uploadingFiles &&
    (prompt.trim().length > 0 || attachments.length > 0) &&
    (quickLaunchTotal > 0 || effectiveSendTargets.length > 0)
  const hasPrefix = Boolean(activeBoard.systemPrefix?.trim())
  const mutedCount = selectedTargets.length - enabledTargets.length

  return (
    <div
      className="chats-board-layout"
      data-board-id={activeBoard.id}
      style={{ '--board-accent': activeAccentHex } as React.CSSProperties}
    >
      {/* Left Sidebar: User-Created Boards Directory */}
      <aside className="chats-board-sidebar" aria-label={isZh ? '自定义讨论板列表' : 'Custom boards sidebar'}>
        <div className="chats-board-dir-header">
          <div className="chats-board-dir-heading">
            <span className="chats-board-dir-icon" aria-hidden="true">
              <Icon name="layout" />
            </span>
            <h2>{isZh ? '讨论板' : 'Boards'}</h2>
            <span className="chats-board-dir-count">{boards.length}</span>
          </div>
          <div className="chats-board-dir-tools">
            {themeToggle}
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
              placeholder={isZh ? '搜索讨论板或成员 AI…' : 'Search boards or AI members…'}
            />
          </label>
        </div>

        {catalogError && (
          <div className="chats-board-sidebar-error" role="alert">
            {catalogError}
          </div>
        )}

        <div className="chats-board-directory-scroll" role="listbox" aria-label={isZh ? '我的自定义讨论板' : 'User boards'}>
          {filteredBoards.length === 0 ? (
            <div className="chats-board-dir-empty">
              <p>{isZh ? '没有匹配的讨论板' : 'No matching boards'}</p>
              <button type="button" className="chats-board-link-btn" onClick={() => setBoardSearch('')}>
                {isZh ? '清除筛选' : 'Clear search'}
              </button>
            </div>
          ) : (
            filteredBoards.map((board) => {
              const isCurrent = board.id === activeBoard.id
              const memberTargets = board.targetKeys
                .map((key) => targetsByKey.get(key))
                .filter((t): t is BoardTarget => Boolean(t))
              const memberCount = memberTargets.length
              const isBoardStreaming = streamingBoardIds.has(board.id)
              const turnCount = turnCountsByBoard[board.id] ?? 0
              const itemAccent = boardAccentHex(board.accent)
              const subtitle =
                board.description?.trim() ||
                (memberTargets.length > 0
                  ? memberTargets
                      .slice(0, 3)
                      .map((t) => [t.name, t.character?.accountId].filter(Boolean).join(' · '))
                      .join(' · ') + (memberTargets.length > 3 ? ` +${memberTargets.length - 3}` : '')
                  : isZh
                    ? '点击右侧按钮自定义 AI 成员'
                    : 'Customize to choose AI members')

              return (
                <div
                  key={board.id}
                  className={`chats-board-dir-item ${isCurrent ? 'is-active' : ''}`}
                  style={{ '--board-item-accent': itemAccent } as React.CSSProperties}
                  role="option"
                  aria-selected={isCurrent}
                  data-board-item={board.id}
                  onClick={() => selectBoard(board.id)}
                  onDoubleClick={() => openEditModal(board.id)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setConfirmDeleteBoardId(null)
                    const menuW = 188
                    const menuH = 168
                    const x = Math.min(e.clientX, Math.max(8, window.innerWidth - menuW - 8))
                    const y = Math.min(e.clientY, Math.max(8, window.innerHeight - menuH - 8))
                    setDirContextMenu({ boardId: board.id, x, y })
                  }}
                >
                  <span className="chats-board-dir-avatar" aria-hidden="true">
                    <Icon name={board.icon} />
                    {isBoardStreaming && <i className="chats-board-dir-live-dot" />}
                  </span>

                  <div className="chats-board-dir-meta">
                    <div className="chats-board-dir-top">
                      <span className="chats-board-dir-name" title={displayBoardName(board, isZh)}>
                        {displayBoardName(board, isZh)}
                      </span>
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
      </aside>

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
            <span className="chats-board-toolbar-icon" aria-hidden="true">
              <Icon name={activeBoard.icon} />
            </span>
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
                {mutedCount > 0
                  ? `${enabledTargets.length}/${selectedTargets.length} ${isZh ? '启用' : 'active'}`
                  : `${selectedTargets.length} ${isZh ? '个 AI' : selectedTargets.length === 1 ? 'AI' : 'AIs'}`}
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

            {latestTurn && latestProgress && latestProgress.completedText > 0 && webTargets.length > 0 && (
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

            <button
              type="button"
              className={`chats-board-toolbar-btn is-access${(activeBoard.accessCount ?? 0) > 0 ? ' has-grants' : ''}`}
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
              className="chats-board-toolbar-btn is-customize"
              onClick={() => openEditModal(activeBoard.id)}
              aria-label={isZh ? '自定义讨论板' : 'Customize'}
              title={isZh ? '自定义讨论板名称、AI 成员与预设指令' : 'Customize board name, AI members & prefix'}
              data-board-toolbar-customize="true"
            >
              <Icon name="sliders" />
              <span className="chats-board-btn-label">{isZh ? '自定义' : 'Customize'}</span>
            </button>

            {(activeTurns.length > 0 || enabledTargets.some((t) => t.kind === 'web')) && (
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

        {toast && (
          <div className="chats-board-toast" role="status">
            <Icon name="check" />
            <span>{toast}</span>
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
              <div className="chats-thread-empty chats-board-empty-card">
                <div className="chats-board-empty-icon">
                  <Icon name={activeBoard.icon} />
                </div>
                <h3>{activeBoardDisplayName}</h3>
                <p>
                  {activeBoard.description
                    ? activeBoard.description
                    : allTargets.length > 0
                      ? isZh
                        ? '这个讨论板还没有 AI 成员。按厂商分类自由多选已有会话，即可一问多答并行对比。'
                        : 'This board has no AI members yet. Pick existing sessions grouped by provider to compare replies side by side.'
                      : isZh
                        ? '还没有可用会话。请先在 Web AI 或 Cloud Bots 标签页中添加会话，再回到这里挑选成员。'
                        : 'No sessions available yet. Add sessions in Web AI or Cloud Bots first, then pick members here.'}
                </p>
                <div className="chats-board-empty-actions">
                  <button
                    type="button"
                    className="chats-board-primary-btn"
                    data-board-empty-quick="true"
                    onClick={() => setQuickLaunchOpen(true)}
                  >
                    <Icon name="zap" />
                    <span>{isZh ? '一键选择厂商与数量自动群发' : 'Quick Auto-Spawn Dispatch'}</span>
                  </button>
                  <button
                    type="button"
                    className="chats-board-secondary-btn"
                    data-board-empty-add="true"
                    onClick={() => openEditModal(activeBoard.id)}
                  >
                    <Icon name="add" />
                    <span>{isZh ? '选择已有 AI 成员' : 'Select Existing Members'}</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              {latestSharedTurn && latestSharedTurn.prompt && (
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
                  title={latestSharedTurn.prompt}
                >
                  <span className="chats-board-turn-num">
                    #{turnNumberById.get(latestSharedTurn.id) ?? activeTurns.length}
                  </span>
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
                    {renderHighlightedText(latestSharedTurn.prompt, turnSearch.trim())}
                  </span>
                  {!!latestSharedTurn.images?.length && (
                    <span className="chats-board-shared-prompt-att">
                      <Icon name="attach" />
                      <span>{latestSharedTurn.images.length}</span>
                    </span>
                  )}
                  <button
                    type="button"
                    className="chats-icon-btn chats-board-shared-save-skill"
                    data-board-save-prompt-skill="true"
                    title={isZh ? '保存此提问为通用 Skill（全厂商 @ 复用）' : 'Save prompt as Universal @Skill (All LLMs)'}
                    aria-label={isZh ? '保存此提问为通用 Skill' : 'Save prompt as Universal Skill'}
                    onClick={(e) => {
                      e.stopPropagation()
                      setSkillModalState({
                        mode: 'create',
                        initialDraft: { instructions: latestSharedTurn.prompt.trim() },
                      })
                    }}
                  >
                    <Icon name="sparkle" />
                  </button>
                </div>
              )}
              <div ref={gridRef} className="chats-board-grid" data-cols={cols} data-count={selectedTargets.length}>
                {selectedTargets.map((target) => (
                  <BoardCard
                    key={target.key}
                    target={target}
                    turns={filteredTurns}
                    totalTargetsCount={selectedTargets.length}
                    turnNumberById={turnNumberById}
                    latestSharedTurnId={latestSharedTurn?.id}
                    isZh={isZh}
                    theme={theme}
                    muted={mutedKeySet.has(target.key)}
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
                    onRemove={handleRemoveTarget}
                    onExpand={(key) => setFocusTargetKey(key)}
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
              <span className="chats-board-quick-safety-pill" title={isZh ? '同一 LLM 厂商下任意两个会话最短发送间隔 500ms (±10ms)' : 'Same-vendor sessions strictly paced ≥ 500ms (±10ms)'}>
                <Icon name="shield" />
                <span>{isZh ? '同厂商 ≥500ms±10ms' : '≥500ms±10ms/vendor'}</span>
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
            <div className="chats-board-popover" data-board-mention-picker="true" role="listbox">
              <div className="chats-board-popover-head">
                <span>{isZh ? '通用 @Skill · Board 点名' : 'Universal @Skills & Board Mentions'}</span>
                <div className="native-composer-header-actions">
                  {prompt.replace(/(?:^|\s)@[^\s]*$/, '').trim().length > 0 && (
                    <button
                      type="button"
                      className="native-composer-skill-action is-save-draft"
                      data-board-at-save-draft-skill="true"
                      title={isZh ? '将当前草稿保存为全厂商通用 Skill' : 'Save current draft as a Universal @Skill'}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        const cleanDraft = prompt.replace(/(?:^|\s)@[^\s]*$/, '').trim()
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
                  {skillMentionCandidates.map((skill) => (
                    <button
                      key={`skill:${skill.id}`}
                      type="button"
                      role="option"
                      data-board-skill-option={skill.slug}
                      data-at-source="local"
                      className="chats-board-popover-item is-local-skill-option"
                      style={{ '--skill-accent': skillAccentHex(skill.accent) } as React.CSSProperties}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pickMentionSkill(skill)}
                    >
                      <span className="native-composer-skill-orb" aria-hidden="true">
                        <Icon name={skill.icon || 'sparkle'} />
                      </span>
                      <span className="chats-board-popover-name">
                        {skill.name}
                        <span className="native-composer-option-slug">@{skill.slug}</span>
                      </span>
                      <span className="native-composer-item-badge is-local">{isZh ? '本软件通用' : 'Aexus'}</span>
                    </button>
                  ))}
                </div>
              )}
              {mentionCandidates.length > 0 && (
                <div className="native-composer-group is-cloud-native" data-at-source="board-member">
                  <div className="native-composer-group-title is-cloud">
                    <span>{isZh ? 'Board 定向 @ 点名成员' : 'Target Specific Board AIs'}</span>
                    <span className="native-composer-source-pill is-cloud">{isZh ? '仅点名成员' : 'Target Only'}</span>
                  </div>
                  {mentionCandidates.map((t) => (
                    <button
                      key={t.key}
                      type="button"
                      role="option"
                      data-at-source="board-member"
                      className="chats-board-popover-item is-cloud-option"
                      style={{ '--board-vendor-color': t.accentColor } as React.CSSProperties}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pickMentionTarget(t)}
                    >
                      <BoardTargetAvatar target={t} />
                      <span className="chats-board-popover-name">{t.name}</span>
                      {t.name.trim().toLowerCase() !== t.vendorLabel.trim().toLowerCase() && (
                        <span className="chats-board-vendor-pill is-compact">{t.vendorLabel}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
              {skillMentionCandidates.length === 0 && mentionCandidates.length === 0 && (
                <div className="chats-at-empty">
                  {isZh ? '没有匹配的通用 Skill 或成员，点击上方「新建」或「存草稿」立即创建一个。' : 'No matching universal skills or AIs — click "New" or "Save Draft" above to create one.'}
                </div>
              )}
            </div>
          )}

          {presetsOpen && (
            <div className="chats-board-popover is-presets" data-board-presets-popover="true">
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
              onChange={(e) => handleComposerChange(e.target.value)}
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
                quickLaunchTotal > 0
                  ? isZh
                    ? `输入消息并自动新建 ${quickLaunchTotal} 个会话同步群发…（输入 @ 可挂载技能）`
                    : `Type prompt to auto-spawn & send to ${quickLaunchTotal} session(s)… (type @ for skills)`
                  : selectedTargets.length === 0
                    ? isZh
                      ? '点击上方「一键群发」自动新建会话，或点击「选择已有 AI 成员」…'
                      : 'Click "Quick Spawn" to auto-create sessions on send, or select existing members…'
                    : effectiveSendTargets.length === 0
                      ? isZh
                        ? '当前全部成员已静音，取消静音或输入 @ 点名提问…'
                        : 'All members are muted. Unmute or type @ to target specific AIs…'
                      : mentionedKeys.length > 0
                        ? isZh
                          ? `定向发给 ${effectiveSendTargets.length} 个 @点名 AI…`
                          : `Send to ${effectiveSendTargets.length} @mentioned AI(s)…`
                        : isZh
                          ? `向「${activeBoardDisplayName}」的 ${effectiveSendTargets.length} 个 AI 同步广播…（输入 @ 可用技能或点名）`
                          : `Broadcast to ${effectiveSendTargets.length} ${effectiveSendTargets.length === 1 ? 'AI' : 'AIs'} in "${activeBoardDisplayName}"… (type @ for skills or mentions)`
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
                  aria-label={isZh ? '@ 调用本地技能或点名部分 AI' : '@ Attach local skills or target specific AIs'}
                  title={isZh ? '@ 调用本地技能或点名部分 AI' : '@ Attach local skills or target specific AIs'}
                  onClick={() => {
                    setPresetsOpen(false)
                    setMentionQuery('')
                    setMentionPickerOpen((v) => !v)
                  }}
                >
                  <span className="chats-board-at-glyph">@</span>
                </button>
                <button
                  type="button"
                  className="chats-icon-btn"
                  data-board-skills-btn="true"
                  aria-label={isZh ? '管理本地技能库 (@Skill)' : 'Manage local @Skills'}
                  title={isZh ? '管理本地技能库 (@Skill)' : 'Manage local @Skills'}
                  onClick={() => {
                    setMentionPickerOpen(false)
                    setPresetsOpen(false)
                    setSkillModalState({ mode: localSkills.length ? 'browse' : 'create' })
                  }}
                >
                  <Icon name="sparkle" />
                </button>
                <button
                  type="button"
                  className={`chats-icon-btn ${quickLaunchTotal > 0 ? 'is-active' : ''}`}
                  data-board-composer-quick-btn="true"
                  aria-label={isZh ? '一键选择厂商、模式与并发数' : 'Quick auto-spawn by provider, mode & count'}
                  title={isZh ? '无需提前建会话：配置厂商、模式与数量，发送时自动建会话并群发' : 'Configure providers, modes & counts to auto-spawn on send'}
                  onClick={() => {
                    setMentionPickerOpen(false)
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
                    setPresetsOpen((v) => !v)
                  }}
                >
                  <Icon name="notebook" />
                </button>
              </div>
              <div className="chats-board-composer-right">
                {quickLaunchTotal > 0 ? (
                  <span className="chats-board-composer-target-hint is-quick">
                    <Icon name="zap" />
                    <span>{isZh ? `+${quickLaunchTotal} 自动新建` : `+${quickLaunchTotal} auto-spawn`}</span>
                  </span>
                ) : effectiveSendTargets.length > 0 ? (
                  <span className="chats-board-composer-target-hint">
                    {mentionedKeys.length > 0
                      ? `@ ${effectiveSendTargets.length} AI`
                      : `${effectiveSendTargets.length} ${isZh ? '个 AI' : effectiveSendTargets.length === 1 ? 'AI' : 'AIs'}`}
                  </span>
                ) : null}
                {isStreaming && !prompt.trim() && !attachments.length ? (
                  <button
                    type="button"
                    className="chats-board-send-btn is-stop"
                    onClick={() => void stopAll()}
                    title={isZh ? '停止全部' : 'Stop all'}
                    aria-label={isZh ? '停止全部' : 'Stop all'}
                  >
                    <Icon name="debug-stop" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="chats-board-send-btn"
                    disabled={!canSend}
                    onClick={handleSend}
                    title={isZh ? '广播发送 (Enter)' : 'Broadcast (Enter)'}
                    aria-label={isZh ? '广播发送' : 'Broadcast'}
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
          webTargets={webTargets}
          selectedTargets={selectedTargets}
          turns={activeTurns}
          latestTurn={latestTurn}
          onStart={({ synthesizerKey, mode, customPrompt }) =>
            void synthesizeTurn({ turnId: latestTurn.id, synthesizerKey, mode, customPrompt, isZh })
          }
          onClose={() => setSynthModalOpen(false)}
        />
      )}

      {focusedTarget && (
        <BoardFocusModal
          theme={theme}
          isZh={isZh}
          target={focusedTarget}
          targets={selectedTargets}
          turns={filteredTurns}
          turnNumberById={turnNumberById}
          muted={mutedKeySet.has(focusedTarget.key)}
          connected={boardConnected}
          providerReady={isTargetProviderReady(focusedTarget)}
          dismissedErrors={dismissedErrorKeys}
          onDismissError={handleDismissBoardError}
          confirmingResearchKey={confirmingResearchKey}
          triggeringActionKey={triggeringActionKey}
          onSelectTarget={setFocusTargetKey}
          onToggleMute={toggleMuteTarget}
          onImageClick={openPhoto}
          onOpenExternal={openExternalUrl}
          onRetry={(key, p, turnId) => void retryTarget(key, p, turnId)}
          onStop={(key, turnId) => void stopTarget(key, turnId)}
          onOpenChat={handleOpenChat}
          onConfirmResearch={(key, turnId) => void confirmTargetResearch(key, turnId)}
          onTriggerAction={(key, turnId, roundId, action) => void triggerTargetAction(key, turnId, roundId, action)}
          onClose={() => setFocusTargetKey(null)}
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
          webTargets={webTargets}
          botTargets={botTargets}
          allTargets={allTargets}
          canDelete={editorState.mode === 'edit' && boards.length > 1}
          onRefreshSessions={handleRefresh}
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
                <button
                  type="button"
                  role="menuitem"
                  className="chats-board-dropdown-item"
                  onClick={() => {
                    setDirContextMenu(null)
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
          slots={quickLaunchSlots}
          hasExistingMembers={selectedTargets.length > 0}
          includeExisting={quickIncludeExisting}
          onChangeSlots={setQuickLaunchSlots}
          onChangeIncludeExisting={setQuickIncludeExisting}
          onClose={() => {
            setQuickLaunchOpen(false)
            requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
          }}
        />
      )}
    </div>
  )
})
