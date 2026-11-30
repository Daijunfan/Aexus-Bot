import {
  createElement,
  useLayoutEffect,
  useRef,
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

export const isOsWindowHidden = () =>
  desktopWindowHidden ||
  (typeof document !== 'undefined' &&
    (Boolean(document.hidden) || document.documentElement.dataset.windowHidden === 'true'))

export const motionAllowed = () => false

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

if (typeof window !== 'undefined') {
  api.onEvent((event) => {
    if (event.channel === 'desktop:visibility' && typeof event.payload?.visible === 'boolean') {
      desktopWindowHidden = !event.payload.visible
      syncWindowHiddenAttr()
    }
  })
}

export function useMessageMotion(_active = true) {
  return false
}

/** Preserve completion callbacks when replacing animated transitions with immediate updates. */
export function playMessageMotion(
  _element: Element,
  _frames: Keyframe[],
  _duration: number,
  done?: () => void,
  _easing: string = messageEase,
): Animation | undefined {
  done?.()
  return undefined
}

export function usePresence(present: boolean, _exitMs = 140): {
  mounted: boolean
  state: 'open' | 'closed'
} {
  return { mounted: present, state: present ? 'open' : 'closed' }
}

export type PresenceProps = {
  present: boolean
  exitMs?: number
  motion?: SurfaceMotion
  className?: string
  style?: CSSProperties
  children: ReactNode | ((state: 'open' | 'closed') => ReactNode)
}

/** Present a surface immediately with its existing styling hooks. */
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

export function exitSurface(_node: HTMLElement, _kind?: SurfaceMotion) {}

/** Assign surface styling without creating an animation or a delayed unmount. */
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
  }, [kind, root])
  return root
}
