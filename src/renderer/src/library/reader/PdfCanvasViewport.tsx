import { memo } from 'react'
import type { MutableRefObject, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import { Bookmark, MessageSquareText, PenTool, Pin, Trash2, Undo2 } from 'lucide-react'
import { Icon } from '../../components/Icon'
import { interfaceLanguage } from '../../i18n'
import { getRootZoomScale, sliceUtf16Safe } from '../mindmapLayout'
import {
  MN_COLOR_HEX,
  resolveStudyColorHex,
  withHexAlpha,
  type AnnotationStyleKind,
  type QuickExcerptColor,
} from '../studyHelpers'
import type { HighlightOverlayItem } from '../NativeStudyDocumentPane'
import { INK_COLORS, type InkStroke } from './inkHelpers'

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en)

export const PDF_PAGE_GAP = 14
export const PDF_PAD_VERTICAL = 18

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function highlightColor(color: string): string {
  return resolveStudyColorHex(color)
}

export type PdfNormalizedRect = {
  page: number
  x: number
  y: number
  width: number
  height: number
}

export type PdfLayoutMetrics = {
  offsets: Float64Array
  widths: Float64Array
  heights: Float64Array
  colOffsets: Float64Array
  maxWidth: number
  totalHeight: number
}

export type PdfMarginPopoverState = {
  cardId: string
  title: string
  body: string
  page?: number
  pageOffset?: number
  top: number
  left: number
}

export type PdfActiveHlPopoverState = {
  cardId: string
  color: string
  style: AnnotationStyleKind
  anchor: { centerX: number; top: number; bottom: number }
}

export type PdfBookmarkItem = {
  id?: string
  page: number
  label: string
  createdAt: number
}

// O(N) Float64Array layout table supporting Single Continuous, Two-Page Spread, and Page Rotation.
export function computePdfLayoutMetrics(params: {
  pageCount: number
  pageSizes: Map<number, { width: number; height: number }>
  baseSize: { width: number; height: number }
  zoom: number
  pageLayout: 'single' | 'double'
  rotation: number
}): PdfLayoutMetrics {
  const { pageCount, pageSizes, baseSize, zoom, pageLayout, rotation } = params
  const count = Math.max(0, pageCount)
  const offsets = new Float64Array(count + 1)
  const widths = new Float64Array(count)
  const heights = new Float64Array(count)
  const colOffsets = new Float64Array(count)
  const isRotated = rotation % 180 !== 0
  let maxWidth = 0

  for (let i = 0; i < count; i += 1) {
    const raw = pageSizes.get(i + 1) ?? baseSize
    const ew = isRotated ? raw.height : raw.width
    const eh = isRotated ? raw.width : raw.height
    widths[i] = Math.max(1, Math.round(ew * zoom))
    heights[i] = Math.max(1, Math.round(eh * zoom))
  }

  if (pageLayout === 'double' && count > 1) {
    const pairGap = 14
    let y = PDF_PAD_VERTICAL
    for (let i = 0; i < count; i += 2) {
      const w1 = widths[i]
      const h1 = heights[i]
      const hasRight = i + 1 < count
      if (hasRight) {
        const w2 = widths[i + 1]
        const h2 = heights[i + 1]
        const rowW = w1 + pairGap + w2
        const rowH = Math.max(h1, h2)
        if (rowW > maxWidth) maxWidth = rowW
        offsets[i] = y
        offsets[i + 1] = y
        colOffsets[i] = -rowW / 2
        colOffsets[i + 1] = -rowW / 2 + w1 + pairGap
        y += rowH + (i + 2 < count ? PDF_PAGE_GAP : 0)
      } else {
        if (w1 > maxWidth) maxWidth = w1
        offsets[i] = y
        colOffsets[i] = -w1 / 2
        y += h1
      }
    }
    offsets[count] = y
    const totalHeight = count > 0 ? y + PDF_PAD_VERTICAL : 0
    return { offsets, widths, heights, colOffsets, maxWidth, totalHeight }
  }

  offsets[0] = PDF_PAD_VERTICAL
  for (let i = 0; i < count; i += 1) {
    if (widths[i] > maxWidth) maxWidth = widths[i]
    offsets[i + 1] = offsets[i] + heights[i] + (i + 1 < count ? PDF_PAGE_GAP : 0)
  }
  const totalHeight = count > 0 ? offsets[count] + PDF_PAD_VERTICAL : 0
  return { offsets, widths, heights, colOffsets, maxWidth, totalHeight }
}

