import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatInteractiveAction } from '../../../../shared/chats'
import { Icon } from '../Icon'
import { api } from '../../api'
import { translate as uiText } from '../../i18n'
import { isImeComposing } from '../../utils/clientPlatform'
import { MessageImages } from '../../chat/MessageImage'
import { MessageFile } from '../../chat/MessageAttachments'
import { BoardTargetAvatar } from './BoardTargetAvatar'
import { ChatSkillBadges } from './ChatSkillBadges'
import { WebAiMarkdown } from './WebAiMarkdown'
import { formatLocalizedChatError, isErrorAutoRecovered } from './chatErrorUtils'
import { WebAiReplyDocument, WebAiRoundAttachment } from './WebAiRoundAttachment'
import {
  CitationsBar,
  ImageGenLiveCard,
  InteractiveActionsBar,
  ResearchStateCard,
  ThinkingBlock,
  ToolCallCard,
} from './WebAiTranscript'
import {
  formatBoardLatency,
  formatBoardLength,
  type BoardSynthesisMode,
  type BoardSynthesisState,
  type BoardTarget,
  type BoardTargetResult,
  type BoardTargetStatus,
  type BoardTurn,
} from './useChatsBoard'

const INTERNAL_IMAGE_GEN_TOOL_RE = /image_gen|dalle|t2uay3k\.sj1|picture_v2|create_image|image_generation/i

function getWebPageZoom(): number {
  if (api.mode !== 'web' || typeof document === 'undefined') return 1
  const raw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-zoom') || '1')
  return Number.isFinite(raw) && raw > 0 ? raw : 1
}

const SYNTHESIS_MODES: ReadonlyArray<{
  id: BoardSynthesisMode
  icon: string
  labelZh: string
  labelEn: string
  descZh: string
  descEn: string
}> = [
  {
    id: 'compare',
    icon: 'git-compare',
    labelZh: '共识与分歧对比',
    labelEn: 'Compare Consensus & Diffs',
    descZh: '提炼各方共识、核心分歧、盲区与综合建议',
    descEn: 'Extract shared consensus, key disagreements, blind spots & verdict',
  },
  {
    id: 'best',
    icon: 'layers',
    labelZh: '融合提炼最优解',
    labelEn: 'Synthesize Best Answer',
    descZh: '取长补短合并为一份可直接采用的最终答案',
    descEn: 'Merge the strongest insights into one ready-to-use final answer',
  },
  {
    id: 'code_review',
    icon: 'code',
    labelZh: '工程 / 代码评审合议',
    labelEn: 'Engineering Review',
    descZh: '识别潜在 Bug、性能隐患与推荐工程实现',
    descEn: 'Flag bugs, edge cases & recommend the strongest technical design',
  },
  {
    id: 'custom',
    icon: 'edit',
    labelZh: '自定义汇总指令',
    labelEn: 'Custom Synthesis Prompt',
    descZh: '按你的自定义角度对各 AI 回答进行二次分析',
    descEn: 'Analyze all responses using your own custom synthesis instruction',
  },
]

function modeLabel(mode: BoardSynthesisMode, isZh: boolean): string {
  const m = SYNTHESIS_MODES.find((item) => item.id === mode)
  return m ? (isZh ? m.labelZh : m.labelEn) : mode
}

