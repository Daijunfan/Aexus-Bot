import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

export function computeMessageSurfaceVisible(
  el: HTMLElement | null | undefined,
  explicitActive: boolean,
  standaloneConversation = false,
): boolean {
  if (!explicitActive || typeof document === 'undefined') return false
  if (!el) {
    const pres = document.documentElement.dataset.presentation
    if (
      pres &&
      pres !== 'messages' &&
      !standaloneConversation &&
      !document.querySelector('.conversation-layer:not([hidden]):not([inert])')
    ) {
      return false
    }
    return true
  }
  if (!el.isConnected || el.closest('[hidden], [inert], [data-view-frozen="true"]')) return false
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (cur instanceof HTMLElement && cur.style.display === 'none') return false
  }
  if (el.closest('.message-view')) {
    const pres = document.documentElement.dataset.presentation
    if (pres && pres !== 'messages') return false
  }
  return true
}

export interface MessageSurfaceVisibilityState {
  visible: boolean
  activationEpoch: number
}

export function useMessageSurfaceState(
  containerRef?: RefObject<Element | null>,
  explicitActive = true,
  standaloneConversation = false,
): MessageSurfaceVisibilityState {
  const [trackedEl, setTrackedEl] = useState<HTMLElement | null>(
    () => (containerRef?.current as HTMLElement | null) ?? null,
  )
  const [state, setState] = useState<MessageSurfaceVisibilityState>(() => ({
    visible: computeMessageSurfaceVisible(
      containerRef?.current as HTMLElement | null,
      explicitActive,
      standaloneConversation,
    ),
    activationEpoch: 0,
  }))
  const lastLiveVisibleRef = useRef<boolean>(state.visible)

  useLayoutEffect(() => {
    const current = (containerRef?.current as HTMLElement | null) ?? null
    if (trackedEl !== current) {
      setTrackedEl(current)
    }
  })

  useLayoutEffect(() => {
    let rafId = 0
    const sync = () => {
      const next = computeMessageSurfaceVisible(
        ((containerRef?.current as HTMLElement | null) ?? trackedEl),
        explicitActive,
        standaloneConversation,
      )
      const wasLiveVisible = lastLiveVisibleRef.current
      lastLiveVisibleRef.current = next
      const becameActive = !wasLiveVisible && next
      setState((prev) => {
        if (prev.visible === next && !becameActive) return prev
        return {
          visible: next,
          activationEpoch: becameActive ? prev.activationEpoch + 1 : prev.activationEpoch,
        }
      })
    }
    const syncAndConfirmNextFrame = () => {
      sync()
      if (typeof window !== 'undefined' && typeof requestAnimationFrame === 'function') {
        if (rafId) cancelAnimationFrame(rafId)
        rafId = requestAnimationFrame(() => {
          rafId = 0
          sync()
        })
      }
    }
    sync()
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return () => {
        if (rafId) cancelAnimationFrame(rafId)
      }
    }
    const docObserver = new MutationObserver(syncAndConfirmNextFrame)
    docObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-presentation'],
    })
    const ancestorObserver = new MutationObserver(syncAndConfirmNextFrame)
    let cursor: HTMLElement | null = (containerRef?.current as HTMLElement | null) ?? trackedEl
    while (cursor && cursor !== document.body && cursor !== document.documentElement) {
      ancestorObserver.observe(cursor, {
        attributes: true,
        attributeFilter: ['hidden', 'inert', 'data-view-frozen', 'style'],
      })
      cursor = cursor.parentElement
    }
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      docObserver.disconnect()
      ancestorObserver.disconnect()
    }
  }, [containerRef, trackedEl, explicitActive, standaloneConversation])

  return state
}

export function useIsMessageSurfaceVisible(
  containerRef?: RefObject<Element | null>,
  explicitActive = true,
  standaloneConversation = false,
): boolean {
  return useMessageSurfaceState(containerRef, explicitActive, standaloneConversation).visible
}

export function isSurfaceNodeActive(el: Element | null | undefined): boolean {
  if (!el || !el.isConnected) return false
  if (el.closest('[hidden], [inert], [data-view-frozen="true"]')) return false
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (cur instanceof HTMLElement && cur.style.display === 'none') return false
  }
  if (el.closest('.message-view')) {
    const presentation = document.documentElement.dataset.presentation
    if (presentation && presentation !== 'messages') return false
  }
  return true
}

export function hasVisibleModalDialog(exclude?: Element | null): boolean {
  if (typeof document === 'undefined') return false
  const presentation = document.documentElement.dataset.presentation
  for (const el of document.querySelectorAll<HTMLElement>('[aria-modal="true"]')) {
    if (!el.isConnected) continue
    if (exclude && (el === exclude || exclude.contains(el))) continue
    if (el.closest('[hidden], [inert], [data-view-frozen="true"], [aria-hidden="true"]')) continue
    if (presentation && presentation !== 'messages' && el.closest('.message-view')) continue
    let hiddenByCss = false
    for (let cur: HTMLElement | null = el; cur; cur = cur.parentElement) {
      const style = getComputedStyle(cur)
      if (style.display === 'none' || style.visibility === 'hidden') {
        hiddenByCss = true
        break
      }
    }
    if (!hiddenByCss) return true
  }
  return false
}

export function hasVisibleFloatingMenu(): boolean {
  if (typeof document === 'undefined') return false
  for (const el of document.querySelectorAll<HTMLElement>('.messenger-menu, .app-select-menu')) {
    if (!el.isConnected || el.closest('[hidden], [inert], [data-view-frozen="true"], [aria-hidden="true"]')) continue
    const style = getComputedStyle(el)
    if (style.display !== 'none' && style.visibility !== 'hidden' && el.getBoundingClientRect().height > 0) return true
  }
  return false
}
