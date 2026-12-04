import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { MessageReply } from '../../../shared/types'
import { plainMessagePreview } from '../../../shared/messenger'
import { interfaceLanguage, translate as uiText, useI18n } from '../i18n'
import { stripDuplicateLeadingHeading } from '../components/channel-post-model'
import { Icon } from '../components/Icon'
import { MotionStrip } from './MotionStrip'
import { sliceUtf16Safe } from './utf16Safe'

/** Removes a duplicated leading Markdown `# Heading` right after a matching title line (e.g. channel post quotes). */
function dedupeLeadingHeadingInExcerpt(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, '\n').trim()
  if (!normalized) return ''
  const firstBreak = normalized.indexOf('\n')
  if (firstBreak < 0) return normalized
  const firstLine = normalized.slice(0, firstBreak).trim()
  const rest = normalized.slice(firstBreak + 1).replace(/^\n+/, '')
  if (!firstLine || !rest) return normalized
  const stripped = stripDuplicateLeadingHeading(rest, firstLine)
  if (stripped === rest) return normalized
  return stripped.trim() ? `${firstLine}\n\n${stripped.trim()}` : firstLine
}

export function replyAuthor(reply: MessageReply, employeeName: string, names: Record<string, string>) {
  if (reply.conversation)
    return reply.author?.kind === 'operator'
      ? uiText('You')
      : (reply.authorName ??
          (reply.author?.kind === 'agent'
            ? (names[reply.author.employeeId] ?? uiText('Former teammate'))
            : uiText('Original sender')))
  return reply.role === 'assistant'
    ? employeeName
    : reply.author?.kind === 'operator'
      ? uiText('You')
      : reply.author?.kind === 'agent'
        ? (names[reply.author.employeeId] ?? uiText('Former teammate'))
        : uiText('Original message')
}

function isReplyAnchorSurfaceActive(el: HTMLElement | null): boolean {
  if (!el || !el.isConnected || typeof document === 'undefined') return false
  if (document.visibilityState === 'hidden') return false
  if (el.closest('[hidden], [inert], [data-view-frozen="true"]')) return false
  if (el.closest('.message-view')) {
    const pres = document.documentElement.dataset.presentation
    if (pres && pres !== 'messages') return false
  }
  return true
}

