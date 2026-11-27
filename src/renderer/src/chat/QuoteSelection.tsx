import { useSurfaceMotion } from './surfaceMotion'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { normalizeQuoteText, QUOTE_LIMIT, quoteText, type MessageQuote } from '../../../shared/message-quotes'
import { interfaceLanguage, translate as uiText, useI18n } from '../i18n'
import { Icon } from '../components/Icon'
import { selectedQuote } from './quoteTextRange'
import { askBotWithContext } from './askBotWithContext'
import { saveSnippetToStudyMindMap } from './saveToStudyMindMap'
import { saveChatSnippetToMission } from './saveToMission'
import { emitAmbientFeedback } from './ambientFeedback'
import { hasVisibleModalDialog, isSurfaceNodeActive } from './useMessageSurfaceVisible'

export type QuoteSelectionMessage = {
  id: string
  source: string | string[]
  authorName?: string
  channelId?: string
  url?: string
  title?: string
}

export type QuoteSelectionProps = {
  container: RefObject<HTMLDivElement | null>
  messages: QuoteSelectionMessage[]
  onQuote?: (id: string, quote: MessageQuote) => void
  onAskBot?: (id: string, quote: MessageQuote) => void | Promise<unknown>
  conversation?: string
  sourceTitle?: string
  defaultAuthorName?: string
  onSaveToMindMap?: (id: string, quote: MessageQuote) => void | Promise<unknown>
  onSaveToMission?: (id: string, quote: MessageQuote) => void | Promise<unknown>
  identity?: string
  enabled?: boolean
}

const OVERLAY_MUTATION_SELECTOR =
  '.spotlight-backdrop, .cmdk-backdrop, .message-workspace-overlay, .message-image-overlay, .voice-recorder-overlay, .messenger-menu, .app-select-menu, [role="dialog"], [role="alertdialog"], [aria-modal="true"]'

function mutationTouchesOverlay(records: MutationRecord[]): boolean {
  for (const rec of records) {
    if (rec.type === 'attributes') {
      const target = rec.target
      if (
        target instanceof HTMLElement &&
        (target.matches(OVERLAY_MUTATION_SELECTOR) || Boolean(target.querySelector(OVERLAY_MUTATION_SELECTOR)))
      ) {
        return true
      }
      continue
    }
    for (const node of rec.addedNodes) {
      if (
        node instanceof HTMLElement &&
        (node.matches(OVERLAY_MUTATION_SELECTOR) || Boolean(node.querySelector(OVERLAY_MUTATION_SELECTOR)))
      ) {
        return true
      }
    }
  }
  return false
}

