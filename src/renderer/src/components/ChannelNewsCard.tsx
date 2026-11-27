import { formatMessageClock, formatMessageDateTime, formatShortMonthDay } from '../message-time'
import { ChannelDocument } from './ChannelDocument'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Bot, GitMerge, MoreHorizontal, NotebookPen } from 'lucide-react'
import { RichMessageText } from '../chat/RichMessageText'
import type { ChannelPost, ChannelView } from '../../../shared/channels'
import type { HubContextSource, HubPostSynthesis } from '../../../shared/hub-agent'
import type { GalleryImage } from '../../../shared/messenger'
import type { StoredSession } from '../../../shared/types'
import { api } from '../api'
import { MessageImageViewer } from '../chat/MessageImageViewer'
import { interfaceLanguage, interfaceLocale, translate as uiText, useI18n } from '../i18n'
import { openChannelFolderInLibrary } from '../library/openChannelInLibrary'
import { Icon } from './Icon'
import { ChannelPostActions, type OpenChannelActionsMenu } from './ChannelPostActions'
import { useMessengerActions } from './useMessenger'
import { useMessageOwner, useMessageRowState } from '../chat/MessageViewport'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { askBotWithContext } from '../chat/askBotWithContext'
import { saveSnippetToStudyMindMap } from '../chat/saveToStudyMindMap'
import { saveChatSnippetToMission } from '../chat/saveToMission'
import { HubBotPopover, setCachedPostSynthesis, usePostSynthesis } from './HubBotDispatcher'
import { InlineBotSynthesisCard } from './InlineBotSynthesisCard'
import { ProvenancePill } from './ProvenancePill'
import { ChannelAvatar, avatarInitials, cachedChannelImage, channelPlatform, formatChannelAuthor } from './ChannelAvatar'
export { ChannelAvatar, avatarInitials, channelPlatform, formatChannelAuthor } from './ChannelAvatar'

const numberFormatCache = new Map<string, Intl.NumberFormat>()
function formatCompactViews(views: number) {
  const locale = interfaceLocale()
  let fmt = numberFormatCache.get(locale)
  if (!fmt) {
    fmt = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 })
    numberFormatCache.set(locale, fmt)
  }
  return fmt.format(views)
}

const channelImageListeners = new Map<Element, (visible: boolean) => void>()
let channelImageObserver: IntersectionObserver | undefined
function watchChannelImage(element: Element, update: (visible: boolean) => void) {
  channelImageObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) channelImageListeners.get(entry.target)?.(entry.isIntersecting)
    },
    { rootMargin: '240px' },
  )
  channelImageListeners.set(element, update)
  channelImageObserver.observe(element)
  return () => {
    channelImageObserver?.unobserve(element)
    channelImageListeners.delete(element)
    if (!channelImageListeners.size) {
      channelImageObserver?.disconnect()
      channelImageObserver = undefined
    }
  }
}

export async function readChannelImage(channelId: string, postId: string, mediaId: string, maxEdge?: number) {
  return cachedChannelImage(channelId + ':' + postId + ':' + mediaId + ':' + (maxEdge ?? 0), () =>
    api.call<{ data: string; mimeType: string }>('channel.image', {
      channelId,
      postId,
      mediaId,
      ...(maxEdge ? { maxEdge } : {}),
    }),
  )
}

/**
 * Lazy-loads published local media when entering the viewport, and retains its bounded LRU `src`
 * across scroll-out/scroll-in so fast 120Hz scrolling never flashes placeholder icons or re-runs fade animations.
 */