/** Same compact reference for the composer and the sent message, upgraded with spatio-temporal hover peek & spring tactile feedback. */
export function ReplyPreview({
  reply,
  author,
  onNavigate,
  onCancel,
  onElsewhere,
  unavailable,
}: {
  onElsewhere?: () => void
  unavailable?: string
  reply: MessageReply | null
  author: string
  onNavigate?: () => void
  onCancel?: () => void
}) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const triggerRef = useRef<HTMLButtonElement>(null)
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [hoverArmed, setHoverArmed] = useState(false)
  const [hoverRect, setHoverRect] = useState<DOMRect | null>(null)

  const isCrossConversation = Boolean(reply?.conversationTitle && reply.conversationTitle !== author)
  const rawFullExcerpt = dedupeLeadingHeadingInExcerpt(reply?.quote?.text || reply?.text || '')
  const isLongQuote = !unavailable && rawFullExcerpt.length > 84
  const canNavigate = Boolean(onNavigate)
  const canShowHoverCard = isLongQuote && canNavigate
  const compactSnippet =
    unavailable ??
    (reply
      ? (reply.quote?.text
          ? dedupeLeadingHeadingInExcerpt(reply.quote.text)
          : plainMessagePreview(dedupeLeadingHeadingInExcerpt(reply.text || '')) ||
            reply.files?.map((file) => file.name).join(', ') ||
            uiText('Photo')) + (reply.truncated ? '…' : '')
      : uiText('Original message unavailable'))

  const clearHover = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    setHoverArmed(false)
    setHoverRect(null)
  }, [])

  useEffect(() => {
    if (!canShowHoverCard) {
      clearHover()
    }
  }, [canShowHoverCard, reply?.id, rawFullExcerpt, clearHover])

  useEffect(() => {
    if (!hoverRect && !hoverArmed) return
    if (!isReplyAnchorSurfaceActive(triggerRef.current)) {
      clearHover()
      return
    }
    const dismiss = () => clearHover()
    const checkSurface = () => {
      if (!isReplyAnchorSurfaceActive(triggerRef.current)) {
        clearHover()
      }
    }
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss, { passive: true })
    window.addEventListener('keydown', dismiss, true)
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('blur', dismiss)
    document.addEventListener('visibilitychange', checkSurface)

    const observer =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(checkSurface) : null
    if (observer) {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-presentation'],
      })
      let cursor: HTMLElement | null = triggerRef.current
      while (cursor && cursor !== document.body && cursor !== document.documentElement) {
        observer.observe(cursor, {
          attributes: true,
          attributeFilter: ['hidden', 'inert', 'data-view-frozen'],
        })
        cursor = cursor.parentElement
      }
    }

    return () => {
      observer?.disconnect()
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('keydown', dismiss, true)
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('blur', dismiss)
      document.removeEventListener('visibilitychange', checkSurface)
    }
  }, [hoverRect, hoverArmed, clearHover])

  useEffect(
    () => () => {
      if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current)
    },
    [],
  )

  const handlePointerEnter = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType !== 'mouse') return
    if (!canShowHoverCard) return
    if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current)
    setHoverArmed(true)
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null
      const el = triggerRef.current
      if (!isReplyAnchorSurfaceActive(el)) {
        setHoverArmed(false)
        return
      }
      const rect = el!.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        setHoverArmed(false)
        return
      }
      setHoverRect(rect)
    }, 260)
  }

  // Suppress native browser title tooltip whenever custom ReplyHoverCard is enabled to eliminate dual-tooltip overlap.
  const nativeTitle = canShowHoverCard
    ? undefined
    : canNavigate
      ? uiText('Go to original message')
      : undefined

  const content = (
    <>
      <Icon name={onCancel ? 'reply' : 'quote'} />
      <span>
        <strong>
          <span className="reply-author-name">
            {onCancel ? uiText(reply?.quote ? 'Quoting {0}' : 'Replying to {0}', [author]) : author}
          </span>
          {isCrossConversation && (
            <em className="reply-origin-badge" data-cross-origin="true">
              {' · '}
              {reply!.conversationTitle}
            </em>
          )}
        </strong>
        <small>{compactSnippet}</small>
        {!!reply?.omittedFiles && (
          <small className="reply-omitted-note">{uiText('Files remain in the original conversation')}</small>
        )}
        {!!reply?.omittedImages && (
          <small className="reply-omitted-note">{uiText('Photos remain in the original conversation')}</small>
        )}
      </span>
      {!!reply?.omittedImages && (
        <span className="reply-photo-count" title={uiText('Photos remain in the original conversation')}>
          <Icon name="file-media" />
          {reply.omittedImages}
        </span>
      )}
      {!!reply?.images?.length && (
        <span className="reply-photo-count">
          <Icon name="file-media" />
          {reply.images.length}
        </span>
      )}
    </>
  )

  const hoverCard =
    hoverRect && canShowHoverCard && isReplyAnchorSurfaceActive(triggerRef.current)
      ? createPortal(
          <ReplyHoverCard
            anchor={hoverRect}
            author={author}
            originTitle={isCrossConversation ? reply?.conversationTitle : undefined}
            excerpt={rawFullExcerpt}
            isQuote={Boolean(reply?.quote)}
            isZh={isZh}
          />,
          document.body,
        )
      : null

  if (onCancel) {
    return (
      <>
        <MotionStrip className="message-replying" aria-label={uiText('Reply preview')}>
          <button
            ref={triggerRef}
            className="message-reply-preview"
            data-long-quote={isLongQuote ? 'true' : undefined}
            data-cross-conversation={isCrossConversation ? 'true' : undefined}
            onClick={() => {
              clearHover()
              onNavigate?.()
            }}
            onPointerEnter={handlePointerEnter}
            onPointerLeave={clearHover}
            onPointerCancel={clearHover}
            onPointerDown={clearHover}
            onBlur={clearHover}
            disabled={!onNavigate}
            aria-label={uiText('Go to original message')}
            title={nativeTitle}
          >
            {content}
          </button>
          {onElsewhere && (
            <button
              className="message-reply-elsewhere"
              onClick={onElsewhere}
              aria-label={uiText('Reply in another conversation')}
              title={uiText('Reply in another conversation')}
            >
              <Icon name="arrow-swap" />
            </button>
          )}
          <button
            className="message-reply-cancel"
            onClick={() => {
              clearHover()
              onCancel()
            }}
            aria-label={uiText('Cancel reply')}
            title={uiText('Cancel reply')}
          >
            <Icon name="close" />
          </button>
        </MotionStrip>
        {hoverCard}
      </>
    )
  }

  return (
    <>
      <button
        ref={triggerRef}
        className="message-reply-preview message-reply-link"
        data-reply-to={reply?.id}
        data-long-quote={isLongQuote ? 'true' : undefined}
        data-cross-conversation={isCrossConversation ? 'true' : undefined}
        onClick={() => {
          clearHover()
          onNavigate?.()
        }}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={clearHover}
        onPointerCancel={clearHover}
        onPointerDown={clearHover}
        onBlur={clearHover}
        aria-label={uiText('Go to original message')}
        title={nativeTitle}
      >
        {content}
      </button>
      {hoverCard}
    </>
  )
}

