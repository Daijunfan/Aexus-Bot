import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

const postsZoom = (value: number) => Math.round(Math.max(.5, Math.min(2, Number.isFinite(value) ? value : 1)) * 10000) / 10000
const ANCHORS = '.channel-posts-item, .channel-news-item, .channel-post-card, .channel-post-detail-stage > .channel-news-card'
const STAGE = ':scope > :is(.message-viewport, .channel-posts-timeline, .channel-post-browser, .channel-post-detail-stage)'
const WHEEL_END_MS = 150
type Point = { x: number; y: number }
type GestureEventLike = Event & { scale?: number; clientX?: number; clientY?: number }
type ZoomCallbacks = { onSave?: (scale: number) => void; onStart?: () => void; onEnd?: () => void }
type Gesture = {
  node?: HTMLElement
  fraction: number
  origin: Point
  target: Point
  stage?: HTMLElement
  scaleX: number
  scaleY: number
  callbacks: ZoomCallbacks
}

function zoomAnchor(element: HTMLElement, { x, y }: Point) {
  const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>(ANCHORS)
  if (hit && element.contains(hit)) return hit
  let closest: HTMLElement | undefined, distance = Infinity
  for (const node of element.querySelectorAll<HTMLElement>(ANCHORS)) {
    const box = node.getBoundingClientRect()
    if (!box.height || !box.width) continue
    const gap = Math.hypot(Math.max(box.left - x, x - box.right, 0), Math.max(box.top - y, y - box.bottom, 0))
    if (gap < distance) { closest = node; distance = gap }
  }
  return closest
}

