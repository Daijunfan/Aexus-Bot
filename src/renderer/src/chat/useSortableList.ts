import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { orderedKeys, sameOrder } from '../../../shared/messenger-order'
import { translate as uiText } from '../i18n'
import { motionAllowed } from './surfaceMotion'
import { useConversationListMotion } from './useConversationListMotion'
import '../styles/message-sorting.css'

type Options = {
  keys: string[]
  identity: string
  axis: 'x' | 'y'
  disabled?: boolean
  animate?: boolean
  label: (key: string) => string
  save: (keys: string[]) => Promise<boolean>
}

type Slot = {
  key: string
  node: HTMLElement
  start: number
  size: number
  center: number
}

type Gesture = {
  key: string
  node: HTMLElement
  list: HTMLElement
  pointer: number
  touch: boolean
  start: number
  cross: number
  at: number
  crossAt: number
  active: boolean
  settling: boolean
  initial: string[]
  identity: string
  save: Options['save']
  factor: number
  box: { left: number; right: number; top: number; bottom: number }
  initialScroll: number
  maxScroll: number
  slots: Slot[]
  gap: number
  fromIndex: number
  targetIndex: number
  dragDelta: number
  stop: () => void
  cancelSettle?: () => void
}

const DRAG_THRESHOLD_PX = 5
const TOUCH_HOLD_MS = 280
const DROP_TOLERANCE_PX = 32
const EDGE_SNAP_PX = 12
const HYSTERESIS_RATIO = 0.12
const RUBBER_BAND_PX = 14
const SETTLE_FALLBACK_MS = 210

function computeTargetStarts(
  slots: Slot[],
  fromIndex: number,
  targetIndex: number,
  gap: number,
): number[] {
  const order = slots.map((_, index) => index)
  if (fromIndex !== targetIndex) {
    const [moved] = order.splice(fromIndex, 1)
    order.splice(targetIndex, 0, moved)
  }
  const targetStarts = new Array<number>(slots.length)
  let cursor = slots[0]?.start ?? 0
  for (const originalIndex of order) {
    targetStarts[originalIndex] = cursor
    cursor += slots[originalIndex].size + gap
  }
  return targetStarts
}

function clearSortStyles(list: HTMLElement | null, nodes: HTMLElement[]) {
  for (const node of nodes) {
    node.style.removeProperty('transform')
    delete node.dataset.sortDragging
    delete node.dataset.sortSettling
  }
  if (list) delete list.dataset.sorting
  if (typeof document !== 'undefined') {
    delete document.body.dataset.messageSorting
  }
}

function softRubberBand(over: number, limit = RUBBER_BAND_PX) {
  return limit * (1 - Math.exp(-over / limit))
}

/**
 * 120Hz GPU-composited drag-to-reorder engine for vertical rows and horizontal tabs.
 * Zero DOM mutations and zero React re-renders during drag; siblings glide via C1-continuous
 * CSS transform transitions; drop settles smoothly and commits atomically with zero flash.
 */