export type PdfCanvasViewportProps = {
  scrollerRef: MutableRefObject<HTMLDivElement | null>
  pagesRef: MutableRefObject<HTMLDivElement | null>
  compareCanvasRef: MutableRefObject<HTMLCanvasElement | null>
  pageShellRefs: MutableRefObject<Map<number, HTMLDivElement>>
  pendingTextMountRafsRef: MutableRefObject<Map<number, number>>
  hasCachedPage: (pageNumber: number) => boolean
  pdfStatus: 'idle' | 'loading' | 'ready' | 'error'
  pdfError: string
  onRetryLoad: () => void
  pageCount: number
  currentPage: number
  mountedPageNumbers: number[]
  layoutMetrics: PdfLayoutMetrics
  effBaseSize: { width: number; height: number }
  zoom: number
  pageLayout: 'single' | 'double'
  areaMode: boolean
  penMode: boolean
  isPanMode: boolean
  panDragging: boolean
  showHighlights: boolean
  showMarginNotes: boolean
  highlightsByPage: Map<number, Array<{ item: HighlightOverlayItem; rect: PdfNormalizedRect }>>
  pageHighlightColors: Map<number, string[]>
  bookmarks: PdfBookmarkItem[]
  bookmarkedPages: Set<number>
  activeCardId?: string | null
  flashCardId: string | null
  draftArea: PdfNormalizedRect | null
  excerptColor: QuickExcerptColor
  compareOpen: boolean
  comparePage: number
  onComparePageChange: (updater: number | ((prev: number) => number)) => void
  onCloseCompare: () => void
  penColor: string
  onPenColorChange: (hex: string) => void
  penStrokes: Record<number, InkStroke[]>
  onUndoPageInk: () => void
  onClearPageInk: () => void
  onClosePenMode: () => void
  autoExcerptToast: string
  onScroll: () => void
  onScrollerPanDown: (event: ReactPointerEvent<HTMLDivElement>) => void
  onScrollerPanMove: (event: ReactPointerEvent<HTMLDivElement>) => void
  onScrollerPanEnd: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPdfMouseUp: () => void
  onPageAreaPointerDown: (pageNumber: number, event: ReactPointerEvent<HTMLDivElement>) => void
  onPageAreaPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPageAreaPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPageAreaPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void
  onSelectHighlight?: (cardId: string) => void
  canEditHighlights: boolean
  onOpenHighlightPopover: (popover: PdfActiveHlPopoverState) => void
  onToggleMarginPopover: (
    updater: (cur: PdfMarginPopoverState | null) => PdfMarginPopoverState | null,
  ) => void
  onTogglePageBookmark: (pageNumber: number) => void
  onScrollToPage: (pageNumber: number) => void
  renderInkLayer: (pageNumber: number) => ReactNode
  tocDrawer: ReactNode
  searchResultsDrawer: ReactNode
}