function hasBlockingOverlayForQuote(containerEl: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false
  if (hasVisibleModalDialog(containerEl)) return true
  if (document.querySelector('.messenger-menu:not([aria-hidden="true"]), .app-select-menu:not([aria-hidden="true"])')) {
    return true
  }
  const presentation = document.documentElement.dataset.presentation
  for (const node of document.querySelectorAll<HTMLElement>(
    '.spotlight-backdrop, .cmdk-backdrop, .message-workspace-overlay, .message-image-overlay:not([data-message-image-exit]), .voice-recorder-overlay, [role="dialog"], [role="alertdialog"]',
  )) {
    if (!node.isConnected) continue
    if (containerEl && node.contains(containerEl)) continue
    if (node.closest('[hidden], [inert], [data-view-frozen="true"], [aria-hidden="true"], [data-phase="exit"]')) continue
    if (presentation && presentation !== 'messages' && node.closest('.message-view')) continue
    let hiddenByCss = false
    for (let cur: HTMLElement | null = node; cur; cur = cur.parentElement) {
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

type SelectionState = {
  id: string
  quote: MessageQuote
  visualCenterX: number
  x: number
  y: number
  above: boolean
  visualRectTop: number
  visualRectBottom: number
  visualSafeTop: number
  visualSafeBottom: number
}

function readZoomMetrics(): { cssZoom: number; visualW: number; visualH: number } {
  const docEl = document.documentElement
  const docStyle = getComputedStyle(docEl)
  const cssZoom = parseFloat(docStyle.zoom) || 1
  const visualW =
    docEl.clientWidth > 0 ? Math.min(window.innerWidth, docEl.clientWidth * cssZoom) : window.innerWidth
  const visualH = window.innerHeight
  return { cssZoom, visualW, visualH }
}

function computeToolbarPlacement(params: {
  visualCenterX: number
  visualRectTop: number
  visualRectBottom: number
  visualSafeTop: number
  visualSafeBottom: number
  visualToolbarW: number
  visualToolbarH: number
  cssZoom: number
  visualW: number
  visualH: number
}): { left: number; top: number; above: boolean } {
  const {
    visualCenterX,
    visualRectTop,
    visualRectBottom,
    visualSafeTop,
    visualSafeBottom,
    visualToolbarW,
    visualToolbarH,
    cssZoom,
    visualW,
    visualH,
  } = params

  const gapAbove = 6 * cssZoom
  const gapBelow = 8 * cssZoom
  const padEdge = 4 * cssZoom

  const canStayAbove = visualRectTop - visualToolbarH - gapAbove >= visualSafeTop + padEdge
  const canFitBelow = visualRectBottom + gapBelow + visualToolbarH <= visualSafeBottom - padEdge
  const above = canStayAbove || (!canFitBelow && visualRectTop - visualSafeTop >= visualSafeBottom - visualRectBottom)

  const desiredVisualTop = above ? visualRectTop - visualToolbarH - gapAbove : visualRectBottom + gapBelow
  const minVisualTop = Math.max(8, visualSafeTop)
  const maxVisualTop = Math.max(
    minVisualTop,
    Math.min(visualH - 8 - visualToolbarH, visualSafeBottom - visualToolbarH),
  )
  const clampedVisualTop = Math.max(minVisualTop, Math.min(maxVisualTop, desiredVisualTop))

  // Strictly clamp visual right edge <= visualW - 8 (e.g. <= 392px on 400px viewport even at --page-zoom: 1.5)
  const maxVisualLeft = Math.max(8, Math.floor((visualW - 8 - visualToolbarW) * 100) / 100)
  const clampedVisualLeft = Math.max(8, Math.min(maxVisualLeft, visualCenterX - visualToolbarW / 2))

  return {
    left: clampedVisualLeft / cssZoom,
    top: clampedVisualTop / cssZoom,
    above,
  }
}

function fallbackChannelQuote(row: HTMLElement, range: Range, projected: string): MessageQuote | null {
  const el = (node: Node) => (node instanceof Element ? node : node.parentElement)
  const startEl = el(range.startContainer)
  const endEl = el(range.endContainer)
  const bodyRoot = startEl?.closest<HTMLElement>('.channel-news-body')
  if (!bodyRoot || bodyRoot !== endEl?.closest('.channel-news-body')) return null
  if (startEl?.closest('[data-quote-ignore]') || endEl?.closest('[data-quote-ignore]')) return null
  if ([...row.querySelectorAll('[data-quote-atomic]')].some((node) => range.intersectsNode(node))) return null
  const text = normalizeQuoteText(range.toString())
  if (!text || Array.from(text).length > QUOTE_LIMIT) return null
  let approxOffset = 0
  try {
    const prefixRange = document.createRange()
    prefixRange.setStart(bodyRoot, 0)
    prefixRange.setEnd(range.startContainer, range.startOffset)
    const rawPrefix = prefixRange.toString()
    const normPrefix = normalizeQuoteText(rawPrefix)
    approxOffset = normPrefix.length + (/\s$/.test(rawPrefix) && normPrefix.length > 0 ? 1 : 0)
  } catch {
    approxOffset = 0
  }
  const matches: number[] = []
  let cursor = 0
  while ((cursor = projected.indexOf(text, cursor)) >= 0) {
    matches.push(cursor)
    cursor += 1
  }
  if (!matches.length) return { text, offset: 0 }
  const best = matches.reduce((prev, cur) => (Math.abs(cur - approxOffset) < Math.abs(prev - approxOffset) ? cur : prev), matches[0])
  return { text, offset: best }
}

export function QuoteSelection({
  container,
  messages,
  onQuote,
  onAskBot,
  conversation,
  sourceTitle,
  defaultAuthorName,
  onSaveToMindMap,
  onSaveToMission,
  identity,
  enabled = true,
}: QuoteSelectionProps) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const messageMap = useMemo(() => {
    const map = new Map<string, QuoteSelectionMessage>()
    for (const m of messages) map.set(m.id, m)
    return map
  }, [messages])
  const messageMapRef = useRef(messageMap)
  const quoteCb = useRef(onQuote)
  const askBotCb = useRef(onAskBot)
  const mindMapCb = useRef(onSaveToMindMap)
  const missionCb = useRef(onSaveToMission)
  messageMapRef.current = messageMap
  quoteCb.current = onQuote
  askBotCb.current = onAskBot
  mindMapCb.current = onSaveToMindMap
  missionCb.current = onSaveToMission

  const cache = useRef<{ source: string; text: string } | null>(null)
  const [value, setValue] = useState<SelectionState | null>(null)
  const [busyAction, setBusyAction] = useState<'ask' | 'mindmap' | 'mission' | null>(null)
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(() => container.current)
  const activeRef = useRef(false)
  const selectionEpochRef = useRef(0)
  const prevSnapRef = useRef<{ id: string; text: string; offset: number } | null>(null)
  const prevIdentityRef = useRef(identity)
  const prevRootRef = useRef<HTMLDivElement | null>(null)
  activeRef.current = !!value

  useEffect(
    () => () => {
      selectionEpochRef.current += 1
    },
    [],
  )

  // Parent DOM refs attach after child layout effects on initial mount; sync in passive effect
  // so initial mount and details/tools container remounts rebind listeners cleanly.
  useEffect(() => {
    if (rootEl !== container.current) {
      setRootEl(container.current)
    }
  })

  useEffect(() => {
    const root = rootEl ?? container.current
    const identityChanged = prevIdentityRef.current !== identity
    const rootReplaced = prevRootRef.current !== null && prevRootRef.current !== root
    prevIdentityRef.current = identity
    prevRootRef.current = root

    if (!enabled || identityChanged || rootReplaced) {
      selectionEpochRef.current += 1
      prevSnapRef.current = null
      activeRef.current = false
      setValue(null)
      setBusyAction(null)
      cache.current = null
    }
    if (!enabled) return
    let frame = 0
    let selecting = false
    const clear = () => {
      if (activeRef.current || prevSnapRef.current !== null) {
        selectionEpochRef.current += 1
        prevSnapRef.current = null
      }
      activeRef.current = false
      setValue(null)
      setBusyAction(null)
    }
    const read = () => {
      frame = 0
      if (selecting) {
        clear()
        return
      }
      const el = container.current
      if (!el || !isSurfaceNodeActive(el) || hasBlockingOverlayForQuote(el)) {
        clear()
        return
      }
      if (document.activeElement?.closest('.message-quote-selection')) return
      const selection = getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) {
        clear()
        return
      }
      const range = selection.getRangeAt(0)
      const start =
        range.startContainer.nodeType === Node.ELEMENT_NODE
          ? (range.startContainer as Element)
          : range.startContainer.parentElement
      const end =
        range.endContainer.nodeType === Node.ELEMENT_NODE
          ? (range.endContainer as Element)
          : range.endContainer.parentElement
      const row = start?.closest<HTMLElement>('[data-chat-item]')
      if (!row || !el.contains(row) || row !== end?.closest('[data-chat-item]') || row.dataset.selecting === 'true') {
        clear()
        return
      }
      const chatItemId = row.dataset.chatItem
      const message = chatItemId ? messageMapRef.current.get(chatItemId) : undefined
      if (!message) {
        clear()
        return
      }
      const serialized = JSON.stringify(message.source)
      if (cache.current?.source !== serialized) {
        cache.current = { source: serialized, text: quoteText(message.source) }
      }
      const hasQuoteSurface = Boolean(row.querySelector('[data-quote-text]'))
      const quote = hasQuoteSurface
        ? (selectedQuote(row, message.source, range, cache.current.text) ?? fallbackChannelQuote(row, range, cache.current.text))
        : fallbackChannelQuote(row, range, cache.current.text)
      if (!quote) {
        clear()
        return
      }
      const rect = range.getBoundingClientRect()
      const bounds = el.getBoundingClientRect()
      if ((rect.width === 0 && rect.height === 0) || bounds.height === 0 || bounds.width === 0 || el.closest('[hidden]')) {
        clear()
        return
      }

      const { cssZoom, visualW, visualH } = readZoomMetrics()
      const elStyle = getComputedStyle(el)
      const topInsetVisual =
        Math.max(
          parseFloat(elStyle.getPropertyValue('--message-read-inset')) || 0,
          parseFloat(elStyle.getPropertyValue('--channel-header-height')) || 0,
        ) * cssZoom
      const bottomInsetVisual = (parseFloat(elStyle.getPropertyValue('--message-read-bottom-inset')) || 0) * cssZoom

      const rawSafeTop = Math.max(8, bounds.top + topInsetVisual)
      const rawSafeBottom = Math.min(visualH - 8, bounds.bottom - bottomInsetVisual)
      const visualSafeTop = rawSafeBottom > rawSafeTop + 24 ? rawSafeTop : Math.max(8, bounds.top)
      const visualSafeBottom = rawSafeBottom > rawSafeTop + 24 ? rawSafeBottom : Math.min(visualH - 8, bounds.bottom)

      if (rect.bottom <= visualSafeTop || rect.top >= visualSafeBottom) {
        clear()
        return
      }

      const maxAllowedVisualW = Math.max(80, visualW - 16)
      const estVisualW = Math.min(maxAllowedVisualW, (isZh ? 304 : 352) * cssZoom)
      const estVisualH = 40 * cssZoom
      const visualCenterX = rect.left + rect.width / 2

      const placed = computeToolbarPlacement({
        visualCenterX,
        visualRectTop: rect.top,
        visualRectBottom: rect.bottom,
        visualSafeTop,
        visualSafeBottom,
        visualToolbarW: estVisualW,
        visualToolbarH: estVisualH,
        cssZoom,
        visualW,
        visualH,
      })

      const prevSnap = prevSnapRef.current
      if (
        !prevSnap ||
        prevSnap.id !== message.id ||
        prevSnap.text !== quote.text ||
        prevSnap.offset !== quote.offset
      ) {
        selectionEpochRef.current += 1
        prevSnapRef.current = { id: message.id, text: quote.text, offset: quote.offset }
        setBusyAction(null)
      }

      activeRef.current = true
      setValue({
        id: message.id,
        quote,
        visualCenterX,
        x: placed.left,
        y: placed.top,
        above: placed.above,
        visualRectTop: rect.top,
        visualRectBottom: rect.bottom,
        visualSafeTop,
        visualSafeBottom,
      })
    }
    const runRead = () => {
      frame = 0
      read()
    }
    const update = () => {
      const sel = getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount !== 1) {
        if (frame) {
          cancelAnimationFrame(frame)
          frame = 0
        }
        if (activeRef.current) clear()
        return
      }
      const el = container.current
      if (!el || !isSurfaceNodeActive(el) || hasBlockingOverlayForQuote(el)) {
        if (frame) {
          cancelAnimationFrame(frame)
          frame = 0
        }
        if (activeRef.current) clear()
        return
      }
      if (frame) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(runRead)
    }
    const onScroll = () => {
      const sel = getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount !== 1) {
        if (frame) {
          cancelAnimationFrame(frame)
          frame = 0
        }
        if (activeRef.current) clear()
        return
      }
      if (frame) return
      const el = container.current
      if (!el || !isSurfaceNodeActive(el) || hasBlockingOverlayForQuote(el)) {
        if (activeRef.current) clear()
        return
      }
      frame = requestAnimationFrame(runRead)
    }
    const start = (event: PointerEvent) => {
      if (
        event.button === 0 &&
        event.target instanceof Element &&
        event.target.closest('.markdown, .channel-news-body, [data-quote-text]') &&
        !event.target.closest('button, a, [data-quote-ignore]')
      ) {
        selecting = true
        if (activeRef.current) clear()
      }
    }
    const end = () => {
      if (selecting) {
        selecting = false
        update()
      }
    }
    const onWindowBlur = () => {
      if (selecting) {
        selecting = false
        update()
      }
    }
    const key = (event: KeyboardEvent) => {
      if (hasVisibleModalDialog()) return
      const el = container.current
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        !isSurfaceNodeActive(el) ||
        hasBlockingOverlayForQuote(el)
      ) {
        return
      }
      if (
        event.key === 'Escape' &&
        (document.activeElement?.closest('.message-quote-selection') ||
          (!getSelection()?.isCollapsed && el?.contains(getSelection()?.anchorNode ?? null)))
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
        selectionEpochRef.current += 1
        prevSnapRef.current = null
        getSelection()?.removeAllRanges()
        clear()
        el?.focus({ preventScroll: true })
      }
    }
    const context = () => {
      cancelAnimationFrame(frame)
      frame = 0
      if (activeRef.current) clear()
    }
    const onOverlayOpen = () => {
      cancelAnimationFrame(frame)
      frame = 0
      selecting = false
      if (activeRef.current) clear()
    }
    document.addEventListener('selectionchange', update, { passive: true })
    root?.addEventListener('scroll', onScroll, { passive: true })
    root?.addEventListener('contextmenu', context, true)
    root?.addEventListener('pointerdown', start, { passive: true })
    document.addEventListener('pointerup', end, { passive: true })
    document.addEventListener('pointercancel', end, { passive: true })
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('resize', update, { passive: true })
    window.addEventListener('shell:overlay-open', onOverlayOpen)
    window.addEventListener('keydown', key, true)
    if (!getSelection()?.isCollapsed) update()

    // Immediately clear ghost capsule if parent view hides (`[hidden]`, `data-view-frozen`, `data-presentation`) or container collapses to 0px.
    const visibilityObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            const el = container.current
            if (
              !el ||
              !el.isConnected ||
              el.closest('[hidden]') ||
              el.closest('[inert], [data-view-frozen="true"]') ||
              (el.closest('.message-view') &&
                document.documentElement.dataset.presentation &&
                document.documentElement.dataset.presentation !== 'messages')
            ) {
              cancelAnimationFrame(frame)
              frame = 0
              selecting = false
              clear()
            } else if (activeRef.current) {
              update()
            }
          })
        : null
    if (visibilityObserver) {
      visibilityObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-presentation', 'style'],
      })
      let cursor: HTMLElement | null = root
      while (cursor && cursor !== document.body && cursor !== document.documentElement) {
        visibilityObserver.observe(cursor, {
          attributes: true,
          attributeFilter: ['hidden', 'inert', 'data-view-frozen', 'style'],
        })
        cursor = cursor.parentElement
      }
    }
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && root
        ? new ResizeObserver(() => {
            if (activeRef.current) update()
          })
        : null
    if (resizeObserver && root) resizeObserver.observe(root)

    return () => {
      cancelAnimationFrame(frame)
      visibilityObserver?.disconnect()
      resizeObserver?.disconnect()
      document.removeEventListener('selectionchange', update)
      root?.removeEventListener('scroll', onScroll)
      root?.removeEventListener('contextmenu', context, true)
      root?.removeEventListener('pointerdown', start)
      document.removeEventListener('pointerup', end)
      document.removeEventListener('pointercancel', end)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('resize', update)
      window.removeEventListener('shell:overlay-open', onOverlayOpen)
      window.removeEventListener('keydown', key, true)
    }
  }, [container, rootEl, identity, enabled, isZh])

  const hasValue = Boolean(value)
  useEffect(() => {
    if (!hasValue) return
    const checkBlocking = () => {
      if (hasBlockingOverlayForQuote(container.current)) {
        selectionEpochRef.current += 1
        prevSnapRef.current = null
        activeRef.current = false
        setValue(null)
        setBusyAction(null)
      }
    }
    checkBlocking()
    window.addEventListener('shell:overlay-open', checkBlocking)
    // Filtered modal observer: zero `style` attribute observation so 120Hz streaming & hover motion never trigger!
    const obs =
      typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
        ? new MutationObserver((records) => {
            if (mutationTouchesOverlay(records)) {
              checkBlocking()
            }
          })
        : null
    obs?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'inert', 'aria-modal', 'data-phase', 'role'],
    })
    return () => {
      window.removeEventListener('shell:overlay-open', checkBlocking)
      obs?.disconnect()
    }
  }, [hasValue, container])

  if (!value || hasBlockingOverlayForQuote(container.current)) return null

  const dismissSelection = () => {
    selectionEpochRef.current += 1
    prevSnapRef.current = null
    const sel = getSelection()
    if (sel && !sel.isCollapsed && container.current?.contains(sel.anchorNode)) {
      sel.removeAllRanges()
    }
    activeRef.current = false
    setValue(null)
    setBusyAction(null)
  }

  const resolveContext = (id: string) => {
    const matched = messageMapRef.current.get(id)
    const resolvedSourceTitle = sourceTitle?.trim() || (isZh ? '对话摘录' : 'Conversation')
    const resolvedAuthor =
      matched?.authorName?.trim() ||
      defaultAuthorName?.trim() ||
      sourceTitle?.trim() ||
      (isZh ? '对话成员' : 'Participant')
    const resolvedChannelId =
      matched?.channelId ||
      (conversation?.startsWith('channel:') ? conversation.slice('channel:'.length) : undefined)
    return {
      matched,
      resolvedSourceTitle,
      resolvedAuthor,
      resolvedChannelId,
    }
  }

  const handleQuote = () => {
    const snap = value
    dismissSelection()
    quoteCb.current?.(snap.id, snap.quote)
  }

  const handleAskBot = async () => {
    if (busyAction) return
    const snap = value
    const myEpoch = selectionEpochRef.current
    setBusyAction('ask')
    try {
      if (askBotCb.current) {
        await askBotCb.current(snap.id, snap.quote)
      } else {
        const { matched, resolvedSourceTitle, resolvedChannelId } = resolveContext(snap.id)
        const sourceConv = conversation || (resolvedChannelId ? `channel:${resolvedChannelId}` : undefined)
        await askBotWithContext({
          title: matched?.title || resolvedSourceTitle,
          text: snap.quote.text,
          url: matched?.url,
          ...(sourceConv
            ? {
                sourceRef: {
                  kind: 'chat',
                  conversation: sourceConv,
                  messageId: snap.id,
                  ...(resolvedChannelId ? { channelId: resolvedChannelId } : {}),
                  quote: snap.quote.text,
                  quoteOffset: snap.quote.offset,
                  title: matched?.title || resolvedSourceTitle,
                },
              }
            : {}),
        })
      }
      if (myEpoch === selectionEpochRef.current) {
        dismissSelection()
      }
    } catch (error) {
      if (myEpoch === selectionEpochRef.current) {
        setBusyAction(null)
      }
      emitAmbientFeedback({
        source: 'error',
        tone: 'error',
        icon: 'warning',
        label: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const handlePinMindMap = async () => {
    if (busyAction) return
    const snap = value
    const myEpoch = selectionEpochRef.current
    setBusyAction('mindmap')
    try {
      if (mindMapCb.current) {
        await mindMapCb.current(snap.id, snap.quote)
      } else {
        const { matched, resolvedSourceTitle, resolvedAuthor, resolvedChannelId } = resolveContext(snap.id)
        await saveSnippetToStudyMindMap({
          text: snap.quote.text,
          quoteOffset: snap.quote?.offset,
          title: matched?.title,
          sourceTitle: resolvedSourceTitle,
          authorName: resolvedAuthor,
          conversation,
          messageId: snap.id,
          ...(resolvedChannelId ? { channelId: resolvedChannelId, channelPostId: snap.id } : {}),
          ...(matched?.url ? { url: matched.url } : {}),
        })
      }
      if (myEpoch === selectionEpochRef.current) {
        dismissSelection()
      }
    } catch (error) {
      if (myEpoch === selectionEpochRef.current) {
        setBusyAction(null)
      }
      emitAmbientFeedback({
        source: 'error',
        dedupeKey: 'mindmap-save-error',
        tone: 'error',
        icon: 'warning',
        label: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const handleSaveMission = async () => {
    if (busyAction) return
    const snap = value
    const myEpoch = selectionEpochRef.current
    setBusyAction('mission')
    try {
      if (missionCb.current) {
        await missionCb.current(snap.id, snap.quote)
      } else {
        const { matched, resolvedSourceTitle, resolvedAuthor } = resolveContext(snap.id)
        await saveChatSnippetToMission({
          sourceTitle: resolvedSourceTitle,
          authorName: resolvedAuthor,
          text: snap.quote.text,
          conversation,
          messageId: snap.id,
          url: matched?.url,
        })
      }
      if (myEpoch === selectionEpochRef.current) {
        dismissSelection()
      }
    } catch (error) {
      if (myEpoch === selectionEpochRef.current) {
        setBusyAction(null)
      }
      emitAmbientFeedback({
        source: 'error',
        dedupeKey: 'mission-save-error',
        tone: 'error',
        icon: 'warning',
        label: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const hasQuote = Boolean(onQuote)

  return createPortal(
    <SelectionToolbar
      state={value}
      hasQuote={hasQuote}
      showAskBot={!hasQuote}
      busyAction={busyAction}
      onQuote={handleQuote}
      onAskBot={() => void handleAskBot()}
      onMindMap={() => void handlePinMindMap()}
      onMission={() => void handleSaveMission()}
    />,
    document.body,
  )
}

function SelectionToolbar({
  state,
  hasQuote,
  showAskBot,
  busyAction,
  onQuote,
  onAskBot,
  onMindMap,
  onMission,
}: {
  state: SelectionState
  hasQuote: boolean
  showAskBot: boolean
  busyAction: 'ask' | 'mindmap' | 'mission' | null
  onQuote: () => void
  onAskBot: () => void
  onMindMap: () => void
  onMission: () => void
}) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const root = useSurfaceMotion<HTMLDivElement>('menu')
  const { cssZoom: renderCssZoom, visualW: renderVisualW } = readZoomMetrics()
  const [coords, setCoords] = useState<{ left: number; top: number; above: boolean }>({
    left: state.x,
    top: state.y,
    above: state.above,
  })

  useLayoutEffect(() => {
    const el = root.current
    if (!el) {
      setCoords({ left: state.x, top: state.y, above: state.above })
      return
    }
    const { cssZoom, visualW, visualH } = readZoomMetrics()
    const rect = el.getBoundingClientRect()
    // Guard against entry animation scale(0.965) underestimating settled visual width
    const maxAllowedVisualW = Math.max(80, visualW - 16)
    const rawVisualW = Math.max(rect.width, (el.offsetWidth || (isZh ? 304 : 352)) * cssZoom)
    const visualToolbarW = Math.min(maxAllowedVisualW, rawVisualW)
    const visualToolbarH = Math.max(rect.height, (el.offsetHeight || 40) * cssZoom)

    const placed = computeToolbarPlacement({
      visualCenterX: state.visualCenterX,
      visualRectTop: state.visualRectTop,
      visualRectBottom: state.visualRectBottom,
      visualSafeTop: state.visualSafeTop,
      visualSafeBottom: state.visualSafeBottom,
      visualToolbarW,
      visualToolbarH,
      cssZoom,
      visualW,
      visualH,
    })

    setCoords((prev) =>
      Math.abs(prev.left - placed.left) < 0.5 &&
      Math.abs(prev.top - placed.top) < 0.5 &&
      prev.above === placed.above
        ? prev
        : placed,
    )
  }, [
    root,
    state.visualCenterX,
    state.x,
    state.y,
    state.above,
    state.visualRectTop,
    state.visualRectBottom,
    state.visualSafeTop,
    state.visualSafeBottom,
    isZh,
  ])

  const inlineMaxWidth = renderCssZoom !== 1 ? Math.max(80, (renderVisualW - 16) / renderCssZoom) : undefined

  return (
    <div
      ref={root}
      className="message-quote-selection is-omni-capsule"
      data-placement={coords.above ? 'above' : 'below'}
      style={{
        left: coords.left,
        top: coords.top,
        zIndex: 450,
        ...(inlineMaxWidth !== undefined ? { maxWidth: inlineMaxWidth } : {}),
      }}
      role="toolbar"
      aria-label={uiText('Selected text actions')}
      onPointerDown={(event) => event.preventDefault()}
    >
      {hasQuote && (
        <button
          type="button"
          className="quote-capsule-btn is-quote"
          data-quote-action="quote"
          disabled={busyAction !== null}
          onClick={onQuote}
          aria-label={uiText('Quote selected text')}
        >
          <Icon name="quote" />
          <span>{uiText('Quote selection')}</span>
        </button>
      )}
      {showAskBot && (
        <button
          type="button"
          className="quote-capsule-btn is-ask-bot"
          data-quote-action="ask-bot"
          disabled={busyAction !== null}
          onClick={onAskBot}
          aria-label={isZh ? '交由 Bot 解读' : 'Ask Bot'}
          title={isZh ? '携带选中片段交由 Bot 深度解读' : 'Send selected excerpt to Bot'}
        >
          <Icon name={busyAction === 'ask' ? 'loading' : 'comment-discussion'} />
          <span>{isZh ? '问 Bot' : 'Ask Bot'}</span>
        </button>
      )}
      {(hasQuote || showAskBot) && <span className="quote-capsule-sep" aria-hidden="true" />}
      <button
        type="button"
        className="quote-capsule-btn is-mindmap"
        data-quote-action="mindmap"
        disabled={busyAction !== null}
        onClick={onMindMap}
        aria-label={isZh ? '摘录上树' : 'To MindMap'}
        title={isZh ? '摘录至精读脑图并保留双向溯源锚点' : 'Pin excerpt to Study MindMap with provenance trace'}
      >
        <Icon name={busyAction === 'mindmap' ? 'loading' : 'git-merge'} />
        <span>{isZh ? '摘录上树' : 'To MindMap'}</span>
      </button>
      <span className="quote-capsule-sep" aria-hidden="true" />
      <button
        type="button"
        className="quote-capsule-btn is-mission"
        data-quote-action="mission"
        disabled={busyAction !== null}
        onClick={onMission}
        aria-label={isZh ? '收入手记' : 'To Records'}
        title={isZh ? '追加至 Records 今日手记' : 'Save excerpt to Records Today'}
      >
        <Icon name={busyAction === 'mission' ? 'loading' : 'notebook'} />
        <span>{isZh ? '收入手记' : 'To Records'}</span>
      </button>
    </div>
  )
}
