import { memo, useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'

export type SplitResizerProps = {
  /** Element receiving the CSS custom property (defaults to the resizer's parent element). */
  targetRef?: RefObject<HTMLElement | null>
  /** CSS custom property updated via rAF during pointer drag (defaults to `--pane-width`). */
  cssVar?: string
  min?: number
  max?: number
  initialWidth?: number
  step?: number
  orientation?: 'horizontal' | 'vertical'
  /** `'end'` means dragging right/down increases size; `'start'` means dragging left/up increases size. */
  edge?: 'start' | 'end'
  ariaLabel?: string
  className?: string
  /** Invoked once on `pointerup` or keyboard adjustment with the final clamped pixel value. */
  onCommit?: (width: number) => void
  /** Optional double-click reset callback. */
  onReset?: () => void
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)))
}

/**
 * Zero-re-render 120Hz pane resizer.
 *
 * Updates `--pane-width` (or `cssVar`) directly on the target element inside
 * `requestAnimationFrame` during pointer drag without triggering React `setState`,
 * persisting the final width once on `pointerup`.
 */
export const SplitResizer = memo(function SplitResizer({
  targetRef,
  cssVar = '--pane-width',
  min = 200,
  max = 640,
  initialWidth,
  step = 16,
  orientation = 'horizontal',
  edge = 'end',
  ariaLabel = 'Resize pane',
  className = '',
  onCommit,
  onReset,
}: SplitResizerProps) {
  const handleRef = useRef<HTMLDivElement>(null)
  const widthRef = useRef<number>(initialWidth ?? min)
  const rafRef = useRef<number>(0)
  const draggingRef = useRef(false)
  const pointerIdRef = useRef<number | null>(null)
  const startCoordRef = useRef(0)
  const startWidthRef = useRef(0)
  const pendingWidthRef = useRef(0)

  useEffect(() => {
    if (typeof initialWidth === 'number' && Number.isFinite(initialWidth) && !draggingRef.current) {
      const clamped = clamp(initialWidth, min, max)
      widthRef.current = clamped
      const target = targetRef?.current ?? handleRef.current?.parentElement
      target?.style.setProperty(cssVar, `${clamped}px`)
      handleRef.current?.setAttribute('aria-valuenow', String(clamped))
    }
  }, [initialWidth, min, max, cssVar, targetRef])

  useEffect(
    () => () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
      if (draggingRef.current) {
        draggingRef.current = false
        delete document.documentElement.dataset.splitResizing
      }
    },
    [],
  )

  const resolveTarget = (): HTMLElement | null =>
    targetRef?.current ?? handleRef.current?.parentElement ?? document.documentElement

  const readCurrentWidth = (): number => {
    const target = resolveTarget()
    if (target) {
      const inline = parseFloat(target.style.getPropertyValue(cssVar))
      if (Number.isFinite(inline) && inline > 0) return inline
      const computed = parseFloat(getComputedStyle(target).getPropertyValue(cssVar))
      if (Number.isFinite(computed) && computed > 0) return computed
    }
    return widthRef.current
  }

  const applyWidth = (next: number) => {
    widthRef.current = next
    const target = resolveTarget()
    target?.style.setProperty(cssVar, `${next}px`)
    handleRef.current?.setAttribute('aria-valuenow', String(next))
  }

  const flushFrame = () => {
    rafRef.current = 0
    applyWidth(pendingWidthRef.current)
  }

  const endDrag = (commit: boolean) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
      applyWidth(pendingWidthRef.current)
    }
    const handle = handleRef.current
    if (handle) {
      delete handle.dataset.dragging
      if (pointerIdRef.current !== null && handle.hasPointerCapture?.(pointerIdRef.current)) {
        try {
          handle.releasePointerCapture(pointerIdRef.current)
        } catch {
          /* ignore release errors */
        }
      }
    }
    pointerIdRef.current = null
    delete document.documentElement.dataset.splitResizing
    if (commit) onCommit?.(widthRef.current)
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const handle = handleRef.current
    if (!handle) return
    const current = clamp(readCurrentWidth(), min, max)
    startWidthRef.current = current
    pendingWidthRef.current = current
    startCoordRef.current = orientation === 'horizontal' ? event.clientX : event.clientY
    draggingRef.current = true
    pointerIdRef.current = event.pointerId
    handle.dataset.dragging = 'true'
    document.documentElement.dataset.splitResizing = orientation
    try {
      handle.setPointerCapture(event.pointerId)
    } catch {
      /* ignore capture errors in synthetic tests */
    }
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return
    const coord = orientation === 'horizontal' ? event.clientX : event.clientY
    const rawDelta = coord - startCoordRef.current
    const delta = edge === 'start' ? -rawDelta : rawDelta
    const next = clamp(startWidthRef.current + delta, min, max)
    if (next === pendingWidthRef.current) return
    pendingWidthRef.current = next
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(flushFrame)
    }
  }

  const onPointerUp = () => endDrag(true)
  const onPointerCancel = () => endDrag(false)

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const decKey = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp'
    const incKey = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown'
    if (event.key !== decKey && event.key !== incKey && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const current = clamp(readCurrentWidth(), min, max)
    const dir = edge === 'start' ? -1 : 1
    const delta = event.key === incKey ? step * dir : event.key === decKey ? -step * dir : 0
    const next =
      event.key === 'Home' ? min : event.key === 'End' ? max : clamp(current + delta, min, max)
    applyWidth(next)
    onCommit?.(next)
  }

  return (
    <div
      ref={handleRef}
      role="separator"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-orientation={orientation === 'horizontal' ? 'vertical' : 'horizontal'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={clamp(initialWidth ?? widthRef.current, min, max)}
      data-orientation={orientation}
      className={`split-resizer${className ? ` ${className}` : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  )
})
