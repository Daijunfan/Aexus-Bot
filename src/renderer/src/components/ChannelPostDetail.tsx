import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Bot, Check, Copy, ExternalLink } from 'lucide-react'
import type { ChannelPost, ChannelStorage, ChannelView } from '../../../shared/channels'
import type { MessageQuote } from '../../../shared/message-quotes'
import { api } from '../api'
import { createRefreshQueue } from '../snapshot'
import { interfaceLanguage, translate as uiText, useI18n } from '../i18n'
import { useDialogFocus } from '../office/useDialogFocus'
import { isImeComposing } from '../utils/clientPlatform'
import { playMessageMotion } from '../chat/surfaceMotion'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { askBotWithContext } from '../chat/askBotWithContext'
import { useMessageCopy } from '../chat/useMessageCopy'
import { highlightQuote } from '../chat/quoteTextRange'
import { QuoteSelection } from '../chat/QuoteSelection'
import { ChannelNewsCard, channelPlatform, formatChannelAuthor } from './ChannelNewsCard'
import { stripDuplicateLeadingHeading, titleDuplicatesBodyStart } from './channel-post-model'
import { useChannelReading } from './useChannelReading'
import { useMessengerActions } from './useMessenger'
import { usePostsZoom } from './usePostsZoom'
import { Icon } from './Icon'

