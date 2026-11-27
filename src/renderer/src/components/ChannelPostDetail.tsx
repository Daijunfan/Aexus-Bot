import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChannelPost, ChannelView } from '../../../shared/channels'
import type { MessageQuote } from '../../../shared/message-quotes'
import { api } from '../api'
import { createRefreshQueue } from '../snapshot'
import { interfaceLanguage, translate as uiText, useI18n } from '../i18n'
import { useDialogFocus } from '../office/useDialogFocus'
import { isImeComposing } from '../utils/clientPlatform'
import { playMessageMotion } from '../chat/surfaceMotion'
import {
  consumePendingTraceFlash,
  saveSnippetToStudyMindMap,
  triggerTraceFlashOnElement,
} from '../chat/saveToStudyMindMap'
import { saveChatSnippetToMission } from '../chat/saveToMission'
import { askBotWithContext } from '../chat/askBotWithContext'
import { highlightQuote } from '../chat/quoteTextRange'
import { QuoteSelection } from '../chat/QuoteSelection'
import { ChannelNewsCard, formatChannelAuthor } from './ChannelNewsCard'
import { useChannelReading } from './useChannelReading'
import { useMessengerActions } from './useMessenger'
import { Icon } from './Icon'

/** A reading overlay or right-hand slide-over context drawer, preserving the underlying feed & author filters. */
export function ChannelPostDetail({
  id,
  channelId,
  sourceId,
  sourceAvatar,
  presentation = 'modal',
  quote,
  blocked = false,
  onClose,
  onLocateInStream,
  onChanged,
  onAuthor,
}: {
  id: string
  channelId: string
  sourceId?: string
  sourceAvatar?: ChannelView['avatar']
  presentation?: 'modal' | 'drawer'
  quote?: MessageQuote
  blocked?: boolean
  onClose: () => void
  onLocateInStream?: () => void
  onChanged: (post: ChannelPost | null) => void
  onAuthor: (sourceId: string) => void
}) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const overlay = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const outside = useRef(false)
  const closingRef = useRef(false)
  const refreshRef = useRef<() => void>(() => {})
  const updated = useRef(onChanged)
  const closeCb = useRef(onClose)
  updated.current = onChanged
  closeCb.current = onClose

  const [post, setPost] = useState<ChannelPost | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [closing, setClosing] = useState(false)
  const [flowBusy, setFlowBusy] = useState<'bot' | 'study' | 'mission' | null>(null)
  const [pinnedStudy, setPinnedStudy] = useState(false)
  const [pushedMission, setPushedMission] = useState(false)

  const messengerActions = useMessengerActions()
  const isDrawer = presentation === 'drawer'

  useDialogFocus(
    '.channel-post-detail',
    !closing,
    () =>
      host.current?.querySelector<HTMLButtonElement>(`.channel-post-card[data-news-id="${CSS.escape(id)}"] .channel-post-open`) ??
      host.current?.querySelector<HTMLButtonElement>('.channel-view-switch button[aria-pressed=true]') ??
      null,
  )

  const requestClose = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    const panelEl = panel.current
    const overlayEl = overlay.current
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!panelEl || prefersReduced || typeof panelEl.animate !== 'function') {
      closeCb.current()
      return
    }
    setClosing(true)
    const panelAnim = playMessageMotion(
      panelEl,
      isDrawer
        ? [
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
            { opacity: 0, transform: 'translate3d(24px, 0, 0)' },
          ]
        : [
            { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
            { opacity: 0, transform: 'translate3d(0, 6px, 0) scale(.985)' },
          ],
      115,
    )
    overlayEl?.animate?.([{ opacity: 1 }, { opacity: 0 }], { duration: 115, easing: 'ease-out', fill: 'forwards' })
    if (!panelAnim) {
      closeCb.current()
      return
    }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      closeCb.current()
    }
    const safety = setTimeout(finish, 145)
    void panelAnim.finished.then(finish, finish).finally(() => clearTimeout(safety))
  }, [isDrawer])

  useLayoutEffect(() => {
    const node = overlay.current
    if (!node) return
    host.current = node.parentElement
    const siblings = [...node.parentElement!.children]
      .filter((el): el is HTMLElement => el instanceof HTMLElement && el !== node)
      .map((el) => ({ el, inert: el.inert }))
    for (const { el } of siblings) el.inert = true
    const motion =
      panel.current &&
      playMessageMotion(
        panel.current,
        isDrawer
          ? [
              { opacity: 0, transform: 'translate3d(28px, 0, 0)' },
              { opacity: 1, transform: 'none' },
            ]
          : [
              { opacity: 0, transform: 'translate3d(0, 8px, 0) scale(.985)' },
              { opacity: 1, transform: 'none' },
            ],
        isDrawer ? 190 : 180,
      )
    return () => {
      for (const { el, inert } of siblings) el.inert = inert
      motion?.cancel()
    }
  }, [isDrawer])

  useEffect(() => {
    let alive = true
    const refresh = createRefreshQueue(async () => {
      if (!alive || closingRef.current) return
      setLoading(true)
      try {
        const value = await api.call<ChannelPost>('channel.post', { id })
        if (!alive || closingRef.current) return
        if (value.channelId !== channelId || (sourceId && value.sourceId !== sourceId)) {
          throw Error('This post is no longer available in this channel.')
        }
        setPost(value)
        setError('')
      } catch (cause) {
        if (alive && !closingRef.current) {
          setPost(null)
          setError((cause as Error).message)
          if (/deleted|expired|Unknown news item|no longer available/.test((cause as Error).message)) {
            updated.current(null)
          }
        }
      } finally {
        if (alive && !closingRef.current) setLoading(false)
      }
    })
    refreshRef.current = () => void refresh()
    void refresh()
    const off = api.onEvent((event) => {
      if (event.channel !== 'channel:changed' || ['reads', 'messages'].includes(event.payload.kind)) return
      if (event.payload.postIds?.length && !event.payload.postIds.includes(id)) return
      void refresh()
    })
    return () => {
      alive = false
      off()
    }
  }, [id, channelId, sourceId])

  const reading = useChannelReading(channelId, scroll, post ? [post.id] : [], !!post && !loading && !error && !blocked && !closing)

  useLayoutEffect(() => {
    if (!post || loading) return
    const card = scroll.current?.querySelector<HTMLElement>('.channel-news-card') ?? panel.current
    const stopTrace =
      card && consumePendingTraceFlash('channel:' + channelId, post.id) ? triggerTraceFlashOnElement(card) : () => {}
    const stopQuote = quote?.text && card?.querySelector('[data-quote-text]') ? highlightQuote(card, post.body, quote) : () => {}
    return () => {
      stopQuote()
      stopTrace()
    }
  }, [post?.id, post?.body, loading, channelId, quote?.text, quote?.offset])

  const changed = (value: ChannelPost | null) => {
    setPost(value)
    if (!value) setError(uiText('This post is no longer available in this channel.'))
    updated.current(value)
  }

  const quoteMessages = useMemo(
    () =>
      post
        ? [
            {
              id: post.id,
              source: post.body,
              title: post.title,
              authorName: formatChannelAuthor(post.plugin, post.authorName || post.sourceName),
              channelId: post.channelId,
              url: post.url,
            },
          ]
        : [],
    [post],
  )

  const handleAskBotExcerpt = useCallback(
    async (postId: string, selected: MessageQuote) => {
      if (!post) return
      const authorLabel = formatChannelAuthor(post.plugin, post.authorName || post.sourceName)
      await askBotWithContext({
        title: post.title?.trim() || authorLabel,
        text: selected.text,
        url: post.url || undefined,
        sourceRef: {
          kind: 'chat',
          conversation: 'channel:' + post.channelId,
          channelId: post.channelId,
          sourceId: post.sourceId,
          messageId: postId,
          quote: selected.text,
          quoteOffset: selected.offset,
          title: post.title?.trim() || authorLabel,
        },
        channelPost: {
          id: postId,
          channelId: post.channelId,
          saved: Boolean(post.saved || messengerActions?.prepareReply),
          bodyTruncated: false,
          title: post.title,
          body: post.body,
          url: post.url,
        },
        prepareReply: messengerActions?.prepareReply
          ? (to, reply, textOnly) =>
              messengerActions.prepareReply(
                to,
                { conversation: reply.conversation, id: reply.id, quote: selected },
                textOnly,
              )
          : undefined,
      })
    },
    [post, messengerActions],
  )

  const handleAskBot = async () => {
    if (!post || flowBusy) return
    setFlowBusy('bot')
    try {
      const authorLabel = formatChannelAuthor(post.plugin, post.authorName || post.sourceName)
      const fullText = [post.title, post.body].filter(Boolean).join('\n\n').trim()
      if (!fullText) return
      await askBotWithContext({
        title: post.title?.trim() || authorLabel,
        text: fullText,
        url: post.url || undefined,
        sourceRef: {
          kind: 'chat',
          conversation: 'channel:' + post.channelId,
          channelId: post.channelId,
          sourceId: post.sourceId,
          messageId: post.id,
          title: post.title?.trim() || authorLabel,
        },
        channelPost: {
          id: post.id,
          channelId: post.channelId,
          saved: Boolean(post.saved || messengerActions?.prepareReply),
          bodyTruncated: false,
          title: post.title,
          body: post.body,
          url: post.url,
        },
        prepareReply: messengerActions?.prepareReply
          ? (to, reply, textOnly) =>
              messengerActions.prepareReply(to, { conversation: reply.conversation, id: reply.id }, textOnly)
          : undefined,
      })
    } finally {
      setFlowBusy(null)
    }
  }

  const handlePinStudy = async () => {
    if (!post || flowBusy) return
    setFlowBusy('study')
    try {
      const fullText = [post.title, post.body].filter(Boolean).join('\n\n').trim()
      if (!fullText) return
      const authorLabel = formatChannelAuthor(post.plugin, post.authorName || post.sourceName)
      await saveSnippetToStudyMindMap({
        text: fullText,
        title: post.title?.trim() || undefined,
        sourceTitle: post.sourceName || authorLabel,
        authorName: authorLabel,
        conversation: 'channel:' + post.channelId,
        messageId: post.id,
        channelId: post.channelId,
        channelPostId: post.id,
        url: post.url || undefined,
      })
      setPinnedStudy(true)
    } finally {
      setFlowBusy(null)
    }
  }

  const handlePushMission = async () => {
    if (!post || flowBusy) return
    setFlowBusy('mission')
    try {
      const fullText = [post.title, post.body].filter(Boolean).join('\n\n').trim()
      if (!fullText) return
      const authorLabel = formatChannelAuthor(post.plugin, post.authorName || post.sourceName)
      await saveChatSnippetToMission({
        sourceTitle: post.title?.trim() || post.sourceName || authorLabel,
        authorName: authorLabel,
        text: fullText,
        conversation: 'channel:' + post.channelId,
        messageId: post.id,
        url: post.url || undefined,
      })
      setPushedMission(true)
    } finally {
      setFlowBusy(null)
    }
  }

  const hasPostText = Boolean(post && (post.title?.trim() || post.body.trim()))

  return (
    <div
      ref={overlay}
      className={'channel-post-detail-overlay' + (isDrawer ? ' is-drawer' : '') + (closing ? ' is-closing' : '')}
      data-presentation={presentation}
      data-phase={closing ? 'exit' : undefined}
      style={closing ? { pointerEvents: 'none' } : undefined}
      onPointerDown={(event) => {
        outside.current = event.button === 0 && event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (outside.current && event.target === event.currentTarget) requestClose()
        outside.current = false
      }}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !isImeComposing(event) &&
          panel.current?.contains(event.target as Node)
        ) {
          event.preventDefault()
          event.stopPropagation()
          requestClose()
        }
      }}
    >
      <section
        ref={panel}
        className={'channel-post-detail' + (isDrawer ? ' is-drawer' : '') + (closing ? ' is-closing' : '')}
        data-presentation={presentation}
        data-phase={closing ? 'exit' : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={uiText(isDrawer ? 'Original post context' : 'Post details')}
      >
        <header className="channel-post-detail-heading">
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {uiText(isDrawer ? 'Original post context' : 'Post')}
          </span>
          <div className="channel-post-detail-actions">
            {hasPostText && (
              <>
                <button
                  type="button"
                  className="hub-flow-btn is-icon-only"
                  data-detail-action="ask-bot"
                  disabled={flowBusy !== null}
                  aria-label={isZh ? '交给 Bot 研判' : 'Ask Bot'}
                  title={isZh ? '交给 Bot 研判' : 'Ask Bot'}
                  onClick={() => void handleAskBot()}
                >
                  <Icon name={flowBusy === 'bot' ? 'loading' : 'comment-discussion'} />
                </button>
                <button
                  type="button"
                  className="hub-flow-btn is-icon-only"
                  data-detail-action="to-study"
                  data-done={pinnedStudy ? 'true' : undefined}
                  disabled={flowBusy !== null}
                  aria-label={isZh ? '摘录至精读脑图' : 'Pin to MindMap'}
                  title={isZh ? '摘录至精读脑图' : 'Pin to MindMap'}
                  onClick={() => void handlePinStudy()}
                >
                  <Icon name={flowBusy === 'study' ? 'loading' : pinnedStudy ? 'check' : 'git-merge'} />
                </button>
                <button
                  type="button"
                  className="hub-flow-btn is-icon-only"
                  data-detail-action="to-mission"
                  data-done={pushedMission ? 'true' : undefined}
                  disabled={flowBusy !== null}
                  aria-label={isZh ? '推入 Records 议题' : 'Push to Records'}
                  title={isZh ? '推入 Records 议题' : 'Push to Records'}
                  onClick={() => void handlePushMission()}
                >
                  <Icon name={flowBusy === 'mission' ? 'loading' : pushedMission ? 'check' : 'notebook'} />
                </button>
              </>
            )}
            {post?.url && (
              <button
                type="button"
                className="hub-flow-btn is-icon-only"
                data-detail-action="open-original"
                aria-label={uiText('Original')}
                title={uiText('Original')}
                onClick={() => void api.call('external.open', { url: post.url }).catch(() => {})}
              >
                <Icon name="link-external" />
              </button>
            )}
            {isDrawer && onLocateInStream && post && (
              <button type="button" className="channel-post-detail-locate" onClick={onLocateInStream}>
                <Icon name="go-to-file" />
                <span>{uiText('View in full stream')}</span>
              </button>
            )}
            <button
              type="button"
              className="channel-post-detail-close"
              aria-label={uiText('Close post')}
              title={uiText('Close post')}
              onClick={requestClose}
            >
              <Icon name="close" />
            </button>
          </div>
        </header>
        <div ref={scroll} className="channel-post-detail-scroll" aria-busy={loading}>
          {quote?.text && (
            <blockquote className="channel-post-detail-quote">
              <small>{uiText('Quoted excerpt')}</small>
              <p>{quote.text}</p>
            </blockquote>
          )}
          {post && (
            <ChannelNewsCard
              post={post}
              fullContent
              chatItemId={post.id}
              sourceAvatar={sourceAvatar}
              onAuthor={onAuthor}
              onChanged={changed}
            />
          )}
          {post && !closing && (
            <QuoteSelection
              container={scroll}
              messages={quoteMessages}
              conversation={'channel:' + channelId}
              sourceTitle={post.sourceName || formatChannelAuthor(post.plugin, post.authorName || post.sourceName)}
              defaultAuthorName={formatChannelAuthor(post.plugin, post.authorName || post.sourceName)}
              onAskBot={handleAskBotExcerpt}
              identity={`detail:${channelId}:${post.id}`}
              enabled={!loading && !error && !closing}
            />
          )}
          {!post && !error && (
            <div className="channel-post-detail-status" role="status">
              <Icon name="loading" />
              {uiText('Loading article…')}
            </div>
          )}
          {error && (
            <div className="channel-post-detail-status" role="alert">
              <Icon name="info" />
              <p>{uiText(error)}</p>
              <button onClick={() => refreshRef.current()}>{uiText('Retry')}</button>
            </div>
          )}
          {reading.error && (
            <p className="channel-inline-error" role="alert">
              {uiText(reading.error)}
            </p>
          )}
          {post && <span className="channel-post-detail-end" data-channel-read={post.id} aria-hidden="true" />}
        </div>
      </section>
    </div>
  )
}