export function useSortableList(options: Options) {
  const latest = useRef(options)
  latest.current = options

  const [preview, setPreview] = useState<{ identity: string; keys: string[] } | null>(null)
  const [phase, setPhase] = useState<'idle' | 'dragging' | 'saving'>('idle')
  const [announcement, setAnnouncement] = useState('')
  const [cleanupNonce, setCleanupNonce] = useState(0)

  const keys =
    preview?.identity === options.identity
      ? orderedKeys(options.keys, preview.keys)
      : options.keys

  const root = useRef<HTMLDivElement>(null)
  const skipFlipRef = useRef(false)
  const pendingCleanup = useRef<{ list: HTMLElement; nodes: HTMLElement[] } | null>(null)
  const gesture = useRef<Gesture | null>(null)
  const blocked = useRef(false)
  const suppressClick = useRef(false)
  const mounted = useRef(true)

  const axis = options.axis
  const orderKey = keys.join('\n')

  const coordinate = (event: { clientX: number; clientY: number }) =>
    axis === 'x' ? event.clientX : event.clientY
  const crossCoordinate = (event: { clientX: number; clientY: number }) =>
    axis === 'x' ? event.clientY : event.clientX

  const announce = (key: string, order: string[]) =>
    setAnnouncement(
      uiText('Moved {0} to position {1} of {2}', [
        latest.current.label(key),
        order.indexOf(key) + 1,
        order.length,
      ]),
    )

  const save = async (order: string[], identity: string, commit: Options['save']) => {
    blocked.current = true
    setPhase('saving')
    setPreview({ identity, keys: order })
    let ok = false
    try {
      ok = await commit(order)
    } finally {
      blocked.current = false
      if (mounted.current) {
        setPreview(null)
        setPhase('idle')
        if (!ok) {
          setAnnouncement(
            uiText('Order could not be saved. The current saved order has been restored.'),
          )
        }
      }
    }
  }

  const abortActiveGesture = () => {
    const g = gesture.current
    if (!g) return
    gesture.current = null
    g.stop()
    g.cancelSettle?.()
    if (g.active || g.settling) {
      try {
        if (g.node.hasPointerCapture(g.pointer)) g.node.releasePointerCapture(g.pointer)
      } catch {
        // Ignore if pointer capture is already released.
      }
      clearSortStyles(g.list, g.slots.length ? g.slots.map((s) => s.node) : [g.node])
      if (mounted.current) {
        setPreview(null)
        setPhase('idle')
      }
    }
  }

  // Runs BEFORE useConversationListMotion's useLayoutEffect so DOM inline transforms
  // are cleared synchronously right after React commits the reordered DOM (before paint).
  useLayoutEffect(() => {
    const cleanup = pendingCleanup.current
    if (cleanup) {
      pendingCleanup.current = null
      clearSortStyles(cleanup.list, cleanup.nodes)
    }
    const g = gesture.current
    if (
      g &&
      (g.identity !== options.identity ||
        options.disabled ||
        g.initial.some((key) => !options.keys.includes(key)))
    ) {
      abortActiveGesture()
    }
  }, [orderKey, options.identity, options.disabled, phase, cleanupNonce])

  useConversationListMotion(
    orderKey,
    'data-sort-key',
    options.animate ?? true,
    options.identity,
    skipFlipRef,
    root,
  )

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    suppressClick.current = false
    if (
      blocked.current ||
      latest.current.disabled ||
      event.button !== 0 ||
      !event.isPrimary ||
      event.defaultPrevented
    ) {
      return
    }
    const list = root.current
    const node = (event.target as Element).closest<HTMLElement>('[data-sort-key]')
    const button = (event.target as Element).closest('button')
    if (
      !list ||
      !node ||
      node.parentElement !== list ||
      (button &&
        button !== node &&
        !button.hasAttribute('data-sort-start') &&
        !button.hasAttribute('data-sort-handle')) ||
      latest.current.keys.length < 2
    ) {
      return
    }
    const key = node.dataset.sortKey!
    if (!latest.current.keys.includes(key)) return

    if (gesture.current) {
      abortActiveGesture()
    }

    const touch = event.pointerType === 'touch'
    const startCoord = coordinate(event)
    const crossCoord = crossCoordinate(event)

    const g: Gesture = {
      key,
      node,
      list,
      pointer: event.pointerId,
      touch,
      start: startCoord,
      cross: crossCoord,
      at: startCoord,
      crossAt: crossCoord,
      active: false,
      settling: false,
      initial: [...keys],
      identity: options.identity,
      save: options.save,
      factor: 1,
      box: { left: 0, right: 0, top: 0, bottom: 0 },
      initialScroll: 0,
      maxScroll: 0,
      slots: [],
      gap: 0,
      fromIndex: -1,
      targetIndex: -1,
      dragDelta: 0,
      stop: () => {},
    }
    gesture.current = g

    let timer: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    let last = 0

    const inside = (margin = DROP_TOLERANCE_PX) => {
      const b = g.box
      return axis === 'x'
        ? g.at >= b.left - margin &&
            g.at <= b.right + margin &&
            g.crossAt >= b.top - margin &&
            g.crossAt <= b.bottom + margin
        : g.at >= b.top - margin &&
            g.at <= b.bottom + margin &&
            g.crossAt >= b.left - margin &&
            g.crossAt <= b.right + margin
    }

    const formatTranslate = (delta: number) =>
      axis === 'x' ? `translate3d(${delta}px, 0, 0)` : `translate3d(0, ${delta}px, 0)`

    const applySiblingShifts = (targetIndex: number) => {
      const targetStarts = computeTargetStarts(g.slots, g.fromIndex, targetIndex, g.gap)
      for (let i = 0; i < g.slots.length; i++) {
        if (i === g.fromIndex) continue
        const shift = targetStarts[i] - g.slots[i].start
        g.slots[i].node.style.transform = formatTranslate(shift)
      }
    }

    const applyFrame = (elapsed: number) => {
      if (!g.active || gesture.current !== g || !g.node.isConnected) return

      const isInside = inside(DROP_TOLERANCE_PX)

      // Smooth quadratic edge auto-scroll when dragging near scrollable bounds.
      if (elapsed > 0 && g.maxScroll > 0 && isInside) {
        const startEdge = axis === 'x' ? g.box.left : g.box.top
        const endEdge = axis === 'x' ? g.box.right : g.box.bottom
        const edge = Math.min(48, (endEdge - startEdge) / 4)
        if (edge > 0) {
          let ratio = 0
          if (g.at < startEdge + edge) {
            ratio = -Math.min(1, (startEdge + edge - g.at) / edge)
          } else if (g.at > endEdge - edge) {
            ratio = Math.min(1, (g.at - (endEdge - edge)) / edge)
          }
          if (ratio !== 0) {
            const speed = Math.sign(ratio) * ratio * ratio * elapsed * 0.85
            if (axis === 'x') {
              list.scrollLeft = Math.max(0, Math.min(g.maxScroll, list.scrollLeft + speed))
            } else {
              list.scrollTop = Math.max(0, Math.min(g.maxScroll, list.scrollTop + speed))
            }
          }
        }
      }

      const currentScroll = axis === 'x' ? list.scrollLeft : list.scrollTop
      const fromSlot = g.slots[g.fromIndex]
      const firstSlot = g.slots[0]
      const lastSlot = g.slots[g.slots.length - 1]
      const rawDelta = (g.at - g.start) / g.factor + (currentScroll - g.initialScroll)
      const minDelta = firstSlot.start - fromSlot.start
      const maxDelta = lastSlot.start + lastSlot.size - fromSlot.size - fromSlot.start

      let dragDelta = rawDelta
      if (axis === 'x') {
        dragDelta = Math.max(minDelta, Math.min(maxDelta, rawDelta))
      } else if (rawDelta < minDelta) {
        dragDelta = minDelta - softRubberBand(minDelta - rawDelta)
      } else if (rawDelta > maxDelta) {
        dragDelta = maxDelta + softRubberBand(rawDelta - maxDelta)
      }

      g.dragDelta = dragDelta
      g.node.style.transform = formatTranslate(dragDelta)

      if (!isInside) return

      // Compute targetIndex from dragged item's visual center with ~12% boundary hysteresis + edge snap.
      const startEdge = axis === 'x' ? g.box.left : g.box.top
      const endEdge = axis === 'x' ? g.box.right : g.box.bottom
      const firstSlotEdge = startEdge + (firstSlot.start - currentScroll) * g.factor
      const lastSlotEdge = startEdge + (lastSlot.start + lastSlot.size - currentScroll) * g.factor

      let nextTarget = g.targetIndex
      if (g.at <= Math.max(startEdge, firstSlotEdge) + EDGE_SNAP_PX) {
        nextTarget = 0
      } else if (g.at >= Math.min(endEdge, lastSlotEdge) - EDGE_SNAP_PX) {
        nextTarget = g.slots.length - 1
      } else {
        const dragCenter = fromSlot.center + dragDelta
        const others: Slot[] = []
        for (let i = 0; i < g.slots.length; i++) {
          if (i !== g.fromIndex) others.push(g.slots[i])
        }
        while (
          nextTarget < others.length &&
          dragCenter > others[nextTarget].center + others[nextTarget].size * HYSTERESIS_RATIO
        ) {
          nextTarget++
        }
        while (
          nextTarget > 0 &&
          dragCenter < others[nextTarget - 1].center - others[nextTarget - 1].size * HYSTERESIS_RATIO
        ) {
          nextTarget--
        }
      }

      if (nextTarget !== g.targetIndex) {
        g.targetIndex = nextTarget
        applySiblingShifts(nextTarget)
      }
    }

    const tick = (time: number) => {
      if (!g.active || gesture.current !== g) return
      const elapsed = last ? Math.min(32, time - last) : 16
      last = time
      applyFrame(elapsed)
      frame = requestAnimationFrame(tick)
    }

    const finish = (commit: boolean, immediate = false) => {
      if (gesture.current !== g) return
      g.stop()
      if (!g.active) {
        gesture.current = null
        return
      }
      g.active = false
      try {
        if (g.node.hasPointerCapture(g.pointer)) g.node.releasePointerCapture(g.pointer)
      } catch {
        // Ignore if pointer capture is already released.
      }

      suppressClick.current = true

      const shouldCommit = commit && inside(DROP_TOLERANCE_PX)
      const finalTarget = shouldCommit ? g.targetIndex : g.fromIndex
      const finalOrder = [...g.initial]
      if (finalTarget !== g.fromIndex) {
        const [moved] = finalOrder.splice(g.fromIndex, 1)
        finalOrder.splice(finalTarget, 0, moved)
      }
      const changed = shouldCommit && !sameOrder(g.initial, finalOrder)

      if (!shouldCommit) {
        for (let i = 0; i < g.slots.length; i++) {
          if (i !== g.fromIndex) {
            g.slots[i].node.style.transform = 'translate3d(0, 0, 0)'
          }
        }
      }

      const targetStarts = computeTargetStarts(g.slots, g.fromIndex, finalTarget, g.gap)
      const settleDelta = targetStarts[g.fromIndex] - g.slots[g.fromIndex].start
      const nodes = g.slots.map((s) => s.node)

      const finalizeCommit = () => {
        g.settling = false
        g.cancelSettle = undefined
        if (gesture.current === g) {
          gesture.current = null
        }
        if (!mounted.current) {
          clearSortStyles(g.list, nodes)
          return
        }
        if (changed) {
          skipFlipRef.current = true
          pendingCleanup.current = { list: g.list, nodes }
          setCleanupNonce((n) => n + 1)
          announce(g.key, finalOrder)
          void save(finalOrder, g.identity, g.save)
        } else {
          clearSortStyles(g.list, nodes)
          setPreview(null)
          setPhase('idle')
          if (!shouldCommit) {
            setAnnouncement(uiText('Reordering cancelled'))
          }
        }
      }

      if (!immediate && motionAllowed() && g.node.isConnected && Math.abs(g.dragDelta - settleDelta) > 0.5) {
        g.settling = true
        let settled = false
        let settleTimer: ReturnType<typeof setTimeout> | undefined

        const cleanupListeners = () => {
          if (settleTimer !== undefined) {
            clearTimeout(settleTimer)
            settleTimer = undefined
          }
          g.node.removeEventListener('transitionend', onTransitionEnd)
        }

        const completeSettle = () => {
          if (settled) return
          settled = true
          cleanupListeners()
          finalizeCommit()
        }

        const onTransitionEnd = (ev: TransitionEvent) => {
          if (ev.target === g.node && ev.propertyName === 'transform') {
            completeSettle()
          }
        }

        g.cancelSettle = () => {
          if (settled) return
          settled = true
          cleanupListeners()
          g.settling = false
          g.cancelSettle = undefined
        }

        g.node.addEventListener('transitionend', onTransitionEnd)
        settleTimer = setTimeout(completeSettle, SETTLE_FALLBACK_MS)
        g.node.dataset.sortSettling = 'true'
        g.node.style.transform = formatTranslate(settleDelta)
      } else {
        finalizeCommit()
      }
    }

    const begin = () => {
      if (gesture.current !== g || !node.isConnected || latest.current.disabled) return

      const childNodes = [...list.children].filter(
        (item): item is HTMLElement => item instanceof HTMLElement && Boolean(item.dataset.sortKey),
      )
      if (childNodes.length < 2) {
        finish(false, true)
        return
      }

      // Cancel any existing WAAPI animations cleanly before measuring ONCE.
      for (const child of childNodes) {
        child.getAnimations().forEach((animation) => animation.cancel())
        child.style.removeProperty('transform')
        delete child.dataset.sortSettling
      }

      const listRect = list.getBoundingClientRect()
      const factor = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1
      const initialScroll = axis === 'x' ? list.scrollLeft : list.scrollTop
      const maxScroll = Math.max(
        0,
        axis === 'x' ? list.scrollWidth - list.clientWidth : list.scrollHeight - list.clientHeight,
      )

      const slots: Slot[] = childNodes.map((child) => {
        const rect = child.getBoundingClientRect()
        const start =
          (axis === 'x' ? rect.left - listRect.left : rect.top - listRect.top) / factor +
          initialScroll
        const size = (axis === 'x' ? rect.width : rect.height) / factor
        return {
          key: child.dataset.sortKey!,
          node: child,
          start,
          size,
          center: start + size / 2,
        }
      })

      const fromIndex = slots.findIndex((slot) => slot.key === g.key)
      if (fromIndex < 0) {
        finish(false, true)
        return
      }

      g.factor = factor
      g.box = {
        left: listRect.left,
        right: listRect.right,
        top: listRect.top,
        bottom: listRect.bottom,
      }
      g.initialScroll = initialScroll
      g.maxScroll = maxScroll
      g.slots = slots
      g.gap = Math.max(0, slots[1].start - (slots[0].start + slots[0].size))
      g.initial = slots.map((slot) => slot.key)
      g.fromIndex = fromIndex
      g.targetIndex = fromIndex
      g.dragDelta = 0
      g.active = true

      list.dataset.sorting = axis
      node.dataset.sortDragging = 'true'
      document.body.dataset.messageSorting = axis
      try {
        node.setPointerCapture(g.pointer)
      } catch {
        // Synthetic pointer events may not have an active pointerId to capture.
      }
      window.getSelection()?.removeAllRanges()
      setPhase('dragging')
      setAnnouncement(
        uiText('Reordering {0}. Release to save, or press Escape to cancel.', [
          latest.current.label(key),
        ]),
      )

      applyFrame(0)
      frame = requestAnimationFrame(tick)
    }

    const move = (e: PointerEvent) => {
      if (e.pointerId !== g.pointer) return
      g.at = coordinate(e)
      g.crossAt = crossCoordinate(e)
      if (!g.active && !g.settling) {
        if (Math.hypot(g.at - g.start, g.crossAt - g.cross) > DRAG_THRESHOLD_PX) {
          if (touch) {
            finish(false, true)
            return
          }
          begin()
        }
      }
      if (g.active) {
        e.preventDefault()
      }
    }

    const up = (e: PointerEvent) => {
      if (e.pointerId !== g.pointer) return
      g.at = coordinate(e)
      g.crossAt = crossCoordinate(e)
      if (g.active) {
        e.preventDefault()
        applyFrame(0)
      }
      finish(true)
    }

    const cancel = (e: PointerEvent) => {
      if (e.pointerId === g.pointer) finish(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        finish(false)
      }
    }
    const blur = () => finish(false)
    const hidden = () => {
      if (document.hidden) finish(false, true)
    }
    const menu = (e: Event) => {
      if (g.active) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    const touchMove = (e: TouchEvent) => {
      if (g.active && e.cancelable) e.preventDefault()
    }
    const multi = (e: PointerEvent) => {
      if (e.pointerId !== g.pointer) finish(false)
    }

    g.stop = () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('pointerdown', multi, true)
      window.removeEventListener('touchmove', touchMove, true)
      window.removeEventListener('contextmenu', menu, true)
      document.removeEventListener('visibilitychange', hidden)
    }

    window.addEventListener('pointermove', move, { capture: true, passive: false })
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', blur)
    window.addEventListener('pointerdown', multi, true)
    window.addEventListener('touchmove', touchMove, { capture: true, passive: false })
    window.addEventListener('contextmenu', menu, true)
    document.addEventListener('visibilitychange', hidden)

    if (touch) {
      timer = setTimeout(begin, TOUCH_HOLD_MS)
    }
  }

  const onKeyDownCapture = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const direction = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
    if (!event.altKey || !direction.includes(event.key) || event.ctrlKey || event.metaKey) return
    const node = (event.target as Element).closest<HTMLElement>('[data-sort-key]')
    if (!node || node.parentElement !== root.current) return
    event.preventDefault()
    event.stopPropagation()
    if (blocked.current || options.disabled) return
    const focus = (event.target as Element).closest<HTMLElement>('button') ?? node
    const index = keys.indexOf(node.dataset.sortKey!)
    const next = index + (event.key === direction[0] ? -1 : 1)
    if (index < 0 || next < 0 || next >= keys.length) return
    const order = [...keys]
    order.splice(next, 0, order.splice(index, 1)[0])
    announce(node.dataset.sortKey!, order)
    void save(order, options.identity, options.save)
    requestAnimationFrame(() => {
      if (focus.isConnected) {
        focus.focus({ preventScroll: true })
        node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    })
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      const g = gesture.current
      if (g) {
        gesture.current = null
        g.stop()
        g.cancelSettle?.()
        clearSortStyles(g.list, g.slots.length ? g.slots.map((s) => s.node) : [g.node])
      }
    }
  }, [])

  return {
    root,
    keys,
    phase,
    announcement,
    bindings: {
      onPointerDown,
      onKeyDownCapture,
      onDragStartCapture: (event: ReactDragEvent) => event.preventDefault(),
      onClickCapture: (event: ReactMouseEvent) => {
        if (suppressClick.current && event.detail !== 0) {
          suppressClick.current = false
          event.preventDefault()
          event.stopPropagation()
        }
      },
    },
  }
}
