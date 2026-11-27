import {
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { api } from '../api'

export type SurfaceMotion = 'menu' | 'file-menu' | 'panel' | 'dialog' | 'strip' | 'toast'
export const messageEase = 'cubic-bezier(.2,.9,.24,1)'
export const springEase = 'cubic-bezier(.22,1,.36,1)'
export const popoverSpringEase = 'cubic-bezier(.22,1.08,.36,1)'
export const snappySpring = 'linear(0, 0.42 15%, 0.78 33%, 0.96 52%, 1.018 70%, 1 100%)'

let desktopWindowHidden =
  typeof document !== 'undefined' && document.documentElement.dataset.windowHidden === 'true'

const syncWindowHiddenAttr = () => {
  if (typeof document === 'undefined') return
  if (desktopWindowHidden) document.documentElement.dataset.windowHidden = 'true'
  else delete document.documentElement.dataset.windowHidden
}

const reducedMotionMedia =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null

export const isOsWindowHidden = () =>
  desktopWindowHidden ||
  (typeof document !== 'undefined' &&
    (Boolean(document.hidden) || document.documentElement.dataset.windowHidden === 'true'))

export const motionAllowed = () => !isOsWindowHidden() && !(reducedMotionMedia?.matches ?? false)

export function inheritSurfacePalette(element: HTMLElement, owner: HTMLElement) {
  const style = getComputedStyle(owner)
  for (const name of [
    '--message-accent',
    '--accent',
    '--bg-elev',
    '--bg-hover',
    '--bg-alt',
    '--fg',
    '--fg-dim',
    '--fg-faint',
    '--button-ink',
    '--border',
    '--border-soft',
    '--surface-glass',
    '--surface-border-subtle',
    '--surface-specular',
    '--shadow-popover',
  ]) {
    const value = style.getPropertyValue(name)
    if (value) element.style.setProperty(name, value)
  }
}

/** Ultra-fast opacity-only micro-veil settle for top-level view switches (never animates view containers so fixed modals never trap below .company-header). */
export function playViewReveal(element: HTMLElement, done?: () => void) {
  if (element.dataset.viewRevealVeil !== 'true') {
    done?.()
    return
  }
  return playMessageMotion(element, [{ opacity: 0.07 }, { opacity: 0 }], 65, done, springEase)
}

const motionListeners = new Set<() => void>()
let removeMotionListeners: (() => void) | undefined
const notifyMotion = () => {
  for (const notify of motionListeners) notify()
}

if (typeof window !== 'undefined') {
  api.onEvent((event) => {
    if (event.channel === 'desktop:visibility' && typeof event.payload?.visible === 'boolean') {
      const nextHidden = !event.payload.visible
      if (desktopWindowHidden !== nextHidden) {
        desktopWindowHidden = nextHidden
        syncWindowHiddenAttr()
        notifyMotion()
      }
    }
  })
}

const subscribeMotion = (listener: () => void) => {
  motionListeners.add(listener)
  if (!removeMotionListeners) {
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const onVis = () => {
      if (!document.hidden && desktopWindowHidden) {
        desktopWindowHidden = false
        syncWindowHiddenAttr()
      }
      notifyMotion()
    }
    const attrObserver =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(() => notifyMotion()) : null
    attrObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-window-hidden'],
    })
    media.addEventListener('change', notifyMotion)
    document.addEventListener('visibilitychange', onVis)
    removeMotionListeners = () => {
      attrObserver?.disconnect()
      media.removeEventListener('change', notifyMotion)
      document.removeEventListener('visibilitychange', onVis)
    }
  }
  return () => {
    motionListeners.delete(listener)
    if (!motionListeners.size) {
      removeMotionListeners?.()
      removeMotionListeners = undefined
    }
  }
}

const noopMotionSubscribe = () => () => {}
const disabledMotionSnapshot = () => false

/** One shared window preference gate; animations only run in visible clips. */
export function useMessageMotion(active = true) {
  return useSyncExternalStore(
    active ? subscribeMotion : noopMotionSubscribe,
    active ? motionAllowed : disabledMotionSnapshot,
  )
}

/** Finite animations always release listeners and finish when motion is disabled. */
export function playMessageMotion(
  element: Element,
  frames: Keyframe[],
  duration: number,
  done?: () => void,
  easing: string = messageEase,
) {
  if (!motionAllowed()) {
    done?.()
    return
  }
  const animation = element.animate(frames, { duration, easing })
  let cleaned = false
  const finish = () => {
    if (document.hidden || (reducedMotionMedia?.matches ?? false)) animation.finish()
  }
  const clean = () => {
    if (cleaned) return
    cleaned = true
    animation.removeEventListener('finish', clean)
    animation.removeEventListener('cancel', clean)
    reducedMotionMedia?.removeEventListener('change', finish)
    document.removeEventListener('visibilitychange', finish)
    done?.()
  }
  animation.addEventListener('finish', clean, { once: true })
  animation.addEventListener('cancel', clean, { once: true })
  reducedMotionMedia?.addEventListener('change', finish)
  document.addEventListener('visibilitychange', finish)
  return animation
}

