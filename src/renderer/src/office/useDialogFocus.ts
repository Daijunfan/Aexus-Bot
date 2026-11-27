import { useEffect, useRef } from 'react'
import { isImeComposing } from '../utils/clientPlatform'

const FOCUSABLE_SELECTOR = 'a[href], button, input, select, textarea, iframe, [tabindex="0"]'
const HIDDEN_ANCESTOR_SELECTOR = '[hidden],[inert],[aria-hidden="true"],[data-view-frozen="true"]'
const EXITING_DIALOG_SELECTOR = '[data-phase="exit"],.is-closing,[data-closing="true"],[data-message-image-exit]'

function hasVisibleClientBox(el: HTMLElement): boolean {
  const rects = el.getClientRects()
  if (rects.length === 0) return false
  for (let i = 0; i < rects.length; i += 1) {
    if (rects[i].height > 0 || rects[i].width > 0) return true
  }
  return false
}

function isDialogElementActive(el: HTMLElement): boolean {
  if (!el.isConnected) return false
  if (el.matches(EXITING_DIALOG_SELECTOR)) return false
  if (el.closest(HIDDEN_ANCESTOR_SELECTOR)) return false
  if (getComputedStyle(el).visibility === 'hidden') return false
  return hasVisibleClientBox(el)
}

function isFocusableElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected || el.hasAttribute('disabled')) return false
  if (el.closest(HIDDEN_ANCESTOR_SELECTOR)) return false
  if (getComputedStyle(el).visibility === 'hidden') return false
  return hasVisibleClientBox(el)
}

export const activeDialog = (): HTMLElement | undefined => {
  if (typeof document === 'undefined') return undefined
  const modals = document.querySelectorAll<HTMLElement>('[aria-modal="true"]')
  for (let i = modals.length - 1; i >= 0; i -= 1) {
    const candidate = modals[i]
    if (isDialogElementActive(candidate)) return candidate
  }
  return undefined
}

export const dialogFocusables = (dialog: HTMLElement | undefined | null): HTMLElement[] => {
  if (!dialog || typeof document === 'undefined') return []
  const nodes = dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  const items: HTMLElement[] = []
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    if (isFocusableElementVisible(node)) items.push(node)
  }
  return items
}

function findFirstFocusable(dialog: HTMLElement | null, initialFocus?: string): HTMLElement | undefined {
  if (!dialog) return undefined
  if (initialFocus) {
    const preferred = dialog.querySelector<HTMLElement>(initialFocus)
    if (preferred && isFocusableElementVisible(preferred)) return preferred
  }
  const nodes = dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    if (isFocusableElementVisible(node)) return node
  }
  return undefined
}

/** Keep keyboard focus inside the current overlay and return it to its opener without per-Tab layout thrash. */
export function useDialogFocus(
  selector: string,
  open: boolean,
  returnFocus?: () => HTMLElement | null,
  initialFocus?: string,
) {
  const restore = useRef(returnFocus)
  restore.current = returnFocus
  const initialFocusRef = useRef(initialFocus)
  initialFocusRef.current = initialFocus

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const opener = document.activeElement as HTMLElement | null
    const dialog = document.querySelector<HTMLElement>(selector)
    const topmost = () => activeDialog() === dialog

    let cachedItems: HTMLElement[] | null = null
    let cachedAt = -1

    const invalidateCache = () => {
      cachedItems = null
      cachedAt = -1
    }

    const observer =
      dialog && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(invalidateCache)
        : null
    observer?.observe(dialog!, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['disabled', 'hidden', 'inert', 'aria-hidden', 'tabindex', 'class', 'style'],
    })

    const focusable = (): HTMLElement[] => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      if (cachedItems && now - cachedAt <= 64) return cachedItems
      cachedItems = dialogFocusables(dialog)
      cachedAt = now
      return cachedItems
    }

    if (topmost()) {
      findFirstFocusable(dialog, initialFocusRef.current)?.focus({ preventScroll: true })
    }

    const key = (event: KeyboardEvent) => {
      if (
        event.key !== 'Tab' ||
        event.defaultPrevented ||
        isImeComposing(event) ||
        !topmost() ||
        (event.target instanceof Element && Boolean(event.target.closest('.xterm')))
      ) {
        return
      }
      const items = focusable()
      if (items.length === 0) return
      const index = items.indexOf(document.activeElement as HTMLElement)
      if (event.shiftKey && index <= 0) {
        event.preventDefault()
        items.at(-1)?.focus()
      } else if (!event.shiftKey && (index === items.length - 1 || index === -1)) {
        event.preventDefault()
        items[0]?.focus()
      }
    }

    document.addEventListener('keydown', key)
    return () => {
      observer?.disconnect()
      document.removeEventListener('keydown', key)
      const target = restore.current?.() ?? opener
      const active = activeDialog()
      if (
        target?.isConnected &&
        !target.closest(HIDDEN_ANCESTOR_SELECTOR) &&
        (!active || active === dialog || active.contains(target))
      ) {
        target.focus({ preventScroll: true })
      } else if (active && active !== dialog) {
        findFirstFocusable(active)?.focus({ preventScroll: true })
      }
    }
  }, [selector, open])
}