/** A reading overlay or right-hand slide-over context drawer, preserving the underlying feed & author filters. */
export function ChannelPostDetail({
  id,
  channelId,
  sourceId,
  sourceAvatar,
  channelStorage,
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
  channelStorage?: ChannelStorage
  presentation?: 'modal' | 'drawer'
  quote?: MessageQuote
  blocked?: boolean
  onClose: () => void
  onLocateInStream?: () => void
  onChanged: (post: ChannelPost | null) => void
  onAuthor: (sourceId: string) => void
}) {
  useI18n()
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
  const [savingBookmark, setSavingBookmark] = useState(false)
  const [copiedPost, setCopiedPost] = useState(false)
  const [askingBot, setAskingBot] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const clipboard = useMessageCopy('')

  const isZh = interfaceLanguage() === 'zh-CN'
  const messengerActions = useMessengerActions()
  const isDrawer = presentation === 'drawer'
  const detailZoom = usePostsZoom(scroll, true, `detail:${channelId}:${id}`, 1)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  useDialogFocus(
    '.channel-post-detail',
    true,
    () =>
      host.current?.querySelector<HTMLButtonElement>(`.channel-post-card[data-news-id="${CSS.escape(id)}"] .channel-post-open`) ??
      host.current?.querySelector<HTMLButtonElement>('.channel-view-switch button[aria-pressed=true]') ??
      null,
  )

  const requestClose = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    closeCb.current()
  }, [])

  // Capture-phase window Escape listener ensures Escape ALWAYS closes the Reader modal
  // even when focus shifts to body/whitespace or after clicking Save/Copy/Zoom.
  useEffect(() => {
    if (blocked) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event)) return
      if (document.querySelector('.message-image-overlay, .messenger-menu, .hub-bot-popover')) return
      event.preventDefault()
      event.stopPropagation()
      requestClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [blocked, requestClose])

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

  const reading = useChannelReading(channelId, scroll, post ? [post.id] : [], !!post && !loading && !error && !blocked)

  useLayoutEffect(() => {
    if (!post || loading) return
    const card = scroll.current?.querySelector<HTMLElement>('.channel-news-card') ?? panel.current
    const stopQuote = quote?.text && card?.querySelector('[data-quote-text]') ? highlightQuote(card, post.body, quote) : () => {}
    return () => {
      stopQuote()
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

  const authorLabel = post ? formatChannelAuthor(post.plugin, post.authorName || post.sourceName) : ''
  const platformLabel = post ? channelPlatform(post.plugin) : ''
  const headingTitle = post
    ? `${platformLabel} · ${authorLabel}`
    : uiText(isDrawer ? 'Original post context' : 'Post')
  const headingTooltip = post
    ? [platformLabel, authorLabel, post.title?.trim()].filter(Boolean).join(' · ')
    : headingTitle

  const handleHeaderAskBot = useCallback(async () => {
    if (!post || askingBot) return
    setAskingBot(true)
    try {
      const t = post.title?.trim() ?? ''
      const b = stripDuplicateLeadingHeading(post.body, t)
      await askBotWithContext({
        title: t || authorLabel,
        text: [t, b].filter(Boolean).join('\n\n').trim() || post.url || authorLabel,
        url: post.url || undefined,
        sourceRef: {
          kind: 'chat',
          conversation: 'channel:' + post.channelId,
          channelId: post.channelId,
          sourceId: post.sourceId,
          messageId: post.id,
          title: t || authorLabel,
        },
        channelPost: post,
        onChannelPostSaved: changed,
        origin: {
          label: platformLabel,
          onReturn: () => void api.call('view.open', { kind: 'news', channelId: post.channelId }),
        },
        prepareReply: messengerActions?.prepareReply
          ? (to, reply, textOnly) =>
              messengerActions.prepareReply(to, { conversation: reply.conversation, id: reply.id }, textOnly ?? true)
          : undefined,
      })
    } finally {
      if (!closingRef.current) setAskingBot(false)
    }
  }, [post, askingBot, authorLabel, platformLabel, messengerActions])

  const handleHeaderSave = useCallback(async () => {
    if (!post || savingBookmark) return
    setSavingBookmark(true)
    try {
      const nextSaved = !post.saved
      const value = await api.call<ChannelPost | { id: string; saved: false; expired: true }>('channel.save', {
        id: post.id,
        saved: nextSaved,
      })
      if (!closingRef.current) {
        changed('expired' in value ? null : value)
        emitAmbientFeedback({
          icon: 'bookmark',
          tone: nextSaved ? 'success' : 'info',
          label: uiText(nextSaved ? 'Saved article' : 'Remove from saved'),
        })
      }
    } catch (cause) {
      if (!closingRef.current) setError((cause as Error).message)
    } finally {
      if (!closingRef.current) setSavingBookmark(false)
    }
  }, [post, savingBookmark])

  const handleHeaderCopy = useCallback(async () => {
    if (!post) return
    const t = post.title?.trim() ?? ''
    const b = post.body?.trim() ?? ''
    const stripped = stripDuplicateLeadingHeading(b, t).trim()
    const content =
      stripped !== b
        ? [t, stripped].filter(Boolean).join('\n\n')
        : titleDuplicatesBodyStart(t, b)
          ? b
          : [t, b].filter(Boolean).join('\n\n') || post.url || ''
    if (!content) return
    const ok = await clipboard.copy(content)
    if (ok && !closingRef.current) {
      setCopiedPost(true)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        if (!closingRef.current) setCopiedPost(false)
      }, 1600)
      emitAmbientFeedback({ icon: 'check', tone: 'success', label: uiText('Copied to clipboard') })
    }
  }, [post, clipboard])

  const handleHeaderOpenExternal = useCallback(() => {
    if (!post?.url) return
    void api.call('external.open', { url: post.url }).catch(() => {})
  }, [post?.url])

  return (
    <div
      ref={overlay}
      className={'channel-post-detail-overlay' + (isDrawer ? ' is-drawer' : '')}
      data-presentation={presentation}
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
        className={'channel-post-detail' + (isDrawer ? ' is-drawer' : '')}
        data-presentation={presentation}
        role="dialog"
        aria-modal="true"
        aria-label={headingTitle}
      >
        <header className="channel-post-detail-heading">
          <span
            className="channel-post-detail-title"
            title={headingTooltip}
            style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {headingTitle}
          </span>
          <div className="channel-post-detail-actions">
            {post && (
              <>
                <div className="channel-post-detail-zoom" role="group" aria-label={uiText('Posts size')}>
                  <button
                    type="button"
                    className="channel-post-detail-zoom-btn"
                    disabled={detailZoom.value <= 0.5}
                    aria-label={uiText('Zoom out posts')}
                    title={uiText('Zoom out posts')}
                    onClick={() => detailZoom.change(Math.round((detailZoom.value - 0.1) * 10) / 10)}
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    className="channel-post-detail-zoom-reset"
                    aria-label={uiText('Reset posts size')}
                    title={uiText('Reset posts size')}
                    onClick={() => detailZoom.change(1)}
                  >
                    {Math.round(detailZoom.value * 100)}%
                  </button>
                  <button
                    type="button"
                    className="channel-post-detail-zoom-btn"
                    disabled={detailZoom.value >= 2}
                    aria-label={uiText('Zoom in posts')}
                    title={uiText('Zoom in posts')}
                    onClick={() => detailZoom.change(Math.round((detailZoom.value + 0.1) * 10) / 10)}
                  >
                    A+
                  </button>
                </div>
                <button
                  type="button"
                  className="channel-post-detail-icon-btn"
                  disabled={askingBot}
                  aria-label={isZh ? '问 Bot' : 'Ask Bot'}
                  title={isZh ? '问 Bot' : 'Ask Bot'}
                  onClick={() => void handleHeaderAskBot()}
                >
                  <Bot size={15} />
                </button>
                <button
                  type="button"
                  className={'channel-post-detail-icon-btn' + (post.saved ? ' is-saved' : '')}
                  disabled={savingBookmark}
                  aria-pressed={post.saved}
                  aria-label={post.saved ? (isZh ? '取消收藏' : 'Remove bookmark') : isZh ? '收藏' : 'Save'}
                  title={post.saved ? (isZh ? '取消收藏' : 'Remove bookmark') : isZh ? '收藏' : 'Save'}
                  onClick={() => void handleHeaderSave()}
                >
                  <Bookmark size={15} fill={post.saved ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className={'channel-post-detail-icon-btn' + (copiedPost ? ' is-copied' : '')}
                  aria-label={isZh ? '复制内容' : 'Copy text'}
                  title={isZh ? '复制内容' : 'Copy text'}
                  onClick={() => void handleHeaderCopy()}
                >
                  {copiedPost ? <Check size={14} /> : <Copy size={14} />}
                </button>
                {post.url && (
                  <button
                    type="button"
                    className="channel-post-detail-icon-btn"
                    aria-label={isZh ? '打开原文' : 'Open External'}
                    title={post.url}
                    onClick={handleHeaderOpenExternal}
                  >
                    <ExternalLink size={14} />
                  </button>
                )}
              </>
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
          <div className="channel-zoom-sizer">
          <div className="channel-zoom-stage">
          <div className="channel-post-detail-stage">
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
              channelStorage={channelStorage}
              onAuthor={onAuthor}
              onChanged={changed}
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
          </div>
          </div>
        </div>
        {post && (
          <QuoteSelection
            container={scroll}
            messages={quoteMessages}
            conversation={'channel:' + channelId}
            sourceTitle={post.sourceName || formatChannelAuthor(post.plugin, post.authorName || post.sourceName)}
            defaultAuthorName={formatChannelAuthor(post.plugin, post.authorName || post.sourceName)}
            onAskBot={handleAskBotExcerpt}
            identity={`detail:${channelId}:${post.id}`}
            enabled={!loading && !error}
          />
        )}
        <button ref={detailZoom.indicator} hidden type="button" className="channel-zoom-indicator is-detail"
          title={uiText('Reset posts size')} onClick={() => detailZoom.change(1)} />
      </section>
    </div>
  )
}
