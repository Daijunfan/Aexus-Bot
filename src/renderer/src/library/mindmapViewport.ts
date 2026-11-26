export type ViewportWorldRect = {
  left: number
  top: number
  right: number
  bottom: number
}

export const DEFAULT_VIEWPORT_OVERSCAN_PX = 360
export const DOT_GRID_BASE_STEP = 24

/**
 * Compute GPU compositor transform for a static `inset: -48px` 24px radial dot-grid layer.
 * Uses octave stepping (`octave = 2^floor(log2(scale))`, `relScale = scale / octave` in [1, 2))
 * and wrapped modulo translation so pan/zoom causes 0px raster repaint.
 */
export function computeDotGridTransform(
  panX: number,
  panY: number,
  scale: number,
  baseStep = DOT_GRID_BASE_STEP,
): string {
  const safeScale = Math.max(0.1, Number.isFinite(scale) ? scale : 1)
  const safePanX = Number.isFinite(panX) ? panX : 0
  const safePanY = Number.isFinite(panY) ? panY : 0
  const octave = Math.pow(2, Math.floor(Math.log2(safeScale)))
  const relScale = safeScale / octave
  const step = baseStep * relScale
  const modX = ((safePanX % step) + step) % step
  const modY = ((safePanY % step) + step) % step
  return `translate3d(${Math.round(modX * 100) / 100}px, ${Math.round(modY * 100) / 100}px, 0) scale(${Math.round(relScale * 10000) / 10000})`
}

/**
 * Convert the visible canvas viewport rectangle (screen pixels) plus an overscan
 * margin into world/stage coordinates for O(N) culling before React reconciliation.
 */
export function computeVisibleWorldRect(
  pan: { x: number; y: number },
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
  overscanPx = DEFAULT_VIEWPORT_OVERSCAN_PX,
): ViewportWorldRect | null {
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(viewportHeight) || viewportWidth <= 0 || viewportHeight <= 0) {
    return null
  }
  const safeZoom = Math.max(0.1, Number.isFinite(zoom) ? zoom : 1)
  const padWorld = Math.max(0, overscanPx) / safeZoom
  const left = -pan.x / safeZoom - padWorld
  const top = -pan.y / safeZoom - padWorld
  const right = (viewportWidth - pan.x) / safeZoom + padWorld
  const bottom = (viewportHeight - pan.y) / safeZoom + padWorld
  return { left, top, right, bottom }
}

export function isRectInViewport(
  x: number,
  y: number,
  width: number,
  height: number,
  viewport: ViewportWorldRect | null,
): boolean {
  if (!viewport) return true
  return x + width >= viewport.left && x <= viewport.right && y + height >= viewport.top && y <= viewport.bottom
}

export function isEdgeInViewport(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  viewport: ViewportWorldRect | null,
): boolean {
  if (!viewport) return true
  const minX = Math.min(x1, x2)
  const maxX = Math.max(x1, x2)
  const minY = Math.min(y1, y2)
  const maxY = Math.max(y1, y2)
  return maxX >= viewport.left && minX <= viewport.right && maxY >= viewport.top && minY <= viewport.bottom
}
