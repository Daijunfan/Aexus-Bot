import { chatModelLabel, getProviderProfile, getProviderShortLabel } from '../../../../shared/chats-capabilities'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { replyDocumentsForRound } from '../../../../shared/chats'
import type {
  ChatCharacter,
  ChatCharacterSummary,
  ChatCitation,
  ChatImageGenState,
  ChatInteractiveAction,
  ChatProviderId,
  ChatRound,
  ChatsResearchState,
  ChatToolCall,
} from '../../../../shared/chats'
import type { MessageQuote } from '../../../../shared/message-quotes'
import type { AvatarKind } from '../../../../shared/office'
import { isImeComposing } from '../../utils/clientPlatform'
import { activeDialog } from '../../office/useDialogFocus'
import { MessageViewport, useMessageRowState, type MessageViewportHandle } from '../../chat/MessageViewport'
import { MessageBubbleTail } from '../../chat/MessageBubbleTail'
import { QuoteSelection } from '../../chat/QuoteSelection'
import { motionAllowed } from '../../chat/surfaceMotion'
import { readingPosition, useReadingPosition } from '../../chat/useReadingPosition'
import { formatMessageClock, formatMessageDateTime } from '../../message-time'
import { Icon } from '../Icon'
import { UserMessageAvatar } from '../MessageIdentity'
import { useMessengerProfile } from '../useMessenger'
import {
  extractStoredAttachmentName,
  getCachedImageBlobUrl,
  loadStoredImageBlobUrl,
  predecodeImage,
  retainImageBlobUrl,
} from './imageBlobCache'
import { WebAiReplyDocument, WebAiRoundAttachment } from './WebAiRoundAttachment'
import { WebAiMarkdown } from './WebAiMarkdown'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import { useLiveReplyText, useLiveSearchVersion, type LiveReplies } from './webAiLiveReplies'
import {
  classifyChatError,
  formatLocalizedChatError,
  isErrorAutoRecovered,
  loadDismissedErrorKeys,
  persistDismissedErrorKeys,
} from './chatErrorUtils'
import { ChatSkillBadges } from './ChatSkillBadges'

const NO_ROUNDS: ChatRound[] = []

export type WebAiOutgoingMessage = Pick<ChatRound, 'prompt' | 'composerSelections' | 'skills'> & {
  attachments: (Pick<ChatRound['attachments'][number], 'id' | 'name'> & { preview?: string; isImage?: boolean; size?: number })[]
}

export type WebAiReaderMeta = {
  model?: string
  timestamp?: string
  providerId?: ChatProviderId
}

type Actions = {
  replies: LiveReplies
  isZh: boolean
  connected: boolean
  providerReady?: boolean
  chromeConnected?: boolean
  syncingChromeAuthFor?: ChatProviderId | 'all' | null
  confirmingResearchFor?: string | null
  triggeringActionKey?: string | null
  onExpand: (title: string, text: string, meta?: WebAiReaderMeta) => void
  onFork: (id: string, roundId?: string) => void
  onRetry: (id: string, round: ChatRound) => void
  onRegenerate?: (id: string, roundId: string) => void
  onEditRound?: (id: string, roundId: string, prompt: string) => void
  onSaveAsSkill?: (promptText: string) => void
  onQuoteText?: (text: string) => void
  onCopy: (text: string) => void
  onImageClick: (src: string, alt: string) => void
  onOpenOriginal: (url: string) => void
  onConfirmResearch?: (characterId: string) => void
  onTriggerRoundAction?: (characterId: string, roundId: string, action: ChatInteractiveAction) => void
  onFocusComposer?: (prefill?: string) => void
  onSyncChromeAuth?: (providerId: ChatProviderId, retryContext?: { characterId: string; round: ChatRound }) => void
  onOpenAuth?: (providerId: ChatProviderId, url?: string) => void
  onOpenWebView?: (characterId: string, providerId: ChatProviderId, url?: string) => void
}

const SAFE_ASPECT_RATIO_RE = /^(\d{1,4})\s*\/\s*(\d{1,4})$/
const IMAGE_GEN_TOOL_NAME_RE = /image_gen|dalle|t2i|text2im|generate_image/i

