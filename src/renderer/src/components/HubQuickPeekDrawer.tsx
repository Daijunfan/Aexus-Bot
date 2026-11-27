import '../styles/hub-bridge.css'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ExternalLink,
  FileText,
  GitMerge,
  GripVertical,
  Library,
  Loader2,
  MessageSquare,
  Pin,
  PinOff,
  X,
} from 'lucide-react'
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
  closeHubSplit,
  fetchHubEntityPreview,
  getHubSplitOrigin,
  openHubEntity,
  peekCachedHubEntityPreview,
  pinHubSplit,
  setHubSplitWidth,
  useHubSplitState,
  type HubEntityPreview,
  type HubNavigationOrigin,
} from '../navigation/hubRouter'
import { isImeComposing } from '../utils/clientPlatform'
import { ProvenancePill } from './ProvenancePill'

const EXIT_DURATION_MS = 165
const DEFAULT_PINNED_WIDTH_RATIO = 0.42

function renderInlineWithProvenance(
  line: string,
  origin: HubNavigationOrigin | undefined,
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
          <ExternalLink size={12} strokeWidth={1.8} />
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

function renderSplitBody(
  raw: string | undefined,
  origin: HubNavigationOrigin | undefined,
): ReactNode {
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

function renderDomainIcon(ref: HubEntityRef): ReactNode {
  if (ref.kind === 'chat') return <MessageSquare size={13} strokeWidth={1.9} />
  if (ref.kind === 'reader') return <BookOpen size={13} strokeWidth={1.9} />
  if (ref.kind === 'library') return <Library size={13} strokeWidth={1.9} />
  return <FileText size={13} strokeWidth={1.9} />
}

function entityContextPills(ref: HubEntityRef, isZh: boolean): string[] {
  const pills: string[] = []
  if (ref.kind === 'reader') {
    if (ref.page) pills.push(`P.${ref.page}`)
    if (ref.cardId) pills.push(isZh ? '脑图卡片' : 'Study Card')
    else if (ref.studySetId) pills.push(isZh ? '精读脑图集' : 'Study Set')
  } else if (ref.kind === 'mission') {
    if (ref.blockId) pills.push(isZh ? '锚点块' : 'Block Anchor')
    if (ref.scheduleId) pills.push(isZh ? '定时任务' : 'Schedule')
    if (ref.missionId) pills.push('Records')
  } else if (ref.kind === 'library') {
    if (ref.section === 'saved-clips') pills.push(isZh ? '已收藏情报' : 'Saved Clips')
    else if (ref.section) pills.push(ref.section)
  } else if (ref.kind === 'chat') {
    if (ref.conversation.startsWith('channel:')) pills.push(isZh ? '情报原帖' : 'Channel Post')
    else if (ref.conversation.startsWith('group:')) pills.push(isZh ? '协作组' : 'Group')
    else pills.push('Bot')
  }
  return pills
}

export function HubSplitStage() {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const splitState = useHubSplitState()
  const activeRef = splitState.open ? splitState.ref : null
  const activeOrigin = activeRef ? getHubSplitOrigin() : undefined

  const [renderedRef, setRenderedRef] = useState<HubEntityRef | null>(activeRef)
  const [renderedOrigin, setRenderedOrigin] = useState<HubNavigationOrigin | undefined>(activeOrigin)
  const [phase, setPhase] = useState<'idle' | 'enter' | 'exit'>(activeRef ? 'enter' : 'idle')
  const [preview, setPreview] = useState<HubEntityPreview | null>(() =>
    activeRef ? peekCachedHubEntityPreview(activeRef) : null,
  )
  const [loading, setLoading] = useState(false)
  const [resizing, setResizing] = useState(false)
  const [busyAction, setBusyAction] = useState<'ask' | 'study' | 'mission' | null>(null)
  const [doneState, setDoneState] = useState<{ study?: boolean; mission?: boolean }>({})
  const drawerRef = useRef<HTMLElement | null>(null)
  const closeBtnRef = useRef<HTMLButtonElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const activeKeyRef = useRef('')

  const entityKey = activeRef ? hubEntityKey(activeRef) : ''
  activeKeyRef.current = activeRef ? entityKey : ''

  useEffect(() => {
    if (activeRef) {
      if (!renderedRef && typeof document !== 'undefined') {
        const activeEl = document.activeElement
        previousFocusRef.current = activeEl instanceof HTMLElement ? activeEl : null
      }
      setRenderedRef(activeRef)
      setRenderedOrigin(activeOrigin)
      setBusyAction(null)
      setDoneState({})
      if (!splitState.pinned && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('shell:overlay-open'))
      }
      const raf = requestAnimationFrame(() => {
        setPhase('enter')
        if (!splitState.pinned) {
          closeBtnRef.current?.focus({ preventScroll: true })
        }
      })
      return () => cancelAnimationFrame(raf)
    }

    if (!renderedRef) return
    setPhase('exit')
    const timer = setTimeout(() => {
      setRenderedRef(null)
      setRenderedOrigin(undefined)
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
  }, [activeRef, entityKey, splitState.pinned])

  useEffect(() => {
    if (!activeRef) return
    const targetRef = activeRef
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
  }, [activeRef, entityKey])

  // Keyboard Esc closes the split stage only when unpinned.
  useEffect(() => {
    if (!activeRef || splitState.pinned) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event)) return
      if (event.key !== 'Escape') return
      if (hasVisibleModalDialog(drawerRef.current)) return
      event.preventDefault()
      event.stopPropagation()
      closeHubSplit()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [activeRef, splitState.pinned])

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || typeof window === 'undefined') return
    event.preventDefault()
    event.stopPropagation()
    setResizing(true)
    const onMove = (moveEvent: PointerEvent) => {
      const vw = Math.max(320, window.innerWidth)
      const nextRatio = (vw - moveEvent.clientX) / vw
      setHubSplitWidth(nextRatio)
    }
    const onUp = () => {
      setResizing(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const ref: HubEntityRef | null = activeRef ?? renderedRef
  const origin = activeRef ? activeOrigin : renderedOrigin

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
            ? 'Records · 议题推进'
            : 'Records · Issue Page'
    const viewName = domain === 'bots' ? 'Bots' : domain === 'library' ? 'Library' : 'Records'
    const title = preview?.title || hubEntitySummaryLabel(ref, isZh)
    const bodyText = preview?.body || preview?.excerpt || ('quote' in ref && ref.quote ? ref.quote : '')
    const contextPills = entityContextPills(ref, isZh)
    return { domain, domainLabel, viewName, title, bodyText, contextPills }
  }, [ref, preview, isZh])

  if (!ref || !derived || typeof document === 'undefined') return null

  const canSaveToStudy = !(ref.kind === 'reader' && ref.studySetId && ref.cardId)
  const canSaveToMission = ref.kind !== 'mission'
  const quoteHighlight =
    'quote' in ref && ref.quote && preview?.body && preview.body !== ref.quote ? ref.quote : ''
  const widthPct = `${Math.round(splitState.widthRatio * 1000) / 10}%`

  const backdropStyle: CSSProperties | undefined = splitState.pinned
    ? {
        backgroundColor: 'transparent',
        pointerEvents: 'none',
        padding: 0,
      }
    : undefined

  const drawerStyle: CSSProperties = splitState.pinned
    ? {
        pointerEvents: 'auto',
        width: `clamp(320px, ${widthPct}, 72vw)`,
        height: '100dvh',
        maxHeight: '100dvh',
        borderRadius: '14px 0 0 14px',
        borderRight: 'none',
        borderTop: 'none',
        borderBottom: 'none',
        transition: resizing ? 'none' : undefined,
      }
    : {
        width: `clamp(360px, ${widthPct}, calc(100vw - 24px))`,
        transition: resizing ? 'none' : undefined,
      }

  const handleOpenFull = () => {
    void openHubEntity(ref, { mode: 'jump', origin })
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
        origin,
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
      style={backdropStyle}
      data-phase={phase === 'enter' ? 'enter' : 'exit'}
      data-hub-peek-open={phase === 'enter' ? 'true' : 'false'}
      data-hub-split-pinned={splitState.pinned ? 'true' : 'false'}
      onMouseDown={(event) => {
        if (!splitState.pinned && event.target === event.currentTarget) {
          closeHubSplit()
        }
      }}
    >
      <aside
        ref={drawerRef}
        className="hub-peek-drawer"
        style={drawerStyle}
        role="complementary"
        aria-label={isZh ? `双栏共读：${derived.title}` : `Co-Read Split: ${derived.title}`}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={isZh ? '拖拽调整双栏宽度' : 'Drag to resize split pane'}
          title={isZh ? '拖拽调整宽度 · 双击恢复 42%' : 'Drag to resize · Double-click to reset to 42%'}
          onPointerDown={handleResizePointerDown}
          onDoubleClick={() => setHubSplitWidth(DEFAULT_PINNED_WIDTH_RATIO)}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: 10,
            cursor: 'col-resize',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 4,
            opacity: resizing ? 0.9 : 0.35,
          }}
        >
          <GripVertical size={12} strokeWidth={1.8} />
        </div>

        <header className="hub-peek-header">
          <span className="hub-peek-domain-badge" data-domain={derived.domain}>
            {renderDomainIcon(ref)}
            <span>{derived.domainLabel}</span>
          </span>
          <div className="hub-peek-header-actions">
            <button
              type="button"
              className="hub-peek-icon-btn"
              data-hub-split-pin={splitState.pinned ? 'true' : 'false'}
              aria-pressed={splitState.pinned}
              onClick={() => pinHubSplit(!splitState.pinned)}
              title={
                splitState.pinned
                  ? isZh
                    ? '取消固定分屏'
                    : 'Unpin co-read split'
                  : isZh
                    ? '固定为右侧 42% 双栏共读'
                    : 'Pin as 42% co-read split'
              }
              aria-label={splitState.pinned ? (isZh ? '取消固定分屏' : 'Unpin split') : isZh ? '固定双栏共读' : 'Pin split'}
              style={
                splitState.pinned
                  ? {
                      color: 'var(--accent, #2563eb)',
                      backgroundColor: 'color-mix(in srgb, var(--accent, #2563eb) 14%, transparent)',
                    }
                  : undefined
              }
            >
              {splitState.pinned ? <PinOff size={14} strokeWidth={1.9} /> : <Pin size={14} strokeWidth={1.9} />}
            </button>
            <button
              type="button"
              className="hub-peek-icon-btn"
              onClick={handleOpenFull}
              title={isZh ? `在 ${derived.viewName} 中全屏打开` : `Open in ${derived.viewName}`}
              aria-label={isZh ? `在 ${derived.viewName} 中打开` : `Open in ${derived.viewName}`}
            >
              <ArrowUpRight size={15} strokeWidth={1.9} />
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              className="hub-peek-icon-btn"
              data-hub-peek-close="true"
              onClick={() => closeHubSplit()}
              title={
                splitState.pinned
                  ? isZh
                    ? '关闭分屏'
                    : 'Close Split Stage'
                  : isZh
                    ? '关闭速览 (Esc)'
                    : 'Close Split Stage (Esc)'
              }
              aria-label={isZh ? '关闭分屏' : 'Close Split Stage'}
            >
              <X size={15} strokeWidth={1.9} />
            </button>
          </div>
        </header>

        <div className="hub-peek-body">
          <h2 className="hub-peek-title">{derived.title}</h2>

          {(preview?.subtitle ||
            preview?.authorName ||
            preview?.meta ||
            preview?.url ||
            derived.contextPills.length > 0) && (
            <div className="hub-peek-meta-row">
              {derived.contextPills.map((pill, i) => (
                <span key={`ctx-${i}`} className="hub-peek-tag">
                  {pill}
                </span>
              ))}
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
                  <ExternalLink size={12} strokeWidth={1.8} />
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
            renderSplitBody(derived.bodyText, origin)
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
              {busyAction === 'ask' ? (
                <Loader2 size={13} strokeWidth={2} className="spin" />
              ) : (
                <MessageSquare size={13} strokeWidth={1.9} />
              )}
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
                {doneState.study ? (
                  <Check size={13} strokeWidth={2.2} />
                ) : busyAction === 'study' ? (
                  <Loader2 size={13} strokeWidth={2} className="spin" />
                ) : (
                  <GitMerge size={13} strokeWidth={1.9} />
                )}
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
                {doneState.mission ? (
                  <Check size={13} strokeWidth={2.2} />
                ) : busyAction === 'mission' ? (
                  <Loader2 size={13} strokeWidth={2} className="spin" />
                ) : (
                  <FileText size={13} strokeWidth={1.9} />
                )}
                <span>{doneState.mission ? (isZh ? '已推议题' : 'In Records') : isZh ? '推入议题' : 'To Records'}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            className="hub-peek-primary-jump"
            data-hub-peek-action="open-full"
            onClick={handleOpenFull}
          >
            <ArrowUpRight size={14} strokeWidth={2} />
            <span>
              {isZh ? `在 ${derived.viewName} 中打开完整视图` : `Open Full View in ${derived.viewName}`}
            </span>
          </button>
        </footer>
      </aside>
    </div>,
    document.body,
  )
}

/** Backward-compatible export for lazy shell consumers (`App.tsx`). */
export const HubQuickPeekDrawer = HubSplitStage
export default HubSplitStage