export function ChannelImage({
  channelId,
  postId,
  mediaId,
  alt,
  onReady,
  onRelease,
  maxEdge = 1280,
}: {
  channelId: string
  postId: string
  mediaId: string
  alt: string
  onReady?: (src: string) => void
  onRelease?: () => void
  maxEdge?: number
}) {
  const imageKey = `${channelId}:${postId}:${mediaId}:${maxEdge}`
  const box = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [image, setImage] = useState<{ key: string; src: string; failed: boolean }>({
    key: imageKey,
    src: '',
    failed: false,
  })
  const ready = useRef(onReady)
  const release = useRef(onRelease)
  ready.current = onReady
  release.current = onRelease

  const currentSrc = image.key === imageKey ? image.src : ''
  const currentFailed = image.key === imageKey && image.failed

  useEffect(() => {
    const el = box.current
    if (!el) return
    return watchChannelImage(el, setVisible)
  }, [])

  useEffect(() => {
    return () => {
      release.current?.()
    }
  }, [imageKey])

  useEffect(() => {
    if (image.key !== imageKey) {
      setImage({ key: imageKey, src: '', failed: false })
    }
    if (!visible) return
    if (image.key === imageKey && (image.src || image.failed)) return
    let alive = true
    void readChannelImage(channelId, postId, mediaId, maxEdge)
      .then((value) => {
        if (alive) {
          setImage({ key: imageKey, src: value, failed: false })
          ready.current?.(value)
        }
      })
      .catch(() => {
        if (alive) setImage({ key: imageKey, src: '', failed: true })
      })
    return () => {
      alive = false
    }
  }, [imageKey, channelId, postId, mediaId, maxEdge, visible, image.key, image.src, image.failed])

  return (
    <span ref={box} className={'channel-local-image' + (currentFailed ? ' unavailable' : '')}>
      {currentSrc ? (
        <img
          src={currentSrc}
          alt={alt}
          decoding="async"
          onError={() => {
            release.current?.()
            setImage({ key: imageKey, src: '', failed: true })
          }}
        />
      ) : (
        <Icon name="file-media" />
      )}
    </span>
  )
}

