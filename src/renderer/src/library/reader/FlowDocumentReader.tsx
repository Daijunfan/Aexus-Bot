import { memo, useCallback, useEffect, useMemo, useRef } from 'react'
import type { MutableRefObject, ReactNode } from 'react'
import { motionAllowed } from '../../chat/surfaceMotion'
import { interfaceLanguage } from '../../i18n'
import { resolveStudyColorHex, withHexAlpha, type AnnotationStyleKind } from '../studyHelpers'
import type { ExcerptDraft, HighlightOverlayItem } from '../NativeStudyDocumentPane'

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en)

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function selectionAnchor(range: Range): { centerX: number; top: number; bottom: number } {
  const box = range.getBoundingClientRect()
  const first = range.getClientRects()[0]
  const top = box.height ? box.top : first ? first.top : 0
  const bottom = box.height ? box.bottom : first ? first.bottom : 0
  const centerX = box.width ? box.left + box.width / 2 : first ? first.left + first.width / 2 : 0
  return { centerX, top, bottom }
}

export function shouldConsumePendingFlowJump(
  pending: { cardId: string; section: number | null } | null,
  rendered: { docId: string; section: number } | null,
  activeDocId: string | undefined,
  currentSection: number,
  flowLoading: boolean,
): boolean {
  if (!pending || !rendered || !activeDocId || flowLoading) return false
  if (rendered.docId !== activeDocId || rendered.section !== currentSection) return false
  if (pending.section !== null && pending.section !== currentSection) return false
  return true
}

export type FlowContentState = {
  docId: string
  section: number
  html?: string
  text?: string
}

export type FlowSelectionResult = {
  text: string
  locator: ExcerptDraft['locator']
  selection: NonNullable<ExcerptDraft['selection']>
  anchor: { centerX: number; top: number; bottom: number }
}

export type FlowHighlightPopoverState = {
  cardId: string
  color: string
  style: AnnotationStyleKind
  anchor: { centerX: number; top: number; bottom: number }
}

export type FlowDocumentReaderProps = {
  documentId: string
  currentSection: number
  isPlainText: boolean
  flowScale: number
  flowLoading: boolean
  flowError: boolean
  flowContent: FlowContentState | null
  flowScrollRef: MutableRefObject<HTMLDivElement | null>
  flowContentRef: MutableRefObject<HTMLDivElement | null>
  pendingFlowJumpCardRef: MutableRefObject<{ cardId: string; section: number | null } | null>
  highlights?: HighlightOverlayItem[]
  activeCardId?: string | null
  flashCardId: string | null
  canEditHighlights: boolean
  onReadProgress?: (progress: number, scrollable: boolean) => void
  onDismissFloatingSelection: () => void
  onSelectionReady: (sel: FlowSelectionResult | null) => void
  onSelectHighlight?: (cardId: string) => void
  onOpenHighlightPopover: (popover: FlowHighlightPopoverState) => void
  tocDrawer: ReactNode
  searchResultsDrawer: ReactNode
}

