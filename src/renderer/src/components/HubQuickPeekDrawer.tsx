import '../styles/hub-bridge.css'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  hubEntityDomain,
  hubEntityKey,
  hubEntitySummaryLabel,
  isHubEntityUri,
  type HubEntityRef,
} from '../../../shared/hub-entity'
import { api } from '../api'
import { askBotWithContext } from '../chat/askBotWithContext'
import { pushEntityToMission } from '../chat/saveToMission'
import { saveSnippetToStudyMindMap } from '../chat/saveToStudyMindMap'
import { hasVisibleModalDialog } from '../chat/useMessageSurfaceVisible'
import { interfaceLanguage, useI18n } from '../i18n'
import {
  closeHubQuickPeek,
  useHubQuickPeek,
  type HubQuickPeekRequest,
} from '../navigation/hubActivityStore'
import {
  fetchHubEntityPreview,
  openHubEntity,
  peekCachedHubEntityPreview,
  type HubEntityPreview,
} from '../navigation/hubRouter'
import { isImeComposing } from '../utils/clientPlatform'
import { Icon } from './Icon'
import { ProvenancePill } from './ProvenancePill'

const EXIT_DURATION_MS = 165

function renderInlineWithProvenance(
  line: string,
  origin: HubQuickPeekRequest['origin'],
): ReactNode[] {
  const linkRe = /\[([^\]]+)\]\(([^)\s]+)\)/g
  const parts: ReactNode[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  let keyIdx = 0

  while ((match = linkRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index))
    }
    const linkText = match[1].replace(/^↗\s*/, '').trim()
    const href = match[2].trim()
    if (isHubEntityUri(href)) {
      parts.push(
        <ProvenancePill
          key={`pill-${keyIdx++}`}
          uri={href}
          label={linkText || undefined}
          origin={origin}
          compact
        />,
      )
    } else if (/^https?:\/\//i.test(href)) {
      const safeHref = href
      parts.push(
        <button
          key={`ext-${keyIdx++}`}
          type="button"
          className="hub-peek-external-link"
          onClick={() => void api.call('external.open', { url: safeHref }).catch(() => {})}
        >
          <span>{linkText || safeHref}</span>
          <Icon name="link-external" />
        </button>,
      )
    } else {
      parts.push(match[0])
    }
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex))
  }
  return parts.length > 0 ? parts : [line]
}

function renderPeekBody(raw: string | undefined, origin: HubQuickPeekRequest['origin']): ReactNode {
  if (!raw || !raw.trim()) return null
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const nodes: ReactNode[] = []
  let idx = 0
  let keySeq = 0

  while (idx < lines.length) {
    const line = lines[idx]
    const trimmed = line.trim()

    if (!trimmed) {
      idx += 1
      continue
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      idx += 1
      while (idx < lines.length && !lines[idx].trim().startsWith('```')) {
        codeLines.push(lines[idx])
        idx += 1
      }
      if (idx < lines.length) idx += 1
      nodes.push(
        <pre key={`code-${keySeq++}`}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      )
      continue
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1].length
      const content = renderInlineWithProvenance(headingMatch[2], origin)
      nodes.push(
        level <= 2 ? (
          <h3 key={`h-${keySeq++}`}>{content}</h3>
        ) : (
          <h4 key={`h-${keySeq++}`}>{content}</h4>
        ),
      )
      idx += 1
      continue
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (idx < lines.length && lines[idx].trim().startsWith('>')) {
        quoteLines.push(lines[idx].replace(/^\s*>\s?/, ''))
        idx += 1
      }
      nodes.push(
        <blockquote key={`q-${keySeq++}`}>
          {renderInlineWithProvenance(quoteLines.join('\n'), origin)}
        </blockquote>,
      )
      continue
    }

    const paraLines: string[] = [line]
    idx += 1
    while (
      idx < lines.length &&
      lines[idx].trim() &&
      !lines[idx].trim().startsWith('```') &&
      !lines[idx].trim().startsWith('>') &&
      !/^#{1,4}\s+/.test(lines[idx].trim())
    ) {
      paraLines.push(lines[idx])
      idx += 1
    }
    nodes.push(
      <p key={`p-${keySeq++}`}>
        {renderInlineWithProvenance(paraLines.join('\n'), origin)}
      </p>,
    )
  }

  return <div className="hub-peek-content">{nodes}</div>
}

