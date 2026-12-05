import { memo, useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatInteractiveAction } from '../../../../shared/chats'
import { Icon } from '../Icon'
import { translate as uiText } from '../../i18n'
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
  type BoardSynthesisMode,
  type BoardSynthesisState,
  type BoardTarget,
  type BoardTargetResult,
  type BoardTargetStatus,
  type BoardTurn,
} from './useChatsBoard'

const INTERNAL_IMAGE_GEN_TOOL_RE = /image_gen|dalle|t2uay3k\.sj1|picture_v2|create_image|image_generation/i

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
    const boardWeb = selectedTargets.filter((t) => t.kind === 'web')
    const seen = new Set(boardWeb.map((t) => t.key))
    return [...boardWeb, ...webTargets.filter((t) => !seen.has(t.key))]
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
  if (status === 'streaming' && statusText === 'provider_creating_image') return isZh ? '正在生图' : 'Creating image'
  if (status === 'streaming' && statusText === 'thinking') return isZh ? '思考中' : 'Thinking'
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
  muted = false,
  connected = true,
  providerReady = false,
  dismissedErrors,
  onDismissError,
  confirmingResearchKey,
  triggeringActionKey,
  onSelectTarget,
  onToggleMute,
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
  muted?: boolean
  connected?: boolean
  providerReady?: boolean
  dismissedErrors?: Set<string>
  onDismissError?: (key: string) => void
  confirmingResearchKey: string | null
  triggeringActionKey: string | null
  onSelectTarget: (targetKey: string) => void
  onToggleMute?: (targetKey: string) => void
  onImageClick: (src: string, alt: string) => void
  onOpenExternal: (url: string) => void
  onRetry: (targetKey: string, prompt: string, turnId: string) => void
  onStop: (targetKey: string, turnId?: string) => void
  onOpenChat: (target: BoardTarget) => void
  onConfirmResearch: (targetKey: string, turnId: string) => void
  onTriggerAction: (targetKey: string, turnId: string, roundId: string, action: ChatInteractiveAction) => void
  onClose: () => void
}) {
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null)
  const currentIdx = targets.findIndex((t) => t.key === target.key)
  const relevantTurns = turns
    .filter((turn) => target.key in turn.results)
    .map((turn) => ({ turn, result: turn.results[target.key] as BoardTargetResult }))
  const latest = relevantTurns[relevantTurns.length - 1]
  const currentStatus: BoardTargetStatus = latest?.result.status ?? 'idle'
  const isBusy = currentStatus === 'sending' || currentStatus === 'streaming'

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowLeft' && targets.length > 1 && currentIdx > 0) {
        onSelectTarget(targets[currentIdx - 1].key)
      } else if (e.key === 'ArrowRight' && targets.length > 1 && currentIdx >= 0 && currentIdx < targets.length - 1) {
        onSelectTarget(targets[currentIdx + 1].key)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [currentIdx, onClose, onSelectTarget, targets])

  const copyText = async (turnId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedTurnId(turnId)
      setTimeout(() => setCopiedTurnId((cur) => (cur === turnId ? null : cur)), 1400)
    } catch {
      // ignore
    }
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
        className="chats-board-modal chats-board-focus-modal"
        role="dialog"
        aria-modal="true"
        data-board-focus-modal={target.key}
        style={{ '--board-vendor-color': target.accentColor } as React.CSSProperties}
      >
        <header className="chats-board-modal-header">
          <div className="chats-board-modal-title-wrap">
            <BoardTargetAvatar target={target} />
            <div className="chats-board-modal-title-meta">
              <div className="chats-board-card-title-row">
                <h2>{target.name}</h2>
                {target.name.trim().toLowerCase() !== target.vendorLabel.trim().toLowerCase() && (
                  <span className="chats-board-vendor-pill">{target.vendorLabel}</span>
                )}
                {target.model && <span className="chats-board-card-model">{target.model}</span>}
                <span className={`chats-board-status-pill is-${muted && currentStatus === 'idle' ? 'muted' : currentStatus}`} role="status">
                  {isBusy && <span className="chats-board-status-dot" aria-hidden="true" />}
                  <span>{focusStatusLabel(currentStatus, isZh, latest?.result.statusText, muted)}</span>
                </span>
              </div>
              <p>
                {isZh
                  ? `${relevantTurns.length} 轮记录 · 支持左右方向键切换 AI`
                  : `${relevantTurns.length} turns · Use Left/Right arrows to switch AIs`}
              </p>
            </div>
          </div>
          <div className="chats-board-focus-header-ops">
            {onToggleMute && (
              <button
                type="button"
                className={`chats-board-icon-btn ${muted ? 'is-muted-active' : ''}`}
                aria-pressed={muted}
                title={muted ? (isZh ? '已暂停群发 — 点击恢复参与' : 'Paused from broadcast — click to include') : (isZh ? '已参与群发 — 点击暂停' : 'Included in broadcast — click to pause')}
                aria-label={muted ? (isZh ? '恢复参与群发' : 'Include in broadcast') : (isZh ? '暂停参与群发' : 'Pause from broadcast')}
                onClick={() => onToggleMute(target.key)}
              >
                <Icon name={muted ? 'bell-slash' : 'check'} />
              </button>
            )}
            {targets.length > 1 && (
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
            {isBusy && (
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

        <div className="chats-board-modal-body chats-board-focus-body">
          {relevantTurns.length === 0 ? (
            <div className="chats-board-card-idle">
              <span>{isZh ? '暂无广播记录' : 'No broadcast turns yet'}</span>
            </div>
          ) : (
            (() => {
              let lastDoneIdx = -1
              for (let i = relevantTurns.length - 1; i >= 0; i--) {
                const r = relevantTurns[i].result
                if (r.status === 'done' && r.text?.trim()) {
                  lastDoneIdx = i
                  break
                }
              }
              return relevantTurns.map(({ turn, result }, idx) => {
              const turnNum = turnNumberById?.get(turn.id) ?? idx + 1
              const isTargeted = targets.length > 1 && turn.targetKeys.length < targets.length
              const turnBusy = result.status === 'sending' || result.status === 'streaming'
              const hasLaterDone = idx < lastDoneIdx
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
              return (
              <div key={turn.id} className="chats-board-turn is-focus">
                <div className="chats-board-turn-prompt">
                  <span className="chats-board-turn-num">#{turnNum}</span>
                  {isTargeted && (
                    <span className="chats-board-targeted-badge">
                      {isZh ? '@点名' : '@Targeted'}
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
                      {target.kind === 'bot' && result.sentMessageId && result.uploadedImages ? (
                        <MessageImages
                          group={target.id}
                          messageId={result.sentMessageId}
                          paths={turn.images.filter((f) => f.isImage).map((f) => result.uploadedImages?.[f.id]).filter((s): s is string => !!s)}
                        />
                      ) : (
                        turn.images.map((file) =>
                          target.kind === 'web' && result.roundId ? (
                            <WebAiRoundAttachment key={file.id} id={target.id} roundId={result.roundId} file={file} isZh={isZh} onImageClick={onImageClick} />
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
                  {target.kind === 'web' && result.researchState && (
                    <ResearchStateCard
                      characterId={target.id}
                      state={result.researchState}
                      isZh={isZh}
                      confirming={confirmingResearchKey === `${turn.id}:${target.key}`}
                      onConfirm={() => onConfirmResearch(target.key, turn.id)}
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
                    <CitationsBar citations={result.citations} isZh={isZh} onOpen={onOpenExternal} />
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
                          <MessageFile key={file.path} conversation={'group:' + target.id} file={file} messageId={result.replyMessageId} />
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
                        <button
                          type="button"
                          className="chats-board-inline-btn"
                          onClick={() => {
                            onClose()
                            onOpenChat(target)
                          }}
                        >
                          {isZh ? '去单聊' : 'Open chat'}
                        </button>
                      </div>
                    </div>
                  )}
                  <div className="chats-board-focus-turn-foot">
                    {latencyLabel && (
                      <span className="chats-board-latency">{latencyLabel}</span>
                    )}
                    <div className="chats-board-turn-mini-actions is-visible">
                      {result.text && (
                        <button type="button" className="chats-board-icon-btn" title={isZh ? '复制此轮回复' : 'Copy reply'} onClick={() => void copyText(turn.id, result.text)}>
                          <Icon name={copiedTurnId === turn.id ? 'check' : 'copy'} />
                        </button>
                      )}
                      {result.status !== 'sending' && result.status !== 'streaming' && (
                        <button type="button" className="chats-board-icon-btn" title={isZh ? '重试此轮' : 'Retry turn'} onClick={() => onRetry(target.key, turn.prompt, turn.id)}>
                          <Icon name="refresh" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              )
            })
            })()
          )}
        </div>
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
