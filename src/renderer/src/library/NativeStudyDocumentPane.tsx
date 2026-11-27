import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import {
  BookOpen,
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Columns2,
  Copy,
  Crop,
  Eye,
  EyeOff,
  FlaskConical,
  GitMerge,
  Hand,
  Highlighter,
  LayoutGrid,
  ListTree,
  MessageSquareText,
  MoreHorizontal,
  NotebookText,
  Palette,
  PenTool,
  Pin,
  Plus,
  RotateCw,
  Sparkles,
  Square,
  Strikethrough,
  Trash2,
  Underline,
  Undo2,
  Zap,
} from 'lucide-react'
import type { LibraryAgentAction, LibraryAgentWriteBackTarget } from '../../../shared/library-agent'
import { api } from '../api'
import { pushEntityToMission } from '../chat/saveToMission'
import { motionAllowed } from '../chat/surfaceMotion'
import { getRootZoomScale, sliceUtf16Safe } from './mindmapLayout'
import { Icon } from '../components/Icon'
import { interfaceLanguage, useI18n } from '../i18n'
import { InlineAskAgentPanel, type BotEmployee } from './LibraryBotBridge'
import {
  MN_COLOR_HEX,
  MN_QUICK_COLORS,
  type AnnotationStyleKind,
  type QuickExcerptColor,
  buildReaderAssetUrl,
  hasVisibleOverlay,
  isLibrarySurfaceActive,
  libraryPortalRoot,
  localizedColorLabel,
  observeLibrarySurfaceDeactivation,
  resolveStudyColorHex,
  withHexAlpha,
} from './studyHelpers'
import { PdfThumbCache, canvasToThumbUrl, DEFAULT_MAX_THUMB_ENTRIES } from './pdfThumbCache'
import {
  applyPdfTextLayerSearchHighlights,
  applyPdfTextLayerTraceHighlight,
  clearPdfTextLayerTraceHighlights,
} from './pdfTextSearch'
import type { CoReadingAnchor } from './CoReadingCompanionPane'

export type ExcerptDraft = {
  text: string
  color: QuickExcerptColor
  annotationStyle?: AnnotationStyleKind
  parentId?: string | null
  note?: string
  cloze?: boolean
  sourceAnchor?: { x: number; y: number }
  locator: { page?: number; section?: number }
  selection?: {
    rects?: Array<{ page: number; x: number; y: number; width: number; height: number }>
    start?: number
    end?: number
  }
}

export type HighlightOverlayItem = {
  cardId: string
  color: string
  style?: AnnotationStyleKind
  visible?: boolean
  title?: string
  note?: string
  aiSummary?: string
  text?: string
  page?: number
  section?: number
  start?: number
  end?: number
  rects?: Array<{ page: number; x: number; y: number; width: number; height: number }>
}

type ReaderPaperTheme = 'original' | 'sepia' | 'green' | 'night'
type ReaderPageLayout = 'single' | 'double'
type ReaderFitMode = 'width' | 'page'
type DocDrawerTab = 'toc' | 'thumbs' | 'bookmarks' | 'notes'
type ReaderBookmark = { id?: string; page: number; label: string; createdAt: number }

type ReaderDisplayPrefs = {
  paperTheme: ReaderPaperTheme
  pageLayout: ReaderPageLayout
  showHighlights: boolean
  showMarginNotes: boolean
  excerptColor: QuickExcerptColor
  excerptStyle: AnnotationStyleKind
}

const READER_DISPLAY_PREFS_KEY = 'aexus.reader.display.v1'
const READER_BOOKMARKS_KEY = 'aexus.reader.bookmarks.v1'
const READER_INK_KEY = 'aexus.reader.ink.v1'

type InkStroke = {
  id: string
  color: string
  width: number
  points: Array<[number, number]>
}

const INK_COLORS = [
  { hex: '#ef4444', en: 'Crimson', zh: '朱红' },
  { hex: '#2563eb', en: 'Cobalt', zh: '钴蓝' },
  { hex: '#16a34a', en: 'Emerald', zh: '翠绿' },
  { hex: '#f59e0b', en: 'Amber', zh: '琥珀' },
] as const

function readLegacyDocInk(docId: string): Record<number, InkStroke[]> {
  if (!docId) return {}
  try {
    const raw = localStorage.getItem(READER_INK_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, Record<string, InkStroke[]>>
    const entry = parsed?.[docId]
    if (!entry || typeof entry !== 'object') return {}
    const result: Record<number, InkStroke[]> = {}
    for (const [k, v] of Object.entries(entry)) {
      const p = Number(k)
      if (Number.isInteger(p) && p >= 1 && Array.isArray(v) && v.length > 0) {
        result[p] = v.filter((s) => s && Array.isArray(s.points) && s.points.length >= 2)
      }
    }
    return result
  } catch {
    return {}
  }
}

function clearLegacyDocInk(docId: string): void {
  if (!docId) return
  try {
    const raw = localStorage.getItem(READER_INK_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, Record<string, InkStroke[]>>
    if (!parsed || typeof parsed !== 'object' || !(docId in parsed)) return
    delete parsed[docId]
    if (Object.keys(parsed).length === 0) localStorage.removeItem(READER_INK_KEY)
    else localStorage.setItem(READER_INK_KEY, JSON.stringify(parsed))
  } catch {
    /* ignore storage failures */
  }
}

function normalizeCoreInk(raw: unknown): Record<number, InkStroke[]> {
  const byPage = (raw as { strokesByPage?: Record<string, unknown[]> } | null)?.strokesByPage
  if (!byPage || typeof byPage !== 'object') return {}
  const result: Record<number, InkStroke[]> = {}
  for (const [k, list] of Object.entries(byPage)) {
    const pageNum = Number(k)
    if (!Number.isInteger(pageNum) || pageNum < 1 || !Array.isArray(list) || !list.length) continue
    const strokes: InkStroke[] = []
    for (const item of list as Array<Record<string, unknown>>) {
      if (!item || !Array.isArray(item.points) || item.points.length < 2) continue
      strokes.push({
        id: String(item.id || `ink_${strokes.length}`),
        color: typeof item.color === 'string' && item.color ? item.color : INK_COLORS[0].hex,
        width: typeof item.width === 'number' && Number.isFinite(item.width) ? item.width : 2.4,
        points: item.points as Array<[number, number]>,
      })
    }
    if (strokes.length) result[pageNum] = strokes
  }
  return result
}

function strokeToSvgPath(points: Array<[number, number]>): string {
  if (points.length < 2) return ''
  let d = `M ${(points[0][0] * 1000).toFixed(1)} ${(points[0][1] * 1000).toFixed(1)}`
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]
    const cur = points[i]
    const mx = ((prev[0] + cur[0]) * 500).toFixed(1)
    const my = ((prev[1] + cur[1]) * 500).toFixed(1)
    d += ` Q ${(prev[0] * 1000).toFixed(1)} ${(prev[1] * 1000).toFixed(1)}, ${mx} ${my}`
  }
  const last = points[points.length - 1]
  d += ` L ${(last[0] * 1000).toFixed(1)} ${(last[1] * 1000).toFixed(1)}`
  return d
}

