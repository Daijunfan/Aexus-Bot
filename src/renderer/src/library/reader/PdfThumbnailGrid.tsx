import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { Bookmark } from 'lucide-react'
import { interfaceLanguage } from '../../i18n'
import { PdfThumbCache, canvasToThumbUrl } from '../pdfThumbCache'

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en)

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

const THUMB_GRID_COLS = 2
const THUMB_GRID_GAP = 10
const THUMB_GRID_PAD = 10
const THUMB_WINDOW_OVERSCAN_PAGES = 8
const EMPTY_HIGHLIGHT_COLORS: string[] = []

const PdfThumbTile = memo(function PdfThumbTile({
  pageNumber,
  thumbEpoch,
  thumbCache,
  active,
  bookmarked,
  highlightColors,
  onRegisterTile,
  onSelect,
}: {
  pageNumber: number
  thumbEpoch: number
  thumbCache: PdfThumbCache
  active: boolean
  bookmarked: boolean
  highlightColors: string[]
  onRegisterTile: (
    pageNumber: number,
    el: HTMLButtonElement | null,
    onUrlReady: ((url: string) => void) | null,
  ) => void
  onSelect: (pageNumber: number) => void
}) {
  const [localUrl, setLocalUrl] = useState<string | undefined>(() => thumbCache.get(pageNumber))

  useEffect(() => {
    setLocalUrl(thumbCache.get(pageNumber))
  }, [pageNumber, thumbEpoch, thumbCache])

  const bindTileRef = useCallback(
    (el: HTMLButtonElement | null) => {
      onRegisterTile(pageNumber, el, el ? setLocalUrl : null)
    },
    [onRegisterTile, pageNumber],
  )

  return (
    <button
      ref={bindTileRef}
      type="button"
      data-pdf-thumb={pageNumber}
      className={`nsp-thumb-tile${active ? ' is-active' : ''}`}
      onClick={() => onSelect(pageNumber)}
    >
      <div className="nsp-thumb-preview">
        {localUrl ? (
          <img src={localUrl} alt={lt(`Page ${pageNumber}`, `第 ${pageNumber} 页`)} draggable={false} />
        ) : (
          <span className="nsp-thumb-placeholder">{pageNumber}</span>
        )}
        {bookmarked && (
          <span className="nsp-thumb-bookmark" aria-label={lt('Bookmarked', '已加书签')}>
            <Bookmark size={10} fill="currentColor" />
          </span>
        )}
      </div>
      <div className="nsp-thumb-foot">
        <span className="nsp-thumb-num">{pageNumber}</span>
        {highlightColors.length > 0 && (
          <span className="nsp-thumb-dots" aria-hidden="true">
            {highlightColors.slice(0, 4).map((hex, i) => (
              <i key={`${hex}-${i}`} style={{ background: hex }} />
            ))}
          </span>
        )}
      </div>
    </button>
  )
})