export const ChannelNewsCard = memo(function ChannelNewsCard({
  post,
  onAuthor,
  onChanged,
  onReveal,
  onReply,
  sourceAvatar,
  album,
  fullContent = false,
  postMode = false,
  chatItemId,
  channelName,
  unread,
  synthesis: propSynthesis,
  sessions,
}: {
  post: ChannelPost
  postMode?: boolean
  fullContent?: boolean
  album?: ChannelPost[]
  onAuthor: (sourceId: string) => void
  onChanged: (post: ChannelPost | null) => void
  onReveal?: () => void
  onReply?: () => void
  sourceAvatar?: ChannelView['avatar']
  chatItemId?: string
  channelName?: string
  unread?: boolean
  synthesis?: HubPostSynthesis
  sessions?: readonly StoredSession[]
}) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const entries = album ?? [post]
  const documents = entries.flatMap((entry) => (entry.files ?? []).map((file) => ({ post: entry, file })))
  const telegram =
    entries
      .slice()
      .reverse()
      .find((entry) => entry.telegram?.reactions?.length)?.telegram ?? entries.at(-1)?.telegram

  const articleRef = useRef<HTMLElement>(null)
  const askBotBtnRef = useRef<HTMLButtonElement>(null)
  const openMenuRef = useRef<OpenChannelActionsMenu | null>(null)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useMessageRowState('channel-expanded', false)
  const [gallery, setGallery] = useState<{ index: number; mediaIds: string } | null>(null)
  const images = useRef(new Map<string, string>())
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const alive = useRef(true)

  const [hovered, setHovered] = useState(false)
  const [focusedWithin, setFocusedWithin] = useState(false)
  const [kbFocused, setKbFocused] = useState(false)
  const [botPopoverAnchor, setBotPopoverAnchor] = useState<DOMRect | null>(null)
  const [botPopoverOpen, setBotPopoverOpen] = useState(false)
  const [dismissedSynthesisId, setDismissedSynthesisId] = useState<string | null>(null)

  const [downloadingMedia, setDownloadingMedia] = useState<Record<string, boolean>>({})
  const [savedMedia, setSavedMedia] = useState<Record<string, boolean>>({})
  const [savingBookmark, setSavingBookmark] = useState(false)
  const [flowBusy, setFlowBusy] = useState<'study' | 'mission' | null>(null)
  const [pinnedStudyRef, setPinnedStudyRef] = useState<{ setId: string; cardId?: string; title: string } | null>(null)
  const [pushedMissionPageId, setPushedMissionPageId] = useState<string | null>(null)

  const cachedSynthesis = usePostSynthesis(post.id)
  const activeSynthesis = cachedSynthesis ?? propSynthesis

  const messengerActions = useMessengerActions()
  useMessageOwner(!!gallery)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // Observe J/K keyboard focus attribute set by useChannelKeyboardTriage
  useEffect(() => {
    const el = articleRef.current
    if (!el || typeof MutationObserver === 'undefined') return
    const sync = () => setKbFocused(el.dataset.kbFocused === 'true')
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(el, { attributes: true, attributeFilter: ['data-kb-focused'] })
    return () => observer.disconnect()
  }, [])

  const registerOpenMenu = useCallback((fn: OpenChannelActionsMenu | null) => {
    openMenuRef.current = fn
  }, [])

  const resolveCompletePost = async () =>
    post.bodyTruncated ? api.call<ChannelPost>('channel.post', { id: post.id }) : post

  const toggleBookmark = async () => {
    if (savingBookmark) return
    setSavingBookmark(true)
    setError('')
    try {
      const nextSaved = !post.saved
      const value = await api.call<ChannelPost | { id: string; saved: false; expired: true }>('channel.save', {
        id: post.id,
        saved: nextSaved,
      })
      if (alive.current) {
        onChanged('expired' in value ? null : value)
        emitAmbientFeedback({
          icon: 'bookmark',
          tone: nextSaved ? 'success' : 'info',
          label: uiText(nextSaved ? 'Saved article' : 'Remove from saved'),
        })
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    } finally {
      if (alive.current) setSavingBookmark(false)
    }
  }

  const openBotPopover = useCallback(() => {
    const rect = askBotBtnRef.current?.getBoundingClientRect() ?? articleRef.current?.getBoundingClientRect() ?? null
    setBotPopoverAnchor(rect)
    setBotPopoverOpen(true)
  }, [])

  const pinPostToMindMap = async () => {
    if (flowBusy) return
    setFlowBusy('study')
    setError('')
    try {
      const value = await resolveCompletePost()
      const fullText = [value.title, value.body].filter(Boolean).join('\n\n').trim()
      if (!fullText) return
      const authorLabel = formatChannelAuthor(value.plugin, value.authorName || value.sourceName)
      const res = await saveSnippetToStudyMindMap({
        text: fullText,
        title: value.title?.trim() || undefined,
        sourceTitle: value.sourceName || authorLabel,
        authorName: authorLabel,
        conversation: 'channel:' + value.channelId,
        messageId: value.id,
        channelId: value.channelId,
        channelPostId: value.id,
        url: value.url || undefined,
      })
      if (alive.current) setPinnedStudyRef(res)
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    } finally {
      if (alive.current) setFlowBusy(null)
    }
  }

  const pushPostToMission = async () => {
    if (flowBusy) return
    setFlowBusy('mission')
    setError('')
    try {
      const value = await resolveCompletePost()
      const fullText = [value.title, value.body].filter(Boolean).join('\n\n').trim()
      if (!fullText) return
      const authorLabel = formatChannelAuthor(value.plugin, value.authorName || value.sourceName)
      const pageId = await saveChatSnippetToMission({
        sourceTitle: value.title?.trim() || value.sourceName || authorLabel,
        authorName: authorLabel,
        text: fullText,
        conversation: 'channel:' + value.channelId,
        messageId: value.id,
        url: value.url || undefined,
      })
      if (alive.current) setPushedMissionPageId(pageId)
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    } finally {
      if (alive.current) setFlowBusy(null)
    }
  }

  const downloadMediaToFolder = async (mediaId: string) => {
    if (downloadingMedia[mediaId]) return
    setDownloadingMedia((prev) => ({ ...prev, [mediaId]: true }))
    setError('')
    try {
      await api.call('channel.download', { id: post.id, mediaId })
      if (alive.current) {
        setSavedMedia((prev) => ({ ...prev, [mediaId]: true }))
        emitAmbientFeedback({
          icon: 'check',
          tone: 'success',
          label: uiText('Saved image to channel folder'),
          action: { label: uiText('Open in Library'), onClick: () => void openChannelFolderInLibrary(post.channelId) },
        })
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    } finally {
      if (alive.current) setDownloadingMedia((prev) => ({ ...prev, [mediaId]: false }))
    }
  }

  const photos = post.media.filter(
    (media) =>
      media.id !== post.avatarMediaId &&
      !post.files?.some((file) => file.thumbnailMediaId === media.id) &&
      media.mimeType.startsWith('image/'),
  )
  const items: GalleryImage[] = photos.map((media) => ({
    path: media.id + '/' + media.name,
    messageId: post.id,
    caption: post.title || post.body,
  }))
  const author = formatChannelAuthor(post.plugin, post.authorName || post.sourceName)
  const identity = post.sourceAvatar ?? sourceAvatar
  const age = Math.max(0, Math.floor((Date.now() - post.publishedAt) / 60000))
  const relative =
    age < 1
      ? uiText('now')
      : age < 60
        ? age + 'm'
        : age < 1440
          ? Math.floor(age / 60) + 'h'
          : formatShortMonthDay(post.publishedAt)
  const handle = post.authorUrl?.match(
    post.plugin === 'youtube' ? /youtube\.com\/@([^/?#]+)/ : /(?:x\.com|twitter\.com)\/@?([^/?#]+)/,
  )?.[1]
  const community = post.plugin === 'reddit' && post.sourceName ? formatChannelAuthor('reddit', post.sourceName) : undefined
  const showCommunity = !!community && community.toLowerCase() !== author.toLowerCase()
  const mediaIds = JSON.stringify(photos.map((media) => media.id))
  const galleryPhoto = gallery?.mediaIds === mediaIds ? photos[gallery.index] : undefined

  useEffect(() => {
    setGallery((current) => (current && current.mediaIds !== mediaIds ? null : current))
  }, [mediaIds])

  const expand = async () => {
    if (expanded) {
      const cardEl = articleRef.current
      const scroller = cardEl?.closest<HTMLElement>('.channel-feed, .channel-post-detail-scroll, .transcript')
      const scrolledAbove =
        cardEl && scroller ? cardEl.getBoundingClientRect().top < scroller.getBoundingClientRect().top : false
      setExpanded(false)
      if (scrolledAbove && cardEl) {
        requestAnimationFrame(() => {
          cardEl.scrollIntoView({ block: 'start', behavior: 'instant' })
        })
      }
      return
    }
    if (!post.bodyTruncated) {
      setExpanded(true)
      return
    }
    try {
      const value = await api.call<ChannelPost>('channel.post', { id: post.id })
      if (alive.current) {
        onChanged(value)
        setExpanded(true)
        setError('')
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    }
  }

  const isPureDocumentPost =
    documents.length > 0 &&
    !photos.length &&
    !post.body.trim() &&
    (!post.title?.trim() || documents.some((item) => item.file.name === post.title?.trim()))
  const hasImages = photos.length > 0

  const hubSource = useMemo<HubContextSource>(
    () => ({
      kind: 'channel-post',
      channelId: post.channelId,
      postId: post.id,
      title: post.title?.trim() || author,
      text: [post.title, post.body, post.url].filter(Boolean).join('\n\n').trim(),
      excerpt: (post.body || post.title || '').slice(0, 420),
      entityRef: {
        kind: 'chat',
        conversation: 'channel:' + post.channelId,
        channelId: post.channelId,
        sourceId: post.sourceId,
        messageId: post.id,
        title: post.title?.trim() || author,
      },
    }),
    [post.channelId, post.id, post.title, post.body, post.url, post.sourceId, author],
  )

  const showFloatingCapsule = !isPureDocumentPost && (hovered || focusedWithin || kbFocused || botPopoverOpen)
  const hasProvenance = Boolean(pinnedStudyRef || pushedMissionPageId || post.saved)
  const visibleSynthesis =
    activeSynthesis && activeSynthesis.id !== dismissedSynthesisId ? activeSynthesis : undefined

  const photoGrid = hasImages && (
    <div className="channel-news-images" data-count={Math.min(photos.length, 4)}>
      {(fullContent ? photos : photos.slice(0, 4)).map((media, index) => (
        <div key={media.id} className="channel-news-image-tile">
          <button
            type="button"
            className="channel-news-image-open"
            ref={(element) => {
              if (element) buttons.current.set(media.id, element)
              else buttons.current.delete(media.id)
            }}
            aria-label={uiText('Preview {0}', [media.name])}
            onClick={() => setGallery({ index, mediaIds })}
          >
            <ChannelImage
              channelId={post.channelId}
              postId={post.id}
              mediaId={media.id}
              alt={media.name}
              maxEdge={postMode && post.plugin === 'youtube' ? 960 : 1280}
              onReady={(src) => images.current.set(media.id, src)}
              onRelease={() => images.current.delete(media.id)}
            />
            {!fullContent && index === 3 && photos.length > 4 && (
              <span className="channel-image-more">+{photos.length - 4}</span>
            )}
          </button>
          <button
            type="button"
            className={'channel-photo-download' + (savedMedia[media.id] ? ' is-saved' : '')}
            data-photo-download={media.id}
            disabled={!!downloadingMedia[media.id]}
            aria-label={uiText(savedMedia[media.id] ? 'Open in Library' : 'Save image to channel folder')}
            title={uiText(savedMedia[media.id] ? 'Open channel folder in Library' : 'Save image to channel folder')}
            onClick={(event) => {
              event.stopPropagation()
              if (savedMedia[media.id]) void openChannelFolderInLibrary(post.channelId)
              else void downloadMediaToFolder(media.id)
            }}
          >
            <Icon name={downloadingMedia[media.id] ? 'loading' : savedMedia[media.id] ? 'folder-library' : 'cloud-download'} />
          </button>
        </div>
      ))}
    </div>
  )

  return (
    <article
      ref={articleRef}
      className={'channel-news-card is-editorial' + (documents.length ? ' telegram-document-message' : '')}
      data-platform={post.plugin}
      data-telegram-album={post.telegram?.groupId}
      data-news-id={post.id}
      data-channel-id={post.channelId}
      data-chat-item={chatItemId}
      data-has-images={hasImages ? 'true' : undefined}
      data-unread={unread ? 'true' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocusedWithin(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusedWithin(false)
        }
      }}
      style={{ position: 'relative' }}
    >
      {/* Floating frosted-glass action capsule (120ms spring reveal on hover / J/K focus) */}
      {!isPureDocumentPost && (
        <div
          className="channel-editorial-capsule"
          role="toolbar"
          aria-label={isZh ? '卡片快捷操作' : 'Card quick actions'}
          data-visible={showFloatingCapsule ? 'true' : 'false'}
          style={{
            position: 'absolute',
            top: 10,
            right: 10,
            zIndex: 12,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            padding: '3px 5px',
            borderRadius: 999,
            border: '1px solid color-mix(in srgb, var(--border-subtle, rgba(148,163,184,0.28)) 100%, transparent)',
            background: 'color-mix(in srgb, var(--surface-elevated, rgba(255,255,255,0.88)) 86%, transparent)',
            backdropFilter: 'blur(14px)',
            WebkitBackdropFilter: 'blur(14px)',
            boxShadow: '0 6px 20px rgba(15, 23, 42, 0.12)',
            opacity: showFloatingCapsule ? 1 : 0,
            transform: showFloatingCapsule ? 'translate3d(0, 0, 0) scale(1)' : 'translate3d(0, -3px, 0) scale(0.96)',
            pointerEvents: showFloatingCapsule ? 'auto' : 'none',
            transition: 'opacity 120ms cubic-bezier(0.22, 1, 0.36, 1), transform 120ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          <button
            ref={askBotBtnRef}
            type="button"
            className="channel-capsule-btn"
            data-channel-ask-bot={post.id}
            data-channel-action="ask-bot"
            data-hub-action="ask-bot"
            data-triage-action="ask-bot"
            aria-label={isZh ? '问 Bot (B)' : 'Ask Bot (B)'}
            title={isZh ? '问 Bot (B)' : 'Ask Bot (B)'}
            onClick={(event) => {
              event.stopPropagation()
              openBotPopover()
            }}
            style={capsuleBtnStyle}
          >
            <Bot size={13} />
            <span>{isZh ? '问 Bot' : 'Bot'}</span>
            <kbd style={kbdStyle}>B</kbd>
          </button>
          <button
            type="button"
            className="channel-capsule-btn"
            data-channel-pin-mindmap={post.id}
            data-channel-action="pin-to-mindmap"
            data-hub-action="library"
            data-triage-action="to-study"
            disabled={flowBusy !== null}
            aria-label={isZh ? '入精读 (L)' : 'To Study (L)'}
            title={isZh ? '摘录至精读脑图 (L)' : 'Pin to Study MindMap (L)'}
            onClick={(event) => {
              event.stopPropagation()
              void pinPostToMindMap()
            }}
            style={capsuleBtnStyle}
          >
            <GitMerge size={13} />
            <span>{isZh ? '入精读' : 'Study'}</span>
            <kbd style={kbdStyle}>L</kbd>
          </button>
          <button
            type="button"
            className="channel-capsule-btn"
            data-channel-push-mission={post.id}
            data-channel-action="save-to-mission"
            data-hub-action="mission"
            data-triage-action="to-mission"
            disabled={flowBusy !== null}
            aria-label={isZh ? '入议题 (M)' : 'To Mission (M)'}
            title={isZh ? '推入今日 Mission 议题 (M)' : 'Push to Mission (M)'}
            onClick={(event) => {
              event.stopPropagation()
              void pushPostToMission()
            }}
            style={capsuleBtnStyle}
          >
            <NotebookPen size={13} />
            <span>{isZh ? '入议题' : 'Mission'}</span>
            <kbd style={kbdStyle}>M</kbd>
          </button>
          <button
            type="button"
            className="channel-capsule-btn"
            data-channel-bookmark={post.id}
            data-channel-action="save"
            data-triage-action="bookmark"
            data-active={post.saved ? 'true' : undefined}
            aria-pressed={post.saved}
            disabled={savingBookmark}
            aria-label={isZh ? '收藏 (S)' : 'Save (S)'}
            title={isZh ? (post.saved ? '取消收藏 (S)' : '收藏文章 (S)') : post.saved ? 'Remove bookmark (S)' : 'Save (S)'}
            onClick={(event) => {
              event.stopPropagation()
              void toggleBookmark()
            }}
            style={{
              ...capsuleBtnStyle,
              color: post.saved ? 'var(--accent, #3b82f6)' : 'inherit',
            }}
          >
            <Bookmark size={13} fill={post.saved ? 'currentColor' : 'none'} />
            <kbd style={kbdStyle}>S</kbd>
          </button>
          <button
            type="button"
            className="channel-capsule-btn is-icon-only"
            data-channel-more={post.id}
            aria-haspopup="menu"
            aria-label={uiText('Article actions')}
            title={uiText('Article actions')}
            onClick={(event) => {
              event.stopPropagation()
              openMenuRef.current?.(event.currentTarget)
            }}
            style={capsuleBtnStyle}
          >
            <MoreHorizontal size={14} />
          </button>
        </div>
      )}

      {/* Clean resting editorial header */}
      <header>
        <button
          className="channel-author"
          aria-label={uiText('Author information {0}', [author])}
          onClick={() => onAuthor(post.sourceId)}
        >
          <span className="channel-author-avatar">
            {post.plugin !== 'telegram' && post.avatarMediaId ? (
              <ChannelImage channelId={post.channelId} postId={post.id} mediaId={post.avatarMediaId} alt="" maxEdge={96} />
            ) : (
              <ChannelAvatar
                social
                kind={post.plugin}
                avatar={identity?.sourceId === post.sourceId ? identity : undefined}
                name={author}
              />
            )}
          </span>
          <span>
            <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {author}
              {unread && (
                <span
                  aria-label={isZh ? '未读' : 'Unread'}
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: '50%',
                    background: 'var(--accent, #3b82f6)',
                    display: 'inline-block',
                  }}
                />
              )}
            </strong>
            <small style={{ display: 'inline-flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
              {channelName && channelName !== author && <span>{channelName}</span>}
              {showCommunity && (
                <>
                  {channelName && channelName !== author && <b>·</b>}
                  <span>{community}</span>
                </>
              )}
              {!showCommunity && handle && (
                <>
                  {channelName && channelName !== author && <b>·</b>}
                  <span>@{handle}</span>
                </>
              )}
              {(channelName || showCommunity || handle) && <b>·</b>}
              <time dateTime={new Date(post.publishedAt).toISOString()} title={formatMessageDateTime(post.publishedAt, true)}>
                {relative}
              </time>
              <span
                className="channel-platform-badge"
                data-platform={post.plugin}
                style={{
                  padding: '1px 6px',
                  borderRadius: 999,
                  fontSize: 10.5,
                  fontWeight: 500,
                  background: 'color-mix(in srgb, var(--accent, #3b82f6) 11%, transparent)',
                  color: 'var(--text-secondary, inherit)',
                  lineHeight: 1.4,
                }}
              >
                {channelPlatform(post.plugin)}
              </span>
            </small>
          </span>
        </button>
      </header>

      {fullContent && photoGrid}
      {post.title && !(post.files?.length === 1 && post.files[0].name === post.title) && <h2>{post.title}</h2>}
      {!!documents.length && (
        <div className="channel-news-documents">
          {documents.map(({ post: owner, file }) => (
            <ChannelDocument
              key={owner.id + '/' + file.id}
              postId={owner.id}
              channelId={owner.channelId}
              file={file}
              preview={
                file.thumbnailMediaId ? (
                  <ChannelImage channelId={owner.channelId} postId={owner.id} mediaId={file.thumbnailMediaId} alt="" />
                ) : undefined
              }
              onSaved={() =>
                owner.id === post.id && void api.call<ChannelPost>('channel.post', { id: post.id }).then(onChanged)
              }
            />
          ))}
        </div>
      )}
      {post.body && (
        <>
          <RichMessageText
            quoteText
            className={'channel-news-body' + (!fullContent && !expanded && post.body.length > 700 ? ' collapsed' : '')}
            text={post.body}
            images={false}
          />
          {!fullContent && post.body.length > 700 && (
            <button className="channel-read-more" aria-expanded={expanded} onClick={() => void expand()}>
              {uiText(expanded ? 'Show less' : 'Read more')}
              <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
            </button>
          )}
        </>
      )}
      {!fullContent && photoGrid}
      {post.plugin === 'telegram' && (
        <div className="telegram-document-bottom">
          <div className="telegram-original-reactions">
            {telegram?.reactions?.map((reaction) => (
              <span key={reaction.emoji}>
                <span>{reaction.emoji}</span>
                {reaction.count}
              </span>
            ))}
          </div>
          <span className="telegram-original-stats">
            {telegram?.views !== undefined && (
              <>
                <Icon name="eye" />
                {formatCompactViews(telegram.views)}
              </>
            )}
            <time dateTime={new Date(post.publishedAt).toISOString()}>{formatMessageClock(post.publishedAt)}</time>
          </span>
        </div>
      )}

      {/* Resting-state Bot Summary Strip or expanded InlineBotSynthesisCard */}
      {visibleSynthesis && (
        <InlineBotSynthesisCard
          synthesis={visibleSynthesis}
          post={post}
          defaultCollapsed={visibleSynthesis.status === 'done' && !cachedSynthesis}
          onDismiss={() => {
            setDismissedSynthesisId(visibleSynthesis.id)
            if (cachedSynthesis?.id === visibleSynthesis.id) {
              setCachedPostSynthesis(post.id, null)
            }
          }}
          onPinnedStudy={(ref) => setPinnedStudyRef(ref)}
          onPushedMission={(pageId) => setPushedMissionPageId(pageId)}
        />
      )}

      {/* Already-transferred items show clickable ProvenancePill badges instead of noisy action bars */}
      {hasProvenance && (
        <div
          className="channel-editorial-provenance"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
            marginTop: 8,
          }}
        >
          {post.saved && (
            <ProvenancePill
              compact
              entity={{ kind: 'library', section: 'saved-clips', title: post.title || author }}
              label={isZh ? '已收藏 · Saved Clips' : 'Saved Clips'}
            />
          )}
          {pinnedStudyRef && (
            <ProvenancePill
              compact
              entity={{
                kind: 'reader',
                studySetId: pinnedStudyRef.setId,
                cardId: pinnedStudyRef.cardId,
                title: pinnedStudyRef.title,
              }}
              label={isZh ? '已入精读脑图' : 'In Study MindMap'}
            />
          )}
          {pushedMissionPageId && (
            <ProvenancePill
              compact
              entity={{ kind: 'mission', pageId: pushedMissionPageId }}
              label={isZh ? '已入今日 Mission' : 'In Mission Today'}
            />
          )}
        </div>
      )}

      {error && (
        <p className="channel-inline-error" role="alert">
          {uiText(error)}
        </p>
      )}

      {botPopoverOpen && (
        <HubBotPopover
          source={hubSource}
          anchorRect={botPopoverAnchor}
          sessions={sessions}
          onClose={() => setBotPopoverOpen(false)}
          onDispatched={() => {
            setDismissedSynthesisId(null)
          }}
          onDirectChat={(employeeId, prompt) => {
            void askBotWithContext({
              title: post.title?.trim() || author,
              text: [post.title, post.body].filter(Boolean).join('\n\n').trim(),
              url: post.url || undefined,
              preferredEmployeeId: employeeId,
              prompt,
              writeBack: 'direct-chat',
              sessions,
              sourceRef: hubSource.entityRef,
              channelPost: post,
              prepareReply: messengerActions?.prepareReply
                ? (to, reply, textOnly) =>
                    messengerActions.prepareReply(to, { conversation: reply.conversation, id: reply.id }, textOnly)
                : undefined,
            })
          }}
        />
      )}

      <ChannelPostActions
        post={post}
        onChanged={onChanged}
        onAuthor={onAuthor}
        onReply={onReply}
        onReveal={onReveal}
        onRegisterOpenMenu={registerOpenMenu}
      />
      {gallery && galleryPhoto && (
        <MessageImageViewer
          items={items}
          initialIndex={gallery.index}
          initialSrc={images.current.get(galleryPhoto.id) ?? ''}
          readImage={(item) => readChannelImage(post.channelId, post.id, item.path.split('/')[0])}
          onSaveToChannel={(item) => downloadMediaToFolder(item.path.split('/')[0])}
          onOpenLibrary={() => void openChannelFolderInLibrary(post.channelId)}
          origin={(item) => buttons.current.get(item.path.split('/')[0]) ?? null}
          onClose={() => setGallery(null)}
        />
      )}
    </article>
  )
})

const capsuleBtnStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  padding: '4px 7px',
  borderRadius: 999,
  border: 'none',
  background: 'transparent',
  color: 'inherit',
  fontSize: 11.5,
  fontWeight: 500,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
}

const kbdStyle: React.CSSProperties = {
  fontSize: 10,
  opacity: 0.55,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  marginLeft: 1,
}
