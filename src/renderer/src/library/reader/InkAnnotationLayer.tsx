import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  INK_COLORS,
  READER_INK_KEY,
  clearLegacyDocInk,
  normalizeCoreInk,
  persistInkStrokeAdd,
  persistInkStrokeRemove,
  readLegacyDocInk,
  strokeToSvgPath,
  type InkPersistenceContext,
  type InkStroke,
} from './inkHelpers'

export {
  INK_COLORS,
  READER_INK_KEY,
  clearLegacyDocInk,
  normalizeCoreInk,
  persistInkStrokeAdd,
  persistInkStrokeRemove,
  readLegacyDocInk,
  strokeToSvgPath,
}
export type { InkPersistenceContext, InkStroke }

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export type InkAnnotationLayerProps = {
  pageNumber: number
  strokes: InkStroke[]
  penMode: boolean
  penColor: string
  abortNonce?: number
  onDrawingStart?: () => void
  onCommitStroke: (pageNumber: number, stroke: InkStroke) => void
}

export const InkAnnotationLayer = memo(function InkAnnotationLayer({
  pageNumber,
  strokes,
  penMode,
  penColor,
  abortNonce = 0,
  onDrawingStart,
  onCommitStroke,
}: InkAnnotationLayerProps) {
  const [activeStroke, setActiveStroke] = useState<InkStroke | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!penMode) {
      cleanupRef.current?.()
    }
  }, [penMode])

  useEffect(() => {
    if (abortNonce > 0) {
      cleanupRef.current?.()
    }
  }, [abortNonce])

  useEffect(
    () => () => {
      cleanupRef.current?.()
    },
    [],
  )

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      if (!penMode || event.button !== 0) return
      const box = event.currentTarget.getBoundingClientRect()
      if (!box.width || !box.height) return
      event.preventDefault()
      event.stopPropagation()

      const startX = clamp01((event.clientX - box.left) / box.width)
      const startY = clamp01((event.clientY - box.top) / box.height)
      let currentStroke: InkStroke = {
        id: `ink_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        color: penColor,
        width: 2.6,
        points: [[startX, startY]],
      }
      onDrawingStart?.()
      setActiveStroke(currentStroke)

      const onMove = (ev: PointerEvent) => {
        const curX = clamp01((ev.clientX - box.left) / box.width)
        const curY = clamp01((ev.clientY - box.top) / box.height)
        const prev = currentStroke.points[currentStroke.points.length - 1]
        if (!prev || Math.hypot(curX - prev[0], curY - prev[1]) >= 0.003) {
          currentStroke = { ...currentStroke, points: [...currentStroke.points, [curX, curY]] }
          setActiveStroke(currentStroke)
        }
      }

      const finish = (ev: PointerEvent | null) => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('blur', onCancel)
        document.removeEventListener('visibilitychange', onVis)
        cleanupRef.current = null
        setActiveStroke(null)
        if (!ev) return
        const endX = clamp01((ev.clientX - box.left) / box.width)
        const endY = clamp01((ev.clientY - box.top) / box.height)
        const finalPoints: Array<[number, number]> = [...currentStroke.points, [endX, endY]]
        if (finalPoints.length >= 2) {
          onCommitStroke(pageNumber, { ...currentStroke, points: finalPoints })
        }
      }

      const onUp = (ev: PointerEvent) => finish(ev)
      const onCancel = () => finish(null)
      const onVis = () => {
        if (document.hidden) finish(null)
      }

      cleanupRef.current?.()
      cleanupRef.current = onCancel
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('blur', onCancel)
      document.addEventListener('visibilitychange', onVis)
    },
    [onCommitStroke, onDrawingStart, pageNumber, penColor, penMode],
  )

  return (
    <svg
      className={`nsp-ink-layer${penMode ? ' is-drawing' : ''}`}
      data-pdf-ink-layer={pageNumber}
      viewBox="0 0 1000 1000"
      preserveAspectRatio="none"
      aria-hidden={!penMode || undefined}
      onPointerDown={penMode ? handlePointerDown : undefined}
    >
      {penMode && <rect x={0} y={0} width={1000} height={1000} fill="transparent" />}
      {strokes.map((stroke) => (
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
      {activeStroke && activeStroke.points.length >= 2 && (
        <path
          d={strokeToSvgPath(activeStroke.points)}
          fill="none"
          stroke={activeStroke.color}
          strokeWidth={activeStroke.width}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  )
})

export default InkAnnotationLayer