function loadReaderDisplayPrefs(): ReaderDisplayPrefs {
  const defaults: ReaderDisplayPrefs = {
    paperTheme: 'original',
    pageLayout: 'single',
    showHighlights: true,
    showMarginNotes: true,
    excerptColor: 'yellow',
    excerptStyle: 'highlight',
  }
  try {
    const raw = localStorage.getItem(READER_DISPLAY_PREFS_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<ReaderDisplayPrefs>
    const paperTheme: ReaderPaperTheme =
      parsed.paperTheme === 'sepia' || parsed.paperTheme === 'green' || parsed.paperTheme === 'night'
        ? parsed.paperTheme
        : 'original'
    const pageLayout: ReaderPageLayout = parsed.pageLayout === 'double' ? 'double' : 'single'
    const excerptColor: QuickExcerptColor =
      typeof parsed.excerptColor === 'string' &&
      (MN_QUICK_COLORS as readonly string[]).includes(parsed.excerptColor)
        ? (parsed.excerptColor as QuickExcerptColor)
        : 'yellow'
    const excerptStyle: AnnotationStyleKind =
      parsed.excerptStyle === 'underline' ||
      parsed.excerptStyle === 'strike' ||
      parsed.excerptStyle === 'box'
        ? parsed.excerptStyle
        : 'highlight'
    return {
      paperTheme,
      pageLayout,
      showHighlights: parsed.showHighlights !== false,
      showMarginNotes: parsed.showMarginNotes !== false,
      excerptColor,
      excerptStyle,
    }
  } catch {
    return defaults
  }
}

function saveReaderDisplayPrefs(patch: Partial<ReaderDisplayPrefs>): void {
  try {
    const next = { ...loadReaderDisplayPrefs(), ...patch }
    localStorage.setItem(READER_DISPLAY_PREFS_KEY, JSON.stringify(next))
  } catch {
    /* ignore storage failures */
  }
}

function readLegacyDocBookmarks(docId: string): ReaderBookmark[] {
  if (!docId) return []
  try {
    const raw = localStorage.getItem(READER_BOOKMARKS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as Record<string, ReaderBookmark[]>
    const list = parsed?.[docId]
    if (!Array.isArray(list)) return []
    return list
      .filter((b) => b && Number.isFinite(b.page) && b.page >= 1)
      .sort((a, b) => a.page - b.page)
  } catch {
    return []
  }
}

function clearLegacyDocBookmarks(docId: string): void {
  if (!docId) return
  try {
    const raw = localStorage.getItem(READER_BOOKMARKS_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, ReaderBookmark[]>
    if (!parsed || typeof parsed !== 'object' || !(docId in parsed)) return
    delete parsed[docId]
    if (Object.keys(parsed).length === 0) localStorage.removeItem(READER_BOOKMARKS_KEY)
    else localStorage.setItem(READER_BOOKMARKS_KEY, JSON.stringify(parsed))
  } catch {
    /* ignore storage failures */
  }
}

function normalizeCoreBookmarks(raw: unknown): ReaderBookmark[] {
  const list = (raw as { bookmarks?: Array<Record<string, unknown>> } | null)?.bookmarks
  if (!Array.isArray(list)) return []
  const result: ReaderBookmark[] = []
  for (const item of list) {
    if (!item || item.deletedAt) continue
    const locator = item.locator as { page?: unknown } | undefined
    const page = Number(locator?.page)
    if (!Number.isInteger(page) || page < 1) continue
    result.push({
      id: typeof item.id === 'string' ? item.id : undefined,
      page,
      label: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : lt(`Page ${page}`, `第 ${page} 页`),
      createdAt: 0,
    })
  }
  return result.sort((a, b) => a.page - b.page)
}

type NormalizedRect = { page: number; x: number; y: number; width: number; height: number }
type ExcerptColor = ExcerptDraft['color']
type PdfModule = typeof import('pdfjs-dist')
type PdfLoadingTask = ReturnType<PdfModule['getDocument']>
type TocNode = {
  id?: string
  parentId?: string | null
  title?: string
  unresolved?: boolean
  locator?: { page?: number; section?: number }
  children?: TocNode[]
}
type TocResult = { toc?: TocNode[] }
type SearchMatch = { locator?: { page?: number; section?: number }; excerpt?: string }
type SearchResult = { matches?: SearchMatch[] }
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

type ContentResult = { html?: string; text?: string }

type PendingSelection = {
  text: string
  /** Optional text scraped from overlapping spans inside a visual marquee box (used for AI Co-Reading without overriding image-card semantics). */
  aiContextText?: string
  snapshotDataUrl?: string
  locator: ExcerptDraft['locator']
  selection: NonNullable<ExcerptDraft['selection']>
  anchor: { centerX: number; top: number; bottom: number }
}

type CachedPageEntry = {
  zoom: number
  rotation: number
  canvas: HTMLCanvasElement
  textHostClone: HTMLDivElement
}

const EXCERPT_COLORS: ExcerptColor[] = [...MN_QUICK_COLORS]
const COLOR_HEX: Record<string, string> = MN_COLOR_HEX
const MIN_PDF_ZOOM = 0.4
const MAX_PDF_ZOOM = 3.5
const MIN_IMAGE_ZOOM = 0.35
const MAX_IMAGE_ZOOM = 4.0
const MIN_FLOW_SCALE = 0.75
const MAX_FLOW_SCALE = 2.0

const RANGE_CHUNK_BYTES = 262144 // 256 KiB
const PDF_PAGE_GAP = 14
const PDF_PAD_VERTICAL = 18
const WINDOW_OVERSCAN = 3
const MAX_CACHED_CANVASES = 14
const MAX_CONCURRENT_RENDERS = 2
const MAX_RETAINED_PDF_SESSIONS = 2

type RetainedPdfSession = {
  pdfjsLib: PdfModule
  pdf: PDFDocumentProxy
  baseSize: { width: number; height: number }
  pageSizes: Map<number, { width: number; height: number }>
  pageCache: Map<number, CachedPageEntry>
  lastPage: number
  destroy: () => void
}

const retainedPdfSessions = new Map<string, RetainedPdfSession>()

function parkRetainedPdfSession(key: string, session: RetainedPdfSession) {
  if (retainedPdfSessions.has(key)) retainedPdfSessions.delete(key)
  retainedPdfSessions.set(key, session)
  while (retainedPdfSessions.size > MAX_RETAINED_PDF_SESSIONS) {
    const oldestKey = retainedPdfSessions.keys().next().value!
    const oldest = retainedPdfSessions.get(oldestKey)
    retainedPdfSessions.delete(oldestKey)
    oldest?.destroy()
  }
}

export function clearRetainedPdfSessions(): void {
  for (const session of retainedPdfSessions.values()) {
    try {
      session.destroy()
    } catch {
      /* ignore teardown errors */
    }
  }
  retainedPdfSessions.clear()
}

function highlightColor(color: string): string {
  return resolveStudyColorHex(color)
}

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en)

function withRangeParam(url: string, start: number, endInclusive: number): string {
  return `${url}${url.includes('?') ? '&' : '?'}range=${start}-${endInclusive}`
}

function parseTotalBytesFromHeaders(headers: Headers): number | null {
  const explicit = headers.get('x-total-bytes')
  if (explicit) {
    const parsed = Number.parseInt(explicit, 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  const contentRange = headers.get('content-range')
  if (contentRange) {
    const match = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange)
    if (match) {
      const parsed = Number.parseInt(match[1], 10)
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
  }
  const contentLen = headers.get('content-length')
  if (contentLen) {
    const parsed = Number.parseInt(contentLen, 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

async function openPdfLoadingTask(
  pdfjsLib: PdfModule,
  assetUrl: string,
  signal: AbortSignal,
): Promise<{ task: PdfLoadingTask; cleanup: () => void }> {
  const credentials: RequestCredentials = api.mode === 'web' ? 'include' : 'same-origin'
  const firstEnd = RANGE_CHUNK_BYTES - 1
  const probe = await fetch(withRangeParam(assetUrl, 0, firstEnd), {
    headers: { Range: `bytes=0-${firstEnd}` },
    credentials,
    signal,
  })
  if (!probe.ok) {
    throw new Error(lt(`Failed to load PDF (${probe.status})`, `加载 PDF 失败 (${probe.status})`))
  }
  const firstBytes = new Uint8Array(await probe.arrayBuffer())
  const totalBytes = parseTotalBytesFromHeaders(probe.headers) ?? firstBytes.byteLength

  // Small PDFs (<= 256 KiB) or full 200 responses are already completely in memory.
  if (probe.status === 200 || totalBytes <= firstBytes.byteLength) {
    const task = pdfjsLib.getDocument({
      data: firstBytes,
      isEvalSupported: false,
    })
    return {
      task,
      cleanup: () => {
        void task.destroy().catch(() => {})
      },
    }
  }

  // Custom PDFDataRangeTransport bypasses pdf.js's /^https?:/i check so custom
  // Electron schemes (`agents-media://reader/`) and Web (`/api/reader-asset/`)
  // both stream 256 KiB slices on demand instead of buffering 50–100 MB upfront.
  class ReaderRangeTransport extends pdfjsLib.PDFDataRangeTransport {
    private controllers = new Set<AbortController>()
    private aborted = false

    constructor() {
      super(totalBytes, firstBytes, false)
    }

    override requestDataRange(begin: number, end: number): void {
      if (this.aborted || signal.aborted) return
      const endInclusive = Math.max(begin, Math.min(totalBytes - 1, end - 1))
      const fetchRange = async (attempt: number): Promise<void> => {
        if (this.aborted || signal.aborted) return
        const controller = new AbortController()
        this.controllers.add(controller)
        try {
          const res = await fetch(withRangeParam(assetUrl, begin, endInclusive), {
            headers: { Range: `bytes=${begin}-${endInclusive}` },
            credentials,
            signal: controller.signal,
          })
          if (!res.ok) throw new Error(lt(`Range HTTP ${res.status}`, `分段加载失败 HTTP ${res.status}`))
          const buf = await res.arrayBuffer()
          if (this.aborted || controller.signal.aborted || signal.aborted) return
          this.onDataRange(begin, new Uint8Array(buf))
        } catch {
          if (!this.aborted && !signal.aborted && attempt < 1) {
            await fetchRange(attempt + 1)
          }
        } finally {
          this.controllers.delete(controller)
        }
      }
      void fetchRange(0)
    }

    override abort(): void {
      this.aborted = true
      for (const c of this.controllers) c.abort()
      this.controllers.clear()
    }
  }

  const transport = new ReaderRangeTransport()
  const task = pdfjsLib.getDocument({
    range: transport,
    length: totalBytes,
    rangeChunkSize: RANGE_CHUNK_BYTES,
    disableAutoFetch: true,
    disableStream: true,
    isEvalSupported: false,
  })
  return {
    task,
    cleanup: () => {
      transport.abort()
      void task.destroy().catch(() => {})
    },
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** O(log N) binary search mapping a vertical scroll coordinate to 1-based page number. */
function pageAtOffset(offsets: Float64Array, pageCount: number, y: number): number {
  if (pageCount <= 1 || y <= offsets[1]) return 1
  if (y >= offsets[pageCount - 1]) return pageCount
  let low = 1
  let high = pageCount
  while (low < high) {
    const mid = (low + high) >>> 1
    if (y < offsets[mid]) {
      high = mid
    } else {
      low = mid + 1
    }
  }
  return clamp(low, 1, pageCount)
}

function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return
  canvas.width = 0
  canvas.height = 0
}

function selectionAnchor(range: Range): PendingSelection['anchor'] {
  const box = range.getBoundingClientRect()
  const first = range.getClientRects()[0]
  const top = box.height ? box.top : first ? first.top : 0
  const bottom = box.height ? box.bottom : first ? first.bottom : 0
  const centerX = box.width ? box.left + box.width / 2 : first ? first.left + first.width / 2 : 0
  return { centerX, top, bottom }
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

const PdfThumbnailGrid = memo(function PdfThumbnailGrid({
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
      // Pick closest intersecting uncached page to currentPage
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

export const NativeStudyDocumentPane = memo(function NativeStudyDocumentPane(props: {
  active?: boolean
  workspace?: string
  studySetId?: string
  document: any
  highlights?: HighlightOverlayItem[]
  activeCardId?: string | null
  selectedCardForMerge?: { id: string; title?: string; canAppendExcerpt: boolean } | null
  jumpTarget?: {
    page?: number
    pageOffset?: number
    section?: number
    quote?: string
    cardId?: string
    seq: number
  } | null
  onSelectHighlight?: (cardId: string) => void
  onCreateExcerpt?: (draft: ExcerptDraft) => Promise<void> | void
  onAppendExcerpt?: (draft: ExcerptDraft, targetCardId: string) => Promise<void> | void
  onUpdateHighlightCard?: (
    cardId: string,
    patch: { color?: string; style?: AnnotationStyleKind },
  ) => Promise<void> | void
  onRemoveHighlightCard?: (cardId: string) => Promise<void> | void
  onImportTocToMap?: () => Promise<void> | void
  onReadProgress?: (progress: number, scrollable: boolean) => void
  onContentStats?: (stats: { words: number; lines: number; chars: number } | null) => void
  employees?: BotEmployee[]
  busyEmployeeIds?: Set<string>
  onAskAgentOnSelection?: (
    draft: ExcerptDraft,
    opts: {
      employeeId: string
      action: LibraryAgentAction
      target: LibraryAgentWriteBackTarget
      prompt?: string
    },
  ) => Promise<void> | void
  onAskAgentOnHighlight?: (cardId: string, anchorRect: DOMRect) => void
  onOpenAiGuide?: (opts?: { chapterTitle?: string; page?: number; anchorRect?: DOMRect }) => void
  onOpenCoReading?: (anchor: CoReadingAnchor, mode?: 'pdf.explain' | 'pdf.reproduce') => void
}) {
  const {
    active = true,
    workspace,
    studySetId,
    document: doc,
    highlights,
    activeCardId,
    selectedCardForMerge,
    jumpTarget,
    onSelectHighlight,
    onCreateExcerpt,
    onAppendExcerpt,
    onUpdateHighlightCard,
    onRemoveHighlightCard,
    onImportTocToMap,
    onReadProgress,
    onContentStats,
    employees = [],
    busyEmployeeIds,
    onAskAgentOnSelection,
    onAskAgentOnHighlight,
    onOpenAiGuide,
    onOpenCoReading,
  } = props
  const { language } = useI18n()

  const documentId = typeof doc?.id === 'string' ? doc.id : ''
  const documentIdRef = useRef<string>(documentId)
  useLayoutEffect(() => {
    documentIdRef.current = documentId
  }, [documentId])
  const documentPath = typeof doc?.path === 'string' ? doc.path : ''
  const documentFormat = typeof doc?.format === 'string' ? doc.format : ''
  const documentKind = typeof doc?.kind === 'string' ? doc.kind : ''
  const documentVersion = typeof doc?.sourceVersion === 'string' ? doc.sourceVersion : ''
  const originalAsset = typeof doc?.originalAsset === 'string' && doc.originalAsset
    ? doc.originalAsset
    : documentId ? 'original/' + documentId : ''

  const isPdf = documentFormat === 'pdf' || documentKind === 'pdf' || /\.pdf$/i.test(documentPath)
  const isImage = documentKind === 'image' || /\.(png|jpe?g|webp|gif|svg)$/i.test(documentPath)
  const isMedia = documentKind === 'audio' || documentKind === 'video' || /\.(mp3|wav|m4a|flac|ogg|aac|mp4|webm|mov|m4v)$/i.test(documentPath)
  const mediaKind: 'audio' | 'video' = documentKind === 'audio' || /\.(mp3|wav|m4a|flac|ogg|aac)$/i.test(documentPath) ? 'audio' : 'video'
  const isFlow = !isPdf && !isImage && !isMedia && Boolean(documentId)
  const isPlainText = documentFormat === 'txt' || /\.txt$/i.test(documentPath)

  const sectionCount = Math.max(
    1,
    Number(doc?.sectionCount) || (Array.isArray(doc?.sections) ? doc.sections.length : 1),
  )

  const activeHighlight = activeCardId ? (highlights ?? []).find((item) => item.cardId === activeCardId) : undefined
  const activeHighlightPage = activeHighlight?.page ?? activeHighlight?.rects?.[0]?.page

  const highlightsByPage = useMemo(() => {
    const map = new Map<number, Array<{ item: HighlightOverlayItem; rect: NormalizedRect }>>()
    for (const item of highlights ?? []) {
      if (item.visible === false) continue
      for (const rect of item.rects ?? []) {
        if (!Number.isFinite(rect.page)) continue
        const bucket = map.get(rect.page)
        if (bucket) bucket.push({ item, rect })
        else map.set(rect.page, [{ item, rect }])
      }
    }
    return map
  }, [highlights])

  const rootRef = useRef<HTMLDivElement | null>(null)
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const pagesRef = useRef<HTMLDivElement | null>(null)
  const imageScrollRef = useRef<HTMLDivElement | null>(null)
  const flowContentRef = useRef<HTMLDivElement | null>(null)
  const flowScrollRef = useRef<HTMLDivElement | null>(null)
  const zoomPctRef = useRef<HTMLButtonElement | null>(null)
  const pinchCommitAnchorRef = useRef<{
    contentX: number
    contentY: number
    viewX: number
    viewY: number
    oldZoom: number
    newZoom: number
  } | null>(null)

  const pdfRef = useRef<PDFDocumentProxy | null>(null)
  const pdfjsRef = useRef<PdfModule | null>(null)
  const epochRef = useRef(0)
  const scrollFrameRef = useRef(0)
  const flowScrollFrameRef = useRef(0)
  const currentPageRef = useRef(1)
  const lastSavedPageRef = useRef<number>(1)
  const needsInitialScrollRef = useRef(false)
  const searchHitRefs = useRef<Array<HTMLButtonElement | null>>([])
  const renderTasksRef = useRef<Map<number, any>>(new Map())
  const pageCacheRef = useRef<Map<number, CachedPageEntry>>(new Map())
  const pageShellRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const scheduleRenderRef = useRef<() => void>(() => {})

  const [pdfStatus, setPdfStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [pdfError, setPdfError] = useState('')
  const [pageCount, setPageCount] = useState(0)
  const [baseSize, setBaseSize] = useState({ width: 595, height: 842 })
  const pageSizesRef = useRef<Map<number, { width: number; height: number }>>(new Map())
  const [pageSizesVersion, setPageSizesVersion] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const [windowRange, setWindowRange] = useState<[number, number]>([1, 8])
  const windowRangeRef = useRef<[number, number]>([1, 8])
  const [pageInput, setPageInput] = useState('1')
  const [pageInputFocused, setPageInputFocused] = useState(false)
  const pageInputEscapeRef = useRef(false)
  const [pdfReloadNonce, setPdfReloadNonce] = useState(0)
  const [userZoom, setUserZoom] = useState<number | null>(null)
  const [flowScale, setFlowScale] = useState<number>(1)
  const [scrollerSize, setScrollerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 })
  const [renderTick, setRenderTick] = useState(0)

  const initialDisplayPrefs = useMemo(() => loadReaderDisplayPrefs(), [])
  const [paperTheme, setPaperTheme] = useState<ReaderPaperTheme>(initialDisplayPrefs.paperTheme)
  const [pageLayout, setPageLayout] = useState<ReaderPageLayout>(initialDisplayPrefs.pageLayout)
  const [fitMode, setFitMode] = useState<ReaderFitMode>('width')
  const [rotation, setRotation] = useState<number>(0)
  const [showHighlights, setShowHighlights] = useState<boolean>(initialDisplayPrefs.showHighlights)
  const [showMarginNotes, setShowMarginNotes] = useState<boolean>(initialDisplayPrefs.showMarginNotes)
  const [activeTrace, setActiveTrace] = useState<{ page: number; quote: string; seq: number } | null>(null)
  const [marginPopover, setMarginPopover] = useState<{
    cardId: string
    title: string
    body: string
    page?: number
    pageOffset?: number
    top: number
    left: number
  } | null>(null)
  const lastCenteredTraceSeqRef = useRef<number>(0)
  const activeCardIdRef = useRef<string | null | undefined>(activeCardId)
  activeCardIdRef.current = activeCardId

  useEffect(() => {
    if (!marginPopover) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.nsp-margin-note-popover') || target?.closest('.nsp-margin-note-pill')) return
      setMarginPopover(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive(rootRef.current, active)) return
      if (e.key === 'Escape' && !e.isComposing) setMarginPopover(null)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [marginPopover])
  const [autoExcerpt, setAutoExcerpt] = useState<boolean>(false)
  const [handMode, setHandMode] = useState<boolean>(false)
  const [spacePanning, setSpacePanning] = useState<boolean>(false)
  const [panDragging, setPanDragging] = useState<boolean>(false)
  const [bookmarks, setBookmarks] = useState<ReaderBookmark[]>([])
  const bookmarksRef = useRef<ReaderBookmark[]>(bookmarks)
  bookmarksRef.current = bookmarks
  const docRevisionRef = useRef<number>(Number(doc?.revision ?? 0))
  useEffect(() => {
    if (typeof doc?.revision === 'number' && doc.revision > docRevisionRef.current) {
      docRevisionRef.current = doc.revision
    }
  }, [doc?.revision])
  const annotationOpQueueRef = useRef<Promise<void>>(Promise.resolve())
  const pendingLocalWritesRef = useRef(0)
  const [drawerTab, setDrawerTab] = useState<DocDrawerTab>('toc')
  const [notesColorFilter, setNotesColorFilter] = useState<string>('all')
  const [displayPopoverOpen, setDisplayPopoverOpen] = useState<boolean>(false)
  const [displayPopoverPos, setDisplayPopoverPos] = useState<{ top: number; left: number }>({ top: 80, left: 240 })
  const [colorPopoverOpen, setColorPopoverOpen] = useState<boolean>(false)
  const [colorPopoverPos, setColorPopoverPos] = useState<{ top: number; left: number }>({ top: 80, left: 200 })
  const [activeSearchIdx, setActiveSearchIdx] = useState<number>(0)
  const [autoExcerptToast, setAutoExcerptToast] = useState<string>('')

  const displayBtnRef = useRef<HTMLButtonElement | null>(null)
  const displayPopoverRef = useRef<HTMLDivElement | null>(null)
  const colorBtnRef = useRef<HTMLButtonElement | null>(null)
  const colorPopoverRef = useRef<HTMLDivElement | null>(null)
  const pointerInsideRef = useRef<boolean>(false)
  const panDragRef = useRef<{ pointerId: number; startX: number; startY: number; scrollLeft: number; scrollTop: number } | null>(null)
  const thumbCacheRef = useRef<PdfThumbCache>(new PdfThumbCache(DEFAULT_MAX_THUMB_ENTRIES))
  const [thumbEpoch, setThumbEpoch] = useState(0)
  const mainPdfScrollingRef = useRef(false)
  const mainPdfScrollIdleTimerRef = useRef<number>(0)
  const mainPdfScrollListenersRef = useRef<Set<(scrolling: boolean) => void>>(new Set())
  const pendingTextMountRafsRef = useRef<Map<number, number>>(new Map())
  const autoToastTimerRef = useRef<number>(0)

  const subscribeMainPdfScroll = useCallback((listener: (scrolling: boolean) => void) => {
    mainPdfScrollListenersRef.current.add(listener)
    return () => {
      mainPdfScrollListenersRef.current.delete(listener)
    }
  }, [])

  const cancelPendingTextMounts = useCallback(() => {
    for (const raf of pendingTextMountRafsRef.current.values()) {
      cancelAnimationFrame(raf)
    }
    pendingTextMountRafsRef.current.clear()
  }, [])

  useEffect(() => {
    const cache = thumbCacheRef.current
    return () => {
      cache.clear()
      cancelPendingTextMounts()
      if (mainPdfScrollIdleTimerRef.current) {
        window.clearTimeout(mainPdfScrollIdleTimerRef.current)
        mainPdfScrollIdleTimerRef.current = 0
      }
      mainPdfScrollingRef.current = false
    }
  }, [cancelPendingTextMounts])

  const isPanMode = handMode || spacePanning

  useLayoutEffect(() => {
    setUserZoom(null)
    setFlowScale(1)
    setRotation(0)
    setFitMode('width')
    docRevisionRef.current = Number(doc?.revision ?? 0)
    setBookmarks([])
    setActiveTrace(null)
    setMarginPopover(null)
    cancelPendingTextMounts()
    thumbCacheRef.current.clear()
    setThumbEpoch((v) => v + 1)
  }, [documentId, cancelPendingTextMounts])

  useEffect(() => {
    thumbCacheRef.current.clear()
    setThumbEpoch((v) => v + 1)
  }, [rotation])

  useLayoutEffect(() => {
    if (!isPdf) return
    const scroller = scrollerRef.current
    if (!scroller) return
    let resizeTimer = 0
    const measureNow = () => {
      const w = Math.round(scroller.clientWidth / 4) * 4
      const h = Math.round(scroller.clientHeight / 4) * 4
      if (w > 0) {
        setScrollerSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }))
      }
    }
    measureNow()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (resizeTimer) window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resizeTimer = 0
        measureNow()
      }, 90)
    })
    ro.observe(scroller)
    return () => {
      ro.disconnect()
      if (resizeTimer) window.clearTimeout(resizeTimer)
    }
  }, [isPdf, documentId])

  const effBaseSize = useMemo(() => {
    return rotation % 180 !== 0
      ? { width: baseSize.height, height: baseSize.width }
      : { width: baseSize.width, height: baseSize.height }
  }, [baseSize.width, baseSize.height, rotation])

  const fitZoom = useMemo(() => {
    const scrollerWidth = scrollerSize.width
    const scrollerHeight = scrollerSize.height
    if (!isPdf || scrollerWidth <= 120 || effBaseSize.width <= 0) return 1
    const targetW = pageLayout === 'double' ? effBaseSize.width * 2 + 14 : effBaseSize.width
    const widthZoom = (scrollerWidth - 38) / targetW
    if (fitMode === 'page' && scrollerHeight > 120 && effBaseSize.height > 0) {
      const heightZoom = (scrollerHeight - 36) / effBaseSize.height
      return Math.floor(clamp(Math.min(widthZoom, heightZoom), 0.4, 1.5) * 20) / 20
    }
    return Math.floor(clamp(widthZoom, 0.45, 1.35) * 20) / 20
  }, [isPdf, scrollerSize.width, scrollerSize.height, effBaseSize.width, effBaseSize.height, pageLayout, fitMode])

  const zoom = isPdf ? (userZoom ?? fitZoom) : (userZoom ?? 1)
  const prevZoomRef = useRef(zoom)
  const readyAtRef = useRef(0)

  useEffect(() => { currentPageRef.current = currentPage }, [currentPage])
  useEffect(() => { windowRangeRef.current = windowRange }, [windowRange])

  const [tocOpen, setTocOpen] = useState(false)
  const [tocLoading, setTocLoading] = useState(false)
  const [tocNodes, setTocNodes] = useState<TocNode[] | null>(null)

  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([])

  const [currentSection, setCurrentSection] = useState(0)
  const [flowContent, setFlowContent] = useState<
    (ContentResult & { docId: string; section: number }) | null
  >(null)
  const [flowLoading, setFlowLoading] = useState(false)
  const [flowError, setFlowError] = useState(false)

  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null)
  const [excerptColor, setExcerptColor] = useState<ExcerptColor>(initialDisplayPrefs.excerptColor)
  const [excerptStyle, setExcerptStyle] = useState<AnnotationStyleKind>(initialDisplayPrefs.excerptStyle)
  const [captureAsChild, setCaptureAsChild] = useState(false)
  const [copiedSelection, setCopiedSelection] = useState(false)
  const [moreActionsOpen, setMoreActionsOpen] = useState(false)
  const [pushingMission, setPushingMission] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [askAgentOpen, setAskAgentOpen] = useState(false)
  const [noteText, setNoteText] = useState('')
  useEffect(() => {
    if (!pendingSelection) setAskAgentOpen(false)
  }, [pendingSelection])

  const dismissFloatingPortals = useCallback(() => {
    setColorPopoverOpen(false)
    setDisplayPopoverOpen(false)
    setPendingSelection(null)
    setNoteOpen(false)
    setAskAgentOpen(false)
    setMoreActionsOpen(false)
    setActiveHlPopover(null)
    setMarginPopover(null)
  }, [])

  useEffect(() => {
    if (!active) {
      dismissFloatingPortals()
      return
    }
    return observeLibrarySurfaceDeactivation(() => rootRef.current, dismissFloatingPortals, active)
  }, [active, dismissFloatingPortals])
  const [flashCardId, setFlashCardId] = useState<string | null>(null)
  const [activeHlPopover, setActiveHlPopover] = useState<{
    cardId: string
    color: string
    style: AnnotationStyleKind
    anchor: { centerX: number; top: number; bottom: number }
  } | null>(null)

  // Area / Rectangle Image Excerpt state
  const [areaMode, setAreaMode] = useState(false)
  const [draftArea, setDraftArea] = useState<NormalizedRect | null>(null)
  const areaDragRef = useRef<{
    page: number
    startX: number
    startY: number
    pointerId: number
    box: DOMRect
  } | null>(null)

  // Freehand Pen / Ink Annotation state (per-page SVG overlay persisted durably in Core Study Reader)
  const [penMode, setPenMode] = useState(false)
  const [penColor, setPenColor] = useState<string>(INK_COLORS[0].hex)
  const [penStrokes, setPenStrokes] = useState<Record<number, InkStroke[]>>({})
  const penStrokesRef = useRef<Record<number, InkStroke[]>>(penStrokes)
  penStrokesRef.current = penStrokes
  const [activeStroke, setActiveStroke] = useState<{ page: number; stroke: InkStroke } | null>(null)

  const enqueueAnnotationOp = useCallback((op: () => Promise<void>) => {
    pendingLocalWritesRef.current += 1
    annotationOpQueueRef.current = annotationOpQueueRef.current
      .then(op)
      .catch(() => {})
      .finally(() => {
        pendingLocalWritesRef.current = Math.max(0, pendingLocalWritesRef.current - 1)
      })
  }, [])

  const docRevisionByDocRef = useRef<Map<string, number>>(new Map())

  const callDocMutation = useCallback(
    async <T,>(targetDocId: string, method: string, params: Record<string, unknown>): Promise<T> => {
      const fetchRevision = async () => {
        const fresh = await api.call<{ revision?: number }>('reader.call', {
          workspace,
          method: 'bookmark.list',
          params: { id: targetDocId },
        })
        const rev = Number(fresh?.revision ?? 1)
        docRevisionByDocRef.current.set(targetDocId, rev)
        if (documentIdRef.current === targetDocId) {
          docRevisionRef.current = rev
        }
        return rev
      }
      let rev =
        docRevisionByDocRef.current.get(targetDocId) ??
        (documentIdRef.current === targetDocId ? docRevisionRef.current : 0)
      if (!rev || rev < 1) rev = await fetchRevision()
      try {
        const res = await api.call<T>('reader.call', {
          workspace,
          method,
          params: { ...params, id: targetDocId, expectedRevision: rev },
        })
        if (typeof (res as { revision?: unknown })?.revision === 'number') {
          docRevisionByDocRef.current.set(targetDocId, (res as { revision: number }).revision)
        }
        if (
          documentIdRef.current === targetDocId &&
          typeof (res as { revision?: unknown })?.revision === 'number'
        ) {
          docRevisionRef.current = (res as { revision: number }).revision
        }
        return res
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause)
        if (!/CONFLICT|changed in another client/i.test(message)) throw cause
        const freshRev = await fetchRevision()
        const retry = await api.call<T>('reader.call', {
          workspace,
          method,
          params: { ...params, id: targetDocId, expectedRevision: freshRev },
        })
        if (typeof (retry as { revision?: unknown })?.revision === 'number') {
          docRevisionByDocRef.current.set(targetDocId, (retry as { revision: number }).revision)
        }
        if (
          documentIdRef.current === targetDocId &&
          typeof (retry as { revision?: unknown })?.revision === 'number'
        ) {
          docRevisionRef.current = (retry as { revision: number }).revision
        }
        return retry
      }
    },
    [workspace],
  )

  useEffect(() => {
    setPenStrokes({})
    setActiveStroke(null)
    setPenMode(false)
    const targetDocId = documentIdRef.current
    if (!targetDocId) return
    let cancelled = false

    const loadFromCore = async (migrateLegacy: boolean) => {
      try {
        const [bmRes, inkRes] = await Promise.all([
          api.call<{ revision?: number; bookmarks?: unknown[] }>('reader.call', {
            workspace,
            method: 'bookmark.list',
            params: { id: targetDocId },
          }),
          api.call<{ revision?: number; strokesByPage?: Record<string, unknown[]> }>('reader.call', {
            workspace,
            method: 'document.ink.list',
            params: { id: targetDocId },
          }),
        ])
        if (cancelled || documentIdRef.current !== targetDocId) return
        const latestRev = Math.max(Number(bmRes?.revision ?? 0), Number(inkRes?.revision ?? 0))
        if (latestRev > 0) {
          docRevisionByDocRef.current.set(targetDocId, latestRev)
          docRevisionRef.current = latestRev
        }
        let coreBookmarks = normalizeCoreBookmarks(bmRes)
        let coreInk = normalizeCoreInk(inkRes)
        setBookmarks(coreBookmarks)
        setPenStrokes(coreInk)

        if (!migrateLegacy) return
        // One-time transparent migration from legacy localStorage caches into Core storage
        const legacyBookmarks = readLegacyDocBookmarks(targetDocId)
        if (legacyBookmarks.length > 0) {
          enqueueAnnotationOp(async () => {
            if (cancelled) return
            const existingPages = new Set(coreBookmarks.map((b) => b.page))
            let latestRes: unknown = null
            for (const bm of legacyBookmarks) {
              if (existingPages.has(bm.page)) continue
              latestRes = await callDocMutation(targetDocId, 'bookmark.add', {
                title: sliceUtf16Safe(bm.label || lt(`Page ${bm.page}`, `第 ${bm.page} 页`), 200),
                locator: { page: bm.page },
              })
              existingPages.add(bm.page)
            }
            clearLegacyDocBookmarks(targetDocId)
            if (!cancelled && documentIdRef.current === targetDocId && latestRes) {
              coreBookmarks = normalizeCoreBookmarks(latestRes)
              setBookmarks(coreBookmarks)
            }
          })
        }

        if (isPdf) {
          const legacyInk = readLegacyDocInk(targetDocId)
          const legacyPages = Object.entries(legacyInk)
          if (legacyPages.length > 0) {
            enqueueAnnotationOp(async () => {
              if (cancelled) return
              const existingIds = new Set(
                Object.values(coreInk)
                  .flat()
                  .map((s) => s.id),
              )
              let latestRes: unknown = null
              for (const [pageKey, strokes] of legacyPages) {
                const pageNum = Number(pageKey)
                if (!Number.isInteger(pageNum) || pageNum < 1) continue
                for (const s of strokes) {
                  if (existingIds.has(s.id) || s.points.length < 2) continue
                  latestRes = await callDocMutation(targetDocId, 'document.ink.add', {
                    page: pageNum,
                    strokeId: s.id,
                    color: s.color,
                    width: s.width,
                    points: s.points,
                  })
                  existingIds.add(s.id)
                }
              }
              clearLegacyDocInk(targetDocId)
              if (!cancelled && documentIdRef.current === targetDocId && latestRes) {
                coreInk = normalizeCoreInk(latestRes)
                setPenStrokes(coreInk)
              }
            })
          }
        }
      } catch {
        /* ignore transient load errors */
      }
    }

    void loadFromCore(true)

    let syncTimer: number | undefined
    const off = api.onEvent((event) => {
      if (event.channel !== 'reader:changed') return
      const payload = event.payload as { workspace?: string; documentId?: string; method?: string } | undefined
      if (payload?.workspace && workspace && payload.workspace !== workspace) return
      if (payload?.documentId && payload.documentId !== targetDocId) return
      if (payload?.method && !payload.method.startsWith('bookmark.') && !payload.method.startsWith('document.ink.')) return
      if (pendingLocalWritesRef.current > 0) return
      if (syncTimer !== undefined) window.clearTimeout(syncTimer)
      syncTimer = window.setTimeout(() => {
        syncTimer = undefined
        if (!cancelled && pendingLocalWritesRef.current === 0) void loadFromCore(false)
      }, 120)
    })

    return () => {
      cancelled = true
      off()
      if (syncTimer !== undefined) window.clearTimeout(syncTimer)
    }
  }, [documentId, workspace, isPdf, callDocMutation, enqueueAnnotationOp])

  // Side-by-side Reference Page Comparison state
  const [compareOpen, setCompareOpen] = useState(false)
  const [comparePage, setComparePage] = useState(1)
  const compareCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const compareRenderTaskRef = useRef<any>(null)
  const submittingExcerptRef = useRef(false)
  const [submittingExcerpt, setSubmittingExcerpt] = useState(false)

  const updatePaperTheme = useCallback((next: ReaderPaperTheme) => {
    setPaperTheme(next)
    saveReaderDisplayPrefs({ paperTheme: next })
  }, [])
  const updatePageLayout = useCallback((next: ReaderPageLayout) => {
    setPageLayout(next)
    setUserZoom(null)
    saveReaderDisplayPrefs({ pageLayout: next })
  }, [])
  const updateShowHighlights = useCallback((next: boolean) => {
    setShowHighlights(next)
    saveReaderDisplayPrefs({ showHighlights: next })
  }, [])
  const updateShowMarginNotes = useCallback((next: boolean) => {
    setShowMarginNotes(next)
    saveReaderDisplayPrefs({ showMarginNotes: next })
  }, [])
  const updateActiveExcerptColor = useCallback((next: ExcerptColor) => {
    setExcerptColor(next)
    saveReaderDisplayPrefs({ excerptColor: next })
  }, [])
  const updateActiveExcerptStyle = useCallback((next: AnnotationStyleKind) => {
    setExcerptStyle(next)
    saveReaderDisplayPrefs({ excerptStyle: next })
  }, [])

  const bookmarkedPages = useMemo(() => new Set(bookmarks.map((b) => b.page)), [bookmarks])
  const togglePageBookmark = useCallback(
    (pageNum: number) => {
      const targetDocId = documentIdRef.current
      if (!targetDocId || pageNum < 1) return
      const existing = bookmarksRef.current.filter((b) => b.page === pageNum)
      const label = lt(`Page ${pageNum}`, `第 ${pageNum} 页`)
      setBookmarks((prev) => {
        const exists = prev.some((b) => b.page === pageNum)
        return exists
          ? prev.filter((b) => b.page !== pageNum)
          : [...prev, { page: pageNum, label, createdAt: Date.now() }].sort((a, b) => a.page - b.page)
      })
      enqueueAnnotationOp(async () => {
        try {
          if (existing.length > 0) {
            let latestRes: unknown = null
            for (const bm of existing) {
              if (!bm.id) continue
              latestRes = await callDocMutation(targetDocId, 'bookmark.update', {
                bookmarkId: bm.id,
                deleted: true,
              })
            }
            if (!latestRes) {
              const fresh = await api.call<{ bookmarks?: Array<{ id?: string; locator?: { page?: number }; deletedAt?: string }> }>('reader.call', {
                workspace,
                method: 'bookmark.list',
                params: { id: targetDocId },
              })
              for (const bm of fresh?.bookmarks ?? []) {
                if (!bm.deletedAt && bm.id && bm.locator?.page === pageNum) {
                  latestRes = await callDocMutation(targetDocId, 'bookmark.update', {
                    bookmarkId: bm.id,
                    deleted: true,
                  })
                }
              }
            }
            if (latestRes && documentIdRef.current === targetDocId) {
              setBookmarks(normalizeCoreBookmarks(latestRes))
            }
          } else {
            const res = await callDocMutation(targetDocId, 'bookmark.add', {
              title: label,
              locator: { page: pageNum },
            })
            if (documentIdRef.current === targetDocId) {
              setBookmarks(normalizeCoreBookmarks(res))
            }
          }
        } catch {
          const fresh = await api
            .call('reader.call', { workspace, method: 'bookmark.list', params: { id: targetDocId } })
            .catch(() => null)
          if (fresh && documentIdRef.current === targetDocId) {
            setBookmarks(normalizeCoreBookmarks(fresh))
          }
        }
      })
    },
    [documentId, workspace, callDocMutation, enqueueAnnotationOp],
  )



  const pageHighlightColors = useMemo(() => {
    const map = new Map<number, string[]>()
    for (const [pg, entries] of highlightsByPage.entries()) {
      const seen = new Set<string>()
      const colors: string[] = []
      for (const e of entries) {
        const hex = highlightColor(e.item.color)
        if (!seen.has(hex)) {
          seen.add(hex)
          colors.push(hex)
        }
      }
      if (colors.length) map.set(pg, colors)
    }
    return map
  }, [highlightsByPage])

  // O(N) Float64Array layout table supporting Single Continuous, Two-Page Spread, and Page Rotation.
  const layoutMetrics = useMemo(() => {
    const count = Math.max(0, pageCount)
    const offsets = new Float64Array(count + 1)
    const widths = new Float64Array(count)
    const heights = new Float64Array(count)
    const colOffsets = new Float64Array(count)
    const isRotated = rotation % 180 !== 0
    let maxWidth = 0

    for (let i = 0; i < count; i += 1) {
      const raw = pageSizesRef.current.get(i + 1) ?? baseSize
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
  }, [pageCount, baseSize.width, baseSize.height, zoom, pageSizesVersion, pageLayout, rotation])

  const layoutMetricsRef = useRef(layoutMetrics)
  layoutMetricsRef.current = layoutMetrics

  const updateWindowForPage = useCallback((centerPage: number, total: number) => {
    if (total <= 0) return
    const nextStart = clamp(centerPage - WINDOW_OVERSCAN, 1, total)
    const nextEnd = clamp(centerPage + WINDOW_OVERSCAN + 1, 1, total)
    setWindowRange((prev) => (prev[0] === nextStart && prev[1] === nextEnd ? prev : [nextStart, nextEnd]))
  }, [])

  const scrollToPage = useCallback((rawPage: number, pageOffset?: number, forceSmooth = false) => {
    const scroller = scrollerRef.current
    const metrics = layoutMetricsRef.current
    if (!scroller || pageCount <= 0) return
    const page = clamp(Math.trunc(rawPage) || 1, 1, pageCount)
    const pageH = metrics.heights[page - 1] || Math.round(baseSize.height * zoom)
    const fineOffset =
      typeof pageOffset === 'number' && Number.isFinite(pageOffset) && pageOffset > 0.04
        ? Math.max(0, pageOffset * pageH - Math.min(180, scroller.clientHeight * 0.25))
        : 0
    const targetTop = Math.max(0, metrics.offsets[page - 1] + fineOffset - 10)
    const prev = currentPageRef.current
    currentPageRef.current = page
    setCurrentPage(page)
    updateWindowForPage(page, pageCount)
    const behavior: ScrollBehavior =
      !motionAllowed() ? 'auto' : forceSmooth || Math.abs(page - prev) <= 6 ? 'smooth' : 'auto'
    scroller.scrollTo({ top: targetTop, behavior })
    scheduleRenderRef.current()
  }, [pageCount, baseSize.height, zoom, updateWindowForPage])

  useEffect(() => {
    if (pageInputFocused) return
    setPageInput(String(currentPage))
  }, [currentPage, pageInputFocused])

  const clearPageCache = useCallback(() => {
    for (const entry of pageCacheRef.current.values()) {
      releaseCanvas(entry.canvas)
    }
    pageCacheRef.current.clear()
  }, [])

  useEffect(() => {
    if (!isPdf || !documentId) return
    const sessionKey = `${workspace ?? ''}::${documentId}::${documentVersion}::${originalAsset}`
    let cancelled = false
    let parked = false
    const sessionAbort = new AbortController()
    let taskCleanup: (() => void) | null = null

    setTocNodes(null)
    setTocLoading(false)
    setTocOpen(false)
    setSearchOpen(false)
    setSearchQuery('')
    setSearchMatches([])

    // Instant <1ms restore when toggling Reader / Split Studio / MindMap on the same document
    const retained = pdfReloadNonce === 0 ? retainedPdfSessions.get(sessionKey) : undefined
    if (retained) {
      retainedPdfSessions.delete(sessionKey)
      pdfjsRef.current = retained.pdfjsLib
      pdfRef.current = retained.pdf
      pageSizesRef.current = retained.pageSizes
      pageCacheRef.current = retained.pageCache
      setBaseSize(retained.baseSize)
      setPageSizesVersion((v) => v + 1)
      setPageCount(retained.pdf.numPages)
      const resumePage = clamp(retained.lastPage || Number(doc?.position?.page) || 1, 1, retained.pdf.numPages)
      const measuredWidth = Math.round((scrollerRef.current?.clientWidth ?? 0) / 4) * 4
      const measuredHeight = Math.round((scrollerRef.current?.clientHeight ?? 0) / 4) * 4
      if (measuredWidth > 0) setScrollerSize({ width: measuredWidth, height: measuredHeight })
      currentPageRef.current = resumePage
      lastSavedPageRef.current = resumePage
      setCurrentPage(resumePage)
      const start = clamp(resumePage - WINDOW_OVERSCAN, 1, retained.pdf.numPages)
      const end = clamp(resumePage + WINDOW_OVERSCAN + 1, 1, retained.pdf.numPages)
      windowRangeRef.current = [start, end]
      setWindowRange([start, end])
      needsInitialScrollRef.current = resumePage > 1
      readyAtRef.current = performance.now()
      setPdfError('')
      setPdfStatus('ready')
      return () => {
        pdfRef.current = null
        pdfjsRef.current = null
        parkRetainedPdfSession(sessionKey, {
          ...retained,
          pageSizes: pageSizesRef.current,
          pageCache: pageCacheRef.current,
          lastPage: currentPageRef.current,
        })
      }
    }

    setPdfStatus('loading')
    setPdfError('')
    clearPageCache()
    const seededSizes = new Map<number, { width: number; height: number }>()
    if (Array.isArray(doc?.sections)) {
      for (const sec of doc.sections) {
        const idx = Number(sec?.index)
        const w = Number(sec?.width)
        const h = Number(sec?.height)
        if (Number.isInteger(idx) && idx >= 0 && w > 0 && h > 0) {
          seededSizes.set(idx + 1, { width: w, height: h })
        }
      }
    }
    pageSizesRef.current = seededSizes
    setPageSizesVersion((v) => v + 1)

    const load = async () => {
      const pdfjsLib = await import('pdfjs-dist')
      const worker = await import('pdfjs-dist/build/pdf.worker.mjs?url')
      pdfjsLib.GlobalWorkerOptions.workerSrc = worker.default
      pdfjsRef.current = pdfjsLib
      const assetUrl = buildReaderAssetUrl(workspace, originalAsset)
      const opened = await openPdfLoadingTask(pdfjsLib, assetUrl, sessionAbort.signal)
      taskCleanup = opened.cleanup
      if (cancelled) {
        opened.cleanup()
        return
      }
      const pdf = await opened.task.promise
      if (cancelled) {
        void pdf.destroy().catch(() => {})
        opened.cleanup()
        return
      }
      pdfRef.current = pdf
      const first = await pdf.getPage(1)
      if (cancelled) {
        void pdf.destroy().catch(() => {})
        opened.cleanup()
        return
      }
      const viewport = first.getViewport({ scale: 1 })
      const initialPage = clamp(Math.trunc(Number(doc?.position?.page) || 1), 1, pdf.numPages)
      const measuredWidth = Math.round((scrollerRef.current?.clientWidth ?? 0) / 4) * 4
      const measuredHeight = Math.round((scrollerRef.current?.clientHeight ?? 0) / 4) * 4
      if (measuredWidth > 0) setScrollerSize({ width: measuredWidth, height: measuredHeight })
      const nextBase = { width: viewport.width, height: viewport.height }
      pageSizesRef.current.set(1, nextBase)
      setBaseSize(nextBase)
      setPageSizesVersion((v) => v + 1)
      setPageCount(pdf.numPages)
      currentPageRef.current = initialPage
      lastSavedPageRef.current = initialPage
      setCurrentPage(initialPage)
      const start = clamp(initialPage - WINDOW_OVERSCAN, 1, pdf.numPages)
      const end = clamp(initialPage + WINDOW_OVERSCAN + 1, 1, pdf.numPages)
      windowRangeRef.current = [start, end]
      setWindowRange([start, end])
      needsInitialScrollRef.current = initialPage > 1
      readyAtRef.current = performance.now()
      parked = true
      setPdfStatus('ready')
    }

    void load().catch((error: unknown) => {
      if (cancelled || sessionAbort.signal.aborted) return
      setPdfStatus('error')
      setPdfError(error instanceof Error ? error.message : String(error))
    })

    return () => {
      cancelled = true
      const pdf = pdfRef.current
      const pdfjsLib = pdfjsRef.current
      pdfRef.current = null
      pdfjsRef.current = null
      if (parked && pdf && pdfjsLib) {
        const keptSizes = pageSizesRef.current
        const keptCache = pageCacheRef.current
        const cleanupFn = taskCleanup
        pageCacheRef.current = new Map()
        parkRetainedPdfSession(sessionKey, {
          pdfjsLib,
          pdf,
          baseSize: keptSizes.get(1) ?? { width: 612, height: 792 },
          pageSizes: keptSizes,
          pageCache: keptCache,
          lastPage: currentPageRef.current,
          destroy: () => {
            sessionAbort.abort()
            void pdf.destroy().catch(() => {})
            cleanupFn?.()
            for (const entry of keptCache.values()) releaseCanvas(entry.canvas)
            keptCache.clear()
          },
        })
        return
      }
      sessionAbort.abort()
      if (pdf) void pdf.destroy().catch(() => {})
      if (taskCleanup) taskCleanup()
      clearPageCache()
    }
  }, [isPdf, documentId, documentVersion, workspace, originalAsset, pdfReloadNonce, clearPageCache])

  // Position scroller synchronously before first paint when opening at page > 1 (e.g. Page 27 / 1061),
  // and keep the current page pinned when zoom changes so pages never jump on resize/zoom.
  useLayoutEffect(() => {
    if (!isPdf || pdfStatus !== 'ready' || pageCount <= 0) {
      prevZoomRef.current = zoom
      return
    }
    const scroller = scrollerRef.current
    if (!scroller) {
      prevZoomRef.current = zoom
      return
    }
    if (needsInitialScrollRef.current) {
      needsInitialScrollRef.current = false
      prevZoomRef.current = zoom
      const targetPage = clamp(currentPageRef.current, 1, pageCount)
      scroller.scrollTop = Math.max(0, layoutMetrics.offsets[targetPage - 1] - 10)
      return
    }
    if (prevZoomRef.current !== zoom) {
      prevZoomRef.current = zoom
      const pagesEl = pagesRef.current
      if (pagesEl) {
        pagesEl.style.transform = ''
        pagesEl.style.transformOrigin = ''
        pagesEl.style.willChange = ''
      }
      const pinchAnchor = pinchCommitAnchorRef.current
      if (pinchAnchor && pinchAnchor.oldZoom > 0) {
        pinchCommitAnchorRef.current = null
        const ratio = zoom / pinchAnchor.oldZoom
        scroller.scrollLeft = Math.max(0, pinchAnchor.contentX * ratio - pinchAnchor.viewX)
        scroller.scrollTop = Math.max(0, pinchAnchor.contentY * ratio - pinchAnchor.viewY)
      } else {
        const anchorPage = clamp(currentPageRef.current, 1, pageCount)
        if (performance.now() - readyAtRef.current < 600) {
          scroller.scrollTop = Math.max(0, layoutMetrics.offsets[anchorPage - 1] - 10)
        } else {
          scroller.scrollTop = Math.max(0, layoutMetrics.offsets[anchorPage - 1] - 10)
        }
      }
    }
  }, [isPdf, pdfStatus, pageCount, zoom, layoutMetrics])

  // Silky 120fps Trackpad Pinch-to-Zoom (wheel + ctrlKey/metaKey & WebKit gesture fallback)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  useEffect(() => {
    if (!isPdf || pdfStatus !== 'ready') return
    const scroller = scrollerRef.current
    if (!scroller) return
    let commitTimer = 0
    let activePinch = false
    let baseZoom = zoomRef.current
    let liveZoom = zoomRef.current
    let lastWheelPinchAt = 0
    let gestureBaseZoom = zoomRef.current

    const applyVisualScale = (nextZoom: number, clientX: number, clientY: number) => {
      const pagesEl = pagesRef.current
      const rect = scroller.getBoundingClientRect()
      const viewX = clamp(clientX - rect.left, 0, Math.max(1, rect.width))
      const viewY = clamp(clientY - rect.top, 0, Math.max(1, rect.height))
      const contentX = scroller.scrollLeft + viewX
      const contentY = scroller.scrollTop + viewY
      if (!activePinch) {
        activePinch = true
        baseZoom = zoomRef.current
        liveZoom = baseZoom
        setPendingSelection(null)
        setActiveHlPopover(null)
      }
      liveZoom = clamp(nextZoom, MIN_PDF_ZOOM, MAX_PDF_ZOOM)
      const ratio = liveZoom / Math.max(0.05, baseZoom)
      if (pagesEl) {
        pagesEl.style.willChange = 'transform'
        pagesEl.style.transformOrigin = `${contentX}px ${contentY}px`
        pagesEl.style.transform = `scale(${ratio.toFixed(4)})`
      }
      if (zoomPctRef.current) {
        zoomPctRef.current.textContent = `${Math.round(liveZoom * 100)}%`
      }
      pinchCommitAnchorRef.current = {
        contentX,
        contentY,
        viewX,
        viewY,
        oldZoom: baseZoom,
        newZoom: liveZoom,
      }
      if (commitTimer) window.clearTimeout(commitTimer)
      commitTimer = window.setTimeout(() => {
        commitTimer = 0
        const committed = Math.round(liveZoom * 100) / 100
        activePinch = false
        if (Math.abs(committed - baseZoom) < 0.005) {
          pinchCommitAnchorRef.current = null
          if (pagesEl) {
            pagesEl.style.transform = ''
            pagesEl.style.transformOrigin = ''
            pagesEl.style.willChange = ''
          }
          if (zoomPctRef.current) zoomPctRef.current.textContent = `${Math.round(zoomRef.current * 100)}%`
          return
        }
        setUserZoom(committed)
      }, 115)
    }

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      if (!event.deltaY) return
      event.preventDefault()
      lastWheelPinchAt = performance.now()
      const clampedDelta = clamp(event.deltaY, -60, 60)
      const isTrackpadPinch = event.ctrlKey && Math.abs(event.deltaY) < 40
      const sensitivity = isTrackpadPinch ? 0.0095 : 0.0032
      const current = activePinch ? liveZoom : zoomRef.current
      applyVisualScale(current * Math.exp(-clampedDelta * sensitivity), event.clientX, event.clientY)
    }

    const onGestureStart = (event: Event) => {
      if (performance.now() - lastWheelPinchAt < 250) return
      event.preventDefault()
      gestureBaseZoom = activePinch ? liveZoom : zoomRef.current
    }

    const onGestureChange = (event: Event) => {
      if (performance.now() - lastWheelPinchAt < 250) return
      event.preventDefault()
      const g = event as Event & { scale?: number; clientX?: number; clientY?: number }
      if (typeof g.scale !== 'number' || !Number.isFinite(g.scale)) return
      const rect = scroller.getBoundingClientRect()
      const cx = typeof g.clientX === 'number' ? g.clientX : rect.left + rect.width / 2
      const cy = typeof g.clientY === 'number' ? g.clientY : rect.top + rect.height / 2
      applyVisualScale(gestureBaseZoom * g.scale, cx, cy)
    }

    const onGestureEnd = (event: Event) => {
      if (performance.now() - lastWheelPinchAt < 250) return
      event.preventDefault()
    }

    scroller.addEventListener('wheel', onWheel, { passive: false })
    scroller.addEventListener('gesturestart', onGestureStart as EventListener, { passive: false })
    scroller.addEventListener('gesturechange', onGestureChange as EventListener, { passive: false })
    scroller.addEventListener('gestureend', onGestureEnd as EventListener, { passive: false })
    return () => {
      scroller.removeEventListener('wheel', onWheel)
      scroller.removeEventListener('gesturestart', onGestureStart as EventListener)
      scroller.removeEventListener('gesturechange', onGestureChange as EventListener)
      scroller.removeEventListener('gestureend', onGestureEnd as EventListener)
      if (commitTimer) window.clearTimeout(commitTimer)
      const pagesEl = pagesRef.current
      if (pagesEl) {
        pagesEl.style.transform = ''
        pagesEl.style.transformOrigin = ''
        pagesEl.style.willChange = ''
      }
    }
  }, [isPdf, pdfStatus, documentId])

  // Pinch-to-Zoom for Image & Flow (EPUB / Markdown / HTML) documents
  useEffect(() => {
    const scroller = isImage ? imageScrollRef.current : isFlow ? flowScrollRef.current : null
    if (!scroller) return
    let lastWheelPinchAt = 0
    let gestureStartScale = isImage ? zoomRef.current : flowScale
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      if (!event.deltaY) return
      event.preventDefault()
      lastWheelPinchAt = performance.now()
      const clampedDelta = clamp(event.deltaY, -60, 60)
      const factor = Math.exp(-clampedDelta * (event.ctrlKey && Math.abs(event.deltaY) < 40 ? 0.009 : 0.003))
      if (isImage) {
        setUserZoom((prev) => Math.round(clamp((prev ?? zoomRef.current) * factor, MIN_IMAGE_ZOOM, MAX_IMAGE_ZOOM) * 100) / 100)
      } else {
        setFlowScale((prev) => Math.round(clamp(prev * factor, MIN_FLOW_SCALE, MAX_FLOW_SCALE) * 100) / 100)
      }
    }
    const onGestureStart = (event: Event) => {
      if (performance.now() - lastWheelPinchAt < 250) return
      event.preventDefault()
      gestureStartScale = isImage ? zoomRef.current : flowScale
    }
    const onGestureChange = (event: Event) => {
      if (performance.now() - lastWheelPinchAt < 250) return
      event.preventDefault()
      const g = event as Event & { scale?: number }
      if (typeof g.scale !== 'number' || !Number.isFinite(g.scale)) return
      if (isImage) {
        setUserZoom(Math.round(clamp(gestureStartScale * g.scale, MIN_IMAGE_ZOOM, MAX_IMAGE_ZOOM) * 100) / 100)
      } else {
        setFlowScale(Math.round(clamp(gestureStartScale * g.scale, MIN_FLOW_SCALE, MAX_FLOW_SCALE) * 100) / 100)
      }
    }
    scroller.addEventListener('wheel', onWheel, { passive: false })
    scroller.addEventListener('gesturestart', onGestureStart as EventListener, { passive: false })
    scroller.addEventListener('gesturechange', onGestureChange as EventListener, { passive: false })
    return () => {
      scroller.removeEventListener('wheel', onWheel)
      scroller.removeEventListener('gesturestart', onGestureStart as EventListener)
      scroller.removeEventListener('gesturechange', onGestureChange as EventListener)
    }
  }, [isImage, isFlow, flowScale])

  // Attach cached canvases/textLayers synchronously onto mounted virtualized shells.
  // Keep previous-zoom canvases mounted (CSS 100%x100%) until the new-zoom canvas finishes,
  // eliminating blank-white flashes during zoom or Split Studio divider resizing!
  const activePdfSearchStateRef = useRef<{
    query: string
    activePage: number | null
    localMatchIdx: number
  }>({ query: '', activePage: null, localMatchIdx: -1 })
  {
    const trimmedSearch = isPdf && searchOpen ? searchQuery.trim() : ''
    let activePage: number | null = null
    let localMatchIdx = -1
    if (trimmedSearch && searchMatches.length > 0) {
      const clampedIdx = Math.max(0, Math.min(activeSearchIdx, searchMatches.length - 1))
      const activeMatch = searchMatches[clampedIdx]
      const targetPage = typeof activeMatch?.locator?.page === 'number' ? activeMatch.locator.page : null
      if (targetPage !== null) {
        activePage = targetPage
        let rank = 0
        for (let i = 0; i < clampedIdx; i += 1) {
          if (searchMatches[i]?.locator?.page === targetPage) rank += 1
        }
        localMatchIdx = rank
      }
    }
    activePdfSearchStateRef.current = { query: trimmedSearch, activePage, localMatchIdx }
  }

  const activePdfTraceRef = useRef<{ page: number; quote: string; seq: number } | null>(null)
  activePdfTraceRef.current = isPdf ? activeTrace : null

  const syncPdfPageSearchHighlights = useCallback((pageNumber: number, layer: HTMLElement | null) => {
    if (!layer) return
    const { query: q, activePage, localMatchIdx } = activePdfSearchStateRef.current
    applyPdfTextLayerSearchHighlights(layer, q)
    if (!q) return
    const marks = layer.querySelectorAll<HTMLElement>('mark.nsp-search-mark')
    for (const mark of marks) {
      const isCurrent =
        activePage === pageNumber &&
        localMatchIdx >= 0 &&
        Number(mark.dataset.searchMatchIdx) === localMatchIdx
      mark.classList.toggle('is-active', isCurrent)
      if (isCurrent) mark.setAttribute('data-search-active', 'true')
      else mark.removeAttribute('data-search-active')
    }
  }, [])

  const syncPdfPageTraceHighlights = useCallback((pageNumber: number, layer: HTMLElement | null) => {
    if (!layer) return
    const trace = activePdfTraceRef.current
    if (trace && trace.page === pageNumber && trace.quote) {
      const firstMark = applyPdfTextLayerTraceHighlight(layer, trace.quote)
      if (firstMark && lastCenteredTraceSeqRef.current !== trace.seq && layer.isConnected) {
        lastCenteredTraceSeqRef.current = trace.seq
        firstMark.scrollIntoView({
          block: 'center',
          behavior: motionAllowed() ? 'smooth' : 'auto',
        })
      }
    } else if (layer.querySelector('mark.nsp-trace-mark')) {
      clearPdfTextLayerTraceHighlights(layer)
    }
  }, [])

  const attachCachedPageToShell = useCallback((pageNumber: number, shell: HTMLDivElement | null) => {
    const prevRaf = pendingTextMountRafsRef.current.get(pageNumber)
    if (prevRaf) {
      cancelAnimationFrame(prevRaf)
      pendingTextMountRafsRef.current.delete(pageNumber)
    }
    if (!shell) return
    const attachCached = pageCacheRef.current.get(pageNumber)
    const canvasHost = shell.querySelector<HTMLElement>('.nsp-canvas-host')
    const textHostWrap = shell.querySelector<HTMLElement>('.nsp-text-host')
    if (!canvasHost || !textHostWrap) return
    if (attachCached) {
      if (canvasHost.firstChild !== attachCached.canvas) {
        canvasHost.replaceChildren(attachCached.canvas)
      }
      if (attachCached.zoom === zoom && attachCached.rotation === rotation) {
        const textLayerEl = attachCached.textHostClone
        textLayerEl.style.setProperty('--total-scale-factor', String(zoom))
        if (textHostWrap.firstChild !== textLayerEl) {
          if (mainPdfScrollingRef.current) {
            // Defer single-node text layer mount to next frame during cross-page scrolling
            const rafId = requestAnimationFrame(() => {
              pendingTextMountRafsRef.current.delete(pageNumber)
              const liveShell = pageShellRefs.current.get(pageNumber)
              const liveCached = pageCacheRef.current.get(pageNumber)
              if (!liveShell || !liveCached || liveCached.textHostClone !== textLayerEl) return
              const liveWrap = liveShell.querySelector<HTMLElement>('.nsp-text-host')
              if (liveWrap && liveWrap.firstChild !== textLayerEl) {
                liveWrap.replaceChildren(textLayerEl)
              }
              syncPdfPageSearchHighlights(pageNumber, textLayerEl)
              syncPdfPageTraceHighlights(pageNumber, textLayerEl)
            })
            pendingTextMountRafsRef.current.set(pageNumber, rafId)
          } else {
            textHostWrap.replaceChildren(textLayerEl)
            syncPdfPageSearchHighlights(pageNumber, textLayerEl)
            syncPdfPageTraceHighlights(pageNumber, textLayerEl)
          }
        } else {
          if (activePdfSearchStateRef.current.query || textLayerEl.querySelector('mark.nsp-search-mark')) {
            syncPdfPageSearchHighlights(pageNumber, textLayerEl)
          }
          if (
            (activePdfTraceRef.current && activePdfTraceRef.current.page === pageNumber && activePdfTraceRef.current.quote) ||
            textLayerEl.querySelector('mark.nsp-trace-mark')
          ) {
            syncPdfPageTraceHighlights(pageNumber, textLayerEl)
          }
        }
      } else if (textHostWrap.firstChild) {
        textHostWrap.replaceChildren()
      }
      shell.setAttribute('data-render-state', 'ready')
    } else {
      shell.setAttribute('data-render-state', 'loading')
    }
  }, [zoom, rotation, syncPdfPageSearchHighlights, syncPdfPageTraceHighlights])

  useLayoutEffect(() => {
    if (!isPdf || pdfStatus !== 'ready') return
    for (const [pageNumber, shell] of pageShellRefs.current.entries()) {
      attachCachedPageToShell(pageNumber, shell)
    }
  }, [isPdf, pdfStatus, windowRange, zoom, attachCachedPageToShell])

  // Priority, concurrency-capped PDF rasterizer with automatic retry for visible pages.
  useEffect(() => {
    if (!isPdf || pdfStatus !== 'ready' || pageCount <= 0) return
    const pdfjsLib = pdfjsRef.current
    const pdf = pdfRef.current
    if (!pdfjsLib || !pdf) return

    const epoch = ++epochRef.current
    let disposed = false
    const inFlight = new Set<number>()
    const retryCounts = new Map<number, number>()
    let retryTimer = 0
    let sizeTickRaf = 0
    let renderTickRaf = 0
    const bumpSizesFrame = () => {
      if (sizeTickRaf || disposed) return
      sizeTickRaf = window.requestAnimationFrame(() => {
        sizeTickRaf = 0
        if (!disposed && epochRef.current === epoch) setPageSizesVersion((v) => v + 1)
      })
    }
    const bumpRenderFrame = () => {
      if (renderTickRaf || disposed) return
      renderTickRaf = window.requestAnimationFrame(() => {
        renderTickRaf = 0
        if (!disposed && epochRef.current === epoch) setRenderTick((t) => t + 1)
      })
    }

    const pruneCache = (anchor: number) => {
      if (pageCacheRef.current.size <= MAX_CACHED_CANVASES) return
      const entries = Array.from(pageCacheRef.current.keys()).sort(
        (a, b) => Math.abs(b - anchor) - Math.abs(a - anchor),
      )
      while (pageCacheRef.current.size > MAX_CACHED_CANVASES && entries.length > 0) {
        const victim = entries.shift()!
        const [start, end] = windowRangeRef.current
        if (victim >= start && victim <= end) continue
        const entry = pageCacheRef.current.get(victim)
        releaseCanvas(entry?.canvas)
        pageCacheRef.current.delete(victim)
      }
    }

    const renderSinglePage = async (pageNumber: number) => {
      inFlight.add(pageNumber)
      try {
        const page = await pdf.getPage(pageNumber)
        if (disposed || epochRef.current !== epoch) return

        const intrinsic = page.getViewport({ scale: 1 })
        const knownSize = pageSizesRef.current.get(pageNumber)
        if (
          !knownSize ||
          Math.abs(knownSize.width - intrinsic.width) > 0.5 ||
          Math.abs(knownSize.height - intrinsic.height) > 0.5
        ) {
          pageSizesRef.current.set(pageNumber, { width: intrinsic.width, height: intrinsic.height })
          bumpSizesFrame()
        }

        const viewport = page.getViewport({ scale: zoom, rotation })
        const ratio = Math.min(window.devicePixelRatio || 1, 2)
        const canvas = document.createElement('canvas')
        canvas.className = 'nsp-page-canvas'
        canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
        canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
        canvas.style.width = '100%'
        canvas.style.height = '100%'
        canvas.setAttribute('role', 'img')
        canvas.setAttribute('aria-label', lt(`Page ${pageNumber}`, `第 ${pageNumber} 页`))

        const textContentPromise = page.getTextContent().catch(() => null)
        const renderTask = page.render({
          canvas,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        })
        renderTasksRef.current.set(pageNumber, renderTask)
        try {
          await renderTask.promise
        } finally {
          if (renderTasksRef.current.get(pageNumber) === renderTask) {
            renderTasksRef.current.delete(pageNumber)
          }
        }
        if (disposed || epochRef.current !== epoch) {
          releaseCanvas(canvas)
          return
        }

        const textScratch = document.createElement('div')
        textScratch.className = 'nsp-text-layer textLayer'
        textScratch.style.setProperty('--total-scale-factor', String(zoom))
        const textContent = await textContentPromise
        if (disposed || epochRef.current !== epoch) {
          releaseCanvas(canvas)
          return
        }
        if (textContent) {
          try {
            const textLayer = new pdfjsLib.TextLayer({
              textContentSource: textContent,
              container: textScratch,
              viewport,
            })
            await textLayer.render()
          } catch {
            textScratch.replaceChildren()
            const util = pdfjsLib.Util
            for (const item of textContent.items) {
              if (!('str' in item) || !item.str) continue
              const transformed = util.transform(viewport.transform, item.transform)
              const height = Math.hypot(transformed[2], transformed[3])
              if (!height) continue
              const span = document.createElement('span')
              span.textContent = item.str
              span.style.left = `${transformed[4]}px`
              span.style.top = `${transformed[5] - height}px`
              span.style.fontSize = `${height}px`
              span.style.fontFamily = 'sans-serif'
              textScratch.append(span)
            }
          }
        }
        if (disposed || epochRef.current !== epoch) {
          releaseCanvas(canvas)
          return
        }

        const prevEntry = pageCacheRef.current.get(pageNumber)
        pageCacheRef.current.set(pageNumber, { zoom, rotation, canvas, textHostClone: textScratch })
        retryCounts.delete(pageNumber)
        pruneCache(currentPageRef.current)

        const shell = pageShellRefs.current.get(pageNumber) ?? null
        attachCachedPageToShell(pageNumber, shell)
        if (prevEntry && prevEntry.canvas !== canvas) releaseCanvas(prevEntry.canvas)
        bumpRenderFrame()
      } catch {
        if (disposed || epochRef.current !== epoch) return
        const [start, end] = windowRangeRef.current
        if (pageNumber >= start && pageNumber <= end) {
          const attempts = (retryCounts.get(pageNumber) ?? 0) + 1
          retryCounts.set(pageNumber, attempts)
          if (attempts <= 3 && !retryTimer) {
            retryTimer = window.setTimeout(() => {
              retryTimer = 0
              schedule()
            }, 80)
          }
        }
      } finally {
        inFlight.delete(pageNumber)
        if (!disposed && epochRef.current === epoch) {
          schedule()
        }
      }
    }

    const schedule = () => {
      if (disposed || epochRef.current !== epoch) return
      const [start, end] = windowRangeRef.current
      const anchor = currentPageRef.current

      // Cancel far off-window render tasks immediately so scrolling/jumping never queues behind old pages.
      for (const [pageNumber, task] of renderTasksRef.current.entries()) {
        if (pageNumber < start - 2 || pageNumber > end + 2) {
          try {
            task.cancel()
          } catch {
            /* already settled */
          }
          renderTasksRef.current.delete(pageNumber)
        }
      }

      const candidates: number[] = []
      for (let p = start; p <= end; p += 1) {
        const cached = pageCacheRef.current.get(p)
        if (cached && cached.zoom === zoom && cached.rotation === rotation) continue
        if (inFlight.has(p)) continue
        if ((retryCounts.get(p) ?? 0) > 3) continue
        candidates.push(p)
      }
      candidates.sort((a, b) => Math.abs(a - anchor) - Math.abs(b - anchor))

      while (inFlight.size < MAX_CONCURRENT_RENDERS && candidates.length > 0) {
        const nextPage = candidates.shift()!
        void renderSinglePage(nextPage)
      }
    }

    scheduleRenderRef.current = schedule
    schedule()

    return () => {
      disposed = true
      scheduleRenderRef.current = () => {}
      epochRef.current += 1
      if (retryTimer) window.clearTimeout(retryTimer)
      if (sizeTickRaf) window.cancelAnimationFrame(sizeTickRaf)
      if (renderTickRaf) window.cancelAnimationFrame(renderTickRaf)
      for (const task of renderTasksRef.current.values()) {
        try {
          task.cancel()
        } catch {
          /* already settled */
        }
      }
      renderTasksRef.current.clear()
    }
  }, [isPdf, pdfStatus, pageCount, zoom, rotation, documentId, documentVersion, attachCachedPageToShell])

  useEffect(() => {
    scheduleRenderRef.current()
  }, [windowRange, currentPage])

  useEffect(() => {
    if (!isPdf || !documentId || pdfStatus !== 'ready') return
    if (currentPage === lastSavedPageRef.current) return
    const timer = window.setTimeout(() => {
      lastSavedPageRef.current = currentPage
      void api.call('reader.call', {
        workspace,
        method: 'reader.position.set',
        params: { id: documentId, locator: { page: currentPage }, activate: false },
      }).catch(() => {})
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [isPdf, documentId, pdfStatus, currentPage, workspace])

  const pendingFlowJumpCardRef = useRef<{ cardId: string; section: number | null } | null>(null)
  const currentSectionRef = useRef(currentSection)
  currentSectionRef.current = currentSection
  const flowLoadingRef = useRef(flowLoading)
  flowLoadingRef.current = flowLoading
  const flowSectionReady =
    Boolean(
      isFlow &&
        !flowLoading &&
        documentId &&
        flowContent &&
        flowContent.docId === documentId &&
        flowContent.section === currentSection,
    )
  const flowContentLoadedRef = useRef(false)
  flowContentLoadedRef.current = flowSectionReady

  useEffect(() => {
    pendingFlowJumpCardRef.current = null
    setCurrentSection(Math.max(0, Number(doc?.position?.section) || 0))
    setFlowContent(null)
    setFlowError(false)
    setTocNodes(null)
    setTocLoading(false)
    setTocOpen(false)
    setSearchOpen(false)
    setSearchQuery('')
    setSearchMatches([])
    setPendingSelection(null)
    setNoteOpen(false)
    setNoteText('')
    setAreaMode(false)
    areaDragRef.current = null
    setDraftArea(null)
    setCompareOpen(false)
    setComparePage(1)
    onReadProgress?.(0, false)
    onContentStats?.(null)
  }, [documentId, onContentStats, onReadProgress])

  useEffect(() => {
    if (!isFlow || !flowContent) {
      if (!isFlow) onContentStats?.(null)
      return
    }
    const rawText =
      flowContent.text && flowContent.text.trim().length > 0
        ? flowContent.text
        : flowContent.html
          ? flowContent.html.replace(/<[^>]+>/g, ' ')
          : ''
    if (!rawText) {
      onContentStats?.({ words: 0, lines: 0, chars: 0 })
      return
    }
    const words = (rawText.match(/[\u4e00-\u9fff\u3400-\u4dbf]|[A-Za-z0-9_'-]+/g) ?? []).length
    const lines = rawText.split(/\r\n|\r|\n/).length
    onContentStats?.({ words, lines, chars: rawText.length })
  }, [flowContent, isFlow, onContentStats])

  useEffect(() => {
    if (!isFlow || !documentId) return
    let cancelled = false
    const reqDocId = documentId
    const reqSection = currentSection
    setFlowLoading(true)
    setFlowError(false)
    void api.call<ContentResult>('reader.call', {
      workspace,
      method: 'document.content',
      params: { id: reqDocId, section: reqSection },
    }).then((result) => {
      if (cancelled) return
      setFlowContent({
        docId: reqDocId,
        section: reqSection,
        html: typeof result?.html === 'string' ? result.html : '',
        text: typeof result?.text === 'string' ? result.text : '',
      })
      setFlowLoading(false)
    }).catch(() => {
      if (cancelled) return
      if (
        pendingFlowJumpCardRef.current &&
        (pendingFlowJumpCardRef.current.section === null ||
          pendingFlowJumpCardRef.current.section === reqSection)
      ) {
        pendingFlowJumpCardRef.current = null
      }
      setFlowContent(null)
      setFlowError(true)
      setFlowLoading(false)
    })
    return () => { cancelled = true }
  }, [isFlow, documentId, currentSection, workspace])

  useEffect(() => {
    flowScrollRef.current?.scrollTo({ top: 0 })
    setPendingSelection(null)
    onReadProgress?.(0, false)
  }, [currentSection, onReadProgress])

  useEffect(() => {
    if (!isFlow || !documentId) return
    const timer = window.setTimeout(() => {
      void api.call('reader.call', {
        workspace,
        method: 'reader.position.set',
        params: { id: documentId, locator: { section: currentSection }, activate: false },
      }).catch(() => {})
    }, 800)
    return () => window.clearTimeout(timer)
  }, [isFlow, documentId, currentSection, workspace])

  useEffect(() => {
    if (!isPdf || !compareOpen || pdfStatus !== 'ready' || !pdfRef.current) return
    let cancelled = false
    if (compareRenderTaskRef.current) {
      try {
        compareRenderTaskRef.current.cancel()
      } catch {
        /* ignore */
      }
      compareRenderTaskRef.current = null
    }
    const targetPage = clamp(comparePage, 1, Math.max(1, pageCount))
    void pdfRef.current.getPage(targetPage).then(async (p) => {
      if (cancelled || !compareCanvasRef.current) return
      const vp = p.getViewport({ scale: Math.max(0.65, Math.min(1.15, zoom * 0.9)) })
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const wPx = Math.max(1, Math.floor(vp.width * dpr))
      const hPx = Math.max(1, Math.floor(vp.height * dpr))
      const offscreen = document.createElement('canvas')
      offscreen.width = wPx
      offscreen.height = hPx
      const task = p.render({
        canvas: offscreen,
        viewport: vp,
        transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
      })
      compareRenderTaskRef.current = task
      await task.promise
      if (cancelled || !compareCanvasRef.current) return
      const canvas = compareCanvasRef.current
      canvas.width = wPx
      canvas.height = hPx
      canvas.style.width = `${Math.round(vp.width)}px`
      canvas.style.height = `${Math.round(vp.height)}px`
      const ctx = canvas.getContext('2d')
      ctx?.drawImage(offscreen, 0, 0)
      offscreen.width = 0
      offscreen.height = 0
    }).catch(() => {})
    return () => {
      cancelled = true
      if (compareRenderTaskRef.current) {
        try {
          compareRenderTaskRef.current.cancel()
        } catch {
          /* ignore */
        }
        compareRenderTaskRef.current = null
      }
    }
  }, [isPdf, compareOpen, comparePage, pdfStatus, pageCount, zoom, documentId, documentVersion])

  useEffect(() => {
    if (!jumpTarget) return
    const targetCard = jumpTarget.cardId ?? activeCardIdRef.current
    if (isPdf) {
      if (typeof jumpTarget.page === 'number' && pageCount > 0) {
        const clampedPage = clamp(jumpTarget.page, 1, pageCount)
        scrollToPage(clampedPage, jumpTarget.pageOffset, true)
        if (jumpTarget.quote?.trim()) {
          setActiveTrace({ page: clampedPage, quote: jumpTarget.quote.trim(), seq: jumpTarget.seq })
        } else {
          setActiveTrace(null)
        }
      } else if (jumpTarget.quote?.trim() && pageCount > 0) {
        const fallbackPage = clamp(currentPageRef.current || 1, 1, pageCount)
        setActiveTrace({ page: fallbackPage, quote: jumpTarget.quote.trim(), seq: jumpTarget.seq })
      }
    } else {
      const nextSection =
        typeof jumpTarget.section === 'number' ? Math.max(0, jumpTarget.section) : undefined
      const switchingSection =
        nextSection !== undefined && nextSection !== currentSectionRef.current
      pendingFlowJumpCardRef.current = targetCard
        ? { cardId: targetCard, section: nextSection ?? null }
        : null
      if (nextSection !== undefined) {
        setCurrentSection(nextSection)
      }
      const scroller = flowScrollRef.current
      if (scroller && targetCard && !switchingSection && !flowLoadingRef.current && flowContentLoadedRef.current) {
        const markEl = scroller.querySelector<HTMLElement>(
          `mark.nsp-flow-mark[data-flow-hl-card="${CSS.escape(targetCard)}"]`,
        )
        if (markEl) {
          pendingFlowJumpCardRef.current = null
          markEl.scrollIntoView({ block: 'center', behavior: motionAllowed() ? 'smooth' : 'auto' })
        } else {
          const hasPendingMarkText = (highlights ?? []).some(
            (h) =>
              h.visible !== false &&
              h.cardId === targetCard &&
              (typeof h.section !== 'number' || h.section === currentSectionRef.current) &&
              (h.text || '').trim().length >= 2,
          )
          if (!hasPendingMarkText) {
            pendingFlowJumpCardRef.current = null
          }
        }
      }
    }
    if (targetCard) {
      setFlashCardId(null)
      const raf = requestAnimationFrame(() => setFlashCardId(targetCard))
      const timer = window.setTimeout(() => setFlashCardId((cur) => (cur === targetCard ? null : cur)), 2400)
      return () => {
        cancelAnimationFrame(raf)
        window.clearTimeout(timer)
      }
    }
  }, [jumpTarget, jumpTarget?.seq, isPdf, pageCount, scrollToPage])

  // Apply dynamic cross-span passage highlight when tracing from a MindMap branch into PDF text layer
  useEffect(() => {
    if (!isPdf) return
    for (const [pageNum, shell] of pageShellRefs.current.entries()) {
      const layer = shell.querySelector<HTMLElement>('.nsp-text-layer')
      if (!layer) continue
      syncPdfPageTraceHighlights(pageNum, layer)
    }
    if (!activeTrace) {
      for (const cached of pageCacheRef.current.values()) {
        if (cached.textHostClone.querySelector('mark.nsp-trace-mark')) {
          clearPdfTextLayerTraceHighlights(cached.textHostClone)
        }
      }
    }
  }, [isPdf, activeTrace, windowRange, renderTick, zoom, rotation, syncPdfPageTraceHighlights])

  useEffect(() => {
    if (!isPdf || !activeCardId || pageCount <= 0) return
    if (jumpTarget?.cardId === activeCardId && typeof jumpTarget?.page === 'number') return
    const firstRectY = activeHighlight?.rects?.[0]?.y
    if (typeof activeHighlightPage === 'number') scrollToPage(activeHighlightPage, firstRectY)
    // Only scroll when the selected card ID changes, NOT when card notes/colors recompute highlights!
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPdf, activeCardId, pageCount])

  useEffect(() => {
    if (!searchOpen) return
    const query = searchQuery.trim()
    if (!query || !documentId) {
      setSearchMatches([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void api.call<SearchResult>('reader.call', {
        workspace,
        method: 'document.search',
        params: { id: documentId, query },
      }).then((result) => {
        if (!cancelled) {
          setSearchMatches(Array.isArray(result?.matches) ? result.matches : [])
          setActiveSearchIdx(0)
        }
      }).catch(() => {
        if (!cancelled) setSearchMatches([])
      })
    }, 220)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [searchOpen, searchQuery, documentId, workspace])

  // Real in-page PDF text-layer cross-span exact phrase search highlighting
  useEffect(() => {
    if (!isPdf) return
    const q = searchOpen ? searchQuery.trim() : ''
    for (const [pageNumber, shell] of pageShellRefs.current.entries()) {
      const layer = shell.querySelector<HTMLElement>('.nsp-text-layer')
      if (!layer) continue
      syncPdfPageSearchHighlights(pageNumber, layer)
    }
    if (!q) {
      for (const cached of pageCacheRef.current.values()) {
        if (cached.textHostClone.querySelector('mark.nsp-search-mark')) {
          applyPdfTextLayerSearchHighlights(cached.textHostClone, '')
        }
      }
    }
  }, [isPdf, searchOpen, searchQuery, searchMatches, activeSearchIdx, windowRange, renderTick, zoom, rotation, syncPdfPageSearchHighlights])

  // Dismiss portaled display/color popovers on outside click
  useEffect(() => {
    if (!displayPopoverOpen && !colorPopoverOpen) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (
        displayPopoverOpen &&
        target &&
        !displayPopoverRef.current?.contains(target) &&
        !displayBtnRef.current?.contains(target)
      ) {
        setDisplayPopoverOpen(false)
      }
      if (
        colorPopoverOpen &&
        target &&
        !colorPopoverRef.current?.contains(target) &&
        !colorBtnRef.current?.contains(target)
      ) {
        setColorPopoverOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [displayPopoverOpen, colorPopoverOpen])

  useEffect(() => () => {
    if (autoToastTimerRef.current) window.clearTimeout(autoToastTimerRef.current)
  }, [])

  // Spacebar temporary Hand-Pan while hovering/focused inside PDF pane
  useEffect(() => {
    if (!isPdf) return
    const isTypingTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null
      if (!el) return false
      return Boolean(
        el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.tagName === 'BUTTON' ||
          el.isContentEditable ||
          el.closest('[aria-modal="true"]'),
      )
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      if (!isLibrarySurfaceActive(rootRef.current, active)) return
      if (!pointerInsideRef.current && !rootRef.current?.contains(document.activeElement)) return
      if (isTypingTarget(event.target)) return
      event.preventDefault()
      setSpacePanning(true)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePanning(false)
    }
    const onBlur = () => setSpacePanning(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [isPdf])

  const handleScrollerPanDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isPanMode || event.button !== 0) return
      const scroller = scrollerRef.current
      if (!scroller) return
      if ((event.target as HTMLElement | null)?.closest('button, input')) return
      event.preventDefault()
      scroller.setPointerCapture(event.pointerId)
      panDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scrollLeft: scroller.scrollLeft,
        scrollTop: scroller.scrollTop,
      }
      setPanDragging(true)
    },
    [isPanMode],
  )

  const handleScrollerPanMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current
    const scroller = scrollerRef.current
    if (!drag || !scroller || drag.pointerId !== event.pointerId) return
    scroller.scrollLeft = drag.scrollLeft - (event.clientX - drag.startX)
    scroller.scrollTop = drag.scrollTop - (event.clientY - drag.startY)
  }, [])

  const cleanupInkStrokeRef = useRef<(() => void) | null>(null)

  const abortDocumentPointerInteractions = useCallback(() => {
    cleanupInkStrokeRef.current?.()
    if (panDragRef.current) {
      const pid = panDragRef.current.pointerId
      panDragRef.current = null
      setPanDragging(false)
      try {
        if (scrollerRef.current?.hasPointerCapture(pid)) {
          scrollerRef.current.releasePointerCapture(pid)
        }
      } catch {
        /* ignore */
      }
    }
    if (areaDragRef.current) {
      const { page, pointerId } = areaDragRef.current
      areaDragRef.current = null
      setDraftArea(null)
      const shell = pageShellRefs.current.get(page)
      try {
        if (shell?.hasPointerCapture(pointerId)) shell.releasePointerCapture(pointerId)
      } catch {
        /* ignore */
      }
    }
  }, [])

  useEffect(() => {
    const onBlur = () => abortDocumentPointerInteractions()
    const onVisChange = () => {
      if (document.hidden) abortDocumentPointerInteractions()
    }
    const onGlobalCancel = () => abortDocumentPointerInteractions()
    window.addEventListener('blur', onBlur)
    window.addEventListener('pointercancel', onGlobalCancel)
    document.addEventListener('visibilitychange', onVisChange)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pointercancel', onGlobalCancel)
      document.removeEventListener('visibilitychange', onVisChange)
      abortDocumentPointerInteractions()
    }
  }, [abortDocumentPointerInteractions])

  useEffect(() => {
    abortDocumentPointerInteractions()
  }, [abortDocumentPointerInteractions, documentId])

  useEffect(() => {
    if (!isPanMode && panDragRef.current) {
      const pid = panDragRef.current.pointerId
      panDragRef.current = null
      setPanDragging(false)
      try {
        if (scrollerRef.current?.hasPointerCapture(pid)) {
          scrollerRef.current.releasePointerCapture(pid)
        }
      } catch {
        /* ignore */
      }
    }
  }, [isPanMode])

  useEffect(() => {
    if (!penMode) cleanupInkStrokeRef.current?.()
  }, [penMode])

  const handleScrollerPanEnd = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    panDragRef.current = null
    setPanDragging(false)
    try {
      if (event.currentTarget.hasPointerCapture(drag.pointerId)) {
        event.currentTarget.releasePointerCapture(drag.pointerId)
      }
    } catch {
      /* ignore */
    }
  }, [])

  const handleInkPointerDown = useCallback(
    (pageNumber: number, event: ReactPointerEvent<SVGSVGElement>) => {
      if (!penMode || event.button !== 0) return
      const box = event.currentTarget.getBoundingClientRect()
      if (!box.width || !box.height) return
      event.preventDefault()
      event.stopPropagation()
      const startX = clamp((event.clientX - box.left) / box.width, 0, 1)
      const startY = clamp((event.clientY - box.top) / box.height, 0, 1)
      let currentStroke: InkStroke = {
        id: `ink_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        color: penColor,
        width: 2.6,
        points: [[startX, startY]],
      }
      setPendingSelection(null)
      setActiveStroke({ page: pageNumber, stroke: currentStroke })

      const onMove = (ev: PointerEvent) => {
        const curX = clamp((ev.clientX - box.left) / box.width, 0, 1)
        const curY = clamp((ev.clientY - box.top) / box.height, 0, 1)
        const prev = currentStroke.points[currentStroke.points.length - 1]
        if (!prev || Math.hypot(curX - prev[0], curY - prev[1]) >= 0.003) {
          currentStroke = { ...currentStroke, points: [...currentStroke.points, [curX, curY]] }
          setActiveStroke({ page: pageNumber, stroke: currentStroke })
        }
      }

      const finish = (ev: PointerEvent | null) => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('blur', onCancel)
        document.removeEventListener('visibilitychange', onVis)
        cleanupInkStrokeRef.current = null
        setActiveStroke(null)
        if (!ev) return
        const endX = clamp((ev.clientX - box.left) / box.width, 0, 1)
        const endY = clamp((ev.clientY - box.top) / box.height, 0, 1)
        const finalPoints: Array<[number, number]> = [...currentStroke.points, [endX, endY]]
        if (finalPoints.length >= 2) {
          const finalized: InkStroke = { ...currentStroke, points: finalPoints }
          const targetDocId = documentIdRef.current
          setPenStrokes((prev) => {
            const list = prev[pageNumber] ? [...prev[pageNumber], finalized] : [finalized]
            return { ...prev, [pageNumber]: list }
          })
          if (targetDocId) {
            enqueueAnnotationOp(async () => {
              try {
                const res = await callDocMutation(targetDocId, 'document.ink.add', {
                  page: pageNumber,
                  strokeId: finalized.id,
                  color: finalized.color,
                  width: finalized.width,
                  points: finalized.points,
                })
                if (documentIdRef.current === targetDocId) {
                  setPenStrokes(normalizeCoreInk(res))
                }
              } catch {
                const fresh = await api
                  .call('reader.call', { workspace, method: 'document.ink.list', params: { id: targetDocId } })
                  .catch(() => null)
                if (fresh && documentIdRef.current === targetDocId) {
                  setPenStrokes(normalizeCoreInk(fresh))
                }
              }
            })
          }
        }
      }
      const onUp = (ev: PointerEvent) => finish(ev)
      const onCancel = () => finish(null)
      const onVis = () => {
        if (document.hidden) finish(null)
      }
      cleanupInkStrokeRef.current?.()
      cleanupInkStrokeRef.current = onCancel
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('blur', onCancel)
      document.addEventListener('visibilitychange', onVis)
    },
    [documentId, workspace, penColor, penMode, callDocMutation, enqueueAnnotationOp],
  )

  const handlePageAreaPointerDown = useCallback(
    (pageNumber: number, event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || penMode) return
      if (!areaMode && !event.altKey) return
      if ((event.target as HTMLElement | null)?.closest('.nsp-highlight, .nsp-margin-note-pill')) return
      const shell = pageShellRefs.current.get(pageNumber)
      if (!shell) return
      const box = shell.getBoundingClientRect()
      if (!box.width || !box.height) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.setPointerCapture(event.pointerId)
      const x = clamp((event.clientX - box.left) / box.width, 0, 1)
      const y = clamp((event.clientY - box.top) / box.height, 0, 1)
      areaDragRef.current = { page: pageNumber, startX: x, startY: y, pointerId: event.pointerId, box }
      setPendingSelection(null)
      setDraftArea({ page: pageNumber, x, y, width: 0, height: 0 })
    },
    [areaMode, penMode],
  )

  const handlePageAreaPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = areaDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const curX = clamp((event.clientX - drag.box.left) / drag.box.width, 0, 1)
    const curY = clamp((event.clientY - drag.box.top) / drag.box.height, 0, 1)
    setDraftArea({
      page: drag.page,
      x: Math.min(drag.startX, curX),
      y: Math.min(drag.startY, curY),
      width: Math.abs(curX - drag.startX),
      height: Math.abs(curY - drag.startY),
    })
  }, [])

  const handlePageAreaPointerCancel = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = areaDragRef.current
    areaDragRef.current = null
    if (drag && event.currentTarget.hasPointerCapture(drag.pointerId)) {
      event.currentTarget.releasePointerCapture(drag.pointerId)
    }
    setDraftArea(null)
  }, [])

  const handlePageAreaPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = areaDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    areaDragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const curX = clamp((event.clientX - drag.box.left) / drag.box.width, 0, 1)
    const curY = clamp((event.clientY - drag.box.top) / drag.box.height, 0, 1)
    const x = Math.min(drag.startX, curX)
    const y = Math.min(drag.startY, curY)
    const width = Math.min(1 - x, Math.abs(curX - drag.startX))
    const height = Math.min(1 - y, Math.abs(curY - drag.startY))
    setDraftArea(null)
    if (width < 0.015 || height < 0.015) return
    const screenLeft = drag.box.left + x * drag.box.width
    const screenTop = drag.box.top + y * drag.box.height
    const screenBottom = screenTop + height * drag.box.height
    const screenRight = screenLeft + width * drag.box.width
    const screenCenterX = screenLeft + (width * drag.box.width) / 2

    // Capture a crisp PNG snapshot of the boxed formula/architecture diagram directly from the rendered PDF canvas
    // and collect any overlapping text spans inside the marquee for hybrid visual + text AI grounding.
    let snapshotDataUrl: string | undefined
    let extractedText = ''
    const shell = pageShellRefs.current.get(drag.page)
    if (shell) {
      const canvas = shell.querySelector<HTMLCanvasElement>('.nsp-canvas-host canvas')
      if (canvas && canvas.width > 0 && canvas.height > 0) {
        try {
          const sx = Math.max(0, Math.floor(x * canvas.width))
          const sy = Math.max(0, Math.floor(y * canvas.height))
          const sw = Math.max(1, Math.min(canvas.width - sx, Math.ceil(width * canvas.width)))
          const sh = Math.max(1, Math.min(canvas.height - sy, Math.ceil(height * canvas.height)))
          const maxOutW = 900
          const scaleOut = sw > maxOutW ? maxOutW / sw : 1
          const cropCanvas = document.createElement('canvas')
          cropCanvas.width = Math.max(1, Math.round(sw * scaleOut))
          cropCanvas.height = Math.max(1, Math.round(sh * scaleOut))
          const ctx = cropCanvas.getContext('2d')
          if (ctx) {
            ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height)
            snapshotDataUrl = cropCanvas.toDataURL('image/png')
          }
          cropCanvas.width = 0
          cropCanvas.height = 0
        } catch {
          /* non-fatal if canvas is tainted or unloaded */
        }
      }
      const textLayer = shell.querySelector<HTMLElement>('.nsp-text-layer')
      if (textLayer) {
        const parts: string[] = []
        for (const span of textLayer.querySelectorAll<HTMLElement>('span')) {
          const r = span.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) continue
          const cx = r.left + r.width / 2
          const cy = r.top + r.height / 2
          if (cx >= screenLeft - 4 && cx <= screenRight + 4 && cy >= screenTop - 4 && cy <= screenBottom + 4) {
            const txt = (span.textContent || '').trim()
            if (txt) parts.push(txt)
          }
        }
        if (parts.length > 0) extractedText = sliceUtf16Safe(parts.join(' '), 4000)
      }
    }

    const nextSel: PendingSelection = {
      text: '',
      ...(extractedText ? { aiContextText: extractedText } : {}),
      ...(snapshotDataUrl ? { snapshotDataUrl } : {}),
      locator: { page: drag.page },
      selection: { rects: [{ page: drag.page, x, y, width, height }] },
      anchor: { centerX: screenCenterX, top: screenTop, bottom: screenBottom },
    }
    if (autoExcerpt && onCreateExcerpt) {
      void submitSelectionDirectlyRef.current(nextSel)
    } else {
      setPendingSelection(nextSel)
    }
  }, [autoExcerpt, onCreateExcerpt])

  const undoPageInk = useCallback(() => {
    const list = penStrokesRef.current[currentPage]
    if (!list || list.length === 0) return
    const targetStroke = list[list.length - 1]
    const targetDocId = documentIdRef.current
    setPenStrokes((prev) => {
      const cur = prev[currentPage]
      if (!cur || cur.length === 0) return prev
      const nextList = cur.filter((s) => s.id !== targetStroke.id)
      const next = { ...prev }
      if (nextList.length === 0) delete next[currentPage]
      else next[currentPage] = nextList
      return next
    })
    if (targetDocId && targetStroke?.id) {
      enqueueAnnotationOp(async () => {
        try {
          const res = await callDocMutation(targetDocId, 'document.ink.remove', {
            strokeId: targetStroke.id,
          })
          if (documentIdRef.current === targetDocId) {
            setPenStrokes(normalizeCoreInk(res))
          }
        } catch {
          const fresh = await api
            .call('reader.call', { workspace, method: 'document.ink.list', params: { id: targetDocId } })
            .catch(() => null)
          if (fresh && documentIdRef.current === targetDocId) {
            setPenStrokes(normalizeCoreInk(fresh))
          }
        }
      })
    }
  }, [currentPage, documentId, workspace, callDocMutation, enqueueAnnotationOp])

  const clearPageInk = useCallback(() => {
    if (!penStrokesRef.current[currentPage]?.length) return
    const targetDocId = documentIdRef.current
    const pageToClear = currentPage
    setPenStrokes((prev) => {
      if (!prev[pageToClear]?.length) return prev
      const next = { ...prev }
      delete next[pageToClear]
      return next
    })
    if (targetDocId) {
      enqueueAnnotationOp(async () => {
        try {
          const res = await callDocMutation(targetDocId, 'document.ink.remove', {
            page: pageToClear,
          })
          if (documentIdRef.current === targetDocId) {
            setPenStrokes(normalizeCoreInk(res))
          }
        } catch {
          const fresh = await api
            .call('reader.call', { workspace, method: 'document.ink.list', params: { id: targetDocId } })
            .catch(() => null)
          if (fresh && documentIdRef.current === targetDocId) {
            setPenStrokes(normalizeCoreInk(fresh))
          }
        }
      })
    }
  }, [currentPage, workspace, callDocMutation, enqueueAnnotationOp])

  useEffect(() => () => {
    if (scrollFrameRef.current) cancelAnimationFrame(scrollFrameRef.current)
    if (flowScrollFrameRef.current) cancelAnimationFrame(flowScrollFrameRef.current)
  }, [])

  const loadToc = useCallback(async () => {
    const targetDocId = documentIdRef.current
    if (!targetDocId) return
    setTocLoading(true)
    try {
      const result = await api.call<TocResult>('reader.call', {
        workspace,
        method: 'toc.list',
        params: { id: targetDocId },
      })
      if (documentIdRef.current === targetDocId) {
        setTocNodes(Array.isArray(result?.toc) ? result.toc : [])
      }
    } catch {
      if (documentIdRef.current === targetDocId) setTocNodes([])
    } finally {
      if (documentIdRef.current === targetDocId) setTocLoading(false)
    }
  }, [workspace])

  const toggleToc = useCallback(() => {
    if (!tocOpen && tocNodes === null) void loadToc()
    setTocOpen((open) => {
      if (!open) setSearchOpen(false)
      return !open
    })
  }, [tocOpen, tocNodes, loadToc])

  const dismissFloatingSelection = useCallback(() => {
    setPendingSelection((current) => (current ? null : current))
    setActiveHlPopover((current) => (current ? null : current))
    setNoteOpen(false)
    setNoteText('')
    setCopiedSelection(false)
  }, [])

  useEffect(() => {
    window.addEventListener('resize', dismissFloatingSelection)
    return () => window.removeEventListener('resize', dismissFloatingSelection)
  }, [dismissFloatingSelection])

  const handleScroll = useCallback(() => {
    if (!mainPdfScrollingRef.current) {
      mainPdfScrollingRef.current = true
      for (const listener of mainPdfScrollListenersRef.current) listener(true)
    }
    if (mainPdfScrollIdleTimerRef.current) {
      window.clearTimeout(mainPdfScrollIdleTimerRef.current)
    }
    mainPdfScrollIdleTimerRef.current = window.setTimeout(() => {
      mainPdfScrollIdleTimerRef.current = 0
      if (mainPdfScrollingRef.current) {
        mainPdfScrollingRef.current = false
        for (const listener of mainPdfScrollListenersRef.current) listener(false)
      }
    }, 180)
    if (scrollFrameRef.current) return
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = 0
      if (!noteOpen) {
        setPendingSelection((current) => (current ? null : current))
      }
      setActiveHlPopover((current) => (current ? null : current))
      const scroller = scrollerRef.current
      if (!scroller || pageCount <= 0) return
      const { offsets } = layoutMetricsRef.current
      const scrollTop = scroller.scrollTop
      const viewHeight = Math.max(scroller.clientHeight, 600)
      const centerPage = pageAtOffset(offsets, pageCount, scrollTop + viewHeight * 0.5)
      const topPage = pageAtOffset(offsets, pageCount, Math.max(0, scrollTop - 320))
      const bottomPage = pageAtOffset(offsets, pageCount, scrollTop + viewHeight + 320)
      const nextStart = clamp(topPage - WINDOW_OVERSCAN + 1, 1, pageCount)
      const nextEnd = clamp(bottomPage + WINDOW_OVERSCAN - 1, 1, pageCount)
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      onReadProgress?.(maxScroll > 48 ? clamp(scrollTop / maxScroll, 0, 1) : 0, maxScroll > 48)
      setCurrentPage((prev) => (prev === centerPage ? prev : centerPage))
      setWindowRange((prev) => (prev[0] === nextStart && prev[1] === nextEnd ? prev : [nextStart, nextEnd]))
    })
  }, [pageCount, noteOpen, onReadProgress])

  const handleFlowScroll = useCallback(() => {
    dismissFloatingSelection()
    if (flowScrollFrameRef.current) return
    flowScrollFrameRef.current = requestAnimationFrame(() => {
      flowScrollFrameRef.current = 0
      const scroller = flowScrollRef.current
      if (!scroller) return
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      onReadProgress?.(maxScroll > 48 ? clamp(scroller.scrollTop / maxScroll, 0, 1) : 0, maxScroll > 48)
    })
  }, [dismissFloatingSelection, onReadProgress])

  const clearSelection = useCallback(() => {
    window.getSelection()?.removeAllRanges()
    setPendingSelection(null)
    setNoteOpen(false)
    setNoteText('')
  }, [])

  const handlePdfMouseUp = useCallback(() => {
    const root = pagesRef.current
    const selection = window.getSelection()
    if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setPendingSelection(null)
      return
    }
    const range = selection.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return
    const text = selection.toString().replace(/\s+/g, ' ').trim()
    if (!text) {
      setPendingSelection(null)
      return
    }
    const clientRects = Array.from(range.getClientRects())
    const rects: NormalizedRect[] = []
    // Only the ~7–10 virtualized shells are mounted in pageShellRefs — O(1) hit-test!
    const mountedPages = Array.from(pageShellRefs.current.entries()).sort((a, b) => a[0] - b[0])
    for (const [pageNumber, shell] of mountedPages) {
      const box = shell.getBoundingClientRect()
      if (!box.width || !box.height) continue
      for (const rect of clientRects) {
        const left = Math.max(rect.left, box.left)
        const right = Math.min(rect.right, box.right)
        const top = Math.max(rect.top, box.top)
        const bottom = Math.min(rect.bottom, box.bottom)
        if (right - left < 1 || bottom - top < 1) continue
        rects.push({
          page: pageNumber,
          x: (left - box.left) / box.width,
          y: (top - box.top) / box.height,
          width: (right - left) / box.width,
          height: (bottom - top) / box.height,
        })
      }
    }
    if (!rects.length) {
      setPendingSelection(null)
      return
    }
    const nextSel: PendingSelection = {
      text,
      locator: { page: rects[0].page },
      selection: { rects },
      anchor: selectionAnchor(range),
    }
    if (autoExcerpt && onCreateExcerpt) {
      void submitSelectionDirectlyRef.current(nextSel)
    } else {
      setPendingSelection(nextSel)
    }
  }, [autoExcerpt, onCreateExcerpt])

  const handleFlowMouseUp = useCallback(() => {
    const content = flowContentRef.current
    const selection = window.getSelection()
    if (!content || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setPendingSelection(null)
      return
    }
    const range = selection.getRangeAt(0)
    if (!content.contains(range.commonAncestorContainer)) return
    const text = selection.toString().replace(/\s+/g, ' ').trim()
    if (!text) {
      setPendingSelection(null)
      return
    }
    try {
      const prefix = document.createRange()
      prefix.selectNodeContents(content)
      prefix.setEnd(range.startContainer, range.startOffset)
      const start = prefix.toString().length
      const end = start + selection.toString().length
      const nextSel: PendingSelection = {
        text,
        locator: { section: currentSection },
        selection: { start, end },
        anchor: selectionAnchor(range),
      }
      if (autoExcerpt && onCreateExcerpt) {
        void submitSelectionDirectlyRef.current(nextSel)
      } else {
        setPendingSelection(nextSel)
      }
    } catch {
      setPendingSelection(null)
    }
  }, [currentSection, autoExcerpt, onCreateExcerpt])

  const submitSelectionDirectly = useCallback(
    async (
      sel: PendingSelection,
      note?: string,
      mode: 'new' | 'child' | 'merge' = 'new',
      overrideColor?: ExcerptColor,
      asCloze = false,
    ) => {
      if (!sel || submittingExcerptRef.current) return
      submittingExcerptRef.current = true
      setSubmittingExcerpt(true)
      const usedColor = overrideColor ?? excerptColor
      const effectiveMode =
        mode === 'new' && autoExcerpt && captureAsChild && selectedCardForMerge?.id ? 'child' : mode
      const draft: ExcerptDraft = {
        text: sel.text,
        color: usedColor,
        annotationStyle: excerptStyle,
        ...(effectiveMode === 'child' && selectedCardForMerge?.id ? { parentId: selectedCardForMerge.id } : {}),
        ...(asCloze ? { cloze: true } : {}),
        sourceAnchor: {
          x: sel.anchor.centerX,
          y: (sel.anchor.top + sel.anchor.bottom) / 2,
        },
        locator: sel.locator,
        selection: sel.selection,
      }
      if (note && note.trim()) draft.note = note.trim()
      try {
        if (effectiveMode === 'merge' && selectedCardForMerge?.id && onAppendExcerpt) {
          await onAppendExcerpt(draft, selectedCardForMerge.id)
        } else {
          await onCreateExcerpt?.(draft)
        }
        clearSelection()
        if (areaMode && !autoExcerpt) setAreaMode(false)
        if (autoExcerpt || asCloze) {
          setAutoExcerptToast(
            asCloze
              ? lt('Cloze Flashcard created & added to Map', '已生成挖空复习闪卡并加入脑图')
              : sel.text
                ? lt('Highlighted & added to MindMap', '已自动上色并加入脑图')
                : lt('Area excerpt added to MindMap', '框选区域已加入脑图'),
          )
          if (autoToastTimerRef.current) window.clearTimeout(autoToastTimerRef.current)
          autoToastTimerRef.current = window.setTimeout(() => {
            autoToastTimerRef.current = 0
            setAutoExcerptToast('')
          }, 1650)
        }
      } catch {
        // Keep selection intact if mutation fails.
      } finally {
        submittingExcerptRef.current = false
        setSubmittingExcerpt(false)
      }
    },
    [
      excerptColor,
      excerptStyle,
      autoExcerpt,
      captureAsChild,
      selectedCardForMerge,
      onAppendExcerpt,
      onCreateExcerpt,
      clearSelection,
      areaMode,
    ],
  )

  const submitSelectionDirectlyRef = useRef(submitSelectionDirectly)
  submitSelectionDirectlyRef.current = submitSelectionDirectly

  const submitExcerpt = useCallback(
    async (
      note?: string,
      mode: 'new' | 'child' | 'merge' = 'new',
      overrideColor?: ExcerptColor,
      asCloze = false,
    ) => {
      if (!pendingSelection) return
      await submitSelectionDirectly(pendingSelection, note, mode, overrideColor, asCloze)
    },
    [pendingSelection, submitSelectionDirectly],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (!isLibrarySurfaceActive(rootRef.current, active)) return
      if (event.key === 'Escape') {
        if (areaDragRef.current) {
          areaDragRef.current = null
          setDraftArea(null)
          return
        }
        if (askAgentOpen) {
          setAskAgentOpen(false)
          return
        }
        if (noteOpen) {
          setNoteOpen(false)
          return
        }
        if (pendingSelection) {
          setPendingSelection(null)
          setAskAgentOpen(false)
          return
        }
        if (displayPopoverOpen) {
          setDisplayPopoverOpen(false)
          return
        }
        if (colorPopoverOpen) {
          setColorPopoverOpen(false)
          return
        }
        if (activeHlPopover) {
          setActiveHlPopover(null)
          return
        }
        if (areaMode) {
          setAreaMode(false)
          return
        }
        if (penMode) {
          setPenMode(false)
          return
        }
        if (handMode) {
          setHandMode(false)
          return
        }
        if (searchOpen) {
          setSearchOpen(false)
          return
        }
        if (tocOpen) {
          setTocOpen(false)
          return
        }
        if (compareOpen) {
          setCompareOpen(false)
        }
        return
      }
      if (
        pendingSelection &&
        !noteOpen &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        ['1', '2', '3', '4', '5', '6', '7', '8'].includes(event.key)
      ) {
        const target = event.target as HTMLElement | null
        if (
          hasVisibleOverlay('[aria-modal="true"]') ||
          (target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.tagName === 'SELECT' ||
              target.isContentEditable ||
              Boolean(target.closest('[aria-modal="true"]'))))
        ) {
          return
        }
        event.preventDefault()
        const picked = EXCERPT_COLORS[Number(event.key) - 1] ?? 'yellow'
        updateActiveExcerptColor(picked)
        const mode = captureAsChild && selectedCardForMerge?.id ? 'child' : 'new'
        void submitExcerpt(undefined, mode, picked)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [areaMode, handMode, displayPopoverOpen, colorPopoverOpen, activeHlPopover, pendingSelection, noteOpen, tocOpen, searchOpen, compareOpen, captureAsChild, selectedCardForMerge?.id, submitExcerpt, updateActiveExcerptColor])

  const changeZoom = useCallback((delta: number) => {
    if (isFlow) {
      setFlowScale((value) => Math.round(clamp(value + delta, MIN_FLOW_SCALE, MAX_FLOW_SCALE) * 100) / 100)
      return
    }
    const minZ = isImage ? MIN_IMAGE_ZOOM : MIN_PDF_ZOOM
    const maxZ = isImage ? MAX_IMAGE_ZOOM : MAX_PDF_ZOOM
    setUserZoom((value) => Math.round(clamp((value ?? zoom) + delta, minZ, maxZ) * 100) / 100)
  }, [isFlow, isImage, zoom])

  const commitPageInput = useCallback(() => {
    if (!pageCount) return
    const page = Math.trunc(Number(pageInput))
    if (!Number.isFinite(page)) {
      setPageInput(String(currentPage))
      return
    }
    const target = clamp(page, 1, pageCount)
    setPageInput(String(target))
    scrollToPage(target)
  }, [pageInput, pageCount, currentPage, scrollToPage])

  const jumpToLocator = useCallback((locator?: { page?: number; section?: number }) => {
    if (!locator) return
    if (isPdf && typeof locator.page === 'number') {
      scrollToPage(locator.page)
    } else if (typeof locator.section === 'number') {
      pendingFlowJumpCardRef.current = null
      setCurrentSection(Math.max(0, locator.section))
    } else if (typeof locator.page === 'number') {
      scrollToPage(locator.page)
    }
  }, [isPdf, scrollToPage])

  const renderTocNodes = (nodes: TocNode[], depth = 0): ReactNode => {
    const byId = new Map<string, TocNode>()
    for (const n of nodes) if (n.id) byId.set(n.id, n)
    const depthOf = (node: TocNode): number => {
      if (!node.parentId) return depth
      let d = depth
      let cur: TocNode | undefined = node
      let guard = 0
      while (cur?.parentId && byId.has(cur.parentId) && guard < 16) {
        d += 1
        cur = byId.get(cur.parentId)
        guard += 1
      }
      return d
    }
    return nodes.map((node, index) => {
      const nodeDepth = depthOf(node)
      return (
        <div key={node.id ?? `${nodeDepth}-${index}`}>
          <div className="nsp-toc-row-wrap">
            <button
              type="button"
              className="nsp-toc-item"
              style={{ paddingLeft: `${10 + nodeDepth * 12}px` }}
              title={node.title ?? ''}
              onClick={() => jumpToLocator(node.locator)}
            >
              {node.title || lt('Untitled section', '未命名章节')}
            </button>
            {onOpenAiGuide && (
              <button
                type="button"
                className="nsp-toc-chapter-ai"
                data-toc-chapter-ai={node.title || `${nodeDepth}-${index}`}
                title={lt('AI Chapter Guide → MindMap', 'AI 拆解此章节到脑图')}
                aria-label={lt('AI Chapter Guide', 'AI 章节导读')}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenAiGuide({
                    chapterTitle: node.title || undefined,
                    page: typeof node.locator?.page === 'number' ? node.locator.page : undefined,
                    anchorRect: e.currentTarget.getBoundingClientRect(),
                  })
                  setTocOpen(false)
                }}
              >
                <Sparkles size={11} />
              </button>
            )}
          </div>
          {Array.isArray(node.children) && node.children.length > 0 ? renderTocNodes(node.children, nodeDepth + 1) : null}
        </div>
      )
    })
  }

  const stepSearchMatch = useCallback(
    (delta: number) => {
      if (!searchMatches.length) return
      const next = (activeSearchIdx + delta + searchMatches.length) % searchMatches.length
      setActiveSearchIdx(next)
      jumpToLocator(searchMatches[next]?.locator)
    },
    [activeSearchIdx, searchMatches, jumpToLocator],
  )

  const searchToolbarControls = (
    <>
      <button
        type="button"
        className={`nsp-tool${searchOpen ? ' nsp-tool-active' : ''}`}
        aria-pressed={searchOpen}
        onClick={() =>
          setSearchOpen((open) => {
            if (!open) setTocOpen(false)
            return !open
          })
        }
        aria-label={lt('Search document', '搜索文档')}
        title={lt('Search document', '搜索文档')}
      >
        <Icon name="search" />
      </button>
      {searchOpen && (
        <span className="nsp-search-box">
          <Icon name="search" />
          <input
            autoFocus
            aria-label={lt('Search in document', '在文档中搜索')}
            value={searchQuery}
            placeholder={lt('Search in document', '在文档中搜索')}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'Enter' && searchMatches.length > 0) {
                event.preventDefault()
                stepSearchMatch(event.shiftKey ? -1 : 1)
              } else if (event.key === 'ArrowDown' && searchMatches.length > 0) {
                event.preventDefault()
                searchHitRefs.current[0]?.focus()
              }
            }}
          />
          {searchQuery.trim() ? (
            <span className="nsp-search-count">
              {searchMatches.length > 0 ? `${Math.min(activeSearchIdx + 1, searchMatches.length)}/${searchMatches.length}` : '0'}
            </span>
          ) : null}
          {searchMatches.length > 1 && (
            <>
              <button
                type="button"
                className="nsp-tool nsp-search-step"
                aria-label={lt('Previous match', '上一个匹配')}
                onClick={() => stepSearchMatch(-1)}
              >
                <ChevronUp size={12} />
              </button>
              <button
                type="button"
                className="nsp-tool nsp-search-step"
                aria-label={lt('Next match', '下一个匹配')}
                onClick={() => stepSearchMatch(1)}
              >
                <ChevronDown size={12} />
              </button>
            </>
          )}
          <button type="button" className="nsp-tool" aria-label={lt('Close search', '关闭搜索')} onClick={() => setSearchOpen(false)}>
            <Icon name="close" />
          </button>
        </span>
      )}
    </>
  )

  const displayZoom = isFlow ? flowScale : zoom
  const minZoomLimit = isFlow ? MIN_FLOW_SCALE : isImage ? MIN_IMAGE_ZOOM : MIN_PDF_ZOOM
  const maxZoomLimit = isFlow ? MAX_FLOW_SCALE : isImage ? MAX_IMAGE_ZOOM : MAX_PDF_ZOOM

  const zoomControls = (
    <>
      <button type="button" className="nsp-tool" aria-label={lt('Zoom out', '缩小')} title={lt('Zoom out (Pinch)', '缩小（支持双指缩放）')} disabled={displayZoom <= minZoomLimit} onClick={() => changeZoom(-0.15)}>
        <Icon name="remove" />
      </button>
      <button
        ref={zoomPctRef}
        type="button"
        data-reader-zoom-pct="true"
        className="nsp-tool nsp-zoom-pct"
        title={lt('Fit to width / Reset zoom (Pinch trackpad to zoom)', '适应宽度 / 重置缩放（支持双指缩放）')}
        onClick={() => {
          if (isFlow) setFlowScale(1)
          else setUserZoom((prev) => (prev === null ? 1 : null))
        }}
      >
        {Math.round(displayZoom * 100)}%
      </button>
      <button type="button" className="nsp-tool" aria-label={lt('Zoom in', '放大')} title={lt('Zoom in (Pinch)', '放大（支持双指缩放）')} disabled={displayZoom >= maxZoomLimit} onClick={() => changeZoom(0.15)}>
        <Icon name="zoom-in" />
      </button>
    </>
  )

  const openColorPopover = useCallback(() => {
    setDisplayPopoverOpen(false)
    setColorPopoverOpen((open) => {
      if (!open && colorBtnRef.current) {
        const r = colorBtnRef.current.getBoundingClientRect()
        const scale = parseFloat(getComputedStyle(document.documentElement).zoom) || 1
        setColorPopoverPos({
          top: Math.round(r.bottom / scale + 6),
          left: Math.round(clamp(r.left / scale, 12, Math.max(12, window.innerWidth / scale - 270))),
        })
      }
      return !open
    })
  }, [])

  const openDisplayPopover = useCallback(() => {
    setColorPopoverOpen(false)
    setDisplayPopoverOpen((open) => {
      if (!open && displayBtnRef.current) {
        const r = displayBtnRef.current.getBoundingClientRect()
        const scale = parseFloat(getComputedStyle(document.documentElement).zoom) || 1
        setDisplayPopoverPos({
          top: Math.round(r.bottom / scale + 6),
          left: Math.round(clamp(r.right / scale - 252, 12, Math.max(12, window.innerWidth / scale - 264))),
        })
      }
      return !open
    })
  }, [])

  const currentPageBookmarked = bookmarkedPages.has(currentPage)

  const pdfToolbar = (
    <div className="nsp-toolbar" role="toolbar" aria-label={lt('Document tools', '文档工具栏')}>
      <button
        type="button"
        className={`nsp-tool${tocOpen ? ' nsp-tool-active' : ''}`}
        onClick={toggleToc}
        aria-pressed={tocOpen}
        aria-label={lt('Contents', '目录')}
        title={lt('Document Navigator (Outline · Thumbnails · Bookmarks · Notes)', '文档导航（目录 · 缩略图 · 书签 · 标注）')}
      >
        <Icon name="list-unordered" />
        <span className="nsp-tool-label-optional">{lt('Contents', '目录')}</span>
      </button>
      <span className="nsp-divider" />
      <button type="button" className="nsp-tool" aria-label={lt('Previous page', '上一页')} title={lt('Previous page', '上一页')} disabled={currentPage <= 1} onClick={() => scrollToPage(currentPage - 1)}>
        <Icon name="chevron-left" />
      </button>
      <span className="nsp-page-jump">
        <input
          className="nsp-page-input"
          inputMode="numeric"
          aria-label={lt('Page number', '页码')}
          value={pageInput}
          onChange={(event) => setPageInput(event.target.value)}
          onFocus={() => setPageInputFocused(true)}
          onBlur={() => {
            setPageInputFocused(false)
            if (pageInputEscapeRef.current) {
              pageInputEscapeRef.current = false
              setPageInput(String(currentPageRef.current))
              return
            }
            commitPageInput()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              pageInputEscapeRef.current = true
              setPageInput(String(currentPageRef.current))
              event.currentTarget.blur()
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              pageInputEscapeRef.current = false
              commitPageInput()
              event.currentTarget.blur()
            }
          }}
        />
        <span className="nsp-page-total">/ {pageCount || '–'}</span>
      </span>
      <button type="button" className="nsp-tool" aria-label={lt('Next page', '下一页')} title={lt('Next page', '下一页')} disabled={currentPage >= pageCount} onClick={() => scrollToPage(currentPage + 1)}>
        <Icon name="chevron-right" />
      </button>
      <span className="nsp-divider" />
      {zoomControls}
      <span className="nsp-divider" />
      {onCreateExcerpt && (
        <>
          <button
            type="button"
            data-pdf-auto-excerpt="true"
            className={`nsp-tool nsp-auto-excerpt-btn${autoExcerpt ? ' nsp-tool-active is-auto-on' : ''}`}
            aria-pressed={autoExcerpt}
            aria-label={lt('Auto-Excerpt', '划词即摘')}
            title={
              autoExcerpt
                ? lt('Auto-Excerpt ON: selecting text immediately highlights & adds a MindMap card', '划词即摘已开启：选中文本立即上色并加入脑图')
                : lt('Auto-Excerpt: select text to highlight & add to MindMap in one gesture', '划词即摘：开启后选中文本立即上色并加入脑图')
            }
            onClick={() => {
              setAutoExcerpt((v) => !v)
              setHandMode(false)
            }}
          >
            <Zap size={13} />
            <span className="nsp-tool-label-optional">{lt('Auto-Excerpt', '划词即摘')}</span>
          </button>
          <button
            ref={colorBtnRef}
            type="button"
            data-pdf-color-trigger="true"
            className={`nsp-tool nsp-active-color-btn${colorPopoverOpen ? ' nsp-tool-active' : ''}`}
            aria-expanded={colorPopoverOpen}
            aria-label={lt('Highlighter color & style', '荧光笔颜色与样式')}
            title={lt('Active highlighter color & mark style', '当前标注颜色与样式')}
            onClick={openColorPopover}
          >
            <span className="nsp-active-color-dot" style={{ background: COLOR_HEX[excerptColor] }} />
          </button>
          <button
            type="button"
            data-pdf-area-tool="true"
            className={`nsp-tool${areaMode ? ' nsp-tool-active' : ''}`}
            aria-pressed={areaMode}
            aria-label={lt('Area Excerpt', '框选摘录')}
            title={lt('Rectangle Image Excerpt (or hold Option/Alt + Drag)', '框选图片/公式摘录（或按住 Option/Alt 拖拽）')}
            onClick={() => {
              setAreaMode((v) => !v)
              setHandMode(false)
              setPenMode(false)
            }}
          >
            <Crop size={14} />
            <span className="nsp-tool-label-optional">{lt('Area Excerpt', '框选摘录')}</span>
          </button>
          <button
            type="button"
            data-pdf-pen-tool="true"
            className={`nsp-tool${penMode ? ' nsp-tool-active' : ''}`}
            aria-pressed={penMode}
            aria-label={lt('Freehand Ink Pen', '手写画笔标注')}
            title={lt('Freehand Ink Pen: draw circles, underlines, or arrows directly on PDF', '手写批注画笔：直接在文献页面圈画公式、重点与箭头')}
            onClick={() => {
              setPenMode((v) => !v)
              setAreaMode(false)
              setHandMode(false)
            }}
          >
            <PenTool size={13} />
          </button>
        </>
      )}
      <button
        type="button"
        data-pdf-hand-tool="true"
        className={`nsp-tool${handMode ? ' nsp-tool-active' : ''}`}
        aria-pressed={handMode}
        aria-label={lt('Hand Pan', '抓手拖动')}
        title={lt('Hand Pan Tool (or hold Space + Drag)', '抓手平移页面（或按住 Space 空格拖拽）')}
        onClick={() => {
          setHandMode((v) => !v)
          setAreaMode(false)
          setPenMode(false)
        }}
      >
        <Hand size={13} />
      </button>
      <button
        type="button"
        data-pdf-compare-toggle="true"
        className={`nsp-tool${compareOpen ? ' nsp-tool-active' : ''}`}
        aria-pressed={compareOpen}
        aria-label={lt('Compare', '对照')}
        title={lt('Dual-Page Reference Comparison', '双栏对照阅读')}
        onClick={() => {
          setCompareOpen((open) => {
            if (!open) setComparePage(currentPage)
            return !open
          })
        }}
      >
        <Columns2 size={14} />
        <span className="nsp-tool-label-optional">{lt('Compare', '对照')}</span>
      </button>
      <span className="nsp-divider" />
      <button
        type="button"
        data-pdf-bookmark-btn="true"
        className={`nsp-tool${currentPageBookmarked ? ' nsp-tool-active is-bookmarked' : ''}`}
        aria-pressed={currentPageBookmarked}
        aria-label={currentPageBookmarked ? lt('Remove bookmark', '取消书签') : lt('Bookmark page', '添加书签')}
        title={currentPageBookmarked ? lt('Remove bookmark on this page', '取消本页书签') : lt('Bookmark current page', '为当前页添加书签')}
        onClick={() => togglePageBookmark(currentPage)}
      >
        <Bookmark size={13} fill={currentPageBookmarked ? 'currentColor' : 'none'} />
      </button>
      <button
        ref={displayBtnRef}
        type="button"
        data-pdf-display-btn="true"
        className={`nsp-tool${displayPopoverOpen || paperTheme !== 'original' || pageLayout === 'double' || !showHighlights ? ' nsp-tool-active' : ''}`}
        aria-expanded={displayPopoverOpen}
        aria-label={lt('Reading Display & Paper Theme', '阅读显示与护眼纸色')}
        title={lt('Paper Themes · Two-Page Spread · Rotate · Highlights', '护眼纸色 · 双页对开 · 旋转 · 标注显示')}
        onClick={openDisplayPopover}
      >
        <Palette size={13} />
      </button>
      {searchToolbarControls}
    </div>
  )

  const flowToolbar = (
    <div className="nsp-toolbar" role="toolbar" aria-label={lt('Document tools', '文档工具栏')}>
      <button
        type="button"
        className={`nsp-tool${tocOpen ? ' nsp-tool-active' : ''}`}
        title={lt('Contents', '目录')}
        aria-label={lt('Contents', '目录')}
        onClick={toggleToc}
        aria-pressed={tocOpen}
      >
        <Icon name="list-unordered" />
        <span className="nsp-tool-label-optional">{lt('Contents', '目录')}</span>
      </button>
      <span className="nsp-divider" />
      <button type="button" className="nsp-tool" title={lt('Previous section', '上一章')} aria-label={lt('Previous section', '上一章')} disabled={currentSection <= 0} onClick={() => { pendingFlowJumpCardRef.current = null; setCurrentSection((section) => Math.max(0, section - 1)) }}>
        <Icon name="chevron-left" />
        <span className="nsp-tool-label-optional">{lt('Prev', '上一章')}</span>
      </button>
      <span className="nsp-page-jump">
        <span className="nsp-tool-label-optional">{lt('Section', '章节')} </span>
        {currentSection + 1} <span className="nsp-page-total">/ {sectionCount}</span>
      </span>
      <button type="button" className="nsp-tool" title={lt('Next section', '下一章')} aria-label={lt('Next section', '下一章')} disabled={currentSection >= sectionCount - 1} onClick={() => { pendingFlowJumpCardRef.current = null; setCurrentSection((section) => Math.min(sectionCount - 1, section + 1)) }}>
        <span className="nsp-tool-label-optional">{lt('Next', '下一章')}</span>
        <Icon name="chevron-right" />
      </button>
      <span className="nsp-divider" />
      {zoomControls}
      <span className="nsp-divider" />
      {searchToolbarControls}
    </div>
  )

  const imageToolbar = (
    <div className="nsp-toolbar" role="toolbar" aria-label={lt('Image tools', '图片工具栏')}>
      {zoomControls}
      <span className="nsp-divider" />
      <span className="nsp-page-total nsp-image-title" title={doc?.title || documentPath}>
        {doc?.title || documentPath}
      </span>
    </div>
  )

  const uniqueDocumentAnnotations = useMemo(() => {
    const seen = new Set<string>()
    const list: Array<{
      cardId: string
      color: string
      style: AnnotationStyleKind
      title?: string
      text?: string
      note?: string
      page?: number
      section?: number
    }> = []
    for (const item of highlights ?? []) {
      if (item.visible === false || seen.has(item.cardId)) continue
      seen.add(item.cardId)
      list.push({
        cardId: item.cardId,
        color: item.color,
        style: item.style || 'highlight',
        title: item.title,
        text: item.text,
        note: item.note,
        page: item.page ?? item.rects?.[0]?.page,
        section: item.section,
      })
    }
    list.sort((a, b) => (a.page ?? a.section ?? 0) - (b.page ?? b.section ?? 0))
    return list
  }, [highlights])

  const filteredDrawerNotes = useMemo(() => {
    if (notesColorFilter === 'all') return uniqueDocumentAnnotations
    return uniqueDocumentAnnotations.filter((n) => n.color === notesColorFilter)
  }, [uniqueDocumentAnnotations, notesColorFilter])

  const tocDrawer = tocOpen ? (
    <div className="nsp-toc-panel" data-doc-navigator="true">
      <div className="nsp-panel-head">
        <div className="nsp-drawer-tabs" role="tablist" aria-label={lt('Document Navigator', '文档导航')}>
          <button
            type="button"
            role="tab"
            data-doc-drawer-tab="toc"
            aria-selected={drawerTab === 'toc'}
            className={`nsp-drawer-tab${drawerTab === 'toc' ? ' is-active' : ''}`}
            title={lt('Outline', '目录')}
            onClick={() => setDrawerTab('toc')}
          >
            <Icon name="list-unordered" />
            <span>{lt('TOC', '目录')}</span>
          </button>
          {isPdf && (
            <button
              type="button"
              role="tab"
              data-doc-drawer-tab="thumbs"
              aria-selected={drawerTab === 'thumbs'}
              className={`nsp-drawer-tab${drawerTab === 'thumbs' ? ' is-active' : ''}`}
              title={lt('Page Thumbnails', '页面缩略图')}
              onClick={() => setDrawerTab('thumbs')}
            >
              <LayoutGrid size={12} />
              <span>{lt('Pages', '缩略')}</span>
            </button>
          )}
          {isPdf && (
            <button
              type="button"
              role="tab"
              data-doc-drawer-tab="bookmarks"
              aria-selected={drawerTab === 'bookmarks'}
              className={`nsp-drawer-tab${drawerTab === 'bookmarks' ? ' is-active' : ''}`}
              title={lt('Bookmarks', '书签')}
              onClick={() => setDrawerTab('bookmarks')}
            >
              <Bookmark size={12} />
              {bookmarks.length > 0 && <small>{bookmarks.length}</small>}
            </button>
          )}
          <button
            type="button"
            role="tab"
            data-doc-drawer-tab="notes"
            aria-selected={drawerTab === 'notes'}
            className={`nsp-drawer-tab${drawerTab === 'notes' ? ' is-active' : ''}`}
            title={lt('Annotations', '标注列表')}
            onClick={() => setDrawerTab('notes')}
          >
            <MessageSquareText size={12} />
            {uniqueDocumentAnnotations.length > 0 && <small>{uniqueDocumentAnnotations.length}</small>}
          </button>
        </div>
        <button type="button" className="nsp-tool" aria-label={lt('Close contents', '关闭目录')} onClick={() => setTocOpen(false)}>
          <Icon name="close" />
        </button>
      </div>

      {drawerTab === 'toc' && (
        <>
          {(onImportTocToMap || onOpenAiGuide) && !tocLoading && (
            <div className="nsp-drawer-subbar">
              {onImportTocToMap && (
                <button
                  type="button"
                  data-import-toc-to-map="true"
                  className="nsp-toc-import-btn"
                  title={lt('Generate MindMap structure from document TOC', '一键将文档目录生成脑图骨架')}
                  onClick={() => {
                    void onImportTocToMap()
                    setTocOpen(false)
                  }}
                >
                  <ListTree size={13} />
                  <span>
                    {tocNodes && tocNodes.length > 0
                      ? lt('TOC → MindMap', '目录生成脑图')
                      : lt('Extract TOC → Map', '识别目录生成脑图')}
                  </span>
                </button>
              )}
              {onOpenAiGuide && (
                <button
                  type="button"
                  data-toc-ai-guide="true"
                  className="nsp-toc-ai-btn"
                  title={lt('Let AI Team decompose TOC & key theses into interactive MindMap', '由 AI 团队把目录与核心论点拆解为可交互脑图骨架')}
                  onClick={(e) => {
                    onOpenAiGuide({ anchorRect: e.currentTarget.getBoundingClientRect() })
                    setTocOpen(false)
                  }}
                >
                  <Sparkles size={12} />
                  <span>{lt('AI Guide', 'AI 导读')}</span>
                </button>
              )}
            </div>
          )}
          <div className="nsp-toc-list">
            {tocLoading ? (
              <div className="nsp-panel-empty">{lt('Loading outline…', '正在加载目录…')}</div>
            ) : tocNodes && tocNodes.length ? (
              renderTocNodes(tocNodes)
            ) : (
              <div className="nsp-panel-empty">
                {lt('This document has no outline.', '该文档没有内置目录。')}
                {isPdf && pageCount > 0 && (
                  <button
                    type="button"
                    className="nsp-drawer-inline-link"
                    onClick={() => setDrawerTab('thumbs')}
                  >
                    {lt('Browse Page Thumbnails →', '切换查看页面缩略图 →')}
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {drawerTab === 'thumbs' && isPdf && (
        <PdfThumbnailGrid
          pageCount={pageCount}
          pdf={pdfRef.current}
          rotation={rotation}
          thumbEpoch={thumbEpoch}
          thumbCache={thumbCacheRef.current}
          currentPage={currentPage}
          bookmarkedPages={bookmarkedPages}
          pageHighlightColors={pageHighlightColors}
          isMainScrollingRef={mainPdfScrollingRef}
          subscribeMainPdfScroll={subscribeMainPdfScroll}
          onSelectPage={scrollToPage}
        />
      )}

      {drawerTab === 'bookmarks' && isPdf && (
        <div className="nsp-toc-list" data-pdf-bookmarks-list="true">
          <div className="nsp-drawer-subbar">
            <button
              type="button"
              className="nsp-toc-import-btn"
              onClick={() => togglePageBookmark(currentPage)}
            >
              <Bookmark size={12} fill={currentPageBookmarked ? 'currentColor' : 'none'} />
              <span>
                {currentPageBookmarked
                  ? lt(`Remove P.${currentPage} Bookmark`, `取消第 ${currentPage} 页书签`)
                  : lt(`Bookmark Current Page (P.${currentPage})`, `收藏当前页（第 ${currentPage} 页）`)}
              </span>
            </button>
          </div>
          {bookmarks.length === 0 ? (
            <div className="nsp-panel-empty">
              {lt('No bookmarks yet. Click the bookmark icon on any page corner or toolbar.', '暂无书签，点击页面右上角或工具栏书签图标即可收藏。')}
            </div>
          ) : (
            bookmarks.map((bm) => (
              <div key={bm.page} className={`nsp-bookmark-row${bm.page === currentPage ? ' is-active' : ''}`}>
                <button
                  type="button"
                  className="nsp-bookmark-jump"
                  onClick={() => scrollToPage(bm.page)}
                >
                  <Bookmark size={12} fill="currentColor" />
                  <span>{bm.label}</span>
                  <em>P.{bm.page}</em>
                </button>
                <button
                  type="button"
                  className="nsp-bookmark-del"
                  aria-label={lt('Remove bookmark', '删除书签')}
                  onClick={() => togglePageBookmark(bm.page)}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {drawerTab === 'notes' && (
        <div className="nsp-notes-drawer" data-pdf-notes-drawer="true">
          <div className="nsp-notes-filter-bar">
            <button
              type="button"
              className={`nsp-notes-filter-all${notesColorFilter === 'all' ? ' is-active' : ''}`}
              onClick={() => setNotesColorFilter('all')}
            >
              {lt('All', '全部')} ({uniqueDocumentAnnotations.length})
            </button>
            {EXCERPT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`nsp-notes-filter-dot${notesColorFilter === c ? ' is-active' : ''}`}
                style={{ background: COLOR_HEX[c] }}
                title={localizedColorLabel(c, language === 'zh-CN')}
                aria-label={localizedColorLabel(c, language === 'zh-CN')}
                onClick={() => setNotesColorFilter((prev) => (prev === c ? 'all' : c))}
              />
            ))}
          </div>
          <div className="nsp-toc-list">
            {filteredDrawerNotes.length === 0 ? (
              <div className="nsp-panel-empty">
                {lt('No highlights in this document yet. Select text to excerpt directly to MindMap.', '当前文档暂无标注，划选文本即可立即上色并加入脑图。')}
              </div>
            ) : (
              filteredDrawerNotes.map((item) => (
                <button
                  key={item.cardId}
                  type="button"
                  className={`nsp-note-list-item${item.cardId === activeCardId ? ' is-active' : ''}`}
                  style={{ borderLeftColor: highlightColor(item.color) }}
                  onClick={() => {
                    onSelectHighlight?.(item.cardId)
                    if (typeof item.page === 'number') {
                      scrollToPage(item.page)
                    } else if (isFlow) {
                      const targetSection =
                        typeof item.section === 'number'
                          ? Math.max(0, item.section)
                          : currentSectionRef.current
                      if (
                        targetSection === currentSectionRef.current &&
                        !flowLoading &&
                        flowContent?.docId === documentId &&
                        flowContent?.section === targetSection
                      ) {
                        pendingFlowJumpCardRef.current = null
                        const markEl = flowContentRef.current?.querySelector<HTMLElement>(
                          `mark.nsp-flow-mark[data-flow-hl-card="${CSS.escape(item.cardId)}"]`,
                        )
                        if (markEl) {
                          markEl.scrollIntoView({
                            block: 'center',
                            behavior: motionAllowed() ? 'smooth' : 'auto',
                          })
                        }
                      } else {
                        pendingFlowJumpCardRef.current = { cardId: item.cardId, section: targetSection }
                        setCurrentSection(targetSection)
                      }
                    }
                  }}
                >
                  <div className="nsp-note-list-head">
                    <strong>{item.title || (item.text ? sliceUtf16Safe(item.text, 40) : '') || lt('Excerpt', '摘录')}</strong>
                    <em>{typeof item.page === 'number' ? `P.${item.page}` : `§${(item.section ?? 0) + 1}`}</em>
                  </div>
                  {item.text && <p className="nsp-note-list-excerpt">{item.text}</p>}
                  {item.note && <p className="nsp-note-list-comment">{item.note}</p>}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  ) : null

  const searchResultsDrawer = searchOpen && searchQuery.trim() ? (
    <div className="nsp-search-results">
      <div className="nsp-toc-list">
        {searchMatches.length ? searchMatches.map((match, index) => (
          <button
            key={`${match.locator?.page ?? 's'}-${index}`}
            ref={(node) => {
              searchHitRefs.current[index] = node
            }}
            type="button"
            className="nsp-search-hit"
            onClick={() => jumpToLocator(match.locator)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                searchHitRefs.current[Math.min(index + 1, searchMatches.length - 1)]?.focus()
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                searchHitRefs.current[Math.max(index - 1, 0)]?.focus()
              } else if (event.key === 'Enter') {
                event.preventDefault()
                jumpToLocator(match.locator)
              }
            }}
          >
            <em>{match.locator?.page ? `p.${match.locator.page}` : `§${(match.locator?.section ?? 0) + 1}`}</em>
            {match.excerpt || searchQuery}
          </button>
        )) : (
          <div className="nsp-panel-empty">{lt('No matches.', '没有匹配项。')}</div>
        )}
      </div>
    </div>
  ) : null

  const mountedPageNumbers = useMemo(() => {
    if (pageCount <= 0) return []
    const start = clamp(windowRange[0], 1, pageCount)
    const end = clamp(Math.max(start, windowRange[1]), 1, pageCount)
    const list: number[] = []
    for (let p = start; p <= end; p += 1) list.push(p)
    return list
  }, [pageCount, windowRange])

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
  // (instead of stacking ugly gray pill chips above the article!)
  useEffect(() => {
    if (
      !isFlow ||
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
      const hex = highlightColor(item.color)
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

      // Build concatenated text map so highlights spanning inline tags (e.g. <em>, <strong>) match too!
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
  }, [isFlow, flowLoading, documentId, currentSection, flowContent, flowSectionHighlights, activeCardId, flashCardId, highlightColor])

  let body: ReactNode
  if (!doc || (!documentId && !documentPath)) {
    body = <div className="nsp-state">{lt('No document is open.', '未打开文档。')}</div>
  } else if (isPdf) {
    body = (
      <div className={`nsp-body${compareOpen ? ' nsp-body-compare' : ''}${areaMode ? ' is-area-mode' : ''}${isPanMode ? ' is-pan-mode' : ''}${panDragging ? ' is-pan-dragging' : ''}`}>
        <div
          className={`native-pdf-scroller${isPanMode ? ' is-pan-mode' : ''}${panDragging ? ' is-pan-dragging' : ''}`}
          ref={scrollerRef}
          onScroll={handleScroll}
          onPointerDown={isPanMode ? handleScrollerPanDown : undefined}
          onPointerMove={handleScrollerPanMove}
          onPointerUp={handleScrollerPanEnd}
          onPointerCancel={handleScrollerPanEnd}
          onLostPointerCapture={handleScrollerPanEnd}
          onMouseUp={areaMode || penMode || isPanMode ? undefined : handlePdfMouseUp}
        >
          {pdfStatus === 'error' ? (
            <div className="nsp-state nsp-state-error">
              <span>{pdfError || lt('Unable to open this PDF.', '无法打开该 PDF。')}</span>
              <button
                type="button"
                className="nsp-retry"
                onClick={() => setPdfReloadNonce((value) => value + 1)}
              >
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
                const cached = pageCacheRef.current.get(pageNumber)
                const isReady = Boolean(cached)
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
                    onPointerDown={(event) => handlePageAreaPointerDown(pageNumber, event)}
                    onPointerMove={handlePageAreaPointerMove}
                    onPointerUp={handlePageAreaPointerUp}
                    onPointerCancel={handlePageAreaPointerCancel}
                    onLostPointerCapture={handlePageAreaPointerCancel}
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
                          rectIndex === 0 ||
                          (pageHighlights[rectIndex - 1]?.item.cardId !== item.cardId)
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
                            title={item.note ? `${item.note}\n${item.text ? sliceUtf16Safe(item.text, 80) : ''}` : item.text ? sliceUtf16Safe(item.text, 120) : undefined}
                            aria-label={item.text ? sliceUtf16Safe(item.text, 80) : lt('Highlight', '高亮')}
                            onClick={(event) => {
                              event.stopPropagation()
                              onSelectHighlight?.(item.cardId)
                              if (onUpdateHighlightCard || onRemoveHighlightCard) {
                                const box = event.currentTarget.getBoundingClientRect()
                                setPendingSelection(null)
                                setActiveHlPopover({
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
                            const top = Math.max(12, Math.min(vh - 260, r.top / scale))
                            setMarginPopover((cur) =>
                              cur?.cardId === pill.cardId
                                ? null
                                : {
                                    cardId: pill.cardId,
                                    title: pill.title,
                                    body: pill.fullBody,
                                    page: pageNumber,
                                    pageOffset: pill.pageOffset,
                                    top,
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
                            borderColor: COLOR_HEX[excerptColor],
                          }}
                        />
                      )}
                    </div>
                    {(penMode || (penStrokes[pageNumber]?.length ?? 0) > 0 || activeStroke?.page === pageNumber) && (
                      <svg
                        className={`nsp-ink-layer${penMode ? ' is-drawing' : ''}`}
                        data-pdf-ink-layer={pageNumber}
                        viewBox="0 0 1000 1000"
                        preserveAspectRatio="none"
                        aria-hidden={!penMode || undefined}
                        onPointerDown={penMode ? (event) => handleInkPointerDown(pageNumber, event) : undefined}
                      >
                        {penMode && <rect x={0} y={0} width={1000} height={1000} fill="transparent" />}
                        {(penStrokes[pageNumber] ?? []).map((stroke) => (
                          <path
                            key={stroke.id}
                            d={strokeToSvgPath(stroke.points)}
                            fill="none"
                            stroke={stroke.color}
                            strokeWidth={stroke.width}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            vectorEffect="non-scaling-stroke"
                          />
                        ))}
                        {activeStroke?.page === pageNumber && activeStroke.stroke.points.length >= 2 && (
                          <path
                            d={strokeToSvgPath(activeStroke.stroke.points)}
                            fill="none"
                            stroke={activeStroke.stroke.color}
                            strokeWidth={activeStroke.stroke.width}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            vectorEffect="non-scaling-stroke"
                          />
                        )}
                      </svg>
                    )}
                    <button
                      type="button"
                      data-page-bookmark={pageNumber}
                      className={`nsp-page-bookmark-ribbon${isPageBookmarked ? ' is-active' : ''}`}
                      aria-pressed={isPageBookmarked}
                      aria-label={isPageBookmarked ? lt(`Remove bookmark on page ${pageNumber}`, `取消第 ${pageNumber} 页书签`) : lt(`Bookmark page ${pageNumber}`, `收藏第 ${pageNumber} 页`)}
                      title={isPageBookmarked ? lt('Remove bookmark', '取消书签') : lt('Bookmark this page', '添加书签')}
                      onClick={(event) => {
                        event.stopPropagation()
                        togglePageBookmark(pageNumber)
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
                  onClick={() => setComparePage((p) => Math.max(1, p - 1))}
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
                  onClick={() => setComparePage((p) => Math.min(pageCount, p + 1))}
                  aria-label={lt('Next reference page', '下一参考页')}
                >
                  <Icon name="chevron-right" />
                </button>
                <button
                  type="button"
                  className="nsp-tool"
                  title={lt('Sync to current page', '同步当前页')}
                  onClick={() => setComparePage(currentPage)}
                >
                  {lt('Sync', '同步')}
                </button>
                <button
                  type="button"
                  className="nsp-tool"
                  aria-label={lt('Close compare', '关闭对照')}
                  onClick={() => setCompareOpen(false)}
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
                onChange={(event) => scrollToPage(Number(event.target.value))}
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
                  onClick={() => setPenColor(c.hex)}
                />
              ))}
            </span>
            <button
              type="button"
              className="nsp-pen-action"
              disabled={!(penStrokes[currentPage]?.length)}
              title={lt('Undo last stroke on page', '撤销本页上一笔')}
              onClick={undoPageInk}
            >
              <Undo2 size={12} />
            </button>
            <button
              type="button"
              className="nsp-pen-action"
              disabled={!(penStrokes[currentPage]?.length)}
              title={lt('Clear ink on current page', '清空本页手写')}
              onClick={clearPageInk}
            >
              <Trash2 size={12} />
            </button>
            <button
              type="button"
              className="nsp-pen-done"
              onClick={() => setPenMode(false)}
            >
              {lt('Done', '完成')}
            </button>
          </div>
        )}
        {autoExcerptToast && (
          <div className="nsp-auto-toast" role="status">
            <span className="nsp-auto-toast-dot" style={{ background: COLOR_HEX[excerptColor] }} />
            <span>{autoExcerptToast}</span>
          </div>
        )}
        {tocDrawer}
        {searchResultsDrawer}
      </div>
    )
  } else if (isImage) {
    body = (
      <div className="nsp-body">
        <div ref={imageScrollRef} className={`nsp-media-scroller${zoom === 1 ? ' is-fit' : ' is-zoomed'}`}>
          <img
            className="nsp-media-image"
            src={buildReaderAssetUrl(workspace, originalAsset)}
            alt={doc?.title || documentPath || lt('Document image', '文档图片')}
            style={
              zoom === 1
                ? { maxWidth: '100%', maxHeight: '100%', width: 'auto', height: 'auto' }
                : { width: `${Math.round(zoom * 100)}%`, maxWidth: 'none', height: 'auto' }
            }
          />
        </div>
      </div>
    )
  } else if (isMedia) {
    const source = buildReaderAssetUrl(workspace, originalAsset)
    body = (
      <div className="nsp-body">
        <div className="nsp-media-scroller">
          {mediaKind === 'audio' ? (
            <audio className="nsp-media-element" controls src={source} />
          ) : (
            <video className="nsp-media-element" controls playsInline src={source} />
          )}
        </div>
      </div>
    )
  } else if (isFlow) {
    body = (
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
            if (onUpdateHighlightCard || onRemoveHighlightCard) {
              const box = mark.getBoundingClientRect()
              setPendingSelection(null)
              setActiveHlPopover({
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
  } else {
    body = <div className="nsp-state">{lt('Unsupported document format.', '不支持的文档格式。')}</div>
  }

  const excerptPopoverRef = useRef<HTMLDivElement | null>(null)
  const hlPopoverRef = useRef<HTMLDivElement | null>(null)

  // Zero-re-render DOM positioning for Selection Popover: measures ONCE after commit
  // and clamps inside the viewport directly on the DOM node (zero setState in useLayoutEffect),
  // eliminating any possibility of a React layout ping-pong loop (React #185) at any viewport or zoom!
  useLayoutEffect(() => {
    const el = excerptPopoverRef.current
    if (!el || !pendingSelection) return
    const scale = parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    const vw = window.innerWidth / scale
    const vh = window.innerHeight / scale
    const aTop = pendingSelection.anchor.top / scale
    const aBottom = pendingSelection.anchor.bottom / scale
    const aCenterX = pendingSelection.anchor.centerX / scale

    // Measure intrinsic width/height with left=0 so position:fixed never shrinks width before measuring
    el.style.left = '0px'
    el.style.top = '0px'
    const rect = el.getBoundingClientRect()
    const w = Math.max(180, rect.width / scale)
    const h = Math.max(44, rect.height / scale)

    const shouldPlaceBelow = aTop - h - 14 < 12
    el.classList.toggle('nsp-below', shouldPlaceBelow)

    const clampedLeft = clamp(aCenterX - w / 2, 12, Math.max(12, vw - w - 12))
    const rawTop = shouldPlaceBelow ? aBottom + 10 : aTop - h - 10
    const clampedTop = clamp(rawTop, 12, Math.max(12, vh - h - 12))

    el.style.left = `${Math.round(clampedLeft)}px`
    el.style.top = `${Math.round(clampedTop)}px`
  }, [pendingSelection, noteOpen, selectedCardForMerge?.id, language])

  // Zero-re-render DOM positioning for Existing Highlight Quickbar
  useLayoutEffect(() => {
    const el = hlPopoverRef.current
    if (!el || !activeHlPopover || pendingSelection) return
    const scale = parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    const vw = window.innerWidth / scale
    const vh = window.innerHeight / scale
    const aTop = activeHlPopover.anchor.top / scale
    const aBottom = activeHlPopover.anchor.bottom / scale
    const aCenterX = activeHlPopover.anchor.centerX / scale

    el.style.left = '0px'
    el.style.top = '0px'
    const rect = el.getBoundingClientRect()
    const w = Math.max(160, rect.width / scale)
    const h = Math.max(36, rect.height / scale)

    const shouldPlaceBelow = aTop - h - 14 < 12
    el.classList.toggle('nsp-below', shouldPlaceBelow)

    const clampedLeft = clamp(aCenterX - w / 2, 12, Math.max(12, vw - w - 12))
    const rawTop = shouldPlaceBelow ? aBottom + 10 : aTop - h - 10
    const clampedTop = clamp(rawTop, 12, Math.max(12, vh - h - 12))

    el.style.left = `${Math.round(clampedLeft)}px`
    el.style.top = `${Math.round(clampedTop)}px`
  }, [activeHlPopover, pendingSelection, language])

  const isZh = language === 'zh-CN'
  const isImageExcerptPending = Boolean(
    pendingSelection && !pendingSelection.text && pendingSelection.selection.rects?.length,
  )

  return (
    <div
      className="nsp-root"
      ref={rootRef}
      data-language={language}
      data-paper-theme={paperTheme}
      data-page-layout={pageLayout}
      onPointerEnter={() => { pointerInsideRef.current = true }}
      onPointerLeave={() => { pointerInsideRef.current = false }}
      onMouseDown={(event) => {
        if (activeHlPopover && !(event.target as HTMLElement | null)?.closest('.nsp-highlight, .nsp-hl-popover')) {
          setActiveHlPopover(null)
        }
      }}
    >
      {isPdf ? pdfToolbar : isFlow ? flowToolbar : isImage ? imageToolbar : null}
      {body}
      {active !== false && colorPopoverOpen && onCreateExcerpt && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={colorPopoverRef}
              className="nsp-floating-panel"
              data-pdf-color-popover="true"
              style={{ top: colorPopoverPos.top, left: colorPopoverPos.left }}
              onMouseDown={(event) => event.preventDefault()}
            >
              <div className="nsp-floating-section">
                <span className="nsp-floating-label">{lt('Highlighter Color', '标注颜色')}</span>
                <div className="nsp-colors">
                  {EXCERPT_COLORS.map((color) => {
                    const lbl = localizedColorLabel(color, isZh)
                    const active = excerptColor === color
                    return (
                      <button
                        key={color}
                        type="button"
                        data-palette-color={color}
                        className={`nsp-color-dot${active ? ' is-current' : ''}`}
                        style={{ background: COLOR_HEX[color] }}
                        title={lbl}
                        aria-label={lbl}
                        aria-pressed={active}
                        onClick={() => updateActiveExcerptColor(color)}
                      />
                    )
                  })}
                </div>
              </div>
              <div className="nsp-floating-section">
                <span className="nsp-floating-label">{lt('Mark Style', '标注样式')}</span>
                <div className="nsp-floating-seg">
                  {(
                    [
                      ['highlight', lt('Highlight', '荧光'), Highlighter],
                      ['underline', lt('Underline', '下划线'), Underline],
                      ['strike', lt('Strike', '删除线'), Strikethrough],
                      ['box', lt('Box', '边框'), Square],
                    ] as const
                  ).map(([kind, label, StyleIcon]) => (
                    <button
                      key={kind}
                      type="button"
                      className={excerptStyle === kind ? 'is-active' : ''}
                      onClick={() => updateActiveExcerptStyle(kind)}
                    >
                      <StyleIcon size={12} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>
              <label className="nsp-floating-toggle">
                <input
                  type="checkbox"
                  checked={autoExcerpt}
                  onChange={(e) => setAutoExcerpt(e.target.checked)}
                />
                <span>{lt('Auto-Excerpt on text select', '划词即摘（选完松手直接上色入图）')}</span>
              </label>
            </div>,
            libraryPortalRoot(rootRef.current),
          )
        : null}
      {active !== false && displayPopoverOpen && isPdf && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={displayPopoverRef}
              className="nsp-floating-panel nsp-display-panel"
              data-pdf-display-popover="true"
              style={{ top: displayPopoverPos.top, left: displayPopoverPos.left }}
              onMouseDown={(event) => event.preventDefault()}
            >
              <div className="nsp-floating-section">
                <span className="nsp-floating-label">{lt('Paper Theme', '护眼纸色')}</span>
                <div className="nsp-paper-themes">
                  {(
                    [
                      ['original', lt('White', '原色'), '#ffffff', '#1e293b'],
                      ['sepia', lt('Sepia', '羊皮'), '#f6eedc', '#4a3b22'],
                      ['green', lt('Sage', '豆沙绿'), '#e2f0e4', '#1f4228'],
                      ['night', lt('Night', '暗夜'), '#1c202a', '#e2e8f0'],
                    ] as const
                  ).map(([id, label, bg, fg]) => (
                    <button
                      key={id}
                      type="button"
                      data-paper-theme-pick={id}
                      className={`nsp-paper-swatch${paperTheme === id ? ' is-active' : ''}`}
                      style={{ background: bg, color: fg }}
                      aria-pressed={paperTheme === id}
                      onClick={() => updatePaperTheme(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="nsp-floating-section">
                <span className="nsp-floating-label">{lt('Page Layout', '页面排版')}</span>
                <div className="nsp-floating-seg">
                  <button
                    type="button"
                    data-page-layout-pick="single"
                    className={pageLayout === 'single' ? 'is-active' : ''}
                    onClick={() => updatePageLayout('single')}
                  >
                    <BookOpen size={12} />
                    <span>{lt('Single Page', '单页连续')}</span>
                  </button>
                  <button
                    type="button"
                    data-page-layout-pick="double"
                    className={pageLayout === 'double' ? 'is-active' : ''}
                    onClick={() => updatePageLayout('double')}
                  >
                    <Columns2 size={12} />
                    <span>{lt('Two-Page', '双页对开')}</span>
                  </button>
                </div>
              </div>

              <div className="nsp-floating-section">
                <span className="nsp-floating-label">{lt('Fit & Rotation', '缩放与旋转')}</span>
                <div className="nsp-floating-seg">
                  <button
                    type="button"
                    className={userZoom === null && fitMode === 'width' ? 'is-active' : ''}
                    onClick={() => {
                      setFitMode('width')
                      setUserZoom(null)
                    }}
                  >
                    {lt('Fit Width', '适宽')}
                  </button>
                  <button
                    type="button"
                    className={userZoom === null && fitMode === 'page' ? 'is-active' : ''}
                    onClick={() => {
                      setFitMode('page')
                      setUserZoom(null)
                    }}
                  >
                    {lt('Fit Page', '整页')}
                  </button>
                  <button
                    type="button"
                    className={userZoom === 1 ? 'is-active' : ''}
                    onClick={() => setUserZoom(1)}
                  >
                    100%
                  </button>
                  <button
                    type="button"
                    data-pdf-rotate-btn="true"
                    title={lt('Rotate 90° clockwise', '顺时针旋转 90°')}
                    onClick={() => setRotation((r) => (r + 90) % 360)}
                  >
                    <RotateCw size={12} />
                    <span>{rotation ? `${rotation}°` : '90°'}</span>
                  </button>
                </div>
              </div>

              <div className="nsp-floating-section">
                <span className="nsp-floating-label">{lt('Annotation Overlays', '标注图层')}</span>
                <div className="nsp-floating-seg">
                  <button
                    type="button"
                    data-pdf-toggle-highlights="true"
                    className={showHighlights ? 'is-active' : ''}
                    onClick={() => updateShowHighlights(!showHighlights)}
                  >
                    {showHighlights ? <Eye size={12} /> : <EyeOff size={12} />}
                    <span>{showHighlights ? lt('Highlights On', '显示高亮') : lt('Clean Read', '纯净阅读')}</span>
                  </button>
                  <button
                    type="button"
                    data-pdf-toggle-margin-notes="true"
                    className={showMarginNotes ? 'is-active' : ''}
                    disabled={!showHighlights}
                    onClick={() => updateShowMarginNotes(!showMarginNotes)}
                  >
                    <MessageSquareText size={12} />
                    <span>{lt('Margin Notes', '页边批注')}</span>
                  </button>
                </div>
              </div>
            </div>,
            libraryPortalRoot(rootRef.current),
          )
        : null}
      {active !== false && onCreateExcerpt && pendingSelection && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={excerptPopoverRef}
              data-language={language}
              className="nsp-excerpt-popover"
              style={{ zIndex: 1350 }}
              onMouseDown={(event) => {
                if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
              }}
            >
              <div className="nsp-pop-row-colors">
                <span className="nsp-colors" role="group" aria-label={lt('Instant color highlight to MindMap', '一键上色并摘录到脑图')}>
                  {EXCERPT_COLORS.map((color, idx) => {
                    const lbl = localizedColorLabel(color, isZh)
                    const active = excerptColor === color
                    return (
                      <button
                        key={color}
                        type="button"
                        data-excerpt-color={color}
                        className={`nsp-color-dot${active ? ' is-current' : ''}`}
                        style={{
                          background: COLOR_HEX[color],
                          ['--dot-color' as string]: COLOR_HEX[color],
                        }}
                        disabled={submittingExcerpt}
                        title={
                          noteOpen
                            ? `${lbl} (${idx + 1})`
                            : lt(
                                `${lbl} (${idx + 1}) — Click to highlight & add node to Map`,
                                `${lbl} (${idx + 1}) — 点击立即上色并加入脑图节点`,
                              )
                        }
                        aria-label={lbl}
                        aria-pressed={active}
                        onClick={() => {
                          updateActiveExcerptColor(color)
                          if (!noteOpen) {
                            const mode = captureAsChild && selectedCardForMerge?.id ? 'child' : 'new'
                            void submitExcerpt(undefined, mode, color)
                          }
                        }}
                      />
                    )
                  })}
                </span>
                <span className="nsp-styles" role="group" aria-label={lt('Mark style', '标注样式')}>
                  {(
                    [
                      ['highlight', lt('Highlight', '荧光'), Highlighter],
                      ['underline', lt('Underline', '下划线'), Underline],
                      ['strike', lt('Strike', '删除线'), Strikethrough],
                      ['box', lt('Box', '边框'), Square],
                    ] as const
                  ).map(([kind, label, StyleIcon]) => (
                    <button
                      key={kind}
                      type="button"
                      data-excerpt-style={kind}
                      className={`nsp-style-btn${excerptStyle === kind ? ' is-active' : ''}`}
                      title={label}
                      aria-label={label}
                      aria-pressed={excerptStyle === kind}
                      onClick={() => updateActiveExcerptStyle(kind)}
                    >
                      <StyleIcon size={12} />
                    </button>
                  ))}
                </span>
              </div>

              <div className="nsp-pop-row-actions">
                {askAgentOpen && onAskAgentOnSelection ? (
                  <InlineAskAgentPanel
                    employees={employees}
                    busyEmployeeIds={busyEmployeeIds}
                    excerpt={pendingSelection.text || pendingSelection.aiContextText || ''}
                    page={pendingSelection.locator?.page}
                    onDispatch={async (opts) => {
                      const draft: ExcerptDraft = {
                        text: pendingSelection.text || pendingSelection.aiContextText || '',
                        color: excerptColor,
                        annotationStyle: excerptStyle,
                        parentId: captureAsChild && selectedCardForMerge?.id ? selectedCardForMerge.id : null,
                        locator: pendingSelection.locator,
                        selection: pendingSelection.selection,
                      }
                      await onAskAgentOnSelection(draft, opts)
                      setAskAgentOpen(false)
                      clearSelection()
                    }}
                    onClose={() => setAskAgentOpen(false)}
                  />
                ) : noteOpen ? (
                  <span className="nsp-note-row">
                    <input
                      autoFocus
                      value={noteText}
                      placeholder={lt('Add a note and press Enter…', '输入批注，回车存入脑图…')}
                      onChange={(event) => setNoteText(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.preventDefault()
                          const mode = captureAsChild && selectedCardForMerge?.id ? 'child' : 'new'
                          void submitExcerpt(noteText, mode)
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="nsp-note-confirm"
                      disabled={submittingExcerpt}
                      aria-label={lt('Save excerpt', '保存摘录')}
                      onClick={() => {
                        const mode = captureAsChild && selectedCardForMerge?.id ? 'child' : 'new'
                        void submitExcerpt(noteText, mode)
                      }}
                    >
                      <Icon name="check" />
                    </button>
                  </span>
                ) : (
                  <>
                    <button
                      type="button"
                      className="nsp-excerpt-primary"
                      disabled={submittingExcerpt}
                      title={isImageExcerptPending ? lt('Image Excerpt to Map', '框选摘录到脑图') : lt('Excerpt to MindMap', '摘录到脑图')}
                      onClick={() => {
                        const mode = captureAsChild && selectedCardForMerge?.id ? 'child' : 'new'
                        void submitExcerpt(undefined, mode)
                      }}
                    >
                      <span className="nsp-primary-swatch" style={{ background: COLOR_HEX[excerptColor] }} aria-hidden="true" />
                      <span>
                        {isImageExcerptPending
                          ? lt('Capture', '框选入图')
                          : lt('Excerpt', '摘录')}
                      </span>
                    </button>
                    {onOpenCoReading && (pendingSelection.text || pendingSelection.selection?.rects?.length) && (
                      <>
                        <button
                          type="button"
                          data-excerpt-coread="true"
                          className="nsp-excerpt-ask-btn"
                          disabled={submittingExcerpt}
                          title={lt(
                            'Open Co-Reading Stage beside this PDF to derive formulas, ask an R&D employee & pin conclusions to margin',
                            '在侧栏打开 AI 伴读双栏舞台，原地推导公式/段落并可将结论钉在页边坐标',
                          )}
                          onClick={() => {
                            onOpenCoReading(
                              {
                                documentId,
                                documentTitle: typeof doc?.title === 'string' ? doc.title : undefined,
                                page: pendingSelection.locator?.page,
                                locator: pendingSelection.locator,
                                selection: pendingSelection.selection,
                                excerpt: pendingSelection.text || pendingSelection.aiContextText || '',
                                snapshotDataUrl: pendingSelection.snapshotDataUrl,
                                color: excerptColor,
                              },
                              'pdf.explain',
                            )
                            clearSelection()
                          }}
                        >
                          <Sparkles size={11} />
                          <span>{lt('Co-Read', 'AI 伴读')}</span>
                        </button>
                      </>
                    )}
                    {pendingSelection.text && (
                      <button
                        type="button"
                        data-excerpt-push-mission="true"
                        className="nsp-excerpt-note nsp-excerpt-mission"
                        disabled={submittingExcerpt || pushingMission}
                        title={lt('Push selection to Mission Today Brief with provenance link', '一键推入 Mission 今日简报（保留页码溯源）')}
                        onClick={() => {
                          const text = pendingSelection.text.trim()
                          if (!text) return
                          setPushingMission(true)
                          const docTitle = typeof doc?.title === 'string' && doc.title ? doc.title : lt('Document', '精读文献')
                          void pushEntityToMission({
                            title: docTitle,
                            snippet: text,
                            sourceRef: {
                              kind: 'reader',
                              ...(documentId ? { documentId } : {}),
                              ...(studySetId ? { studySetId } : {}),
                              ...(typeof pendingSelection.locator?.page === 'number' ? { page: pendingSelection.locator.page } : {}),
                              quote: sliceUtf16Safe(text, 0, 220),
                              title: docTitle,
                            },
                          })
                            .then(() => clearSelection())
                            .catch(() => {})
                            .finally(() => setPushingMission(false))
                        }}
                      >
                        <NotebookText size={11} />
                        <span>{pushingMission ? lt('Pushing…', '推入中…') : lt('Mission', '推入议题')}</span>
                      </button>
                    )}
                    {onAskAgentOnSelection && (pendingSelection.text || pendingSelection.selection?.rects?.length) && (
                      <button
                        type="button"
                        data-excerpt-ask-agent="true"
                        className="nsp-style-btn nsp-pop-compact"
                        disabled={submittingExcerpt}
                        aria-label={lt('Ask Agent', '快速派发')}
                        title={lt('Quick dispatch to an AI employee & write back to MindMap', '快速派发给 AI 员工并自动回写脑图')}
                        onClick={() => setAskAgentOpen(true)}
                      >
                        <Sparkles size={12} />
                      </button>
                    )}
                    {pendingSelection.text && (
                      <button
                        type="button"
                        data-excerpt-cloze="true"
                        className="nsp-style-btn nsp-pop-compact is-cloze"
                        disabled={submittingExcerpt}
                        aria-label={lt('Cloze', '挖空')}
                        title={lt('Turn selection into an FSRS Cloze flashcard & add to MindMap', '一键制成 FSRS 挖空记忆闪卡并加入脑图')}
                        onClick={() => {
                          const mode = captureAsChild && selectedCardForMerge?.id ? 'child' : 'new'
                          void submitExcerpt(undefined, mode, undefined, true)
                        }}
                      >
                        <Zap size={12} />
                      </button>
                    )}
                    {pendingSelection.text && (
                      <button
                        type="button"
                        className="nsp-style-btn nsp-pop-copy"
                        aria-label={lt('Copy text', '复制文本')}
                        title={copiedSelection ? lt('Copied', '已复制') : lt('Copy text', '复制文本')}
                        onClick={() => {
                          void navigator.clipboard?.writeText(pendingSelection.text).catch(() => {})
                          setCopiedSelection(true)
                          window.setTimeout(() => setCopiedSelection(false), 1200)
                        }}
                      >
                        {copiedSelection ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    )}
                    <div className="nsp-more-wrap">
                      <button
                        type="button"
                        className={`nsp-style-btn nsp-pop-more${moreActionsOpen ? ' is-active' : ''}`}
                        data-excerpt-more="true"
                        aria-label={lt('More actions', '更多操作')}
                        aria-expanded={moreActionsOpen}
                        title={lt('More actions (Note, Merge, GPU Repro)', '更多操作（批注、并入、GPU 复现）')}
                        onClick={() => setMoreActionsOpen((v) => !v)}
                      >
                        <MoreHorizontal size={13} />
                      </button>
                      {moreActionsOpen && (
                        <div className="nsp-more-menu" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            className="nsp-more-item"
                            disabled={submittingExcerpt}
                            onClick={() => {
                              setMoreActionsOpen(false)
                              setNoteOpen(true)
                            }}
                          >
                            <MessageSquareText size={12} />
                            <span>{lt('Excerpt with Note', '添加批注并摘录')}</span>
                          </button>
                          {selectedCardForMerge?.id && (
                            <button
                              type="button"
                              role="menuitem"
                              data-excerpt-child="true"
                              className="nsp-more-item"
                              disabled={submittingExcerpt}
                              onClick={() => {
                                setMoreActionsOpen(false)
                                setCaptureAsChild(true)
                                void submitExcerpt(undefined, 'child')
                              }}
                            >
                              <Plus size={12} />
                              <span>{lt('Add as Child Card', '作为子卡片加入')}</span>
                            </button>
                          )}
                          {selectedCardForMerge?.canAppendExcerpt && onAppendExcerpt && (
                            <button
                              type="button"
                              role="menuitem"
                              data-excerpt-merge="true"
                              className="nsp-more-item"
                              disabled={submittingExcerpt}
                              onClick={() => {
                                setMoreActionsOpen(false)
                                void submitExcerpt(undefined, 'merge')
                              }}
                            >
                              <GitMerge size={12} />
                              <span>{lt('Merge into Selected Card', '并入当前卡片')}</span>
                            </button>
                          )}
                          {onOpenCoReading && (pendingSelection.text || pendingSelection.selection?.rects?.length) && (
                            <button
                              type="button"
                              role="menuitem"
                              data-excerpt-reproduce="true"
                              className="nsp-more-item"
                              disabled={submittingExcerpt}
                              onClick={() => {
                                setMoreActionsOpen(false)
                                onOpenCoReading(
                                  {
                                    documentId,
                                    documentTitle: typeof doc?.title === 'string' ? doc.title : undefined,
                                    page: pendingSelection.locator?.page,
                                    locator: pendingSelection.locator,
                                    selection: pendingSelection.selection,
                                    excerpt: pendingSelection.text || pendingSelection.aiContextText || '',
                                    snapshotDataUrl: pendingSelection.snapshotDataUrl,
                                    color: 'orange',
                                  },
                                  'pdf.reproduce',
                                )
                                clearSelection()
                              }}
                            >
                              <FlaskConical size={12} />
                              <span>{lt('GPU Code Repro', 'GPU 代码复现')}</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>,
            libraryPortalRoot(rootRef.current),
          )
        : null}
      {active !== false && activeHlPopover && !pendingSelection && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={hlPopoverRef}
              className="nsp-excerpt-popover nsp-hl-popover"
              data-highlight-quickbar="true"
              style={{ zIndex: 1350 }}
              onMouseDown={(event) => event.preventDefault()}
            >
              {onUpdateHighlightCard && (
                <>
                  <span className="nsp-colors">
                    {EXCERPT_COLORS.map((color) => {
                      const lbl = localizedColorLabel(color, isZh)
                      const isCur = activeHlPopover.color === color
                      return (
                        <button
                          key={color}
                          type="button"
                          data-hl-recolor={color}
                          className={`nsp-color-dot${isCur ? ' is-current' : ''}`}
                          style={{
                            background: COLOR_HEX[color],
                            ['--dot-color' as string]: COLOR_HEX[color],
                          }}
                          title={lt(`Recolor: ${lbl}`, `切换颜色：${lbl}`)}
                          aria-label={lbl}
                          aria-pressed={isCur}
                          onClick={() => {
                            setActiveHlPopover((cur) => (cur ? { ...cur, color } : null))
                            void onUpdateHighlightCard(activeHlPopover.cardId, { color })
                          }}
                        />
                      )
                    })}
                  </span>
                  <span className="nsp-styles">
                    {(
                      [
                        ['highlight', lt('Highlight', '荧光'), Highlighter],
                        ['underline', lt('Underline', '下划线'), Underline],
                        ['strike', lt('Strike', '删除线'), Strikethrough],
                        ['box', lt('Box', '边框'), Square],
                      ] as const
                    ).map(([kind, label, StyleIcon]) => (
                      <button
                        key={kind}
                        type="button"
                        className={`nsp-style-btn${activeHlPopover.style === kind ? ' is-active' : ''}`}
                        title={label}
                        aria-label={label}
                        onClick={() => {
                          setActiveHlPopover((cur) => (cur ? { ...cur, style: kind } : null))
                          void onUpdateHighlightCard(activeHlPopover.cardId, { style: kind })
                        }}
                      >
                        <StyleIcon size={12} />
                      </button>
                    ))}
                  </span>
                </>
              )}
              {onAskAgentOnHighlight && (
                <button
                  type="button"
                  data-hl-ask-agent="true"
                  className="nsp-excerpt-ask-btn"
                  title={lt('Ask AI Agent about this highlight', '派 AI 员工精读此高亮')}
                  onClick={(e) => {
                    const id = activeHlPopover.cardId
                    const rect = e.currentTarget.getBoundingClientRect()
                    setActiveHlPopover(null)
                    onAskAgentOnHighlight(id, rect)
                  }}
                >
                  <Sparkles size={11} />
                  <span>{lt('Ask Agent', '快速派发')}</span>
                </button>
              )}
              {onRemoveHighlightCard && (
                <button
                  type="button"
                  data-hl-remove="true"
                  className="nsp-style-btn nsp-hl-delete"
                  title={lt('Delete highlight & card', '删除高亮与卡片')}
                  aria-label={lt('Delete highlight', '删除高亮')}
                  onClick={() => {
                    const id = activeHlPopover.cardId
                    setActiveHlPopover(null)
                    void onRemoveHighlightCard(id)
                  }}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>,
            libraryPortalRoot(rootRef.current),
          )
        : null}
      {active !== false && marginPopover && typeof document !== 'undefined'
        ? createPortal(
            <div
              className="nsp-margin-note-popover"
              data-margin-note-popover={marginPopover.cardId}
              role="dialog"
              aria-label={marginPopover.title}
              style={{ top: marginPopover.top, left: marginPopover.left }}
              onMouseDown={(e) => e.stopPropagation()}
            >
              <header>
                <strong>{marginPopover.title}</strong>
                <button
                  type="button"
                  className="coread-icon-btn"
                  aria-label={lt('Close', '关闭')}
                  onClick={() => setMarginPopover(null)}
                >
                  <Icon name="close" />
                </button>
              </header>
              <p>{marginPopover.body}</p>
              <footer>
                {onOpenCoReading && (
                  <button
                    type="button"
                    className="coread-mini-btn is-accent"
                    data-margin-open-coread={marginPopover.cardId}
                    onClick={() => {
                      const hl = (highlights ?? []).find((h) => h.cardId === marginPopover.cardId)
                      setMarginPopover(null)
                      onOpenCoReading(
                        {
                          cardId: marginPopover.cardId,
                          documentId,
                          documentTitle: typeof doc?.title === 'string' ? doc.title : undefined,
                          page: marginPopover.page ?? hl?.page,
                          locator: marginPopover.page ? { page: marginPopover.page } : undefined,
                          selection: hl?.rects ? { rects: hl.rects } : undefined,
                          excerpt: hl?.text || marginPopover.body,
                          color: hl?.color,
                        },
                        'pdf.explain',
                      )
                    }}
                  >
                    <Sparkles size={11} />
                    <span>{lt('Continue in Co-Read', '在 AI 伴读追问')}</span>
                  </button>
                )}
              </footer>
            </div>,
            libraryPortalRoot(rootRef.current),
          )
        : null}
    </div>
  )
})