export const PdfThumbnailGrid = memo(function PdfThumbnailGrid({
  pageCount,
  pdf,
  rotation,
  thumbEpoch,
  thumbCache,
  currentPage,
  bookmarkedPages,
  pageHighlightColors,
  isMainScrollingRef,
  subscribeMainPdfScroll,
  onSelectPage,
}: {
  pageCount: number
  pdf: PDFDocumentProxy | null
  rotation: number
  thumbEpoch: number
  thumbCache: PdfThumbCache
  currentPage: number
  bookmarkedPages: Set<number>
  pageHighlightColors: Map<number, string[]>
  isMainScrollingRef: { readonly current: boolean }
  subscribeMainPdfScroll: (listener: (scrolling: boolean) => void) => () => void
  onSelectPage: (pageNumber: number) => void
}) {
  const gridRef = useRef<HTMLDivElement | null>(null)
  const scrollRafRef = useRef<number>(0)
  const initialScrolledRef = useRef(false)
  const [gridMetrics, setGridMetrics] = useState({ width: 260, height: 520, scrollTop: 0 })
  const [measuredTileHeight, setMeasuredTileHeight] = useState<number>(0)

  const currentPageRef = useRef(currentPage)
  currentPageRef.current = currentPage

  const colWidth = Math.max(
    88,
    (Math.max(200, gridMetrics.width) - THUMB_GRID_PAD * 2 - THUMB_GRID_GAP) / THUMB_GRID_COLS,
  )
  const estimatedTileHeight = Math.round((colWidth * 4) / 3 + 36)
  const tileHeight = measuredTileHeight > 60 ? measuredTileHeight : estimatedTileHeight
  const rowPitch = tileHeight + THUMB_GRID_GAP
  const totalRows = Math.ceil(Math.max(0, pageCount) / THUMB_GRID_COLS)

  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    const syncSize = () => {
      const w = grid.clientWidth || 260
      const h = grid.clientHeight || 520
      const st = grid.scrollTop
      setGridMetrics((prev) =>
        Math.abs(prev.width - w) < 1 && Math.abs(prev.height - h) < 1 && Math.abs(prev.scrollTop - st) < 1
          ? prev
          : { width: w, height: h, scrollTop: st },
      )
      const firstTile = grid.querySelector<HTMLElement>('.nsp-thumb-tile')
      if (firstTile && firstTile.offsetHeight > 60) {
        const th = Math.round(firstTile.offsetHeight)
        setMeasuredTileHeight((prev) => (Math.abs(prev - th) >= 2 ? th : prev))
      }
    }
    syncSize()
    if (!initialScrolledRef.current && currentPageRef.current > 4 && pageCount > 12) {
      initialScrolledRef.current = true
      const targetRow = Math.floor((currentPageRef.current - 1) / THUMB_GRID_COLS)
      const targetTop = Math.max(0, THUMB_GRID_PAD + targetRow * rowPitch - Math.max(120, grid.clientHeight * 0.25))
      grid.scrollTop = targetTop
      setGridMetrics((prev) => ({ ...prev, scrollTop: grid.scrollTop }))
    }
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(syncSize)
      ro.observe(grid)
      return () => ro.disconnect()
    }
    return undefined
  }, [pageCount, rowPitch])

  useEffect(
    () => () => {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current)
    },
    [],
  )

  const handleGridScroll = useCallback(() => {
    if (scrollRafRef.current) return
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0
      const grid = gridRef.current
      if (!grid) return
      const st = grid.scrollTop
      setGridMetrics((prev) => (Math.abs(prev.scrollTop - st) < 2 ? prev : { ...prev, scrollTop: st }))
    })
  }, [])

  // Window calculation: visible range ± 8 pages (snapped to 2-column rows)
  const { startPage, endPage, topSpacerPx, bottomSpacerPx } = useMemo(() => {
    if (pageCount <= 0) {
      return { startPage: 1, endPage: 0, topSpacerPx: 0, bottomSpacerPx: 0 }
    }
    if (pageCount <= 24) {
      return { startPage: 1, endPage: pageCount, topSpacerPx: 0, bottomSpacerPx: 0 }
    }
    const viewTop = Math.max(0, gridMetrics.scrollTop - THUMB_GRID_PAD)
    const viewBottom = viewTop + Math.max(320, gridMetrics.height)
    const firstVisRow = clamp(Math.floor(viewTop / rowPitch), 0, Math.max(0, totalRows - 1))
    const lastVisRow = clamp(Math.floor(viewBottom / rowPitch), firstVisRow, Math.max(0, totalRows - 1))
    const visStartPage = firstVisRow * THUMB_GRID_COLS + 1
    const visEndPage = Math.min(pageCount, (lastVisRow + 1) * THUMB_GRID_COLS)

    const startRow = clamp(
      Math.floor((visStartPage - 1 - THUMB_WINDOW_OVERSCAN_PAGES) / THUMB_GRID_COLS),
      0,
      Math.max(0, totalRows - 1),
    )
    const endRow = clamp(
      Math.floor((Math.min(pageCount, visEndPage + THUMB_WINDOW_OVERSCAN_PAGES) - 1) / THUMB_GRID_COLS),
      startRow,
      Math.max(0, totalRows - 1),
    )
    const sPage = startRow * THUMB_GRID_COLS + 1
    const ePage = Math.min(pageCount, (endRow + 1) * THUMB_GRID_COLS)
    const topPx = startRow > 0 ? Math.max(0, startRow * rowPitch - THUMB_GRID_GAP) : 0
    const trailingRows = Math.max(0, totalRows - 1 - endRow)
    const bottomPx = trailingRows > 0 ? Math.max(0, trailingRows * rowPitch - THUMB_GRID_GAP) : 0
    return { startPage: sPage, endPage: ePage, topSpacerPx: topPx, bottomSpacerPx: bottomPx }
  }, [gridMetrics.height, gridMetrics.scrollTop, pageCount, rowPitch, totalRows])

  // Single shared IntersectionObserver + single-concurrency rasterizer paused during main PDF scroll
  const tileElsRef = useRef<Map<number, HTMLButtonElement>>(new Map())
  const tileSettersRef = useRef<Map<number, (url: string) => void>>(new Map())
  const elToPageRef = useRef<WeakMap<Element, number>>(new WeakMap())
  const sharedIoRef = useRef<IntersectionObserver | null>(null)
  const intersectingPagesRef = useRef<Set<number>>(new Set())
  const pumpRef = useRef<() => void>(() => {})

  useEffect(() => {
    const grid = gridRef.current
    if (!grid || !pdf || pageCount <= 0) return
    let disposed = false
    let inFlightPage: number | null = null
    let activeRenderTask: any = null
    let nextTickRaf = 0
    intersectingPagesRef.current.clear()

    const pump = () => {
      if (disposed || inFlightPage !== null || isMainScrollingRef.current || !pdf) return
      let targetPage: number | null = null
      let bestDist = Infinity
      const anchor = currentPageRef.current
      for (const pg of intersectingPagesRef.current) {
        if (thumbCache.has(pg)) {
          const hit = thumbCache.get(pg)
          if (hit) tileSettersRef.current.get(pg)?.(hit)
          intersectingPagesRef.current.delete(pg)
          continue
        }
        const d = Math.abs(pg - anchor)
        if (d < bestDist) {
          bestDist = d
          targetPage = pg
        }
      }
      if (targetPage === null) return

      const pageNum = targetPage
      inFlightPage = pageNum
      void (async () => {
        let canvas: HTMLCanvasElement | null = null
        try {
          const p = await pdf.getPage(pageNum)
          if (disposed) return
          const base = p.getViewport({ scale: 1, rotation })
          const scale = Math.min(0.32, Math.max(0.16, 136 / Math.max(1, base.width)))
          const vp = p.getViewport({ scale, rotation })
          canvas = document.createElement('canvas')
          canvas.width = Math.max(1, Math.round(vp.width))
          canvas.height = Math.max(1, Math.round(vp.height))
          activeRenderTask = p.render({ canvas, viewport: vp })
          await activeRenderTask.promise
          activeRenderTask = null
          if (disposed) {
            releaseCanvas(canvas)
            return
          }
          const { url, isObjectUrl } = await canvasToThumbUrl(canvas, 0.72)
          releaseCanvas(canvas)
          canvas = null
          if (!disposed) {
            thumbCache.set(pageNum, url, isObjectUrl)
            intersectingPagesRef.current.delete(pageNum)
            tileSettersRef.current.get(pageNum)?.(url)
          } else if (isObjectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(url)
          }
        } catch {
          releaseCanvas(canvas)
          intersectingPagesRef.current.delete(pageNum)
        } finally {
          activeRenderTask = null
          inFlightPage = null
          if (!disposed && !isMainScrollingRef.current && intersectingPagesRef.current.size > 0) {
            nextTickRaf = requestAnimationFrame(() => {
              nextTickRaf = 0
              pump()
            })
          }
        }
      })()
    }

    pumpRef.current = pump

    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(
        (entries) => {
          if (disposed) return
          let anyAdded = false
          for (const entry of entries) {
            const pg = elToPageRef.current.get(entry.target)
            if (!pg) continue
            if (entry.isIntersecting) {
              if (!thumbCache.has(pg)) {
                intersectingPagesRef.current.add(pg)
                anyAdded = true
              } else {
                const cached = thumbCache.get(pg)
                if (cached) tileSettersRef.current.get(pg)?.(cached)
              }
            } else {
              intersectingPagesRef.current.delete(pg)
            }
          }
          if (anyAdded) pump()
        },
        { root: grid, rootMargin: '140px 0px' },
      )
      sharedIoRef.current = io
      for (const [pg, el] of tileElsRef.current.entries()) {
        elToPageRef.current.set(el, pg)
        io.observe(el)
      }
    } else {
      for (const pg of tileElsRef.current.keys()) {
        if (!thumbCache.has(pg)) intersectingPagesRef.current.add(pg)
      }
      pump()
    }

    const unsubScroll = subscribeMainPdfScroll((scrolling) => {
      if (!scrolling && !disposed) {
        pump()
      }
    })

    return () => {
      disposed = true
      pumpRef.current = () => {}
      unsubScroll()
      if (nextTickRaf) cancelAnimationFrame(nextTickRaf)
      try {
        activeRenderTask?.cancel()
      } catch {
        /* ignore */
      }
      io?.disconnect()
      if (sharedIoRef.current === io) sharedIoRef.current = null
    }
  }, [isMainScrollingRef, pageCount, pdf, rotation, subscribeMainPdfScroll, thumbCache, thumbEpoch])

  const handleRegisterTile = useCallback(
    (pageNum: number, el: HTMLButtonElement | null, onUrlReady: ((url: string) => void) | null) => {
      const prevEl = tileElsRef.current.get(pageNum)
      if (prevEl && prevEl !== el) {
        sharedIoRef.current?.unobserve(prevEl)
        tileElsRef.current.delete(pageNum)
        intersectingPagesRef.current.delete(pageNum)
      }
      if (onUrlReady) {
        tileSettersRef.current.set(pageNum, onUrlReady)
      } else {
        tileSettersRef.current.delete(pageNum)
      }
      if (el) {
        tileElsRef.current.set(pageNum, el)
        elToPageRef.current.set(el, pageNum)
        if (sharedIoRef.current) {
          sharedIoRef.current.observe(el)
        } else if (!thumbCache.has(pageNum)) {
          intersectingPagesRef.current.add(pageNum)
          pumpRef.current()
        }
      }
    },
    [thumbCache],
  )

  const pageNumbers = useMemo(() => {
    const out: number[] = []
    for (let p = startPage; p <= endPage; p += 1) out.push(p)
    return out
  }, [startPage, endPage])

  return (
    <div
      ref={gridRef}
      className="nsp-thumb-grid"
      data-pdf-thumb-grid="true"
      onScroll={handleGridScroll}
    >
      {topSpacerPx > 0 && <div className="nsp-thumb-spacer" style={{ height: topSpacerPx }} aria-hidden="true" />}
      {pageNumbers.map((pageNum) => (
        <PdfThumbTile
          key={pageNum}
          pageNumber={pageNum}
          thumbEpoch={thumbEpoch}
          thumbCache={thumbCache}
          active={pageNum === currentPage}
          bookmarked={bookmarkedPages.has(pageNum)}
          highlightColors={pageHighlightColors.get(pageNum) ?? EMPTY_HIGHLIGHT_COLORS}
          onRegisterTile={handleRegisterTile}
          onSelect={onSelectPage}
        />
      ))}
      {bottomSpacerPx > 0 && <div className="nsp-thumb-spacer" style={{ height: bottomSpacerPx }} aria-hidden="true" />}
    </div>
  )
})