/**
 * Compositor-only presence state hook (`data-state="open" | "closed"`).
 * Keeps the node mounted for `exitMs` on close so GPU-only `opacity` &
 * `transform: translate3d/scale3d` transitions complete with zero DOM cloning.
 */
export function usePresence(present: boolean, exitMs = 140): {
  mounted: boolean
  state: 'open' | 'closed'
} {
  const [mounted, setMounted] = useState(present)

  useEffect(() => {
    if (present) {
      setMounted(true)
      return
    }
    if (!mounted) return
    if (!motionAllowed() || exitMs <= 0) {
      setMounted(false)
      return
    }
    const timer = window.setTimeout(() => setMounted(false), exitMs)
    return () => window.clearTimeout(timer)
  }, [present, mounted, exitMs])

  return {
    mounted: present || mounted,
    state: present ? 'open' : 'closed',
  }
}

export type PresenceProps = {
  present: boolean
  exitMs?: number
  motion?: SurfaceMotion
  className?: string
  style?: CSSProperties
  children: ReactNode | ((state: 'open' | 'closed') => ReactNode)
}

/**
 * Compositor-only presence wrapper using `data-state="open" | "closed"` and pure GPU
 * `opacity` + `transform: translate3d/scale3d` animations without `cloneNode`.
 */
export function Presence({
  present,
  exitMs = 140,
  motion,
  className,
  style,
  children,
}: PresenceProps) {
  const { mounted, state } = usePresence(present, exitMs)
  if (!mounted) return null
  const content = typeof children === 'function' ? children(state) : children
  return createElement(
    'div',
    {
      className: className ? `surface-presence ${className}` : 'surface-presence',
      'data-state': state,
      'data-presence-motion': motion,
      style: { ...style, '--presence-exit-ms': `${exitMs}ms` } as CSSProperties,
    },
    content,
  )
}

/**
 * Lightweight GPU-only exit helper kept for backward compatibility.
 * Never clones DOM trees, queries descendants, or forces synchronous layout reflows.
 */
export function exitSurface(node: HTMLElement, _kind?: SurfaceMotion) {
  if (!node || !node.isConnected || !motionAllowed()) return
  node.dataset.state = 'closed'
}

/** Shared compositor-only entry timing for menus, drawers and dialogs. */
export function useSurfaceMotion<T extends HTMLElement>(
  kind: SurfaceMotion,
  externalRef?: RefObject<T | null>,
) {
  const internalRoot = useRef<T>(null)
  const root = externalRef ?? internalRoot
  useLayoutEffect(() => {
    const node = root.current
    if (!node) return
    node.dataset.messageSurface = kind
    node.dataset.state = 'open'
    const transform =
      kind === 'file-menu'
        ? 'translate3d(0,-4px,0) scale3d(.972,.972,1)'
        : kind === 'menu'
          ? 'translate3d(0,4px,0) scale3d(.965,.965,1)'
          : kind === 'panel'
            ? 'translate3d(24px,0,0)'
            : kind === 'toast'
              ? 'translate3d(0,10px,0) scale3d(.97,.97,1)'
              : kind === 'strip'
                ? 'translate3d(0,-6px,0) scale3d(1,.94,1)'
                : 'none'
    const animations: Animation[] = []
    const frames: Keyframe[] = [
      {
        opacity: kind === 'menu' ? 0.08 : 0,
        transform,
        ...(kind === 'strip' ? { transformOrigin: 'top center' } : {}),
      },
      {
        opacity: 1,
        transform: 'translate3d(0,0,0) scale3d(1,1,1)',
        ...(kind === 'strip' ? { transformOrigin: 'top center' } : {}),
      },
    ]
    const enterEase =
      kind === 'dialog'
        ? messageEase
        : kind === 'menu' || kind === 'file-menu'
          ? popoverSpringEase
          : springEase
    const enter = playMessageMotion(
      node,
      frames,
      kind === 'file-menu'
        ? 165
        : kind === 'menu'
          ? 175
          : kind === 'panel'
            ? 230
            : kind === 'toast'
              ? 200
              : 185,
      undefined,
      enterEase,
    )
    if (enter) animations.push(enter)
    if (kind === 'dialog') {
      const card = node.querySelector('[role=dialog]')
      if (card) {
        const animation = playMessageMotion(
          card,
          [
            { transform: 'translate3d(0,10px,0) scale3d(.965,.965,1)' },
            { transform: 'translate3d(0,0,0) scale3d(1,1,1)' },
          ],
          240,
          undefined,
          springEase,
        )
        if (animation) animations.push(animation)
      }
    }
    return () => {
      exitSurface(node, kind)
      animations.forEach((animation) => animation.cancel())
    }
  }, [kind, root])
  return root
}