/** Pinch previews on the compositor, then reflows and restores the reading anchor once. */
export function usePostsZoom(
  root: RefObject<HTMLDivElement | null>, enabled: boolean, identity: string, initial: number, callbacks: ZoomCallbacks = {},
) {
  const latest = useRef(callbacks), apply = useRef<(scale: number) => void>(() => {})
  const indicator = useRef<HTMLButtonElement>(null)
  const [value, setValue] = useState(() => postsZoom(initial))
  const initialScale = useRef(initial)
  latest.current = callbacks
  initialScale.current = initial

  useLayoutEffect(() => {
    const element = root.current
    if (!element || !enabled) return
    let committed = postsZoom(initialScale.current), scale = committed
    let gesture: Gesture | undefined, frame = 0, settlement = 0
    let pending: { scale: number; x?: number; y?: number } | undefined
    let touch: { distance: number; scale: number } | undefined, gestureScale: number | undefined
    let wheelTimer: ReturnType<typeof setTimeout> | undefined, indicatorTimer: ReturnType<typeof setTimeout> | undefined
    let finishSettlement: ((notify: boolean) => void) | undefined
    const percent = indicator.current
    setValue(committed)
    element.style.setProperty('--posts-zoom', String(committed))

    const paintIndicator = () => {
      if (!percent) return
      percent.textContent = `${Math.round(scale * 100)}%`
      percent.hidden = false
      clearTimeout(indicatorTimer)
    }
    const clearPreview = (stage?: HTMLElement) => {
      if (!stage) return
      delete stage.dataset.channelZoomPreview
      stage.style.removeProperty('--channel-preview-transform')
      stage.style.removeProperty('--channel-preview-origin')
    }
    const begin = (x?: number, y?: number): Gesture => {
      finishSettlement?.(true)
      const box = element.getBoundingClientRect()
      const origin = { x: x ?? (box.left + box.right) / 2, y: y ?? (box.top + box.bottom) / 2 }
      const node = zoomAnchor(element, origin)
      const bounds = node?.getBoundingClientRect()
      const fraction = bounds?.height ? Math.max(0, Math.min(1, (origin.y - bounds.top) / bounds.height)) : 0
      const stage = element.querySelector<HTMLElement>(STAGE) ?? undefined
      const rect = stage?.getBoundingClientRect()
      const scaleX = rect && stage?.offsetWidth ? rect.width / stage.offsetWidth || 1 : 1
      const scaleY = rect && stage?.offsetHeight ? rect.height / stage.offsetHeight || 1 : 1
      if (stage && rect) {
        stage.style.setProperty('--channel-preview-origin', `${(origin.x - rect.left) / scaleX}px ${(origin.y - rect.top) / scaleY}px`)
        stage.dataset.channelZoomPreview = 'true'
      }
      element.dataset.channelZooming = 'true'
      element.dispatchEvent(new CustomEvent('channel:zoom-start', { detail: { node } }))
      latest.current.onStart?.()
      return { node, fraction, origin, target: origin, stage, scaleX, scaleY, callbacks: latest.current }
    }
    const draw = () => {
      frame = 0
      if (!pending) return
      const next = pending
      pending = undefined
      if (!gesture && next.scale === committed) return
      if (gesture && next.scale === scale && (next.x ?? gesture.origin.x) === gesture.target.x && (next.y ?? gesture.origin.y) === gesture.target.y) return
      gesture ??= begin(next.x, next.y)
      const { origin, stage, scaleX, scaleY } = gesture
      gesture.target = { x: next.x ?? origin.x, y: next.y ?? origin.y }
      scale = next.scale
      if (stage) {
        const x = (gesture.target.x - origin.x) / scaleX, y = (gesture.target.y - origin.y) / scaleY
        stage.style.setProperty('--channel-preview-transform', `translate(${x}px, ${y}px) scale(${scale / committed})`)
      }
      paintIndicator()
    }
    const end = (mode: 'settle' | 'interaction' | 'dispose' = 'settle') => {
      const flush = mode !== 'dispose'
      if (mode !== 'settle') finishSettlement?.(flush)
      clearTimeout(wheelTimer)
      if (frame) cancelAnimationFrame(frame)
      if (flush) draw()
      else { frame = 0; pending = undefined }
      if (!gesture) return
      const active = gesture
      const next = scale
      gesture = undefined
      clearPreview(active.stage)
      const restore = () => {
        if (!active.node?.isConnected) return false
        const bounds = active.node.getBoundingClientRect()
        const scrollScale = element.getBoundingClientRect().height / element.offsetHeight || 1
        const delta = (bounds.top + bounds.height * active.fraction - active.target.y) / scrollScale
        if (Math.abs(delta) <= .5) return false
        element.scrollTop += delta
        return true
      }
      const release = (notify: boolean) => {
        cancelAnimationFrame(settlement)
        finishSettlement = undefined
        delete element.dataset.channelZooming
        element.dispatchEvent(new Event('channel:zoom-end'))
        if (notify) active.callbacks.onEnd?.()
      }
      if (next !== committed) {
        committed = next
        if (flush) {
          element.style.setProperty('--posts-zoom', String(next))
          element.dispatchEvent(new CustomEvent('channel:zoom', { detail: { node: active.node, restore } }))
          restore()
          setValue(next)
        }
        active.callbacks.onSave?.(next)
      }
      if (mode === 'settle') {
        finishSettlement = release
        let frames = 0, stable = 0
        const settle = () => {
          frames += 1
          stable = restore() ? 0 : stable + 1
          if (stable >= 2 || frames >= 4) release(true)
          else settlement = requestAnimationFrame(settle)
        }
        settlement = requestAnimationFrame(settle)
      } else release(flush)
      if (flush) {
        indicatorTimer = setTimeout(() => { if (percent) percent.hidden = true }, 900)
      }
    }
    const queue = (next: number, x?: number, y?: number) => {
      pending = { scale: postsZoom(next), x, y }
      if (!frame) frame = requestAnimationFrame(draw)
    }
    apply.current = (next) => { queue(next); end() }
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) { end('interaction'); return }
      event.preventDefault()
      if (touch || gestureScale !== undefined) return
      const dy = Math.max(-120, Math.min(120, event.deltaY))
      queue((pending?.scale ?? scale) * Math.exp(-dy * .008), event.clientX, event.clientY)
      clearTimeout(wheelTimer)
      wheelTimer = setTimeout(end, WHEEL_END_MS)
    }
    const distance = (event: TouchEvent) => Math.hypot(event.touches[1].clientX - event.touches[0].clientX, event.touches[1].clientY - event.touches[0].clientY)
    const start = (event: TouchEvent) => {
      if (event.touches.length === 2) touch = { distance: Math.max(1, distance(event)), scale: pending?.scale ?? scale }
    }
    const move = (event: TouchEvent) => {
      if (!touch || event.touches.length !== 2) return
      event.preventDefault()
      queue(touch.scale * distance(event) / touch.distance, (event.touches[0].clientX + event.touches[1].clientX) / 2, (event.touches[0].clientY + event.touches[1].clientY) / 2)
    }
    const touchEnd = () => { if (touch) { touch = undefined; end() } }
    const gestureStart = (event: GestureEventLike) => { event.preventDefault(); gestureScale = pending?.scale ?? scale }
    const gestureChange = (event: GestureEventLike) => {
      if (gestureScale === undefined || typeof event.scale !== 'number') return
      event.preventDefault()
      queue(gestureScale * event.scale, event.clientX, event.clientY)
    }
    const gestureEnd = () => { if (gestureScale !== undefined) { gestureScale = undefined; end() } }
    const pointerDown = () => end('interaction')
    element.addEventListener('wheel', wheel, { passive: false })
    element.addEventListener('pointerdown', pointerDown)
    element.addEventListener('touchstart', start, { passive: true })
    element.addEventListener('touchmove', move, { passive: false })
    element.addEventListener('touchend', touchEnd)
    element.addEventListener('touchcancel', touchEnd)
    element.addEventListener('gesturestart', gestureStart as EventListener, { passive: false })
    element.addEventListener('gesturechange', gestureChange as EventListener, { passive: false })
    element.addEventListener('gestureend', gestureEnd)
    return () => {
      end('dispose')
      cancelAnimationFrame(settlement)
      delete element.dataset.channelZooming
      clearTimeout(indicatorTimer)
      if (percent) percent.hidden = true
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('pointerdown', pointerDown)
      element.removeEventListener('touchstart', start)
      element.removeEventListener('touchmove', move)
      element.removeEventListener('touchend', touchEnd)
      element.removeEventListener('touchcancel', touchEnd)
      element.removeEventListener('gesturestart', gestureStart as EventListener)
      element.removeEventListener('gesturechange', gestureChange as EventListener)
      element.removeEventListener('gestureend', gestureEnd)
      apply.current = () => {}
    }
  }, [root, enabled, identity])
  return { value, indicator, change: (scale: number) => apply.current(scale) }
}