function readHoverViewportMetrics(): { cssZoom: number; visualW: number; visualH: number } {
  const docEl = document.documentElement
  const cssZoom = parseFloat(getComputedStyle(docEl).zoom) || 1
  const visualW =
    docEl.clientWidth > 0 ? Math.min(window.innerWidth, docEl.clientWidth * cssZoom) : window.innerWidth
  const visualH = window.innerHeight
  return { cssZoom, visualW, visualH }
}

function ReplyHoverCard({
  anchor,
  author,
  originTitle,
  excerpt,
  isQuote,
  isZh,
}: {
  anchor: DOMRect
  author: string
  originTitle?: string
  excerpt: string
  isQuote: boolean
  isZh: boolean
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  const { cssZoom: renderCssZoom, visualW: renderVisualW } = readHoverViewportMetrics()
  const [pos, setPos] = useState<{ left: number; top: number }>(() => {
    const { cssZoom, visualW } = readHoverViewportMetrics()
    const estVisualW = Math.min(368 * cssZoom, Math.max(80, visualW - 16))
    const maxVisualLeft = Math.max(10, Math.floor((visualW - 10 - estVisualW) * 100) / 100)
    const visualLeft = Math.max(10, Math.min(maxVisualLeft, anchor.left))
    const visualTop = Math.max(10, anchor.top - 110 * cssZoom)
    return { left: visualLeft / cssZoom, top: visualTop / cssZoom }
  })

  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el) return
    const { cssZoom, visualW, visualH } = readHoverViewportMetrics()
    const rect = el.getBoundingClientRect()
    const maxAllowedVisualW = Math.min(368 * cssZoom, Math.max(80, visualW - 16))
    const cardVisualW = Math.min(maxAllowedVisualW, Math.max(rect.width, (el.offsetWidth || 320) * cssZoom))
    const cardVisualH = Math.max(rect.height, (el.offsetHeight || 110) * cssZoom)

    const maxVisualLeft = Math.max(10, Math.floor((visualW - 10 - cardVisualW) * 100) / 100)
    const visualLeft = Math.max(10, Math.min(maxVisualLeft, anchor.left))
    const gap = 8 * cssZoom
    const placeAbove = anchor.top - cardVisualH - gap >= 10
    let visualTop = placeAbove
      ? anchor.top - cardVisualH - gap
      : Math.max(10, Math.min(visualH - cardVisualH - 10, anchor.bottom + gap))
    // Avoid colliding with any active ambient feedback pill/toast sitting near the composer.
    const toast = document.querySelector<HTMLElement>(
      '.ambient-feedback-pill, .ambient-feedback-host .ambient-feedback-pill, .ambient-feedback-toast, .hub-ambient-toast, [data-ambient-feedback]',
    )
    if (toast) {
      const tr = toast.getBoundingClientRect()
      if (tr.width > 0 && tr.height > 0 && visualTop + cardVisualH > tr.top - gap && visualTop < tr.bottom + gap) {
        const lifted = tr.top - cardVisualH - gap
        if (lifted >= 10) {
          visualTop = lifted
        } else {
          const lowered = tr.bottom + gap
          if (lowered + cardVisualH <= visualH - 10) visualTop = lowered
        }
      }
    }
    setPos({ left: visualLeft / cssZoom, top: visualTop / cssZoom })
  }, [anchor])

  const clipped = excerpt.length > 380 ? `${sliceUtf16Safe(excerpt, 0, 379)}…` : sliceUtf16Safe(excerpt, 0, 380)
  const inlineMaxWidth =
    renderCssZoom !== 1 ? Math.min(368, Math.max(80, (renderVisualW - 16) / renderCssZoom)) : undefined

  return (
    <div
      ref={cardRef}
      className="reply-hover-preview-card"
      style={{
        left: pos.left,
        top: pos.top,
        ...(inlineMaxWidth !== undefined ? { maxWidth: inlineMaxWidth } : {}),
      }}
      aria-hidden="true"
    >
      <div className="reply-hover-preview-head">
        <Icon name={isQuote ? 'quote' : 'reply'} />
        <strong>{author}</strong>
        {originTitle && <span className="reply-hover-origin-pill">{originTitle}</span>}
      </div>
      <p className="reply-hover-preview-body">{clipped}</p>
      <div className="reply-hover-preview-foot">
        <Icon name="arrow-up-right" />
        <span>{isZh ? '点击飞跃定位原消息' : 'Click to jump to original message'}</span>
      </div>
    </div>
  )
}