function isImageGenToolName(name: string | undefined): boolean {
  return Boolean(name && IMAGE_GEN_TOOL_NAME_RE.test(name))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function renderPromptHighlight(text: string, query: string | undefined, isCurrent: boolean): ReactNode {
  const trimmed = query?.trim()
  if (!trimmed || !text) return text
  const re = new RegExp(`(${escapeRegExp(trimmed)})`, 'gi')
  const parts = text.split(re)
  if (parts.length <= 1) return text
  const lower = trimmed.toLocaleLowerCase()
  const cls = isCurrent ? 'chats-find-hit is-current' : 'chats-find-hit'
  return parts.map((part, idx) =>
    part && part.toLocaleLowerCase() === lower ? (
      <mark key={`pm-${idx}`} className={cls}>
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

function stripMarkdownPreview(raw: string): string {
  return raw
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s*/, '')
    .replace(/^[-*+]\s+/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

function initialLivePreview(rawPreview: string): string {
  if (!rawPreview) return ''
  const storedName = extractStoredAttachmentName(rawPreview)
  if (storedName) {
    return getCachedImageBlobUrl(storedName) || ''
  }
  if (
    rawPreview.startsWith('data:image/') ||
    rawPreview.startsWith('https://') ||
    rawPreview.startsWith('http://') ||
    rawPreview.startsWith('blob:')
  ) {
    return rawPreview
  }
  return ''
}

export const ImageGenLiveCard = memo(function ImageGenLiveCard({
  imageGen,
  isZh,
  compact,
  onImageClick,
}: {
  imageGen: ChatImageGenState
  isZh: boolean
  compact?: boolean
  onImageClick?: (src: string, alt: string) => void
}) {
  const rawPreview = imageGen.previewUrl?.trim() || ''
  const [resolvedPreview, setResolvedPreview] = useState(() => initialLivePreview(rawPreview))
  const [detectedRatio, setDetectedRatio] = useState<{ w: number; h: number } | null>(null)
  const releaseRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!rawPreview) {
      setDetectedRatio(null)
      return
    }
    let cancelled = false
    const storedName = extractStoredAttachmentName(rawPreview)
    if (!storedName) {
      if (
        rawPreview.startsWith('data:image/') ||
        rawPreview.startsWith('https://') ||
        rawPreview.startsWith('http://') ||
        rawPreview.startsWith('blob:')
      ) {
        void predecodeImage(rawPreview).then((decoded) => {
          if (cancelled) return
          releaseRef.current?.()
          releaseRef.current = null
          setResolvedPreview(decoded)
        })
      }
      return () => {
        cancelled = true
      }
    }

    const cached = getCachedImageBlobUrl(storedName)
    if (cached) {
      const nextRelease = retainImageBlobUrl(storedName)
      void predecodeImage(cached).then((decoded) => {
        if (cancelled) {
          nextRelease()
          return
        }
        const prevRelease = releaseRef.current
        releaseRef.current = nextRelease
        setResolvedPreview(decoded)
        prevRelease?.()
      })
      return () => {
        cancelled = true
      }
    }

    void loadStoredImageBlobUrl(storedName)
      .then((nextUrl) => predecodeImage(nextUrl))
      .then((decodedUrl) => {
        if (cancelled) return
        const nextRelease = retainImageBlobUrl(storedName)
        const prevRelease = releaseRef.current
        releaseRef.current = nextRelease
        setResolvedPreview(decodedUrl)
        prevRelease?.()
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [rawPreview])

  useEffect(() => {
    return () => {
      releaseRef.current?.()
      releaseRef.current = null
    }
  }, [])

  const pct =
    typeof imageGen.progress === 'number' && Number.isFinite(imageGen.progress)
      ? Math.max(0, Math.min(100, Math.round(imageGen.progress)))
      : undefined
  const hasDeterminateProgress = pct !== undefined && pct > 0
  const effectivePct = hasDeterminateProgress ? pct : imageGen.status === 'done' ? 100 : imageGen.status === 'partial' ? 58 : 0
  const isDone = imageGen.status === 'done'
  const hasPreview = Boolean(resolvedPreview) && (imageGen.status === 'partial' || isDone)
  const blurPx = isDone || effectivePct >= 100 ? 0 : Math.max(1.5, Math.round((100 - effectivePct) * 0.18))
  const scale = isDone || effectivePct >= 100 ? 1 : Number((1 + Math.max(0, 100 - effectivePct) * 0.00045).toFixed(4))
  const aspectStyle = useMemo<CSSProperties | undefined>(() => {
    const maxDim = compact ? 260 : 520
    let w = 0
    let h = 0
    if (detectedRatio && detectedRatio.w > 0 && detectedRatio.h > 0) {
      w = detectedRatio.w
      h = detectedRatio.h
    } else if (imageGen.aspectRatio) {
      const m = SAFE_ASPECT_RATIO_RE.exec(imageGen.aspectRatio.trim())
      if (m) {
        w = Number(m[1])
        h = Number(m[2])
      }
    }
    if (w <= 0 || h <= 0) return undefined
    const targetWidth = h > w ? Math.max(160, Math.min(maxDim, Math.round(maxDim * (w / h)))) : maxDim
    return {
      aspectRatio: `${w} / ${h}`,
      width: `min(100%, ${targetWidth}px)`,
    }
  }, [compact, detectedRatio, imageGen.aspectRatio])

  const statusText = hasPreview
    ? hasDeterminateProgress
      ? isZh
        ? `生成中 ${pct}%`
        : `Generating ${pct}%`
      : isZh
        ? '正在细化图像…'
        : 'Refining image…'
    : hasDeterminateProgress
      ? isZh
        ? `正在生成图像… ${pct}%`
        : `Creating image… ${pct}%`
      : isZh
        ? '正在生成图像…'
        : 'Creating image…'

  return (
    <div
      className={`chats-image-gen-card${compact ? ' is-compact' : ''}${hasPreview ? ' is-partial' : ' is-generating'}${isDone ? ' is-done' : ''}`}
      style={aspectStyle}
      data-chats-image-gen={imageGen.status}
      role="status"
      aria-live="polite"
    >
      {hasPreview ? (
        <button
          type="button"
          className="chats-image-gen-preview-btn"
          disabled={!onImageClick}
          onClick={() => onImageClick?.(resolvedPreview, imageGen.prompt || (isZh ? '生成中的图像' : 'Generated image'))}
        >
          <img
            src={resolvedPreview}
            alt={imageGen.prompt || (isZh ? '正在生成的图像' : 'Generating image')}
            className="chats-image-gen-preview"
            onLoad={(e) => {
              const { naturalWidth, naturalHeight } = e.currentTarget
              if (naturalWidth > 0 && naturalHeight > 0) {
                setDetectedRatio((prev) =>
                  prev && prev.w === naturalWidth && prev.h === naturalHeight
                    ? prev
                    : { w: naturalWidth, h: naturalHeight },
                )
              }
            }}
            style={{
              filter: `blur(${blurPx}px)`,
              transform: `scale(${scale})`,
            }}
          />
        </button>
      ) : (
        <div className="chats-image-gen-mesh" aria-hidden="true">
          <div className="chats-image-gen-beam" />
        </div>
      )}
      {!isDone && (
        <div className={`chats-image-gen-overlay${hasPreview ? ' is-corner' : ' is-centered'}`}>
          <span className="chats-image-gen-pill">
            <Icon name="file-media" className="chats-image-gen-sparkle" />
            <span>{statusText}</span>
          </span>
          {!hasPreview && imageGen.prompt && (
            <p className="chats-image-gen-prompt">{imageGen.prompt}</p>
          )}
        </div>
      )}
      {!isDone && (
        <div className="chats-image-gen-track" aria-hidden="true">
          <div
            className={`chats-image-gen-bar${!hasDeterminateProgress ? ' is-indeterminate' : ''}`}
            style={hasDeterminateProgress ? { width: `${Math.max(8, effectivePct)}%` } : undefined}
          />
        </div>
      )}
    </div>
  )
})

export const ThinkingBlock = memo(function ThinkingBlock({
  text,
  streaming,
  isZh,
}: {
  text: string
  streaming: boolean
  isZh: boolean
}) {
  const [expanded, setExpanded] = useMessageRowState('web-ai-thinking', streaming)
  const wasStreaming = useRef(streaming)
  const userToggledRef = useRef(false)
  const bodyAutoScrollRef = useRef(true)
  const bodyRef = useRef<HTMLDivElement>(null)
  const startedAtRef = useRef<number | null>(streaming ? Date.now() : null)
  const [elapsedSec, setElapsedSec] = useState(0)

  useEffect(() => {
    if (streaming) {
      if (startedAtRef.current === null) startedAtRef.current = Date.now()
      const updateElapsed = () => {
        if (startedAtRef.current !== null) {
          setElapsedSec(Math.max(1, Math.floor((Date.now() - startedAtRef.current) / 1000)))
        }
      }
      const timer = window.setInterval(updateElapsed, 1000)
      return () => window.clearInterval(timer)
    } else if (wasStreaming.current && startedAtRef.current !== null) {
      setElapsedSec(Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000)))
    }
    return undefined
  }, [streaming])

  useEffect(() => {
    if (wasStreaming.current && !streaming) {
      // Auto-collapse only when the user did not manually interact or pause to read inside the body.
      if (!userToggledRef.current && bodyAutoScrollRef.current) {
        setExpanded(false)
      }
    }
    wasStreaming.current = streaming
  }, [setExpanded, streaming])

  useEffect(() => {
    if (!streaming || !expanded || !bodyAutoScrollRef.current) return
    const el = bodyRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [text, streaming, expanded])

  const trimmed = text.trim()
  if (!trimmed) return null
  const rawPreview = trimmed.split('\n').find((line) => line.trim())?.trim() ?? ''
  const preview = stripMarkdownPreview(rawPreview)

  const label = streaming
    ? elapsedSec > 0
      ? isZh
        ? `正在深度思考 ${elapsedSec}s`
        : `Thinking ${elapsedSec}s`
      : isZh
        ? '正在深度思考…'
        : 'Thinking…'
    : elapsedSec > 0
      ? isZh
        ? `已思考 ${elapsedSec}s`
        : `Thought for ${elapsedSec}s`
      : isZh
        ? '思考过程'
        : 'Thought process'

  return (
    <div className={`chats-thinking-block${streaming ? ' is-streaming' : ''}${expanded ? ' is-open' : ''}`} data-chats-thinking="true">
      <button
        type="button"
        className="chats-thinking-toggle"
        aria-expanded={expanded}
        onClick={() => {
          userToggledRef.current = true
          setExpanded((v) => !v)
        }}
      >
        <Icon name={expanded ? 'chevron-down' : 'chevron-right'} />
        <Icon name="lightbulb" className="chats-thinking-icon" />
        <span className="chats-thinking-label">{label}</span>
        {!expanded && preview && <span className="chats-thinking-preview">{preview}</span>}
      </button>
      <div className="chats-thinking-collapse" aria-hidden={!expanded}>
        <div className="chats-thinking-collapse-inner">
          <div
            ref={bodyRef}
            className="chats-thinking-body"
            onScroll={(e) => {
              const el = e.currentTarget
              const dist = el.scrollHeight - el.clientHeight - el.scrollTop
              if (dist > 24) {
                bodyAutoScrollRef.current = false
              } else if (dist <= 16) {
                bodyAutoScrollRef.current = true
              }
            }}
          >
            <pre>{trimmed}</pre>
          </div>
        </div>
      </div>
    </div>
  )
})

export const ResearchStateCard = memo(function ResearchStateCard({
  characterId,
  state,
  isZh,
  confirming,
  onConfirm,
  onFocusComposer,
}: {
  characterId: string
  state: ChatsResearchState
  isZh: boolean
  confirming: boolean
  onConfirm?: (characterId: string) => void
  onFocusComposer?: (prefill?: string) => void
}) {
  const [stepsOpen, setStepsOpen] = useMessageRowState('web-ai-research-steps', false)

  if (state.stage === 'clarifying') {
    return (
      <div className="chats-research-card is-clarifying" data-research-stage="clarifying">
        <header className="chats-research-card-head">
          <span className="chats-research-badge">
            <Icon name="question" />
            {isZh ? '深度研究 · 需要补充信息' : 'Deep Research · Clarifying Questions'}
          </span>
          {state.title && <strong className="chats-research-title">{state.title}</strong>}
        </header>
        {state.questions && state.questions.length > 0 && (
          <ol className="chats-research-questions">
            {state.questions.map((q, idx) => (
              <li key={idx}>{q}</li>
            ))}
          </ol>
        )}
        {onFocusComposer && <footer className="chats-research-actions">
          <button
            type="button"
            className="chats-research-btn is-primary"
            onClick={() => onFocusComposer?.('')}
          >
            <Icon name="comment-discussion" />
            <span>{isZh ? '回复问题并开始研究' : 'Reply & Start Research'}</span>
          </button>
        </footer>}
      </div>
    )
  }

  if (state.stage === 'plan_ready') {
    return (
      <div className="chats-research-card is-plan-ready" data-research-stage="plan_ready">
        <header className="chats-research-card-head">
          <span className="chats-research-badge">
            <Icon name="checklist" />
            {isZh ? '深度研究 · 研究计划已就绪' : 'Deep Research · Plan Ready'}
          </span>
          {state.title && <strong className="chats-research-title">{state.title}</strong>}
        </header>
        {state.planSummary && <p className="chats-research-summary">{state.planSummary}</p>}
        {state.steps && state.steps.length > 0 && (
          <ol className="chats-research-plan-steps">
            {state.steps.map((step, idx) => (
              <li key={idx}>{step}</li>
            ))}
          </ol>
        )}
        {onConfirm && <footer className="chats-research-actions">
          <button
            type="button"
            className="chats-research-btn is-primary"
            data-chats-confirm-research="true"
            disabled={confirming || !onConfirm}
            onClick={() => onConfirm?.(characterId)}
          >
            <Icon name="play" />
            <span>{confirming ? (isZh ? '正在启动研究…' : 'Starting…') : (isZh ? '开始研究' : 'Start Research')}</span>
          </button>
          <button
            type="button"
            className="chats-research-btn is-secondary"
            disabled={confirming}
            onClick={() => onFocusComposer?.(isZh ? '请调整研究计划：' : 'Please adjust the research plan: ')}
          >
            <Icon name="edit" />
            <span>{isZh ? '修改计划' : 'Edit Plan'}</span>
          </button>
        </footer>}
      </div>
    )
  }

  if (state.stage === 'researching') {
    const steps = state.steps ?? []
    return (
      <div className="chats-research-card is-researching" data-research-stage="researching" role="status">
        <header className="chats-research-card-head">
          <span className="chats-research-badge is-live">
            <i className="chats-streaming-dot" aria-hidden="true" />
            {isZh ? '深度研究中…' : 'Deep Research in progress…'}
          </span>
          {typeof state.sourcesCount === 'number' && state.sourcesCount > 0 && (
            <span className="chats-research-sources-badge">
              <Icon name="globe" />
              {isZh ? `已检索 ${state.sourcesCount} 个来源` : `${state.sourcesCount} ${state.sourcesCount === 1 ? 'source' : 'sources'}`}
            </span>
          )}
        </header>
        {state.title && <p className="chats-research-summary">{state.title}</p>}
        {steps.length > 0 && (
          <div className="chats-research-progress">
            <button
              type="button"
              className="chats-research-steps-toggle"
              aria-expanded={stepsOpen}
              onClick={() => setStepsOpen((v) => !v)}
            >
              <Icon name={stepsOpen ? 'chevron-down' : 'chevron-right'} />
              <span>{steps[steps.length - 1]}</span>
              <small>{steps.length}</small>
            </button>
            {stepsOpen && (
              <ul className="chats-research-steps-list">
                {steps.map((step, idx) => (
                  <li key={idx}>{step}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    )
  }

  if (state.stage === 'completed') {
    return (
      <div className="chats-research-card is-completed" data-research-stage="completed">
        <header className="chats-research-card-head">
          <span className="chats-research-badge is-done">
            <Icon name="check" />
            {isZh ? '深度研究 · 报告已完成' : 'Deep Research · Report Ready'}
          </span>
          {typeof state.sourcesCount === 'number' && state.sourcesCount > 0 && (
            <span className="chats-research-sources-badge">
              <Icon name="globe" />
              {isZh ? `参考 ${state.sourcesCount} 个来源` : `${state.sourcesCount} ${state.sourcesCount === 1 ? 'source' : 'sources'}`}
            </span>
          )}
        </header>
        {state.title && <strong className="chats-research-title">{state.title}</strong>}
      </div>
    )
  }

  return null
})

export const ToolCallCard = memo(function ToolCallCard({
  calls,
  isZh,
  roundStatus,
}: {
  calls: ChatToolCall[]
  isZh: boolean
  roundStatus?: ChatRound['status']
}) {
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({})
  if (!calls.length) return null
  const roundEnded = Boolean(roundStatus && roundStatus !== 'streaming')
  return (
    <div className="chats-tool-calls" data-chats-tool-calls="true">
      {calls.map((call) => {
        const isOpen = Boolean(openIds[call.id])
        const isDjf = /djf[-_]?(?:mac|gpu)/i.test(call.connectorId || call.name)
        const coercedStopped = roundEnded && call.status === 'running'
        const effectiveStatus: ChatToolCall['status'] = coercedStopped ? 'error' : call.status
        const statusIcon = effectiveStatus === 'error' ? 'warning' : effectiveStatus === 'done' ? 'check' : 'loading'
        return (
          <div key={call.id} className={`chats-tool-call-card is-${effectiveStatus}${isDjf ? ' is-plugin' : ''}`}>
            <button
              type="button"
              className="chats-tool-call-head"
              aria-expanded={isOpen}
              onClick={() => setOpenIds((prev) => ({ ...prev, [call.id]: !prev[call.id] }))}
            >
              <Icon name={isOpen ? 'chevron-down' : 'chevron-right'} />
              <Icon name={isDjf ? 'plug' : 'tools'} className="chats-tool-call-icon" />
              <strong className="chats-tool-call-name">{call.name}</strong>
              {call.connectorId && call.connectorId !== call.name && (
                <span className="chats-tool-call-connector">{call.connectorId}</span>
              )}
              <span className={`chats-tool-call-status is-${effectiveStatus}`}>
                {effectiveStatus === 'running' ? <i className="chats-streaming-dot" aria-hidden="true" /> : <Icon name={statusIcon} />}
                <span>
                  {effectiveStatus === 'running'
                    ? isZh ? '执行中…' : 'Running…'
                    : effectiveStatus === 'error'
                      ? coercedStopped && roundStatus === 'interrupted'
                        ? isZh ? '已中断' : 'Stopped'
                        : isZh ? '失败' : 'Failed'
                      : call.durationMs
                        ? `${call.durationMs >= 1000 ? `${(call.durationMs / 1000).toFixed(1)}s` : `${call.durationMs}ms`}`
                        : isZh ? '完成' : 'Done'}
                </span>
              </span>
            </button>
            {isOpen && (call.input || call.output) && (
              <div className="chats-tool-call-body">
                {call.input && (
                  <div className="chats-tool-call-section">
                    <small>{isZh ? '输入参数' : 'Input'}</small>
                    <pre>{call.input}</pre>
                  </div>
                )}
                {call.output && (
                  <div className="chats-tool-call-section">
                    <small>{isZh ? '返回结果' : 'Output'}</small>
                    <pre>{call.output}</pre>
                  </div>
                )}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
})

function safeCitationUrl(raw: string | undefined): { href: string; host: string } | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return { href: parsed.toString(), host: parsed.hostname.replace(/^www\./, '') || parsed.host }
  } catch {
    return null
  }
}

export const CitationsBar = memo(function CitationsBar({
  citations,
  isZh,
  onOpen,
}: {
  citations: ChatCitation[]
  isZh: boolean
  onOpen: (url: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const safeCitations = useMemo(
    () =>
      citations.flatMap((cite) => {
        const parsed = safeCitationUrl(cite.url)
        if (!parsed) return []
        return [{ ...cite, safeHref: parsed.href, safeHost: cite.domain || parsed.host }]
      }),
    [citations],
  )
  if (!safeCitations.length) return null
  const openSafe = (href: string) => {
    const verified = safeCitationUrl(href)
    if (verified) onOpen(verified.href)
  }
  return (
    <div className="chats-citations-wrap" data-chats-citations="true" data-quote-ignore="true">
      <div className="chats-citations-strip">
        <button
          type="button"
          className={`chats-citations-toggle${expanded ? ' is-open' : ''}`}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <Icon name="globe" />
          <span>{isZh ? `${safeCitations.length} 个引用来源` : `${safeCitations.length} ${safeCitations.length === 1 ? 'Source' : 'Sources'}`}</span>
          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} />
        </button>
        {!expanded &&
          safeCitations.slice(0, 4).map((cite, idx) => (
            <button
              key={cite.id || cite.safeHref || idx}
              type="button"
              className="chats-citation-pill"
              title={`${cite.title} — ${cite.safeHref}`}
              onClick={() => openSafe(cite.safeHref)}
            >
              <span className="chats-citation-num">{idx + 1}</span>
              <span>{cite.safeHost}</span>
            </button>
          ))}
      </div>
      {expanded && (
        <ol className="chats-citations-list">
          {safeCitations.map((cite, idx) => (
            <li key={cite.id || cite.safeHref || idx}>
              <button type="button" className="chats-citation-row" onClick={() => openSafe(cite.safeHref)}>
                <span className="chats-citation-num">{idx + 1}</span>
                <span className="chats-citation-copy">
                  <strong>{cite.title || cite.safeHost}</strong>
                  <small>{cite.safeHost}</small>
                  {cite.snippet && <p>{cite.snippet}</p>}
                </span>
                <Icon name="link-external" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
})

export const InteractiveActionsBar = memo(function InteractiveActionsBar({
  characterId,
  roundId,
  actions,
  hasPlanReadyCard,
  busyKey,
  isZh,
  onTrigger,
}: {
  characterId: string
  roundId: string
  actions: ChatInteractiveAction[]
  hasPlanReadyCard: boolean
  busyKey?: string | null
  isZh: boolean
  onTrigger?: (characterId: string, roundId: string, action: ChatInteractiveAction) => void
}) {
  const visible = useMemo(
    () =>
      actions.filter(
        (action) =>
          action?.label &&
          !(hasPlanReadyCard && action.kind === 'confirm_research'),
      ),
    [actions, hasPlanReadyCard],
  )
  if (!visible.length || !onTrigger) return null
  return (
    <div
      className="chats-interactive-actions"
      data-chats-interactive-actions="true"
      data-quote-ignore="true"
      role="group"
      aria-label={isZh ? 'AI 返回的可选操作' : 'Interactive AI actions'}
    >
      {visible.map((action) => {
        const key = `${roundId}:${action.id}`
        const isPending = busyKey === key
        const isBusy = Boolean(busyKey && busyKey.startsWith(`${roundId}:`))
        const iconName = isPending
          ? 'loading'
          : action.selected
            ? 'check'
            : action.kind === 'confirm_research'
              ? 'play'
              : action.kind === 'approve'
                ? 'check'
                : action.kind === 'reject'
                  ? 'close'
                  : action.kind === 'followup'
                    ? 'reply'
                    : 'arrow-right'
        return (
          <button
            key={action.id}
            type="button"
            className={`chats-interactive-action-btn${action.primary ? ' is-primary' : ''}${action.kind === 'reject' ? ' is-reject' : ''}${action.selected ? ' is-selected' : ''}`}
            data-action-id={action.id}
            data-action-kind={action.kind}
            disabled={Boolean(action.disabled) || isBusy}
            title={action.description || action.label}
            onClick={() => onTrigger(characterId, roundId, action)}
          >
            <Icon name={iconName} />
            <span>{action.label}</span>
          </button>
        )
      })}
    </div>
  )
})

function safeBubbleClock(raw?: string): { iso: string; title: string; label: string } | null {
  if (!raw) return null
  const ms = new Date(raw).getTime()
  if (!Number.isFinite(ms)) return null
  return {
    iso: new Date(ms).toISOString(),
    title: formatMessageDateTime(ms, true),
    label: formatMessageClock(ms),
  }
}

const Reply = memo(function Reply({
  id, name, provider, providerId, avatar, index, replies, round, pending, loading, isZh, connected, providerReady, chromeConnected, syncingChromeAuthFor, confirmingResearchFor, triggeringActionKey, highlighted, findQuery, inGroup, inGrid, hidePrompt, hasLaterDone, dismissedError, onDismissError, onExpand, onFork, onRetry, onRegenerate, onEditRound, onSaveAsSkill, onImageClick, onCopy, onOpenOriginal, onConfirmResearch, onTriggerRoundAction, onFocusComposer, onSyncChromeAuth, onOpenAuth, onOpenWebView,
}: Actions & {
  id: string; name: string; provider?: string; providerId?: ChatProviderId; avatar?: AvatarKind; index: number; round?: ChatRound
  pending?: WebAiOutgoingMessage; loading?: boolean; highlighted?: boolean; findQuery?: string; inGroup?: boolean; inGrid?: boolean; hidePrompt?: boolean
  hasLaterDone?: boolean; dismissedError?: boolean; onDismissError?: (roundId: string) => void
}) {
  const profile = useMessengerProfile()
  const conversational = !inGrid
  const [editingPrompt, setEditingPrompt] = useState(false)
  const [editDraft, setEditDraft] = useState('')
  const editBubbleRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!editingPrompt) return
    requestAnimationFrame(() => {
      editBubbleRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
  }, [editingPrompt])
  const streaming = round?.status === 'streaming'
  const streamedText = useLiveReplyText(replies, streaming ? round?.id : undefined)
  const body = streamedText ?? round?.assistantText ?? ''
  const documents = useMemo(() => round?.status === 'done' ? replyDocumentsForRound(round) : [], [round])
  const interrupted = round?.status === 'interrupted'
  const outgoing = inGroup || hidePrompt ? undefined : pending ?? round
  const errorClass = classifyChatError(round?.error)
  const isAuthError = Boolean(!interrupted && round?.error && errorClass.isAuth)
  const errorRecovered = Boolean(
    round?.error &&
      isErrorAutoRecovered({
        rawError: round.error,
        hasBody: Boolean(body.trim()),
        status: round.status,
        connected,
        providerReady,
        hasLaterDone: Boolean(hasLaterDone),
      }),
  )
  const showErrorBanner = Boolean(
    !streaming &&
      !dismissedError &&
      ((round?.error && !errorRecovered) || (interrupted && !hasLaterDone && !body.trim())),
  )
  const showRecoveredResend = Boolean(
    !streaming &&
      !dismissedError &&
      !interrupted &&
      round?.error &&
      errorRecovered &&
      !body.trim() &&
      !hasLaterDone,
  )
  const providerDisplayLabel = providerId ? getProviderShortLabel(getProviderProfile(providerId), isZh) : provider || name
  const localizedError = formatLocalizedChatError(round?.error, isZh, providerDisplayLabel)
  const syncingThisAuth = Boolean(providerId && (syncingChromeAuthFor === providerId || syncingChromeAuthFor === 'all'))
  const modelLabel = chatModelLabel(providerId,round?.model)
  const replySource = [
    modelLabel || provider,
    round?.providerMode === 'builder'
      ? (isZh ? 'Builder 模式' : 'Builder')
      : round?.providerMode === 'task'
        ? (isZh ? 'Work / 任务模式' : 'Work (Task)')
        : undefined,
    round?.accountId,
  ].filter(Boolean).join(' · ')
  const phase = round?.statusPhase
  const researchPhase = phase?.includes('研究') ? (isZh ? phase :
    phase.includes('补充') ? 'Waiting for research details…' : 'Research in progress…') : ''
  const providerPhase = phase === 'provider_reconnecting' ? (isZh ? '官网正在重新连接…' : 'Provider reconnecting…') :
    phase === 'provider_creating_image' ? (isZh ? '官网正在生成图片…' : 'Provider is creating the image…') :
    phase === 'provider_delayed' ? (isZh ? '官网已收件，仍在等待回复…' : 'Received by provider. Still waiting for a reply…') : ''
  const streamLabel = providerPhase || researchPhase || (body ? (isZh ? '正在生成…' : 'Generating…') :
    phase === 'thinking' ? (isZh ? '正在深度思考…' : 'Thinking…') :
    phase === 'provider_document_preparing' ? (isZh ? '正在读取文档…' : 'Reading the document…') :
    phase === 'waiting_reply' ? (isZh ? '正在等待回复…' : 'Waiting for a reply…') :
    phase && phase !== 'sending' && isZh ? phase : (isZh ? '正在发送…' : 'Sending…'))
  const hasGeneratedMarkdownImage = /!\[[^\]]*\]\(/.test(body)
  const liveImageGen: ChatImageGenState | undefined = streaming
    ? round?.imageGen ?? (phase === 'provider_creating_image' ? { status: 'generating' } : undefined)
    : undefined
  const showLiveImageGen = Boolean(liveImageGen && !(liveImageGen.status === 'done' && hasGeneratedMarkdownImage))
  const hasImageGenVisual = Boolean(round?.imageGen || liveImageGen || hasGeneratedMarkdownImage)
  const visibleToolCalls = useMemo(() => {
    const calls = round?.toolCalls
    if (!calls?.length) return undefined
    if (!hasImageGenVisual) return calls
    const filtered = calls.filter((call) => !isImageGenToolName(call.name) && !isImageGenToolName(call.connectorId))
    return filtered.length ? filtered : undefined
  }, [round?.toolCalls, hasImageGenVisual])
  const thinkingStreaming = Boolean(streaming && round?.thinkingText?.trim() && !body)
  const promptClock = useMemo(() => safeBubbleClock(round?.createdAt), [round?.createdAt])
  const replyClock = useMemo(() => {
    if (!round?.createdAt) return null
    const baseMs = new Date(round.createdAt).getTime()
    if (!Number.isFinite(baseMs)) return null
    const endMs = typeof round.latencyMs === 'number' && round.latencyMs > 0 ? baseMs + round.latencyMs : baseMs
    return safeBubbleClock(new Date(endMs).toISOString())
  }, [round?.createdAt, round?.latencyMs])
  const wideReply = Boolean(
    body.length > 180 ||
      body.includes('```') ||
      body.includes('\n|') ||
      round?.thinkingText ||
      (visibleToolCalls && visibleToolCalls.length > 0) ||
      round?.researchState ||
      showLiveImageGen ||
      showErrorBanner ||
      documents.length > 0,
  )
  const assistantBubble = (
    <div
      className="chats-assistant-reply"
      data-chats-bubble-reading={conversational && wideReply ? 'true' : undefined}
    >
      {conversational && <MessageBubbleTail />}
      <header className="reply-card-header">
        {!conversational && (
          <WebAiProviderAvatar
            avatar={avatar}
            providerId={providerId}
            state={streaming ? 'working' : 'idle'}
            className="chats-character-avatar"
          />
        )}
        <div className="reply-card-identity">
          <strong title={name}>{name}</strong>
          {replySource && <span className="chats-provider-tag" title={replySource}>{replySource}</span>}
          {!streaming && typeof round?.latencyMs === 'number' && round.latencyMs > 0 && (
            <span className="chats-latency-tag" title={isZh ? '本次响应耗时' : 'Response time'}>
              {round.latencyMs >= 1000 ? `${(round.latencyMs / 1000).toFixed(1)}s` : `${round.latencyMs}ms`}
            </span>
          )}
        </div>
        <div className="chats-reply-actions">
          {body && (
            <button type="button" className="chats-icon-btn"
              title={isZh ? '复制这条回复' : 'Copy reply'} aria-label={isZh ? '复制这条回复' : 'Copy reply'}
              onClick={() => onCopy(body)}><Icon name="copy" /></button>
          )}
          {!inGroup && onRegenerate && round && !streaming && (
            <button type="button" className="chats-icon-btn" data-chats-regenerate="true"
              title={isZh ? '重新生成回复' : 'Regenerate reply'} aria-label={isZh ? '重新生成回复' : 'Regenerate reply'}
              onClick={() => onRegenerate(id, round.id)}><Icon name="refresh" /></button>
          )}
          <button
            type="button" className="chats-icon-btn" data-chats-expand="true" data-reader-open="true"
            title={isZh ? '全屏阅读' : 'Expand'} aria-label={isZh ? '全屏阅读' : 'Expand'}
            disabled={!body}
            onClick={() => onExpand(name, body, { model: replySource || undefined, timestamp: round?.createdAt, providerId })}
          ><Icon name="screen-full" /></button>
          {!inGroup && <button
            type="button" className="chats-icon-btn" data-chats-fork="true" data-round-fork="true"
            title={isZh ? '从此处分支' : 'Fork from here'} aria-label={isZh ? '从此处分支' : 'Fork from here'}
            disabled={!round || streaming}
            onClick={() => onFork(id, round?.id)}
          ><Icon name="git-branch" /></button>}
        </div>
      </header>
      <div className="reply-card-body">
        {round?.requestedEffort && <small className="chats-reply-status" data-quote-ignore="true">{isZh
          ? `当前模型未提供「${round.requestedEffort}」，本轮使用${round.effort || '默认思考程度'}。`
          : `“${round.requestedEffort}” is unavailable for this model. This reply uses ${round.effort || 'the default'}.`}</small>}
        {round?.thinkingText && (
          <div data-quote-ignore="true">
            <ThinkingBlock text={round.thinkingText} streaming={streaming && !body} isZh={isZh} />
          </div>
        )}
        {visibleToolCalls && visibleToolCalls.length > 0 && (
          <div data-quote-ignore="true">
            <ToolCallCard calls={visibleToolCalls} isZh={isZh} roundStatus={round?.status} />
          </div>
        )}
        {round?.researchState && (
          <div data-quote-ignore="true">
            <ResearchStateCard
              characterId={id}
              state={round.researchState}
              isZh={isZh}
              confirming={confirmingResearchFor === id}
              onConfirm={onConfirmResearch}
              onFocusComposer={onFocusComposer}
            />
          </div>
        )}
        {showLiveImageGen && liveImageGen && (
          <div data-quote-ignore="true">
            <ImageGenLiveCard imageGen={liveImageGen} isZh={isZh} compact={inGroup || inGrid} onImageClick={onImageClick} />
          </div>
        )}
        {body && (
          <div data-quote-text="true">
            <WebAiMarkdown
              text={body}
              streaming={streaming}
              onImageClick={onImageClick}
              highlightQuery={findQuery}
              highlightCurrent={Boolean(highlighted)}
            />
          </div>
        )}
        {round && !streaming && round.interactiveActions && round.interactiveActions.length > 0 && (
          <InteractiveActionsBar
            characterId={id}
            roundId={round.id}
            actions={round.interactiveActions}
            hasPlanReadyCard={round.researchState?.stage === 'plan_ready'}
            busyKey={triggeringActionKey}
            isZh={isZh}
            onTrigger={onTriggerRoundAction}
          />
        )}
        {round?.citations && round.citations.length > 0 && (
          <CitationsBar citations={round.citations} isZh={isZh} onOpen={onOpenOriginal} />
        )}
        {round && documents.length > 0 && <div className="chats-reply-documents">
          {documents.map(file => <WebAiReplyDocument key={file.id} id={id} roundId={round.id} file={file} isZh={isZh} />)}
        </div>}
        {((streaming && !showLiveImageGen && !thinkingStreaming) || loading || !round) && (
          <div className={`chats-reply-status${streaming ? ' is-streaming' : ''}`} role="status">
            {streaming && <i className="chats-streaming-dot" aria-hidden="true" />}
            <span>
              {loading ? (isZh ? '正在加载会话…' : 'Loading conversation…') :
                streaming ? streamLabel : (isZh ? '等待发送消息' : 'Ready for a message')}
            </span>
          </div>
        )}
        {showRecoveredResend && round && (
          <div className="chats-round-recovered" data-chats-recovered="true" role="status">
            <span className="chats-round-recovered-text">
              <Icon name="check" className="chats-round-recovered-icon" />
              <span>{isZh ? '已恢复就绪，可直接重新发送' : 'Ready again — resend when ready'}</span>
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, flex: 'none' }}>
              {!inGroup && onRegenerate && (
                <button
                  type="button"
                  className="chats-toolbar-btn"
                  data-chats-retry-round="true"
                  onClick={() => onRegenerate(id, round.id)}
                >
                  <Icon name="refresh" />
                  <span>{isZh ? '重新发送' : 'Resend'}</span>
                </button>
              )}
              {onDismissError && (
                <button
                  type="button"
                  className="chats-icon-btn chats-round-error-dismiss"
                  data-chats-dismiss-error="true"
                  title={isZh ? '隐藏' : 'Dismiss'}
                  aria-label={isZh ? '隐藏' : 'Dismiss'}
                  onClick={() => onDismissError(round.id)}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          </div>
        )}
        {showErrorBanner && (
          <div
            className="chats-round-error"
            data-interrupted={interrupted || undefined}
            data-auth-error={isAuthError || undefined}
            style={{ flexWrap: 'wrap' }}
          >
            <span className="chats-round-error-text" style={{ flex: '1 1 200px' }}>
              <Icon name="warning" className="chats-round-error-icon" />
              <span>
                {interrupted ? (isZh ? '已停止生成' : 'Generation stopped') : localizedError}
              </span>
            </span>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, flex: 'none' }}>
              {!inGroup && onRegenerate && round && (
                <button
                  type="button"
                  className="chats-new-btn"
                  data-chats-retry-round="true"
                  onClick={() => onRegenerate(id, round.id)}
                >
                  <Icon name="refresh" />
                  <span>{isZh ? '重试' : 'Retry'}</span>
                </button>
              )}
              {isAuthError && !providerReady && providerId && chromeConnected && onSyncChromeAuth && (
                <button
                  type="button"
                  className="chats-toolbar-btn"
                  data-chats-sync-chrome-auth="true"
                  disabled={Boolean(syncingChromeAuthFor)}
                  onClick={() => onSyncChromeAuth(providerId, round ? { characterId: id, round } : undefined)}
                >
                  <Icon name={syncingThisAuth ? 'loading' : 'cloud-download'} />
                  {syncingThisAuth
                    ? isZh ? '同步凭据中…' : 'Syncing…'
                    : isZh ? '同步 Chrome 凭据' : 'Sync Chrome credentials'}
                </button>
              )}
              {isAuthError && !providerReady && providerId && (onOpenWebView || onOpenAuth) && (
                <button
                  type="button"
                  className="chats-new-btn"
                  data-chats-in-app-login="true"
                  onClick={() =>
                    onOpenWebView
                      ? onOpenWebView(id, providerId, round?.sessionUrl || undefined)
                      : onOpenAuth?.(providerId, round?.sessionUrl || undefined)
                  }
                >
                  <Icon name="globe" />
                  <span>{isZh ? '打开应用内网页端完成验证 / 登录' : 'Open In-App WebView to Verify / Sign In'}</span>
                </button>
              )}
              {round?.sessionUrl && !interrupted && <button type="button" className="chats-toolbar-btn"
                onClick={() => onOpenOriginal(round.sessionUrl!)}>
                <Icon name="link-external" />{isZh ? '查看原网页对话' : 'Open original chat'}
              </button>}
              {round && (round.prompt || round.attachments.length > 0) && (
                <button type="button" className="chats-toolbar-btn" data-retry-card onClick={() => onRetry(id, round)}>
                  <Icon name="edit" />{isZh ? '恢复草稿' : 'Restore draft'}
                </button>
              )}
              {round && onDismissError && (
                <button
                  type="button"
                  className="chats-icon-btn chats-round-error-dismiss"
                  data-chats-dismiss-error="true"
                  title={isZh ? '关闭提示' : 'Dismiss'}
                  aria-label={isZh ? '关闭提示' : 'Dismiss'}
                  onClick={() => onDismissError(round.id)}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {conversational && replyClock && !streaming && (
        <time className="chats-bubble-time" dateTime={replyClock.iso} title={replyClock.title}>
          {replyClock.label}
        </time>
      )}
    </div>
  )
  return (
    <article
      className={`reply-card round-card${inGrid ? ' is-grid-card' : ''}`}
      data-character-card={provider ? id : undefined}
      data-chat-item={round?.id}
      data-find-current={highlighted || undefined}
      data-round-index={index}
      data-round-status={pending ? 'sending' : round?.status}
    >
      {(outgoing?.prompt || Boolean(outgoing?.attachments.length)) && (
        <div className={`chats-outgoing${editingPrompt ? ' is-editing' : ''}`}>
          {round && !streaming && !editingPrompt && <div className="chats-prompt-actions">
            {round.prompt && <button type="button" className="chats-icon-btn"
              title={isZh ? '复制消息' : 'Copy message'} aria-label={isZh ? '复制消息' : 'Copy message'}
              onClick={() => onCopy(round.prompt)}><Icon name="copy" /></button>}
            {onSaveAsSkill && round.prompt && <button type="button" className="chats-icon-btn"
              data-save-prompt-as-skill="true"
              title={isZh ? '保存为通用 Skill（全厂商 @ 复用）' : 'Save as Universal @Skill (All LLMs)'}
              aria-label={isZh ? '保存为通用 Skill' : 'Save as Universal Skill'}
              onClick={() => onSaveAsSkill(round.prompt)}><Icon name="sparkle" /></button>}
            {!inGroup && onEditRound && round.prompt && <button type="button" className="chats-icon-btn"
              data-chats-edit-round="true"
              title={isZh ? '编辑并重发' : 'Edit & resend'} aria-label={isZh ? '编辑并重发' : 'Edit & resend'}
              onClick={() => { setEditDraft(round.prompt); setEditingPrompt(true) }}><Icon name="edit" /></button>}
            {!round.error && !interrupted && !onEditRound && <button type="button" className="chats-icon-btn"
              title={isZh ? '用于草稿' : 'Use as draft'} aria-label={isZh ? '用于草稿' : 'Use as draft'}
              onClick={() => onRetry(id, round)}><Icon name="edit" /></button>}
          </div>}
          <div ref={editBubbleRef} className={`chats-prompt-bubble${editingPrompt ? ' is-editing' : ''}`}>
            {conversational && <MessageBubbleTail />}
            {conversational && !editingPrompt && (
              <div className="chats-bubble-heading is-outgoing">{isZh ? '我' : 'You'}</div>
            )}
            {editingPrompt && round && onEditRound ? (
              <form className="chats-inline-edit chats-inline-edit-form" onSubmit={(e) => {
                e.preventDefault()
                const next = editDraft.trim()
                if (!next) return
                setEditingPrompt(false)
                onEditRound(id, round.id, next)
              }}>
                <textarea
                  className="chats-inline-edit-input"
                  rows={Math.min(8, Math.max(2, editDraft.split('\n').length))}
                  value={editDraft}
                  autoFocus
                  onChange={(e) => setEditDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e.nativeEvent)) return
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      setEditingPrompt(false)
                    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault()
                      const next = editDraft.trim()
                      if (next) {
                        setEditingPrompt(false)
                        onEditRound(id, round.id, next)
                      }
                    }
                  }}
                />
                <div className="chats-inline-edit-actions">
                  <button type="button" className="chats-toolbar-btn" onClick={() => setEditingPrompt(false)}>
                    {isZh ? '取消' : 'Cancel'}
                  </button>
                  <button type="submit" className="chats-new-btn chats-primary-btn" disabled={!editDraft.trim()}>
                    <Icon name="send" />
                    <span>{isZh ? '保存并重发' : 'Save & Resend'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <>
                {Boolean(outgoing?.skills?.length) && (
                  <ChatSkillBadges
                    skills={outgoing?.skills}
                    isZh={isZh}
                    theme={typeof document !== 'undefined' && document.querySelector('.chats-view')?.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'}
                  />
                )}
                {Boolean(outgoing?.composerSelections?.length) && <div className="chats-sent-mentions" data-sent-cloud-mentions="true">
                  {outgoing?.composerSelections?.map(selection => {
                    const confirmed = round?.nativeSelections?.includes(selection.label) === true
                    const stateLabel = confirmed ? (isZh ? '已确认' : 'Confirmed') :
                      pending || streaming ? (isZh ? '等待确认' : 'Pending') :
                        (isZh ? '已携带' : 'Attached')
                    const originPrefix = providerDisplayLabel
                      ? (isZh ? `${providerDisplayLabel} 云端` : `${providerDisplayLabel} Cloud`)
                      : (isZh ? '云端原生' : 'Cloud')
                    return <span
                      className="native-composer-chip is-cloud-native"
                      key={`${selection.kind}:${selection.label}`}
                      data-chip-origin="cloud"
                      data-native-confirmed={confirmed || undefined}
                      title={isZh ? `${originPrefix}原生 @ · ${stateLabel}` : `${originPrefix} native @ · ${stateLabel}`}
                    >
                      <span className="native-composer-chip-cloud-orb" aria-hidden="true">
                        <Icon name={confirmed ? 'check' : 'plug'} />
                      </span>
                      <span className="native-composer-chip-label">{selection.trigger}{selection.label}</span>
                      <small className="native-composer-chip-origin">{originPrefix} · {stateLabel}</small>
                    </span>
                  })}
                </div>}
                {outgoing?.prompt ? (
                  <div className="chats-prompt-text">{renderPromptHighlight(outgoing.prompt, findQuery, Boolean(highlighted))}</div>
                ) : null}
                {round && !pending ? round.attachments.map(file=>
                  <WebAiRoundAttachment key={file.id} id={id} roundId={round.id} file={file} isZh={isZh} onImageClick={onImageClick} />
                ) : outgoing?.attachments.map(file=><span className="attachment-pill" key={file.id}><Icon name="attach" />{file.name}</span>)}
                {conversational && promptClock && (
                  <time className="chats-bubble-time" dateTime={promptClock.iso} title={promptClock.title}>
                    {promptClock.label}
                  </time>
                )}
              </>
            )}
          </div>
          {conversational && (
            <span
              className="message-author-avatar chats-message-avatar is-outgoing"
              data-author-kind="operator"
              aria-label={isZh ? '我' : 'You'}
            >
              <UserMessageAvatar profile={profile} />
            </span>
          )}
        </div>
      )}
      {pending ? (
        conversational ? (
          <div className="chats-incoming">
            <span
              className="message-author-avatar chats-message-avatar is-incoming"
              data-author-kind="agent"
              aria-label={name}
            >
              <WebAiProviderAvatar avatar={avatar} providerId={providerId} state="working" className="chats-character-avatar" />
            </span>
            <div className="chats-assistant-reply chats-pending-reply" role="status">
              <MessageBubbleTail />
              <div className="chats-bubble-heading is-incoming"><strong>{name}</strong></div>
              <div className="chats-typing-row">
                <span className="group-typing-dots" aria-hidden="true"><i /><i /><i /></span>
                <span>{isZh ? '正在发送…' : 'Sending…'}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="chats-pending-reply" role="status">
            <WebAiProviderAvatar avatar={avatar} providerId={providerId} state="working" className="chats-character-avatar" />
            <span>{isZh ? '正在发送…' : 'Sending…'}</span>
          </div>
        )
      ) : conversational ? (
        <div className="chats-incoming">
          <span
            className="message-author-avatar chats-message-avatar is-incoming"
            data-author-kind="agent"
            aria-label={name}
          >
            <WebAiProviderAvatar avatar={avatar} providerId={providerId} state={streaming ? 'working' : 'idle'} className="chats-character-avatar" />
          </span>
          {assistantBubble}
        </div>
      ) : (
        assistantBubble
      )}
    </article>
  )
})

export const WebAiTranscript = memo(function WebAiTranscript({
  active, character, summary, followRequest, pending, unavailable, findOpen, findInput, onCloseFind, emptySlot, ...actions
}: Actions & {
  active: boolean; character?: ChatCharacter; summary: ChatCharacterSummary; followRequest: number
  pending?: WebAiOutgoingMessage; unavailable: boolean; findOpen: boolean
  findInput: RefObject<HTMLInputElement | null>; onCloseFind: () => void
  emptySlot?: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const viewport = useRef<MessageViewportHandle>(null)
  const following = useRef(true)
  const programmaticTop = useRef<number | null>(null)
  const touchStartY = useRef<number | null>(null)
  const userDisengagedAt = useRef(0)
  const request = useRef(followRequest)
  const [away, setAway] = useState(false)
  const rounds = character?.rounds ?? NO_ROUNDS
  const [dismissedErrorKeys, setDismissedErrorKeys] = useState<Set<string>>(() => loadDismissedErrorKeys())
  const handleDismissError = useCallback((roundId: string) => {
    setDismissedErrorKeys((prev) => {
      if (prev.has(roundId)) return prev
      const next = new Set(prev)
      next.add(roundId)
      persistDismissedErrorKeys(next)
      return next
    })
  }, [])
  const visibleRoundEntries = useMemo(() => {
    let lastDoneIndex = -1
    for (let i = rounds.length - 1; i >= 0; i--) {
      if (rounds[i].status === 'done' && rounds[i].assistantText?.trim()) {
        lastDoneIndex = i
        break
      }
    }
    const entries: Array<{ round: ChatRound; hasLaterDone: boolean; dismissedError: boolean }> = []
    for (let i = 0; i < rounds.length; i++) {
      const round = rounds[i]
      const hasLaterDone = i < lastDoneIndex
      const hasBody = Boolean(round.assistantText?.trim())
      const isStreaming = round.status === 'streaming'
      const dismissedError = dismissedErrorKeys.has(round.id)
      const isFailedEmpty =
        !isStreaming &&
        !hasBody &&
        !round.attachments?.length &&
        (round.status === 'error' || round.status === 'interrupted')
      if (isFailedEmpty) {
        const promptNorm = (round.prompt || '').trim()
        const hasLaterSamePrompt =
          Boolean(promptNorm) &&
          rounds.slice(i + 1).some((later) => (later.prompt || '').trim() === promptNorm)
        const recovered = Boolean(
          round.error &&
            isErrorAutoRecovered({
              rawError: round.error,
              hasBody: false,
              status: round.status,
              connected: actions.connected,
              providerReady: actions.providerReady,
              hasLaterDone,
            }),
        )
        // Hide obsolete 0-reply failed cards once superseded by a retry, auto-recovered with later turns, or dismissed
        if (hasLaterSamePrompt || (recovered && hasLaterDone) || dismissedError) {
          continue
        }
      }
      entries.push({ round, hasLaterDone, dismissedError })
    }
    return entries
  }, [rounds, dismissedErrorKeys, actions.connected, actions.providerReady])
  const visibleRounds = useMemo(() => visibleRoundEntries.map((entry) => entry.round), [visibleRoundEntries])
  const roundMetaById = useMemo(
    () => new Map(visibleRoundEntries.map((entry) => [entry.round.id, entry])),
    [visibleRoundEntries],
  )
  const quoteMessages = useMemo(
    () => visibleRounds.map((r) => ({ id: r.id, source: r.assistantText || r.prompt, authorName: summary.name })),
    [visibleRounds, summary.name],
  )
  const [query, setQuery] = useState('')
  const [hit, setHit] = useState(0)
  const term = findOpen ? query.trim().toLocaleLowerCase() : ''
  const liveVersion = useLiveSearchVersion(actions.replies, Boolean(term))
  const matches = useMemo(() => {
    return term ? visibleRounds.filter((round) =>
      round.prompt.toLocaleLowerCase().includes(term) || ((round.status === 'streaming' ? actions.replies.read(round.id) : undefined) ?? round.assistantText).toLocaleLowerCase().includes(term)
    ).map((round) => round.id).reverse() : []
  }, [term, visibleRounds, liveVersion, actions.replies])
  const matchIndex = Math.min(hit, matches.length - 1)
  const currentMatch = matches[matchIndex]
  const seek = (direction: number) => {
    if (matches.length) setHit((matchIndex + direction + matches.length) % matches.length)
  }
  const identity = `web-ai:${summary.id}`
  const [initial] = useState(() => readingPosition(identity))
  const onRestore = useCallback((follow: boolean) => {
    following.current = follow
    setAway(!follow)
  }, [])
  const { restoring, remember, cancelRestore } = useReadingPosition({
    identity, initial, ready: Boolean(character) && active, items: visibleRounds, root, viewport, onRestore,
  })
  const isFollowing = useCallback(() => following.current, [])
  const recordScroll = useCallback((top: number) => { programmaticTop.current = top }, [])

  const alignBottom = useCallback(() => {
    const area = root.current
    if (!area || area.scrollHeight - area.clientHeight - area.scrollTop <= 1) return
    area.scrollTop = area.scrollHeight
    recordScroll(area.scrollTop)
  }, [recordScroll])

  const goToLatest = useCallback((animate = false) => {
    cancelRestore()
    following.current = true
    setAway(false)
    const area = root.current
    if (animate && !pending && area && motionAllowed() && area.scrollHeight - area.clientHeight - area.scrollTop < area.clientHeight * 2) {
      viewport.current?.scrollToEnd({ behavior: 'smooth' })
    } else {
      viewport.current?.cancelNavigation()
      alignBottom()
    }
  }, [alignBottom, cancelRestore, pending])

  useLayoutEffect(() => {
    if (request.current !== followRequest) {
      request.current = followRequest
      goToLatest()
    } else if (active && !restoring && following.current) alignBottom()
  }, [active, alignBottom, restoring, followRequest, goToLatest, pending, visibleRounds])

  useEffect(() => {
    if (!active || restoring || !content.current || !root.current) return
    const resize = new ResizeObserver(() => {
      if (following.current) alignBottom()
    })
    resize.observe(content.current)
    resize.observe(root.current)
    return () => resize.disconnect()
  }, [active, alignBottom, restoring])

  useEffect(() => {
    if (!active || !findOpen) return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event) || event.defaultPrevented) return
      if (activeDialog()) return
      event.preventDefault()
      event.stopPropagation()
      onCloseFind()
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [active, findOpen, onCloseFind])

  useLayoutEffect(() => {
    if (!active || !currentMatch) return
    const controller = new AbortController()
    cancelRestore()
    following.current = false
    void viewport.current?.scrollToMessage(currentMatch, { block: 'start', offset: 28, signal: controller.signal }).then((cardEl) => {
      const area = root.current
      if (controller.signal.aborted || !area) return
      const currentMark = cardEl?.querySelector<HTMLElement>('.chats-find-hit.is-current')
      if (currentMark) {
        currentMark.scrollIntoView({ block: 'nearest' })
      }
      setAway(area.scrollHeight - area.clientHeight - area.scrollTop >= 32)
      remember()
    })
    return () => controller.abort()
  }, [active, cancelRestore, currentMatch, remember])

  return (
    <div className="chats-transcript">
      {findOpen && <div
        className="chats-find"
        role="search"
        aria-label={actions.isZh ? '搜索对话' : 'Find in conversation'}
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent)) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onCloseFind()
          }
        }}
      >
        <Icon name="search" />
        <input type="search" ref={findInput} value={query}
          aria-label={actions.isZh ? '搜索消息和回复' : 'Search messages and replies'}
          placeholder={actions.isZh ? '搜索消息和回复' : 'Search messages and replies'}
          onChange={(event) => { setQuery(event.target.value); setHit(0) }}
          onKeyDown={(event) => {
            if (isImeComposing(event.nativeEvent)) return
            if (event.key === 'Escape' || event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              if (event.key === 'Escape') onCloseFind()
              else seek(event.shiftKey ? -1 : 1)
            }
          }} />
        <span aria-live="polite">{!query.trim() ? '' : matches.length ? `${matchIndex + 1} / ${matches.length}` :
          (actions.isZh ? '无结果' : 'No results')}</span>
        <button type="button" className="chats-icon-btn" disabled={matches.length < 2} onClick={() => seek(-1)}
          title={actions.isZh ? '上一个结果' : 'Previous result'}
          aria-label={actions.isZh ? '上一个结果' : 'Previous result'}><Icon name="arrow-up" /></button>
        <button type="button" className="chats-icon-btn" disabled={matches.length < 2} onClick={() => seek(1)}
          title={actions.isZh ? '下一个结果' : 'Next result'}
          aria-label={actions.isZh ? '下一个结果' : 'Next result'}><Icon name="arrow-down" /></button>
        <button type="button" className="chats-icon-btn" onClick={onCloseFind}
          title={actions.isZh ? '关闭搜索 (Esc)' : 'Close search (Esc)'}
          aria-label={actions.isZh ? '关闭搜索' : 'Close search'}><Icon name="close" /></button>
      </div>}
      <div
        className="chats-stage-body chats-focus-scroll"
        ref={root}
        data-reading-key={identity}
        onWheel={(event) => {
          if (!active || restoring) return
          if (event.deltaY < 0) {
            const area = event.currentTarget
            if (area.scrollHeight > area.clientHeight + 4) {
              following.current = false
              programmaticTop.current = null
              userDisengagedAt.current = performance.now()
              viewport.current?.cancelNavigation()
              setAway(true)
            }
          }
        }}
        onTouchStart={(event) => {
          touchStartY.current = event.touches[0]?.clientY ?? null
        }}
        onTouchMove={(event) => {
          if (!active || restoring || touchStartY.current === null) return
          const curY = event.touches[0]?.clientY
          if (curY !== undefined && curY > touchStartY.current + 4) {
            const area = event.currentTarget
            if (area.scrollHeight > area.clientHeight + 4) {
              following.current = false
              programmaticTop.current = null
              userDisengagedAt.current = performance.now()
              viewport.current?.cancelNavigation()
              setAway(true)
            }
          }
        }}
        onTouchEnd={() => {
          touchStartY.current = null
        }}
        onPointerDown={(event) => {
          if (!active || restoring) return
          const area = event.currentTarget
          if (area.scrollHeight <= area.clientHeight + 4) return
          const rect = area.getBoundingClientRect()
          if (event.target === area || event.clientX >= rect.right - 22) {
            following.current = false
            programmaticTop.current = null
            userDisengagedAt.current = performance.now()
            viewport.current?.cancelNavigation()
          }
        }}
        onScroll={(event) => {
          if (!active || restoring) return
          const area = event.currentTarget
          const lastWrite = programmaticTop.current
          if (lastWrite === null || Math.abs(lastWrite - area.scrollTop) > 2) {
            programmaticTop.current = null
            const distance = area.scrollHeight - area.clientHeight - area.scrollTop
            const recentlyDisengaged = performance.now() - userDisengagedAt.current < 160
            const nextFollow = !recentlyDisengaged && distance < 24
            following.current = nextFollow
            setAway(!nextFollow && area.scrollHeight > area.clientHeight + 4)
          }
          remember()
        }}
      >
        <div className="chats-transcript-content" ref={content}>
          {visibleRounds.length > 0 && <MessageViewport
            items={visibleRounds} scrollRef={root} apiRef={viewport} following={isFollowing} onProgrammaticScroll={recordScroll}
            renderAllBelow={18} renderItem={(round, index) => {
              const meta = roundMetaById.get(round.id)
              return (
                <Reply id={summary.id} name={summary.name} providerId={summary.providerId}
                  index={index} round={round} highlighted={round.id === currentMatch} findQuery={term || undefined}
                  hasLaterDone={meta?.hasLaterDone} dismissedError={meta?.dismissedError}
                  onDismissError={handleDismissError} {...actions} />
              )
            }}
          />}
          {pending && <Reply id={summary.id} name={summary.name} providerId={summary.providerId}
            index={visibleRounds.length} pending={pending} {...actions} />}
          {!visibleRounds.length && !pending && (
            emptySlot ?? (
              <div className="chats-thread-empty">
                <WebAiProviderAvatar providerId={summary.providerId} className="chats-character-avatar" />
                <h3>{actions.isZh ? `与 ${summary.name} 对话` : `Chat with ${summary.name}`}</h3>
                {!unavailable && <p role="status">
                  {character ? (actions.isZh ? '发送第一条消息' : 'Send your first message') :
                    (actions.isZh ? '正在加载会话…' : 'Loading conversation…')}
                </p>}
              </div>
            )
          )}
        </div>
      </div>
      {away && (
        <button type="button" className="chats-toolbar-btn chats-jump-latest" onClick={() => goToLatest(true)}>
          <Icon name="arrow-down" />{actions.isZh ? '回到最新消息' : 'Latest messages'}
        </button>
      )}
      {actions.onQuoteText && (
        <QuoteSelection
          container={root}
          messages={quoteMessages}
          sourceTitle={summary.name}
          identity={identity}
          enabled={active}
          onQuote={(_id: string, quote: MessageQuote) => {
            if (quote.text) actions.onQuoteText?.(quote.text)
          }}
        />
      )}
    </div>
  )
})

export const WebAiGridReply = Reply