export const FlowDocumentReader = memo(function FlowDocumentReader({
  documentId,
  currentSection,
  isPlainText,
  flowScale,
  flowLoading,
  flowError,
  flowContent,
  flowScrollRef,
  flowContentRef,
  pendingFlowJumpCardRef,
  highlights,
  activeCardId,
  flashCardId,
  canEditHighlights,
  onReadProgress,
  onDismissFloatingSelection,
  onSelectionReady,
  onSelectHighlight,
  onOpenHighlightPopover,
  tocDrawer,
  searchResultsDrawer,
}: FlowDocumentReaderProps) {
  const flowScrollFrameRef = useRef(0)

  useEffect(
    () => () => {
      if (flowScrollFrameRef.current) cancelAnimationFrame(flowScrollFrameRef.current)
    },
    [],
  )

  const flowSectionHighlights = useMemo(
    () =>
      (highlights ?? []).filter(
        (item) =>
          item.visible !== false &&
          (typeof item.section !== 'number' || item.section === currentSection),
      ),
    [highlights, currentSection],
  )

  // Paint true inline colored highlight marks directly inside Markdown / TXT / EPUB flow text
  useEffect(() => {
    if (
      flowLoading ||
      !documentId ||
      !flowContent ||
      flowContent.docId !== documentId ||
      flowContent.section !== currentSection
    ) {
      return
    }
    const container = flowContentRef.current
    if (!container) return

    // Unwrap any previously painted inline marks cleanly before re-painting
    const existingMarks = Array.from(container.querySelectorAll('mark.nsp-flow-mark'))
    for (const mark of existingMarks) {
      const parent = mark.parentNode
      if (!parent) continue
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
      parent.removeChild(mark)
      parent.normalize()
    }

    for (const item of flowSectionHighlights) {
      const needle = (item.text || '').trim()
      if (needle.length < 2) continue
      const hex = resolveStudyColorHex(item.color)
      const styleKind = item.style || 'highlight'

      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
      const textNodes: Text[] = []
      let n: Node | null = walker.nextNode()
      while (n) {
        const parentEl = n.parentElement
        if (parentEl && !parentEl.closest('mark.nsp-flow-mark, script, style') && (n.textContent || '').length > 0) {
          textNodes.push(n as Text)
        }
        n = walker.nextNode()
      }

      // Build concatenated text map so highlights spanning inline tags (e.g. <em>, <strong>) match too
      let fullText = ''
      const segments: Array<{ node: Text; start: number; end: number }> = []
      for (const tn of textNodes) {
        const str = tn.textContent || ''
        const start = fullText.length
        fullText += str
        segments.push({ node: tn, start, end: start + str.length })
      }

      const matchStart = fullText.indexOf(needle)
      if (matchStart < 0) continue
      const matchEnd = matchStart + needle.length

      for (const seg of segments) {
        if (seg.end <= matchStart || seg.start >= matchEnd) continue
        const localStart = Math.max(0, matchStart - seg.start)
        const localEnd = Math.min(seg.node.length, matchEnd - seg.start)
        if (localEnd <= localStart) continue
        const range = document.createRange()
        range.setStart(seg.node, localStart)
        range.setEnd(seg.node, localEnd)
        const mark = document.createElement('mark')
        mark.className = `nsp-flow-mark nsp-flow-style-${styleKind}${item.cardId === activeCardId ? ' is-active' : ''}${item.cardId === flashCardId ? ' is-flash' : ''}`
        mark.dataset.flowHlCard = item.cardId
        mark.dataset.flowHlColor = item.color
        mark.dataset.flowHlStyle = styleKind
        mark.style.setProperty('--flow-hl', hex)
        mark.style.setProperty('--flow-hl-bg', withHexAlpha(hex, styleKind === 'highlight' ? 0.34 : 0.14))
        try {
          range.surroundContents(mark)
        } catch {
          /* skip partially split ranges cleanly */
        }
      }
    }

    if (
      shouldConsumePendingFlowJump(
        pendingFlowJumpCardRef.current,
        flowContent,
        documentId,
        currentSection,
        flowLoading,
      )
    ) {
      const pending = pendingFlowJumpCardRef.current!
      pendingFlowJumpCardRef.current = null
      const targetMark = container.querySelector<HTMLElement>(
        `mark.nsp-flow-mark[data-flow-hl-card="${CSS.escape(pending.cardId)}"]`,
      )
      if (targetMark) {
        targetMark.scrollIntoView({
          block: 'center',
          behavior: motionAllowed() ? 'smooth' : 'auto',
        })
      }
    }
  }, [
    flowLoading,
    documentId,
    currentSection,
    flowContent,
    flowSectionHighlights,
    activeCardId,
    flashCardId,
    flowContentRef,
    pendingFlowJumpCardRef,
  ])

  const handleFlowScroll = useCallback(() => {
    onDismissFloatingSelection()
    if (flowScrollFrameRef.current) return
    flowScrollFrameRef.current = requestAnimationFrame(() => {
      flowScrollFrameRef.current = 0
      const scroller = flowScrollRef.current
      if (!scroller) return
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      onReadProgress?.(maxScroll > 48 ? clamp(scroller.scrollTop / maxScroll, 0, 1) : 0, maxScroll > 48)
    })
  }, [flowScrollRef, onDismissFloatingSelection, onReadProgress])

  const handleFlowMouseUp = useCallback(() => {
    const content = flowContentRef.current
    const selection = window.getSelection()
    if (!content || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      onSelectionReady(null)
      return
    }
    const range = selection.getRangeAt(0)
    if (!content.contains(range.commonAncestorContainer)) return
    const text = selection.toString().replace(/\s+/g, ' ').trim()
    if (!text) {
      onSelectionReady(null)
      return
    }
    try {
      const prefix = document.createRange()
      prefix.selectNodeContents(content)
      prefix.setEnd(range.startContainer, range.startOffset)
      const start = prefix.toString().length
      const end = start + selection.toString().length
      onSelectionReady({
        text,
        locator: { section: currentSection },
        selection: { start, end },
        anchor: selectionAnchor(range),
      })
    } catch {
      onSelectionReady(null)
    }
  }, [currentSection, flowContentRef, onSelectionReady])

  return (
    <div className="nsp-body">
      <div
        className="nsp-flow-scroller"
        ref={flowScrollRef}
        onScroll={handleFlowScroll}
        onMouseUp={handleFlowMouseUp}
        onClick={(event) => {
          const target = event.target as HTMLElement | null
          const mark = target?.closest('mark.nsp-flow-mark') as HTMLElement | null
          if (!mark) return
          const cid = mark.dataset.flowHlCard
          if (!cid) return
          event.stopPropagation()
          onSelectHighlight?.(cid)
          if (canEditHighlights) {
            const box = mark.getBoundingClientRect()
            onOpenHighlightPopover({
              cardId: cid,
              color: mark.dataset.flowHlColor || 'yellow',
              style: (mark.dataset.flowHlStyle as AnnotationStyleKind) || 'highlight',
              anchor: {
                centerX: box.left + box.width / 2,
                top: box.top,
                bottom: box.bottom,
              },
            })
          }
        }}
      >
        {flowLoading ? (
          <div className="nsp-state">{lt('Loading section…', '正在加载章节…')}</div>
        ) : flowError ? (
          <div className="nsp-state nsp-state-error">{lt('Unable to load this document.', '无法加载该文档。')}</div>
        ) : (
          <div
            className="nsp-flow-content"
            ref={flowContentRef}
            style={flowScale !== 1 ? { fontSize: `${(14.5 * flowScale).toFixed(2)}px` } : undefined}
          >
            {isPlainText ? (
              <pre className="nsp-flow-pre">{flowContent?.text ?? ''}</pre>
            ) : flowContent?.html ? (
              <div dangerouslySetInnerHTML={{ __html: flowContent.html }} />
            ) : (
              <pre className="nsp-flow-pre">{flowContent?.text ?? ''}</pre>
            )}
          </div>
        )}
      </div>
      {tocDrawer}
      {searchResultsDrawer}
    </div>
  )
})