export const PdfCanvasViewport = memo(function PdfCanvasViewport({
  scrollerRef,
  pagesRef,
  compareCanvasRef,
  pageShellRefs,
  pendingTextMountRafsRef,
  hasCachedPage,
  pdfStatus,
  pdfError,
  onRetryLoad,
  pageCount,
  currentPage,
  mountedPageNumbers,
  layoutMetrics,
  effBaseSize,
  zoom,
  pageLayout,
  areaMode,
  penMode,
  isPanMode,
  panDragging,
  showHighlights,
  showMarginNotes,
  highlightsByPage,
  pageHighlightColors,
  bookmarks,
  bookmarkedPages,
  activeCardId,
  flashCardId,
  draftArea,
  excerptColor,
  compareOpen,
  comparePage,
  onComparePageChange,
  onCloseCompare,
  penColor,
  onPenColorChange,
  penStrokes,
  onUndoPageInk,
  onClearPageInk,
  onClosePenMode,
  autoExcerptToast,
  onScroll,
  onScrollerPanDown,
  onScrollerPanMove,
  onScrollerPanEnd,
  onPdfMouseUp,
  onPageAreaPointerDown,
  onPageAreaPointerMove,
  onPageAreaPointerUp,
  onPageAreaPointerCancel,
  onSelectHighlight,
  canEditHighlights,
  onOpenHighlightPopover,
  onToggleMarginPopover,
  onTogglePageBookmark,
  onScrollToPage,
  renderInkLayer,
  tocDrawer,
  searchResultsDrawer,
}: PdfCanvasViewportProps) {
  return (
    <div
      className={`nsp-body${compareOpen ? ' nsp-body-compare' : ''}${areaMode ? ' is-area-mode' : ''}${isPanMode ? ' is-pan-mode' : ''}${panDragging ? ' is-pan-dragging' : ''}`}
    >
      <div
        className={`native-pdf-scroller${isPanMode ? ' is-pan-mode' : ''}${panDragging ? ' is-pan-dragging' : ''}`}
        ref={scrollerRef}
        onScroll={onScroll}
        onPointerDown={isPanMode ? onScrollerPanDown : undefined}
        onPointerMove={onScrollerPanMove}
        onPointerUp={onScrollerPanEnd}
        onPointerCancel={onScrollerPanEnd}
        onLostPointerCapture={onScrollerPanEnd}
        onMouseUp={areaMode || penMode || isPanMode ? undefined : onPdfMouseUp}
      >
        {pdfStatus === 'error' ? (
          <div className="nsp-state nsp-state-error">
            <span>{pdfError || lt('Unable to open this PDF.', '无法打开该 PDF。')}</span>
            <button type="button" className="nsp-retry" onClick={onRetryLoad}>
              {lt('Retry', '重试')}
            </button>
          </div>
        ) : pdfStatus !== 'ready' ? (
          <div className="nsp-state">{lt('Loading PDF…', '正在加载 PDF…')}</div>
        ) : (
          <div
            className="native-pdf-pages"
            ref={pagesRef}
            style={{
              display: 'block',
              position: 'relative',
              height: `${layoutMetrics.totalHeight}px`,
              minWidth: `${layoutMetrics.maxWidth + 32}px`,
              padding: 0,
            }}
          >
            {mountedPageNumbers.map((pageNumber) => {
              const idx = pageNumber - 1
              const w = layoutMetrics.widths[idx] || Math.round(effBaseSize.width * zoom)
              const h = layoutMetrics.heights[idx] || Math.round(effBaseSize.height * zoom)
              const top = layoutMetrics.offsets[idx] ?? PDF_PAD_VERTICAL
              const colOffset = layoutMetrics.colOffsets[idx] ?? 0
              const isReady = hasCachedPage(pageNumber)
              const isPageBookmarked = bookmarkedPages.has(pageNumber)
              const pageHighlights = showHighlights ? (highlightsByPage.get(pageNumber) ?? []) : []

              // Compute non-overlapping Margin Note Edge Pills on right margin of this page
              const marginPills: Array<{
                cardId: string
                color: string
                label: string
                fullBody: string
                title: string
                topPct: number
                pageOffset: number
                isAiPinned: boolean
              }> = []
              if (showHighlights && showMarginNotes && pageHighlights.length > 0) {
                const seenCard = new Set<string>()
                const rawPills: Array<{
                  cardId: string
                  color: string
                  label: string
                  fullBody: string
                  title: string
                  yPct: number
                  pageOffset: number
                  isAiPinned: boolean
                }> = []
                for (const { item, rect } of pageHighlights) {
                  if (seenCard.has(item.cardId)) continue
                  const rawBody = (item.note?.trim() || item.aiSummary?.trim() || '').trim()
                  if (!rawBody) continue
                  seenCard.add(item.cardId)
                  const isAiPinned =
                    Boolean(item.aiSummary) ||
                    rawBody.startsWith('📌') ||
                    rawBody.startsWith('✨') ||
                    rawBody.startsWith('[')
                  rawPills.push({
                    cardId: item.cardId,
                    color: highlightColor(item.color),
                    label: sliceUtf16Safe(rawBody.replace(/^📌\s*/, '').replace(/\s+/g, ' '), 36),
                    fullBody: rawBody,
                    title: item.title || lt(`Page ${pageNumber} Margin Note`, `第 ${pageNumber} 页边批注`),
                    yPct: clamp(rect.y * 100, 4, 91),
                    pageOffset: rect.y,
                    isAiPinned,
                  })
                }
                rawPills.sort((a, b) => a.yPct - b.yPct)
                let lastTop = -10
                for (const p of rawPills) {
                  const topPct = Math.min(93, Math.max(p.yPct, lastTop + 5.5))
                  lastTop = topPct
                  marginPills.push({
                    cardId: p.cardId,
                    color: p.color,
                    label: p.label,
                    fullBody: p.fullBody,
                    title: p.title,
                    topPct,
                    pageOffset: p.pageOffset,
                    isAiPinned: p.isAiPinned,
                  })
                }
              }

              const pagePositionStyle =
                pageLayout === 'double' && pageCount > 1
                  ? {
                      position: 'absolute' as const,
                      top: `${top}px`,
                      left: `calc(50% + ${Math.round(colOffset)}px)`,
                      width: `${w}px`,
                      height: `${h}px`,
                    }
                  : {
                      position: 'absolute' as const,
                      top: `${top}px`,
                      left: 0,
                      right: 0,
                      margin: '0 auto',
                      width: `${w}px`,
                      height: `${h}px`,
                    }

              return (
                <div
                  key={pageNumber}
                  ref={(node) => {
                    if (node) {
                      pageShellRefs.current.set(pageNumber, node)
                    } else {
                      pageShellRefs.current.delete(pageNumber)
                      const raf = pendingTextMountRafsRef.current.get(pageNumber)
                      if (raf) {
                        cancelAnimationFrame(raf)
                        pendingTextMountRafsRef.current.delete(pageNumber)
                      }
                    }
                  }}
                  className={`pdf-page${areaMode || penMode ? ' is-area-cursor' : ''}${isPageBookmarked ? ' is-bookmarked' : ''}`}
                  data-page-number={pageNumber}
                  data-render-state={isReady ? 'ready' : 'loading'}
                  style={pagePositionStyle}
                  aria-label={lt(`Page ${pageNumber}`, `第 ${pageNumber} 页`)}
                  onPointerDown={(event) => onPageAreaPointerDown(pageNumber, event)}
                  onPointerMove={onPageAreaPointerMove}
                  onPointerUp={onPageAreaPointerUp}
                  onPointerCancel={onPageAreaPointerCancel}
                  onLostPointerCapture={onPageAreaPointerCancel}
                >
                  <div className="nsp-canvas-host" />
                  <div className="nsp-text-host" />
                  <div className="nsp-highlight-layer">
                    {pageHighlights.map(({ item, rect }, rectIndex) => {
                      const active = item.cardId === activeCardId
                      const flashing = item.cardId === flashCardId
                      const styleKind = item.style || 'highlight'
                      const hex = highlightColor(item.color)
                      const isFirstRectOfCard =
                        rectIndex === 0 || pageHighlights[rectIndex - 1]?.item.cardId !== item.cardId
                      return (
                        <button
                          key={`${item.cardId}-${rectIndex}`}
                          type="button"
                          tabIndex={isFirstRectOfCard ? 0 : -1}
                          data-annotation-style={styleKind}
                          className={`nsp-highlight nsp-highlight-style-${styleKind}${active ? ' nsp-highlight-active' : ''}${flashing ? ' nsp-highlight-flash' : ''}`}
                          style={{
                            left: `${rect.x * 100}%`,
                            top: `${rect.y * 100}%`,
                            width: `${rect.width * 100}%`,
                            height: `${rect.height * 100}%`,
                            background: styleKind === 'highlight' ? hex : withHexAlpha(hex, 0.14),
                            borderColor: hex,
                            color: hex,
                          }}
                          title={
                            item.note
                              ? `${item.note}\n${item.text ? sliceUtf16Safe(item.text, 80) : ''}`
                              : item.text
                                ? sliceUtf16Safe(item.text, 120)
                                : undefined
                          }
                          aria-label={item.text ? sliceUtf16Safe(item.text, 80) : lt('Highlight', '高亮')}
                          onClick={(event) => {
                            event.stopPropagation()
                            onSelectHighlight?.(item.cardId)
                            if (canEditHighlights) {
                              const box = event.currentTarget.getBoundingClientRect()
                              onOpenHighlightPopover({
                                cardId: item.cardId,
                                color: item.color,
                                style: styleKind,
                                anchor: {
                                  centerX: box.left + box.width / 2,
                                  top: box.top,
                                  bottom: box.bottom,
                                },
                              })
                            }
                          }}
                        />
                      )
                    })}
                    {marginPills.map((pill) => (
                      <button
                        key={`margin-${pill.cardId}`}
                        type="button"
                        data-margin-note-card={pill.cardId}
                        data-margin-ai-pinned={pill.isAiPinned ? 'true' : undefined}
                        className={`nsp-margin-note-pill${pill.cardId === activeCardId ? ' is-active' : ''}${pill.cardId === flashCardId ? ' is-trace-flash' : ''}${pill.isAiPinned ? ' is-ai-pinned' : ''}`}
                        style={{ top: `${pill.topPct}%`, borderLeftColor: pill.color }}
                        title={sliceUtf16Safe(pill.fullBody, 240)}
                        onClick={(event) => {
                          event.stopPropagation()
                          onSelectHighlight?.(pill.cardId)
                          const scale = getRootZoomScale()
                          const r = event.currentTarget.getBoundingClientRect()
                          const vw = window.innerWidth / scale
                          const vh = window.innerHeight / scale
                          const left = Math.max(12, Math.min(vw - 326, r.left / scale - 318))
                          const topPos = Math.max(12, Math.min(vh - 260, r.top / scale))
                          onToggleMarginPopover((cur) =>
                            cur?.cardId === pill.cardId
                              ? null
                              : {
                                  cardId: pill.cardId,
                                  title: pill.title,
                                  body: pill.fullBody,
                                  page: pageNumber,
                                  pageOffset: pill.pageOffset,
                                  top: topPos,
                                  left,
                                },
                          )
                        }}
                      >
                        {pill.isAiPinned ? (
                          <Pin size={10} style={{ color: pill.color }} />
                        ) : (
                          <MessageSquareText size={10} style={{ color: pill.color }} />
                        )}
                        <span>{pill.label}</span>
                      </button>
                    ))}
                    {draftArea && draftArea.page === pageNumber && (
                      <div
                        className="nsp-area-draft"
                        style={{
                          left: `${draftArea.x * 100}%`,
                          top: `${draftArea.y * 100}%`,
                          width: `${draftArea.width * 100}%`,
                          height: `${draftArea.height * 100}%`,
                          borderColor: MN_COLOR_HEX[excerptColor],
                        }}
                      />
                    )}
                  </div>
                  {renderInkLayer(pageNumber)}
                  <button
                    type="button"
                    data-page-bookmark={pageNumber}
                    className={`nsp-page-bookmark-ribbon${isPageBookmarked ? ' is-active' : ''}`}
                    aria-pressed={isPageBookmarked}
                    aria-label={
                      isPageBookmarked
                        ? lt(`Remove bookmark on page ${pageNumber}`, `取消第 ${pageNumber} 页书签`)
                        : lt(`Bookmark page ${pageNumber}`, `收藏第 ${pageNumber} 页`)
                    }
                    title={isPageBookmarked ? lt('Remove bookmark', '取消书签') : lt('Bookmark this page', '添加书签')}
                    onClick={(event) => {
                      event.stopPropagation()
                      onTogglePageBookmark(pageNumber)
                    }}
                  >
                    <Bookmark size={12} fill={isPageBookmarked ? 'currentColor' : 'none'} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
      {compareOpen && pdfStatus === 'ready' && (
        <aside className="nsp-compare-pane" data-compare-pane="true" aria-label={lt('Reference page', '对照页')}>
          <header className="nsp-compare-head">
            <strong>{lt('Reference Compare', '对照参考页')}</strong>
            <span className="nsp-compare-nav">
              <button
                type="button"
                className="nsp-tool"
                disabled={comparePage <= 1}
                onClick={() => onComparePageChange((p) => Math.max(1, p - 1))}
                aria-label={lt('Previous reference page', '上一参考页')}
              >
                <Icon name="chevron-left" />
              </button>
              <span>
                P.{comparePage} / {pageCount}
              </span>
              <button
                type="button"
                className="nsp-tool"
                disabled={comparePage >= pageCount}
                onClick={() => onComparePageChange((p) => Math.min(pageCount, p + 1))}
                aria-label={lt('Next reference page', '下一参考页')}
              >
                <Icon name="chevron-right" />
              </button>
              <button
                type="button"
                className="nsp-tool"
                title={lt('Sync to current page', '同步当前页')}
                onClick={() => onComparePageChange(currentPage)}
              >
                {lt('Sync', '同步')}
              </button>
              <button
                type="button"
                className="nsp-tool"
                aria-label={lt('Close compare', '关闭对照')}
                onClick={onCloseCompare}
              >
                <Icon name="close" />
              </button>
            </span>
          </header>
          <div className="nsp-compare-scroller">
            <canvas ref={compareCanvasRef} className="nsp-compare-canvas" />
          </div>
        </aside>
      )}
      {pdfStatus === 'ready' && pageCount > 1 && (
        <div className="nsp-page-scrubber" data-pdf-scrubber="true" aria-label={lt('Page scrubber', '页码进度条')}>
          <span className="nsp-scrubber-label">
            {currentPage} / {pageCount}
          </span>
          <div className="nsp-scrubber-track-wrap">
            <div className="nsp-scrubber-ticks" aria-hidden="true">
              {Array.from(pageHighlightColors.entries()).map(([pg, colors]) => (
                <i
                  key={`hl-${pg}`}
                  style={{
                    left: `${((pg - 1) / Math.max(1, pageCount - 1)) * 100}%`,
                    background: colors[0],
                  }}
                />
              ))}
              {bookmarks.map((bm) => (
                <i
                  key={`bm-${bm.page}`}
                  className="is-bookmark"
                  style={{
                    left: `${((bm.page - 1) / Math.max(1, pageCount - 1)) * 100}%`,
                  }}
                />
              ))}
            </div>
            <input
              type="range"
              min={1}
              max={pageCount}
              value={currentPage}
              aria-label={lt('Jump to page', '快速跳转页码')}
              onChange={(event) => onScrollToPage(Number(event.target.value))}
            />
          </div>
        </div>
      )}
      {penMode && pdfStatus === 'ready' && (
        <div className="nsp-pen-bar" data-pdf-pen-bar="true" role="toolbar" aria-label={lt('Ink pen tools', '手写画笔工具')}>
          <PenTool size={12} />
          <span className="nsp-pen-colors">
            {INK_COLORS.map((c) => (
              <button
                key={c.hex}
                type="button"
                data-pen-color={c.hex}
                className={`nsp-pen-dot${penColor === c.hex ? ' is-active' : ''}`}
                style={{ background: c.hex }}
                title={lt(c.en, c.zh)}
                aria-label={lt(c.en, c.zh)}
                aria-pressed={penColor === c.hex}
                onClick={() => onPenColorChange(c.hex)}
              />
            ))}
          </span>
          <button
            type="button"
            className="nsp-pen-action"
            disabled={!penStrokes[currentPage]?.length}
            title={lt('Undo last stroke on page', '撤销本页上一笔')}
            onClick={onUndoPageInk}
          >
            <Undo2 size={12} />
          </button>
          <button
            type="button"
            className="nsp-pen-action"
            disabled={!penStrokes[currentPage]?.length}
            title={lt('Clear ink on current page', '清空本页手写')}
            onClick={onClearPageInk}
          >
            <Trash2 size={12} />
          </button>
          <button type="button" className="nsp-pen-done" onClick={onClosePenMode}>
            {lt('Done', '完成')}
          </button>
        </div>
      )}
      {autoExcerptToast && (
        <div className="nsp-auto-toast" role="status">
          <span className="nsp-auto-toast-dot" style={{ background: MN_COLOR_HEX[excerptColor] }} />
          <span>{autoExcerptToast}</span>
        </div>
      )}
      {tocDrawer}
      {searchResultsDrawer}
    </div>
  )
})