export const BoardSynthesisPanel = memo(function BoardSynthesisPanel({
  synthesis,
  isZh,
  onImageClick,
  onStop,
  onClear,
  onOpenModal,
}: {
  synthesis: BoardSynthesisState
  isZh: boolean
  onImageClick: (src: string, alt: string) => void
  onStop: () => void
  onClear: () => void
  onOpenModal: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const isBusy = synthesis.status === 'sending' || synthesis.status === 'streaming'

  const handleCopy = useCallback(async () => {
    if (!synthesis.text.trim()) return
    try {
      await navigator.clipboard.writeText(synthesis.text.trim())
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {
      // ignore
    }
  }, [synthesis.text])

  return (
    <section
      className={`chats-board-synth-panel is-${synthesis.status}`}
      data-board-synthesis-panel="true"
      aria-label={isZh ? 'AI 综合对比结论' : 'Cross-AI Synthesis'}
    >
      <header className="chats-board-synth-head">
        <div className="chats-board-synth-title-group">
          <span className="chats-board-synth-badge">
            <Icon name="git-merge" />
            <span>{isZh ? 'AI 综合汇总' : 'AI Synthesis'}</span>
          </span>
          <strong className="chats-board-synth-meta">
            {synthesis.synthesizerName} · {modeLabel(synthesis.mode, isZh)}
          </strong>
          <span className={`chats-board-status-pill is-${synthesis.status}`} role="status">
            {isBusy && <span className="chats-board-status-dot" aria-hidden="true" />}
            <span>
              {isBusy
                ? isZh ? '正在汇总…' : 'Synthesizing…'
                : synthesis.status === 'done'
                  ? isZh ? '汇总完成' : 'Done'
                  : synthesis.status === 'stopped'
                    ? isZh ? '已停止' : 'Stopped'
                    : isZh ? '失败' : 'Error'}
            </span>
          </span>
          {synthesis.status === 'done' && formatBoardLatency(synthesis.latencyMs) && (
            <span className="chats-board-synth-latency">{formatBoardLatency(synthesis.latencyMs)}</span>
          )}
        </div>
        <div className="chats-board-synth-actions">
          {isBusy ? (
            <button type="button" className="chats-board-icon-btn is-danger" title={isZh ? '停止汇总' : 'Stop synthesis'} aria-label={isZh ? '停止汇总' : 'Stop synthesis'} onClick={onStop}>
              <Icon name="debug-stop" />
            </button>
          ) : (
            <button type="button" className="chats-board-icon-btn" title={isZh ? '重新汇总' : 'Re-synthesize'} aria-label={isZh ? '重新汇总' : 'Re-synthesize'} onClick={onOpenModal}>
              <Icon name="refresh" />
            </button>
          )}
          {synthesis.text.trim() && (
            <button type="button" className="chats-board-icon-btn" title={copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制汇总结论' : 'Copy synthesis')} aria-label={isZh ? '复制汇总结论' : 'Copy synthesis'} onClick={() => void handleCopy()}>
              <Icon name={copied ? 'check' : 'copy'} />
            </button>
          )}
          <button
            type="button"
            className="chats-board-icon-btn"
            title={collapsed ? (isZh ? '展开' : 'Expand') : (isZh ? '折叠' : 'Collapse')}
            aria-label={collapsed ? (isZh ? '展开' : 'Expand') : (isZh ? '折叠' : 'Collapse')}
            onClick={() => setCollapsed((v) => !v)}
          >
            <Icon name={collapsed ? 'chevron-down' : 'chevron-up'} />
          </button>
          <button type="button" className="chats-board-icon-btn" title={isZh ? '关闭汇总面板' : 'Close synthesis'} aria-label={isZh ? '关闭汇总面板' : 'Close synthesis'} onClick={onClear}>
            <Icon name="close" />
          </button>
        </div>
      </header>
      {!collapsed && (
        <div className="chats-board-synth-body">
          {synthesis.thinkingText && (
            <ThinkingBlock text={synthesis.thinkingText} streaming={isBusy && !synthesis.text} isZh={isZh} />
          )}
          {synthesis.text ? (
            <WebAiMarkdown text={synthesis.text} onImageClick={onImageClick} streaming={isBusy} />
          ) : isBusy ? (
            <p className="chats-board-synth-placeholder">{isZh ? '正在读取各 AI 回答并生成综合结论…' : 'Reading all AI answers and synthesizing…'}</p>
          ) : null}
          {synthesis.error && (
            <div className="chats-board-error-banner" role="alert">
              <div className="chats-board-error-head">
                <Icon name="warning" />
                <span className="chats-board-error-text">
                  {formatLocalizedChatError(synthesis.error, isZh, synthesis.synthesizerName)}
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
})

export const BoardSynthesisModal = memo(function BoardSynthesisModal({
  theme,
  isZh,
  webTargets,
  selectedTargets,
  turns,
  latestTurn,
  onStart,
  onClose,
}: {
  theme: 'light' | 'dark'
  isZh: boolean
  webTargets: BoardTarget[]
  selectedTargets: BoardTarget[]
  turns?: BoardTurn[]
  latestTurn: BoardTurn
  onStart: (opts: { synthesizerKey: string; mode: BoardSynthesisMode; customPrompt?: string }) => void
  onClose: () => void
}) {
  const candidates = (() => {
    // Only allow Board-owned Web AI sessions to act as synthesizer (never leak standalone 1:1 Web AI chats!)
    return selectedTargets.filter((t) => t.kind === 'web')
  })()

  const latestResultForTarget = (targetKey: string): BoardTargetResult | undefined => {
    if (turns?.length) {
      for (let i = turns.length - 1; i >= 0; i -= 1) {
        if (targetKey in turns[i].results) return turns[i].results[targetKey]
      }
    }
    return latestTurn.results[targetKey]
  }

  const isErroredTarget = (t: BoardTarget) => {
    const res = latestResultForTarget(t.key)
    return res?.status === 'error' || res?.status === 'stopped'
  }
  const [synthesizerKey, setSynthesizerKey] = useState<string>(
    () => (candidates.find((c) => !isErroredTarget(c)) ?? candidates[0])?.key ?? '',
  )
  const [mode, setMode] = useState<BoardSynthesisMode>('compare')
  const [customPrompt, setCustomPrompt] = useState('')
  const selectedCandidate = candidates.find((c) => c.key === synthesizerKey)
  const selectedHasIssue = Boolean(selectedCandidate && isErroredTarget(selectedCandidate))

  const completedCount = latestTurn.targetKeys.filter((k) => Boolean(latestTurn.results[k]?.text?.trim())).length

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div
      className="chats-board-modal-backdrop"
      data-theme={theme}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="chats-board-modal chats-board-synth-modal" role="dialog" aria-modal="true" data-board-synth-modal="true">
        <header className="chats-board-modal-header">
          <div className="chats-board-modal-title-wrap">
            <span className="chats-board-modal-preview-icon" aria-hidden="true">
              <Icon name="git-merge" />
            </span>
            <div className="chats-board-modal-title-meta">
              <h2>{isZh ? 'AI 综合对比与汇总' : 'Cross-AI Synthesis & Comparison'}</h2>
              <p>
                {isZh
                  ? `将本轮已完成的 ${completedCount} 份 AI 回答交给指定主审 AI 生成综合结论`
                  : `Send ${completedCount} completed AI answers from this turn to a synthesizer AI`}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="chats-board-modal-close"
            title={isZh ? '关闭' : 'Close'}
            aria-label={isZh ? '关闭' : 'Close'}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="chats-board-modal-body">
          <div className="chats-board-field">
            <span>{isZh ? '选择汇总方式' : 'Synthesis Mode'}</span>
            <div className="chats-board-synth-modes">
              {SYNTHESIS_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  data-synth-mode={m.id}
                  className={`chats-board-synth-mode-card ${mode === m.id ? 'is-selected' : ''}`}
                  onClick={() => setMode(m.id)}
                >
                  <div className="chats-board-synth-mode-head">
                    <Icon name={m.icon} />
                    <strong>{isZh ? m.labelZh : m.labelEn}</strong>
                  </div>
                  <span>{isZh ? m.descZh : m.descEn}</span>
                </button>
              ))}
            </div>
          </div>

          {mode === 'custom' && (
            <label className="chats-board-field">
              <span>{isZh ? '自定义汇总提示词' : 'Custom Synthesis Instruction'}</span>
              <textarea
                rows={3}
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                placeholder={isZh ? '例如：请仅对比各方的时间复杂度结论，用 Markdown 表格输出…' : 'e.g. Compare only latency & trade-offs in a concise Markdown table…'}
              />
            </label>
          )}

          <div className="chats-board-field">
            <div className="chats-board-synth-field-head">
              <span>{isZh ? '指定主审 AI（执笔汇总）' : 'Synthesizer AI'}</span>
              {selectedTargets.some((t) => t.kind === 'bot') && (
                <small className="chats-board-synth-note">
                  {isZh ? '仅支持 Web AI 会话担任主审' : 'Web AI sessions only'}
                </small>
              )}
            </div>
            {candidates.length === 0 ? (
              <p className="chats-board-synth-placeholder">
                {isZh ? '当前没有可用的 Web AI 会话，请先在 Web AI 页创建一个会话。' : 'No Web AI sessions available. Create one in Web AI first.'}
              </p>
            ) : (
              <>
                <div className="chats-board-synth-pickers">
                  {candidates.map((t) => {
                    const hasIssue = isErroredTarget(t)
                    return (
                      <button
                        key={t.key}
                        type="button"
                        data-synth-ai={t.key}
                        className={`chats-board-synth-ai-chip ${synthesizerKey === t.key ? 'is-selected' : ''} ${hasIssue ? 'has-issue' : ''}`}
                        style={{ '--board-vendor-color': t.accentColor } as React.CSSProperties}
                        title={
                          hasIssue
                            ? isZh
                              ? '本轮回答异常或未登录，可能无法顺利汇总'
                              : 'Errored or signed out in latest turn; synthesis may fail'
                            : undefined
                        }
                        onClick={() => setSynthesizerKey(t.key)}
                      >
                        <BoardTargetAvatar target={t} />
                        <span>{t.name}</span>
                        {t.name.trim().toLowerCase() !== t.vendorLabel.trim().toLowerCase() && (
                          <span className="chats-board-vendor-pill is-compact">{t.vendorLabel}</span>
                        )}
                        {hasIssue && <span className="chats-board-synth-warn-dot" aria-hidden="true" />}
                      </button>
                    )
                  })}
                </div>
                {selectedHasIssue && (
                  <p className="chats-board-synth-warn-hint" role="note">
                    <Icon name="warning" />
                    <span>
                      {isZh
                        ? '该 AI 本轮出现异常或未登录，建议切换其他已就绪的 AI 担任主审。'
                        : 'This AI errored or was signed out in the latest turn. Consider choosing another ready AI.'}
                    </span>
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        <footer className="chats-board-modal-footer">
          <div className="chats-board-modal-footer-left" />
          <div className="chats-board-modal-footer-right">
            <button type="button" className="chats-board-modal-cancel-btn" onClick={onClose}>
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button
              type="button"
              className="chats-board-primary-btn"
              data-synth-start="true"
              disabled={!synthesizerKey || completedCount === 0}
              onClick={() => {
                onStart({ synthesizerKey, mode, customPrompt: customPrompt.trim() || undefined })
                onClose()
              }}
            >
              <Icon name="git-merge" />
              <span>{isZh ? '开始综合汇总' : 'Run Synthesis'}</span>
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
})

function focusStatusLabel(status: BoardTargetStatus, isZh: boolean, statusText?: string, muted?: boolean): string {
  if (muted && status === 'idle') return isZh ? '已暂停' : 'Paused'
  if ((status === 'sending' || status === 'streaming') && statusText === 'staggered_queue') {
    return isZh ? '错峰排队中' : 'Staggered'
  }
  if ((status === 'sending' || status === 'streaming') && statusText === 'delay_fallback_retry') {
    return isZh ? '延迟兜底重试' : 'Delayed retry'
  }
  if ((status === 'sending' || status === 'streaming') && statusText === 'provider_reconnecting') {
    return isZh ? '重连恢复中' : 'Reconnecting'
  }
  if (status === 'streaming' && statusText === 'provider_creating_image') return isZh ? '正在生图' : 'Creating image'
  if (status === 'streaming' && statusText === 'provider_delayed') return isZh ? '等待响应' : 'Waiting'
  if (status === 'streaming' && statusText === 'provider_document_preparing') return isZh ? '正在生成文档' : 'Building file'
  if (status === 'streaming' && (statusText === 'waiting_reply' || statusText === 'Waiting for reply…')) {
    return isZh ? '等待回复' : 'Waiting'
  }
  if (status === 'streaming' && (statusText === 'Starting…' || statusText === 'Preparing…')) {
    return isZh ? '准备中' : 'Preparing'
  }
  if (status === 'streaming' && statusText === 'thinking') return isZh ? '思考中' : 'Thinking'
  if ((status === 'sending' || status === 'streaming') && statusText === 'Retrying…') {
    return isZh ? '重试中' : 'Retrying'
  }
  switch (status) {
    case 'sending':
      return isZh ? '发送中' : 'Sending'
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

export const BoardFocusModal = memo(function BoardFocusModal({
  theme,
  isZh,
  target,
  targets,
  turns,
  turnNumberById,
  initialSplit = false,
  initialCompareKey = null,
  muted = false,
  mutedKeys,
  connected = true,
  providerReady = false,
  isTargetProviderReady,
  boardStreaming = false,
  dismissedErrors,
  onDismissError,
  confirmingResearchKey,
  triggeringActionKey,
  onSelectTarget,
  onToggleMute,
  onToggleWinner,
  onQuoteReply,
  onCritiqueReply,
  onQuickSend,
  onImageClick,
  onOpenExternal,
  onRetry,
  onStop,
  onOpenChat,
  onConfirmResearch,
  onTriggerAction,
  onClose,
}: {
  theme: 'light' | 'dark'
  isZh: boolean
  target: BoardTarget
  targets: BoardTarget[]
  turns: BoardTurn[]
  turnNumberById?: Map<string, number>
  initialSplit?: boolean
  initialCompareKey?: string | null
  muted?: boolean
  mutedKeys?: Set<string>
  connected?: boolean
  providerReady?: boolean
  isTargetProviderReady?: (target: BoardTarget) => boolean
  boardStreaming?: boolean
  dismissedErrors?: Set<string>
  onDismissError?: (key: string) => void
  confirmingResearchKey: string | null
  triggeringActionKey: string | null
  onSelectTarget: (targetKey: string) => void
  onToggleMute?: (targetKey: string) => void
  onToggleWinner?: (turnId: string, targetKey: string) => void
  onQuoteReply?: (target: BoardTarget, turn: BoardTurn, turnNum: number, text: string) => void
  onCritiqueReply?: (turnId: string, sourceKey: string) => void
  onQuickSend?: (prompt: string, targetKeys: string[]) => void
  onImageClick: (src: string, alt: string) => void
  onOpenExternal: (url: string) => void
  onRetry: (targetKey: string, prompt: string, turnId: string) => void
  onStop: (targetKey: string, turnId?: string) => void
  onOpenChat: (target: BoardTarget) => void
  onConfirmResearch: (targetKey: string, turnId: string) => void
  onTriggerAction: (targetKey: string, turnId: string, roundId: string, action: ChatInteractiveAction) => void
  onClose: () => void
}) {
  const [copiedTurnKey, setCopiedTurnKey] = useState<string | null>(null)
  const [splitMode, setSplitMode] = useState<boolean>(() => Boolean(initialSplit && targets.length >= 2))
  const [compareKey, setCompareKey] = useState<string>(() => {
    if (initialCompareKey && initialCompareKey !== target.key && targets.some((t) => t.key === initialCompareKey)) {
      return initialCompareKey
    }
    return targets.find((t) => t.key !== target.key)?.key ?? ''
  })
  const [followUpDraft, setFollowUpDraft] = useState('')
  const [syncScroll, setSyncScroll] = useState(false)
  const paneBodyRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const paneUserScrolledRef = useRef<Set<string>>(new Set())
  const syncingScrollRef = useRef(false)
  const prevTurnCountRef = useRef(turns.length)
  const pendingFocusScrollTurnIdRef = useRef<string | null>(null)
  const currentIdx = targets.findIndex((t) => t.key === target.key)

  const handlePaneScroll = useCallback(
    (sourceKey: string) => {
      if (!syncScroll || !splitMode || syncingScrollRef.current) return
      const source = paneBodyRefs.current.get(sourceKey)
      if (!source) return
      const sourceMax = source.scrollHeight - source.clientHeight
      if (sourceMax <= 0) return
      const ratio = source.scrollTop / sourceMax
      syncingScrollRef.current = true
      try {
        for (const [key, peer] of paneBodyRefs.current.entries()) {
          if (key === sourceKey) continue
          const peerMax = peer.scrollHeight - peer.clientHeight
          if (peerMax > 0) peer.scrollTop = Math.round(ratio * peerMax)
        }
      } finally {
        requestAnimationFrame(() => {
          syncingScrollRef.current = false
        })
      }
    },
    [splitMode, syncScroll],
  )

  const jumpToTurn = useCallback((turnId: string) => {
    const zoom = getWebPageZoom()
    syncingScrollRef.current = true
    for (const [paneKey, scroller] of paneBodyRefs.current.entries()) {
      paneUserScrolledRef.current.add(paneKey)
      const turnEl = scroller.querySelector<HTMLElement>(`[data-board-focus-turn="${turnId}"]`)
      if (!turnEl) continue
      const turnTop = scroller.scrollTop + (turnEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / zoom
      scroller.scrollTop = Math.max(0, turnTop - 12)
    }
    window.requestAnimationFrame(() => {
      syncingScrollRef.current = false
    })
  }, [])

  const compareTarget = useMemo(() => {
    if (!splitMode || targets.length < 2) return undefined
    const found = targets.find((t) => t.key === compareKey && t.key !== target.key)
    return found ?? targets.find((t) => t.key !== target.key)
  }, [compareKey, splitMode, target.key, targets])

  useEffect(() => {
    if (splitMode && compareTarget && compareKey !== compareTarget.key) {
      setCompareKey(compareTarget.key)
    }
  }, [compareKey, compareTarget, splitMode])

  const latestTurnOverall = turns.length > 0 ? turns[turns.length - 1] : undefined
  const relevantTurns = useMemo(
    () =>
      turns
        .filter((turn) => target.key in turn.results)
        .map((turn) => ({ turn, result: turn.results[target.key] as BoardTargetResult })),
    [target.key, turns],
  )
  const latest = relevantTurns[relevantTurns.length - 1]
  const currentStatus: BoardTargetStatus = latest?.result.status ?? 'idle'
  const isBusy = currentStatus === 'sending' || currentStatus === 'streaming'
  const compareLatestResult = compareTarget && latestTurnOverall ? latestTurnOverall.results[compareTarget.key] : undefined
  const anyVisiblePaneBusy =
    isBusy ||
    Boolean(compareLatestResult && (compareLatestResult.status === 'sending' || compareLatestResult.status === 'streaming'))

  // When a new turn arrives while Focus/Split studio is open (e.g. from the inline follow-up bar),
  // smoothly frame the start of the new turn in each active pane until its top lands or user scrolls!
  useEffect(() => {
    if (turns.length > prevTurnCountRef.current && latestTurnOverall) {
      pendingFocusScrollTurnIdRef.current = latestTurnOverall.id
      paneUserScrolledRef.current.clear()
    }
    prevTurnCountRef.current = turns.length

    const scrollTurnId = pendingFocusScrollTurnIdRef.current
    if (!scrollTurnId) return
    const rafId = window.requestAnimationFrame(() => {
      const zoom = getWebPageZoom()
      let allFramed = true
      for (const [paneKey, scroller] of paneBodyRefs.current.entries()) {
        if (paneUserScrolledRef.current.has(paneKey)) continue
        const turnEl = scroller.querySelector<HTMLElement>(`[data-board-focus-turn="${scrollTurnId}"]`)
        if (!turnEl) continue
        const turnTop = scroller.scrollTop + (turnEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / zoom
        const idealTop = Math.max(0, turnTop - 12)
        scroller.scrollTop = idealTop
        if (scroller.scrollTop < idealTop - 2) {
          allFramed = false
        }
      }
      if (allFramed || !anyVisiblePaneBusy) {
        pendingFocusScrollTurnIdRef.current = null
      }
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [turns, latestTurnOverall, anyVisiblePaneBusy])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-board-photo]')) return
        e.preventDefault()
        onClose()
        return
      }
      const activeEl = document.activeElement as HTMLElement | null
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)) {
        return
      }
      if (e.key === 'ArrowLeft' && targets.length > 1 && currentIdx > 0) {
        const prevTarget = targets[currentIdx - 1]
        if (splitMode && prevTarget.key === compareTarget?.key) {
          setCompareKey(target.key)
        }
        onSelectTarget(prevTarget.key)
      } else if (e.key === 'ArrowRight' && targets.length > 1 && currentIdx >= 0 && currentIdx < targets.length - 1) {
        const nextTarget = targets[currentIdx + 1]
        if (splitMode && nextTarget.key === compareTarget?.key) {
          setCompareKey(target.key)
        }
        onSelectTarget(nextTarget.key)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [compareTarget?.key, currentIdx, onClose, onSelectTarget, splitMode, target.key, targets])

  const copyText = async (copyKey: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedTurnKey(copyKey)
      setTimeout(() => setCopiedTurnKey((cur) => (cur === copyKey ? null : cur)), 1400)
    } catch {
      // ignore
    }
  }

  const submitQuickFollowUp = () => {
    const clean = followUpDraft.trim()
    if (!clean || !onQuickSend) return
    const keys = splitMode && compareTarget ? [target.key, compareTarget.key] : [target.key]
    setFollowUpDraft('')
    onQuickSend(clean, keys)
  }

  const renderTargetColumn = (colTarget: BoardTarget, isSplitPane: boolean, isSecondaryPane = false) => {
    const colTurns = turns
      .filter((turn) => colTarget.key in turn.results)
      .map((turn) => ({ turn, result: turn.results[colTarget.key] as BoardTargetResult }))
    const colLatest = colTurns[colTurns.length - 1]
    const colStatus: BoardTargetStatus = colLatest?.result.status ?? 'idle'
    const colBusy = colStatus === 'sending' || colStatus === 'streaming'
    const colMuted = mutedKeys ? mutedKeys.has(colTarget.key) : (!isSecondaryPane && muted)

    let lastDoneIdx = -1
    for (let i = colTurns.length - 1; i >= 0; i--) {
      const r = colTurns[i].result
      if (r.status === 'done' && r.text?.trim()) {
        lastDoneIdx = i
        break
      }
    }

    return (
      <div
        className={`chats-board-focus-pane ${isSplitPane ? 'is-split-pane' : ''}`}
        data-board-focus-pane={colTarget.key}
        style={{ '--board-vendor-color': colTarget.accentColor } as React.CSSProperties}
      >
        {isSplitPane && (
          <div className="chats-board-focus-pane-bar">
            <div className="chats-board-focus-pane-id">
              <em className={`chats-board-focus-side-tag ${isSecondaryPane ? '' : 'is-a'}`}>{isSecondaryPane ? 'B' : 'A'}</em>
              <BoardTargetAvatar target={colTarget} status={colStatus} />
              <strong>{colTarget.name}</strong>
              {colTarget.name.trim().toLowerCase() !== colTarget.vendorLabel.trim().toLowerCase() && (
                <span className="chats-board-vendor-pill is-compact">{colTarget.vendorLabel}</span>
              )}
              {(colTarget.vendorId === 'claude' ? colTarget.rawModel || colTarget.model : colTarget.model || colTarget.rawModel) && (
                <span className="chats-board-card-model">
                  {colTarget.vendorId === 'claude' ? colTarget.rawModel || colTarget.model : colTarget.model || colTarget.rawModel}
                </span>
              )}
              <span className={`chats-board-status-pill is-${colMuted && colStatus === 'idle' ? 'muted' : colStatus}`} role="status">
                {colBusy && <span className="chats-board-status-dot" aria-hidden="true" />}
                <span>{focusStatusLabel(colStatus, isZh, colLatest?.result.statusText, colMuted)}</span>
              </span>
            </div>
            <div className="chats-board-focus-pane-ops">
              {isSecondaryPane && targets.length > 2 && (
                <div className="chats-board-focus-pane-switch" role="group" aria-label={isZh ? '切换右侧对比 AI' : 'Switch comparison AI'}>
                  {targets
                    .filter((t) => t.key !== target.key)
                    .map((cand) => (
                      <button
                        key={cand.key}
                        type="button"
                        className={`chats-board-focus-mini-pill ${cand.key === colTarget.key ? 'is-active' : ''}`}
                        data-board-focus-compare-pick={cand.key}
                        onClick={() => setCompareKey(cand.key)}
                      >
                        {cand.name}
                      </button>
                    ))}
                </div>
              )}
              {colBusy && (
                <button
                  type="button"
                  className="chats-board-mini-icon-btn is-danger"
                  title={isZh ? `停止 ${colTarget.name}` : `Stop ${colTarget.name}`}
                  aria-label={isZh ? `停止 ${colTarget.name}` : `Stop ${colTarget.name}`}
                  onClick={() => onStop(colTarget.key, colLatest?.turn.id)}
                >
                  <Icon name="debug-stop" />
                </button>
              )}
              <button
                type="button"
                className="chats-board-mini-icon-btn"
                title={isZh ? `打开 ${colTarget.name} 完整单聊` : `Open full chat with ${colTarget.name}`}
                aria-label={isZh ? `打开 ${colTarget.name} 完整单聊` : `Open full chat with ${colTarget.name}`}
                onClick={() => {
                  onClose()
                  onOpenChat(colTarget)
                }}
              >
                <Icon name="arrow-up-right" />
              </button>
            </div>
          </div>
        )}
        <div
          className="chats-board-modal-body chats-board-focus-body"
          ref={(el) => {
            if (el) paneBodyRefs.current.set(colTarget.key, el)
            else paneBodyRefs.current.delete(colTarget.key)
          }}
          onScroll={() => handlePaneScroll(colTarget.key)}
          onWheel={() => paneUserScrolledRef.current.add(colTarget.key)}
          onTouchStart={() => paneUserScrolledRef.current.add(colTarget.key)}
        >
          {colTurns.length === 0 ? (
            <div className="chats-board-card-idle">
              <span>{isZh ? '暂无广播记录' : 'No broadcast turns yet'}</span>
            </div>
          ) : (
            colTurns.map(({ turn, result }, idx) => {
              const turnNum = turnNumberById?.get(turn.id) ?? idx + 1
              const isTargeted = targets.length > 1 && turn.targetKeys.length < targets.length
              const turnBusy = result.status === 'sending' || result.status === 'streaming'
              const hasLaterDone = idx < lastDoneIdx
              const dismissKey = `board:${turn.id}:${colTarget.key}`
              const errorDismissed = Boolean(dismissedErrors?.has(dismissKey))
              const colProviderReady = isTargetProviderReady ? isTargetProviderReady(colTarget) : providerReady
              const errorRecovered = Boolean(
                result.error &&
                  isErrorAutoRecovered({
                    rawError: result.error,
                    hasBody: Boolean(result.text?.trim()),
                    status: result.status,
                    connected,
                    providerReady: colProviderReady,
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
              const visibleToolCalls = (result.toolCalls ?? []).filter(
                (call) => !INTERNAL_IMAGE_GEN_TOOL_RE.test(call.name || ''),
              )
              const focusRoundStatus = turnBusy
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
              const lengthLabel = formatBoardLength(result.text, isZh)
              const isWinner = turn.winnerKey === colTarget.key
              const copyKey = `${colTarget.key}:${turn.id}`

              return (
                <div key={turn.id} className={`chats-board-turn is-focus ${isWinner ? 'is-winner-turn' : ''}`} data-board-focus-turn={turn.id}>
                  <div className="chats-board-turn-prompt is-editorial">
                    <span className="chats-board-turn-num">#{turnNum}</span>
                    {isWinner && (
                      <span className="chats-board-winner-pill">
                        <Icon name="star-full" />
                        <span>{isZh ? '最佳' : 'Best'}</span>
                      </span>
                    )}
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
                    {isTargeted && (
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
                      <span className="chats-board-turn-prefix-badge" title={turn.appliedPrefix}>
                        <Icon name="lightbulb" />
                        <span>{isZh ? '预设指令' : 'Prefix'}</span>
                      </span>
                    )}
                    {Boolean(turn.skills?.length) && (
                      <ChatSkillBadges skills={turn.skills} isZh={isZh} theme={theme} compact />
                    )}
                    <span>{turn.prompt}</span>
                    {!!turn.images?.length && (
                      <div className="chats-board-sent-images">
                        {colTarget.kind === 'bot' && result.sentMessageId && result.uploadedImages ? (
                          <MessageImages
                            group={colTarget.id}
                            messageId={result.sentMessageId}
                            paths={turn.images.filter((f) => f.isImage).map((f) => result.uploadedImages?.[f.id]).filter((s): s is string => !!s)}
                          />
                        ) : (
                          turn.images.map((file) =>
                            colTarget.kind === 'web' && result.roundId ? (
                              <WebAiRoundAttachment key={file.id} id={colTarget.id} roundId={result.roundId} file={file} isZh={isZh} onImageClick={onImageClick} />
                            ) : (
                              <span key={file.id} className="attachment-pill">
                                {file.preview && <img src={file.preview} alt="" />}
                                {file.name}
                              </span>
                            ),
                          )
                        )}
                      </div>
                    )}
                  </div>
                  <div className="chats-board-turn-reply">
                    {result.thinkingText && (
                      <ThinkingBlock text={result.thinkingText} streaming={result.status === 'streaming' && !result.text} isZh={isZh} />
                    )}
                    {visibleToolCalls.length > 0 && (
                      <ToolCallCard calls={visibleToolCalls} isZh={isZh} roundStatus={focusRoundStatus} />
                    )}
                    {colTarget.kind === 'web' && result.researchState && (
                      <ResearchStateCard
                        characterId={colTarget.id}
                        state={result.researchState}
                        isZh={isZh}
                        confirming={confirmingResearchKey === `${turn.id}:${colTarget.key}`}
                        onConfirm={() => onConfirmResearch(colTarget.key, turn.id)}
                      />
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
                      <WebAiMarkdown text={result.text} onImageClick={onImageClick} streaming={result.status === 'streaming'} />
                    )}
                    {colTarget.kind === 'web' && result.roundId && !!result.interactiveActions?.length && (
                      <InteractiveActionsBar
                        characterId={colTarget.id}
                        roundId={result.roundId}
                        actions={result.interactiveActions}
                        hasPlanReadyCard={result.researchState?.stage === 'plan_ready'}
                        busyKey={triggeringActionKey}
                        isZh={isZh}
                        onTrigger={(_cid, rid, action) => onTriggerAction(colTarget.key, turn.id, rid, action)}
                      />
                    )}
                    {!!result.citations?.length && (
                      <CitationsBar citations={result.citations} isZh={isZh} onOpen={onOpenExternal} />
                    )}
                    {colTarget.kind === 'web' && result.roundId && !!result.replyDocuments?.length && (
                      <div className="chats-reply-documents">
                        {result.replyDocuments.map((file) => (
                          <WebAiReplyDocument key={file.id} id={colTarget.id} roundId={result.roundId!} file={file} isZh={isZh} />
                        ))}
                      </div>
                    )}
                    {colTarget.kind === 'bot' && !!result.attachments?.length && (
                      <>
                        <MessageImages
                          group={colTarget.id}
                          messageId={result.replyMessageId}
                          paths={result.attachments.filter((file) => file.kind === 'image').map((file) => file.path)}
                        />
                        {result.attachments
                          .filter((file) => file.kind === 'file')
                          .map((file) => (
                            <MessageFile key={file.path} conversation={'group:' + colTarget.id} file={file} messageId={result.replyMessageId} />
                          ))}
                      </>
                    )}
                    {showTurnError && (
                      <div className="chats-board-error-banner" role="alert">
                        <div className="chats-board-error-head">
                          <Icon name="warning" />
                          <span className="chats-board-error-text">
                            {formatLocalizedChatError(result.error, isZh, colTarget.vendorLabel || colTarget.name)}
                          </span>
                          {onDismissError && (
                            <button
                              type="button"
                              className="chats-board-error-dismiss"
                              title={isZh ? '关闭提示' : 'Dismiss'}
                              aria-label={isZh ? '关闭提示' : 'Dismiss'}
                              onClick={() => onDismissError(dismissKey)}
                            >
                              <Icon name="close" />
                            </button>
                          )}
                        </div>
                        <div className="chats-board-error-ops">
                          <button type="button" className="chats-board-inline-btn" onClick={() => onRetry(colTarget.key, turn.prompt, turn.id)}>
                            {isZh ? '重试' : 'Retry'}
                          </button>
                          <button
                            type="button"
                            className="chats-board-inline-btn"
                            onClick={() => {
                              onClose()
                              onOpenChat(colTarget)
                            }}
                          >
                            {isZh ? '去单聊' : 'Open chat'}
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="chats-board-focus-turn-foot">
                      <div className="chats-board-turn-mini-actions is-visible">
                        {result.text && (
                          <button
                            type="button"
                            className="chats-board-icon-btn"
                            title={isZh ? '复制此轮回复' : 'Copy reply'}
                            aria-label={isZh ? '复制此轮回复' : 'Copy reply'}
                            onClick={() => void copyText(copyKey, result.text)}
                          >
                            <Icon name={copiedTurnKey === copyKey ? 'check' : 'copy'} />
                          </button>
                        )}
                        {result.text && onToggleWinner && (
                          <button
                            type="button"
                            className={`chats-board-icon-btn ${isWinner ? 'is-winner-btn' : ''}`}
                            title={isWinner ? (isZh ? '取消最佳标记' : 'Remove best pick') : (isZh ? '标记为本轮最佳回答' : 'Mark as best answer')}
                            aria-label={isZh ? '标记为最佳回答' : 'Mark as best answer'}
                            onClick={() => onToggleWinner(turn.id, colTarget.key)}
                          >
                            <Icon name={isWinner ? 'star-full' : 'star'} />
                          </button>
                        )}
                        {result.text && onQuoteReply && (
                          <button
                            type="button"
                            className="chats-board-icon-btn"
                            title={isZh ? '引用此回答继续追问' : 'Quote this reply for follow-up'}
                            aria-label={isZh ? '引用此回答继续追问' : 'Quote this reply for follow-up'}
                            onClick={() => {
                              onQuoteReply(colTarget, turn, turnNum, result.text)
                              onClose()
                            }}
                          >
                            <Icon name="reply" />
                          </button>
                        )}
                        {result.text && targets.length >= 2 && onCritiqueReply && !turnBusy && (
                          <button
                            type="button"
                            className="chats-board-icon-btn"
                            disabled={boardStreaming}
                            title={
                              boardStreaming
                                ? isZh ? '等待当前生成完成后可发起评审' : 'Wait for active replies to finish'
                                : isZh ? '让其他 AI 评审并挑刺此回答' : 'Have peer AIs critique this answer'
                            }
                            aria-label={isZh ? '让其他 AI 评审挑刺' : 'Critique with peers'}
                            onClick={() => {
                              onCritiqueReply(turn.id, colTarget.key)
                              onClose()
                            }}
                          >
                            <Icon name="git-compare" />
                          </button>
                        )}
                        {!turnBusy && (
                          <button
                            type="button"
                            className="chats-board-icon-btn"
                            title={isZh ? '重试此轮' : 'Retry turn'}
                            aria-label={isZh ? '重试此轮' : 'Retry turn'}
                            onClick={() => onRetry(colTarget.key, turn.prompt, turn.id)}
                          >
                            <Icon name="refresh" />
                          </button>
                        )}
                      </div>
                      <div className="chats-board-telemetry">
                        {lengthLabel && <span className="chats-board-metric">{lengthLabel}</span>}
                        {latencyLabel && <span className="chats-board-latency">{latencyLabel}</span>}
                      </div>
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    )
  }

  return createPortal(
    <div
      className="chats-board-modal-backdrop"
      data-theme={theme}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={`chats-board-modal chats-board-focus-modal ${splitMode && compareTarget ? 'is-split-mode' : ''}`}
        role="dialog"
        aria-modal="true"
        data-board-focus-modal={target.key}
        data-board-focus-split={splitMode && compareTarget ? 'true' : undefined}
        style={{ '--board-vendor-color': target.accentColor } as React.CSSProperties}
      >
        <header className="chats-board-modal-header">
          <div className="chats-board-modal-title-wrap">
            {splitMode && compareTarget ? (
              <div className="chats-board-focus-dual-avatars" aria-hidden="true">
                <BoardTargetAvatar target={target} status={currentStatus} />
                <BoardTargetAvatar target={compareTarget} status={compareLatestResult?.status ?? 'idle'} />
              </div>
            ) : (
              <BoardTargetAvatar target={target} status={currentStatus} />
            )}
            <div className="chats-board-modal-title-meta">
              <div className="chats-board-card-title-row">
                <h2>{splitMode && compareTarget ? `${target.name} vs ${compareTarget.name}` : target.name}</h2>
                {!splitMode && target.name.trim().toLowerCase() !== target.vendorLabel.trim().toLowerCase() && (
                  <span className="chats-board-vendor-pill">{target.vendorLabel}</span>
                )}
                {!splitMode && (target.vendorId === 'claude' ? target.rawModel || target.model : target.model || target.rawModel) && (
                  <span className="chats-board-card-model">
                    {target.vendorId === 'claude' ? target.rawModel || target.model : target.model || target.rawModel}
                  </span>
                )}
                {!splitMode && (
                  <span className={`chats-board-status-pill is-${muted && currentStatus === 'idle' ? 'muted' : currentStatus}`} role="status">
                    {isBusy && <span className="chats-board-status-dot" aria-hidden="true" />}
                    <span>{focusStatusLabel(currentStatus, isZh, latest?.result.statusText, muted)}</span>
                  </span>
                )}
              </div>
              <p>
                {splitMode && compareTarget
                  ? isZh
                    ? `${turns.length} 轮记录 · 双栏并排精读`
                    : `${turns.length} turns · Side-by-side reader`
                  : isZh
                    ? `${relevantTurns.length} 轮记录 · ←/→ 切换 AI`
                    : `${relevantTurns.length} turns · ←/→ switch AI`}
              </p>
            </div>
          </div>
          <div className="chats-board-focus-header-ops">
            {splitMode && compareTarget && (
              <>
                <button
                  type="button"
                  className="chats-board-icon-btn"
                  data-board-focus-swap="true"
                  title={isZh ? '互换左右对比栏 (A ⇄ B)' : 'Swap left & right panes (A ⇄ B)'}
                  aria-label={isZh ? '互换左右对比栏' : 'Swap left and right panes'}
                  onClick={() => {
                    const prevPrimary = target.key
                    const prevCompare = compareTarget.key
                    setCompareKey(prevPrimary)
                    onSelectTarget(prevCompare)
                  }}
                >
                  <Icon name="arrow-swap" />
                </button>
                <button
                  type="button"
                  className={`chats-board-toolbar-btn chats-board-sync-btn ${syncScroll ? 'is-active' : ''}`}
                  data-board-focus-sync-scroll="true"
                  aria-pressed={syncScroll}
                  title={isZh ? '开启后左右两栏按比例同步滚动' : 'Synchronize scrolling across both panes'}
                  onClick={() => setSyncScroll((v) => !v)}
                >
                  <Icon name="sync" />
                  <span>{isZh ? '同步滚动' : 'Sync Scroll'}</span>
                </button>
              </>
            )}
            {targets.length >= 2 && (
              <button
                type="button"
                className={`chats-board-toolbar-btn chats-board-split-btn ${splitMode ? 'is-active' : ''}`}
                data-board-focus-split-toggle="true"
                aria-pressed={splitMode}
                title={splitMode ? (isZh ? '切换为单栏精读' : 'Switch to single reader') : (isZh ? '双栏并排对比两个 AI' : 'Compare two AIs side by side')}
                onClick={() => {
                  setSplitMode((v) => {
                    const next = !v
                    if (next && (!compareKey || compareKey === target.key)) {
                      const other = targets.find((t) => t.key !== target.key)
                      if (other) setCompareKey(other.key)
                    }
                    return next
                  })
                }}
              >
                <Icon name="layout" />
                <span>{splitMode ? (isZh ? '单栏精读' : 'Single') : (isZh ? '双栏对比' : 'Split 2-Up')}</span>
              </button>
            )}
            {onToggleMute && !splitMode && (
              <button
                type="button"
                className={`chats-board-icon-btn ${muted ? 'is-muted-active' : ''}`}
                aria-pressed={muted}
                title={muted ? (isZh ? '已暂停群发 — 点击恢复参与' : 'Paused from broadcast — click to include') : (isZh ? '已参与群发 — 点击暂停' : 'Included in broadcast — click to pause')}
                aria-label={muted ? (isZh ? '恢复参与群发' : 'Include in broadcast') : (isZh ? '暂停参与群发' : 'Pause from broadcast')}
                onClick={() => onToggleMute(target.key)}
              >
                <Icon name={muted ? 'bell-slash' : 'bell'} />
              </button>
            )}
            {targets.length > 1 && !splitMode && (
              <div className="chats-board-focus-nav">
                <button
                  type="button"
                  className="chats-board-icon-btn"
                  disabled={currentIdx <= 0}
                  title={isZh ? '上一个 AI (←)' : 'Previous AI (←)'}
                  aria-label={isZh ? '上一个 AI' : 'Previous AI'}
                  onClick={() => currentIdx > 0 && onSelectTarget(targets[currentIdx - 1].key)}
                >
                  <Icon name="chevron-left" />
                </button>
                <span className="chats-board-focus-idx">
                  {currentIdx + 1}/{targets.length}
                </span>
                <button
                  type="button"
                  className="chats-board-icon-btn"
                  disabled={currentIdx < 0 || currentIdx >= targets.length - 1}
                  title={isZh ? '下一个 AI (→)' : 'Next AI (→)'}
                  aria-label={isZh ? '下一个 AI' : 'Next AI'}
                  onClick={() => currentIdx < targets.length - 1 && onSelectTarget(targets[currentIdx + 1].key)}
                >
                  <Icon name="chevron-right" />
                </button>
              </div>
            )}
            {!splitMode && (
              <button
                type="button"
                className="chats-board-secondary-btn"
                onClick={() => {
                  onClose()
                  onOpenChat(target)
                }}
              >
                <Icon name="arrow-up-right" />
                <span>{isZh ? '打开完整单聊' : 'Open Chat'}</span>
              </button>
            )}
            {isBusy && !splitMode && (
              <button
                type="button"
                className="chats-board-toolbar-btn is-stop"
                onClick={() => onStop(target.key, latest?.turn.id)}
              >
                <Icon name="debug-stop" />
                <span>{isZh ? '停止' : 'Stop'}</span>
              </button>
            )}
            <button
              type="button"
              className="chats-board-modal-close"
              title={isZh ? '关闭' : 'Close'}
              aria-label={isZh ? '关闭' : 'Close'}
              onClick={onClose}
            >
              <Icon name="close" />
            </button>
          </div>
        </header>

        {targets.length > 1 && (
          <div className="chats-board-focus-strip" role="tablist" aria-label={isZh ? '快速切换 AI' : 'Switch AI'}>
            <div className="chats-board-focus-tabs-group">
              {targets.map((item) => {
                const itemRes = latestTurnOverall?.results[item.key]
                const itemStatus: BoardTargetStatus = itemRes?.status ?? 'idle'
                const isPrimary = item.key === target.key
                const isCompared = Boolean(splitMode && compareTarget?.key === item.key)
                const isBest = Boolean(latestTurnOverall?.winnerKey === item.key)
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={isPrimary || isCompared}
                    data-board-focus-tab={item.key}
                    className={`chats-board-focus-tab ${isPrimary ? 'is-primary' : ''} ${isCompared ? 'is-compared' : ''}`}
                    style={{ '--board-vendor-color': item.accentColor } as React.CSSProperties}
                    onClick={() => {
                      if (splitMode && item.key === compareTarget?.key) {
                        setCompareKey(target.key)
                        onSelectTarget(item.key)
                        return
                      }
                      onSelectTarget(item.key)
                    }}
                  >
                    <BoardTargetAvatar target={item} status={itemStatus} />
                    <span>{item.name}</span>
                    {isBest && <Icon name="star-full" />}
                    {isCompared && <em className="chats-board-focus-side-tag">B</em>}
                    {splitMode && isPrimary && <em className="chats-board-focus-side-tag is-a">A</em>}
                  </button>
                )
              })}
            </div>
            {turns.length >= 2 && (
              <div className="chats-board-focus-turn-jumps" role="group" aria-label={isZh ? '同步定位轮次' : 'Jump to turn'}>
                {turns.map((t, idx) => {
                  const num = turnNumberById?.get(t.id) ?? idx + 1
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className="chats-board-focus-turn-pill"
                      data-board-focus-jump-turn={t.id}
                      title={t.prompt ? `#${num} ${t.prompt}` : `#${num}`}
                      onClick={() => jumpToTurn(t.id)}
                    >
                      #{num}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        <div className={`chats-board-focus-columns ${splitMode && compareTarget ? 'is-two-up' : ''}`}>
          {renderTargetColumn(target, Boolean(splitMode && compareTarget), false)}
          {splitMode && compareTarget && renderTargetColumn(compareTarget, true, true)}
        </div>

        {onQuickSend && (
          <div className="chats-board-focus-composer">
            <input
              type="text"
              className="chats-board-focus-input"
              data-board-focus-followup="true"
              value={followUpDraft}
              onChange={(e) => setFollowUpDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  submitQuickFollowUp()
                }
              }}
              placeholder={
                splitMode && compareTarget
                  ? isZh
                    ? `同时向 ${target.name} 与 ${compareTarget.name} 定向追问… (Enter 发送)`
                    : `Send targeted follow-up to ${target.name} & ${compareTarget.name}… (Enter)`
                  : isZh
                    ? `直接向 ${target.name} 定向追问… (Enter 发送)`
                    : `Send targeted follow-up to ${target.name}… (Enter)`
              }
            />
            <button
              type="button"
              className="chats-board-send-btn"
              disabled={!followUpDraft.trim()}
              title={isZh ? '发送定向追问' : 'Send targeted follow-up'}
              aria-label={isZh ? '发送定向追问' : 'Send targeted follow-up'}
              onClick={submitQuickFollowUp}
            >
              <Icon name="arrow-up" />
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
})

export const BoardPhotoLightbox = memo(function BoardPhotoLightbox({
  photo,
  isZh,
  onClose,
}: {
  photo: { src: string; alt: string }
  isZh: boolean
  onClose: () => void
}) {
  const [zoomed, setZoomed] = useState(false)
  const [copied, setCopied] = useState(false)

  const handleCopyImage = useCallback(async () => {
    try {
      const res = await fetch(photo.src)
      const blob = await res.blob()
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      }
    } catch {
      // fallback: copy URL
      try {
        await navigator.clipboard.writeText(photo.src)
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      } catch {
        // ignore
      }
    }
  }, [photo.src])

  const handleDownload = useCallback(() => {
    const a = document.createElement('a')
    a.href = photo.src
    a.download = photo.alt || 'image.png'
    a.click()
  }, [photo.alt, photo.src])

  return (
    <div className="chats-modal-backdrop" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={photo.alt}
        data-board-photo=""
        className={`lightbox-modal chats-board-lightbox ${zoomed ? 'is-zoomed' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="chats-board-lightbox-stage" onClick={() => setZoomed((z) => !z)}>
          <img src={photo.src} alt={photo.alt} />
        </div>
        <div className="chats-board-lightbox-bar">
          <span className="chats-board-lightbox-caption">{photo.alt}</span>
          <div className="chats-board-lightbox-ops">
            <button type="button" className="chats-toolbar-btn" onClick={() => setZoomed((z) => !z)}>
              <Icon name={zoomed ? 'zoom-out' : 'zoom-in'} />
              <span>{zoomed ? '1×' : '2×'}</span>
            </button>
            <button type="button" className="chats-toolbar-btn" onClick={() => void handleCopyImage()}>
              <Icon name={copied ? 'check' : 'copy'} />
              <span>{copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制图片' : 'Copy')}</span>
            </button>
            <button type="button" className="chats-toolbar-btn" onClick={handleDownload}>
              <Icon name="desktop-download" />
              <span>{isZh ? '下载' : 'Download'}</span>
            </button>
            <button type="button" className="chats-toolbar-btn" onClick={onClose}>
              {isZh ? '关闭' : 'Close'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
})