export function HubQuickPeekDrawer() {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const activeRequest = useHubQuickPeek()
  const [renderedRequest, setRenderedRequest] = useState<HubQuickPeekRequest | null>(activeRequest)
  const [phase, setPhase] = useState<'idle' | 'enter' | 'exit'>(activeRequest ? 'enter' : 'idle')
  const [preview, setPreview] = useState<HubEntityPreview | null>(() =>
    activeRequest ? peekCachedHubEntityPreview(activeRequest.ref) : null,
  )
  const [loading, setLoading] = useState(false)
  const [busyAction, setBusyAction] = useState<'ask' | 'study' | 'mission' | null>(null)
  const [doneState, setDoneState] = useState<{ study?: boolean; mission?: boolean }>({})
  const drawerRef = useRef<HTMLElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const activeKeyRef = useRef('')

  const entityKey = activeRequest ? hubEntityKey(activeRequest.ref) : ''
  activeKeyRef.current = activeRequest ? entityKey : ''

  useEffect(() => {
    if (activeRequest) {
      if (!renderedRequest && typeof document !== 'undefined') {
        const activeEl = document.activeElement
        previousFocusRef.current = activeEl instanceof HTMLElement ? activeEl : null
      }
      setRenderedRequest(activeRequest)
      setBusyAction(null)
      setDoneState({})
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('shell:overlay-open'))
      }
      const raf = requestAnimationFrame(() => {
        setPhase('enter')
        closeBtnRef.current?.focus({ preventScroll: true })
      })
      return () => cancelAnimationFrame(raf)
    }

    if (!renderedRequest) return
    setPhase('exit')
    const timer = setTimeout(() => {
      setRenderedRequest(null)
      setPhase('idle')
      const prev = previousFocusRef.current
      previousFocusRef.current = null
      if (prev && prev.isConnected) {
        try {
          prev.focus({ preventScroll: true })
        } catch {}
      }
    }, EXIT_DURATION_MS)
    return () => clearTimeout(timer)
  }, [activeRequest, entityKey])

  useEffect(() => {
    if (!activeRequest) return
    const targetRef = activeRequest.ref
    const cached = peekCachedHubEntityPreview(targetRef)
    setPreview(cached)
    if (cached && (cached.body || cached.excerpt)) {
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    void fetchHubEntityPreview(targetRef)
      .then((res) => {
        if (!alive) return
        setPreview(res)
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [activeRequest, entityKey])

  useEffect(() => {
    if (!activeRequest) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event)) return
      if (event.key !== 'Escape') return
      if (hasVisibleModalDialog(drawerRef.current)) return
      event.preventDefault()
      event.stopPropagation()
      closeHubQuickPeek()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [activeRequest])

  const currentReq = activeRequest ?? renderedRequest
  const ref: HubEntityRef | null = currentReq?.ref ?? null

  const derived = useMemo(() => {
    if (!ref) return null
    const domain = hubEntityDomain(ref)
    const domainLabel =
      domain === 'bots'
        ? isZh
          ? 'Bots · 会话与情报'
          : 'Bots · Feed & Chat'
        : domain === 'library'
          ? isZh
            ? 'Library · 知识馆藏'
            : 'Library · Study & Shelf'
          : isZh
            ? 'Mission · 议题推进'
            : 'Mission · Issue Page'
    const viewName = domain === 'bots' ? 'Bots' : domain === 'library' ? 'Library' : 'Mission'
    const domainIcon =
      domain === 'bots' ? 'comment-discussion' : domain === 'library' ? 'book' : 'notebook'
    const title = preview?.title || hubEntitySummaryLabel(ref, isZh)
    const bodyText = preview?.body || preview?.excerpt || ('quote' in ref && ref.quote ? ref.quote : '')
    return { domain, domainLabel, viewName, domainIcon, title, bodyText }
  }, [ref, preview, isZh])

  if (!currentReq || !ref || !derived || typeof document === 'undefined') return null

  const canSaveToStudy = !(ref.kind === 'reader' && ref.studySetId && ref.cardId)
  const canSaveToMission = ref.kind !== 'mission'
  const quoteHighlight =
    'quote' in ref && ref.quote && preview?.body && preview.body !== ref.quote ? ref.quote : ''

  const handleOpenFull = () => {
    void openHubEntity(ref, { mode: 'jump', origin: currentReq.origin })
  }

  const handleAskBot = async () => {
    if (busyAction) return
    const runKey = hubEntityKey(ref)
    setBusyAction('ask')
    try {
      await askBotWithContext({
        title: derived.title,
        text: derived.bodyText || derived.title,
        url: preview?.url,
        sourceRef: ref,
        channelPost: preview?.channelPost,
        origin: currentReq.origin,
      })
    } finally {
      if (activeKeyRef.current === runKey) {
        setBusyAction(null)
      }
    }
  }

  const handleSaveToStudy = async () => {
    if (busyAction || doneState.study) return
    const text = (derived.bodyText || derived.title).trim()
    if (!text) return
    const runKey = hubEntityKey(ref)
    setBusyAction('study')
    try {
      await saveSnippetToStudyMindMap({
        text,
        title: derived.title,
        sourceTitle: preview?.subtitle || derived.domainLabel,
        authorName: preview?.authorName || derived.viewName,
        ...(ref.kind === 'chat'
          ? {
              conversation: ref.conversation,
              messageId: ref.messageId,
              channelId: ref.channelId,
              ...(ref.channelId && ref.messageId ? { channelPostId: ref.messageId } : {}),
            }
          : {}),
        url: preview?.url,
      })
      if (activeKeyRef.current === runKey) {
        setDoneState((prev) => ({ ...prev, study: true }))
      }
    } catch {
      /* toast emitted by helper */
    } finally {
      if (activeKeyRef.current === runKey) {
        setBusyAction(null)
      }
    }
  }

  const handleSaveToMission = async () => {
    if (busyAction || doneState.mission) return
    const snippet = (derived.bodyText || derived.title).trim()
    if (!snippet) return
    const runKey = hubEntityKey(ref)
    setBusyAction('mission')
    try {
      await pushEntityToMission({
        title: derived.title,
        authorName: preview?.authorName,
        snippet,
        sourceRef: ref,
        externalUrl: preview?.url,
      })
      if (activeKeyRef.current === runKey) {
        setDoneState((prev) => ({ ...prev, mission: true }))
      }
    } catch {
      /* toast emitted by helper */
    } finally {
      if (activeKeyRef.current === runKey) {
        setBusyAction(null)
      }
    }
  }

  return createPortal(
    <div
      className="hub-peek-backdrop"
      data-phase={phase === 'enter' ? 'enter' : 'exit'}
      data-hub-peek-open={phase === 'enter' ? 'true' : 'false'}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          closeHubQuickPeek()
        }
      }}
    >
      <aside
        ref={drawerRef}
        className="hub-peek-drawer"
        role="complementary"
        aria-label={isZh ? `原位速览：${derived.title}` : `Quick Peek: ${derived.title}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="hub-peek-header">
          <span className="hub-peek-domain-badge" data-domain={derived.domain}>
            <Icon name={derived.domainIcon} />
            <span>{derived.domainLabel}</span>
          </span>
          <div className="hub-peek-header-actions">
            <button
              type="button"
              className="hub-peek-icon-btn"
              onClick={handleOpenFull}
              title={isZh ? `在 ${derived.viewName} 中全屏打开` : `Open in ${derived.viewName}`}
              aria-label={isZh ? `在 ${derived.viewName} 中打开` : `Open in ${derived.viewName}`}
            >
              <Icon name="arrow-up-right" />
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              className="hub-peek-icon-btn"
              data-hub-peek-close="true"
              onClick={() => closeHubQuickPeek()}
              title={isZh ? '关闭速览 (Esc)' : 'Close Quick Peek (Esc)'}
              aria-label={isZh ? '关闭速览' : 'Close Quick Peek'}
            >
              <Icon name="close" />
            </button>
          </div>
        </header>

        <div className="hub-peek-body">
          <h2 className="hub-peek-title">{derived.title}</h2>

          {(preview?.subtitle || preview?.authorName || preview?.meta || preview?.url) && (
            <div className="hub-peek-meta-row">
              {preview?.subtitle && <span>{preview.subtitle}</span>}
              {preview?.authorName && preview.authorName !== preview.subtitle && (
                <span>· {preview.authorName}</span>
              )}
              {preview?.meta && <span>· {preview.meta}</span>}
              {preview?.url && /^https?:\/\//i.test(preview.url) && (
                <button
                  type="button"
                  className="hub-peek-external-link"
                  onClick={() => void api.call('external.open', { url: preview.url! }).catch(() => {})}
                >
                  <span>{isZh ? '查看原文' : 'Source Link'}</span>
                  <Icon name="link-external" />
                </button>
              )}
            </div>
          )}

          {quoteHighlight && (
            <div className="hub-peek-quote-highlight">
              {quoteHighlight}
            </div>
          )}

          {loading && !derived.bodyText ? (
            <div className="hub-peek-skeleton" aria-busy="true">
              <div className="hub-peek-skeleton-line" style={{ width: '92%' }} />
              <div className="hub-peek-skeleton-line" style={{ width: '84%' }} />
              <div className="hub-peek-skeleton-line" style={{ width: '68%' }} />
            </div>
          ) : derived.bodyText ? (
            renderPeekBody(derived.bodyText, currentReq.origin)
          ) : (
            <p className="hub-peek-meta-row">
              {isZh
                ? '点击下方按钮直接进入目标视图定位具体段落或上下文。'
                : 'Open in target view below to inspect the full interactive context.'}
            </p>
          )}

          {!!preview?.tags?.length && (
            <div className="hub-peek-tags">
              {preview.tags.map((tag, i) => (
                <span key={i} className="hub-peek-tag">
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>

        <footer className="hub-peek-footer">
          <div className="hub-flow-actions">
            <button
              type="button"
              className="hub-flow-btn"
              data-hub-peek-action="ask-bot"
              disabled={busyAction !== null}
              onClick={() => void handleAskBot()}
            >
              <Icon name={busyAction === 'ask' ? 'loading' : 'comment-discussion'} />
              <span>{isZh ? '交由 Bot 解读' : 'Ask Bot'}</span>
            </button>

            {canSaveToStudy && (
              <button
                type="button"
                className="hub-flow-btn"
                data-hub-peek-action="to-study"
                data-done={doneState.study ? 'true' : undefined}
                disabled={busyAction !== null || Boolean(doneState.study)}
                onClick={() => void handleSaveToStudy()}
              >
                <Icon name={doneState.study ? 'check' : busyAction === 'study' ? 'loading' : 'git-merge'} />
                <span>{doneState.study ? (isZh ? '已入精读' : 'In Study') : isZh ? '摘录上树' : 'To Study'}</span>
              </button>
            )}

            {canSaveToMission && (
              <button
                type="button"
                className="hub-flow-btn"
                data-hub-peek-action="to-mission"
                data-done={doneState.mission ? 'true' : undefined}
                disabled={busyAction !== null || Boolean(doneState.mission)}
                onClick={() => void handleSaveToMission()}
              >
                <Icon name={doneState.mission ? 'check' : busyAction === 'mission' ? 'loading' : 'notebook'} />
                <span>{doneState.mission ? (isZh ? '已推议题' : 'In Mission') : isZh ? '推入议题' : 'To Mission'}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            className="hub-peek-primary-jump"
            data-hub-peek-action="open-full"
            onClick={handleOpenFull}
          >
            <span>
              {isZh ? `↗ 在 ${derived.viewName} 中打开完整视图` : `↗ Open Full View in ${derived.viewName}`}
            </span>
          </button>
        </footer>
      </aside>
    </div>,
    document.body,
  )
}

export default HubQuickPeekDrawer
