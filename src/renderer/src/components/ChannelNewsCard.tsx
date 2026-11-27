import { formatMessageClock, formatMessageDateTime, formatShortMonthDay } from '../message-time'
import { ChannelDocument } from './ChannelDocument'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { RichMessageText } from '../chat/RichMessageText'
import type { ChannelDownloadResult, ChannelPost, ChannelView } from '../../../shared/channels'
import type { GalleryImage } from '../../../shared/messenger'
import { api } from '../api'
import { MessageImageViewer } from '../chat/MessageImageViewer'
import { interfaceLanguage, interfaceLocale, translate as uiText, useI18n } from '../i18n'
import { openChannelFolderInLibrary } from '../library/openChannelInLibrary'
import { Icon } from './Icon'
import { ChannelPostActions, type OpenChannelActionsMenu } from './ChannelPostActions'
import { useMessengerActions } from './useMessenger'
import { useMessageOwner, useMessageRowState } from '../chat/MessageViewport'
import { useMessageCopy } from '../chat/useMessageCopy'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { askBotWithContext } from '../chat/askBotWithContext'
import { saveSnippetToStudyMindMap } from '../chat/saveToStudyMindMap'
import { saveChatSnippetToMission } from '../chat/saveToMission'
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
  const openMenuRef = useRef<OpenChannelActionsMenu | null>(null)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useMessageRowState('channel-expanded', false)
  const [gallery, setGallery] = useState<{ index: number; mediaIds: string } | null>(null)
  const images = useRef(new Map<string, string>())
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const alive = useRef(true)

  const [downloadingPost, setDownloadingPost] = useState(false)
  const [savedPostToFolder, setSavedPostToFolder] = useState(false)
  const [downloadingMedia, setDownloadingMedia] = useState<Record<string, boolean>>({})
  const [savedMedia, setSavedMedia] = useState<Record<string, boolean>>({})
  const [savingBookmark, setSavingBookmark] = useState(false)
  const [flowBusy, setFlowBusy] = useState<'bot' | 'study' | 'mission' | null>(null)
  const [pinnedStudy, setPinnedStudy] = useState(false)
  const [pushedMission, setPushedMission] = useState(false)

  const messengerActions = useMessengerActions()
  const quickCopy = useMessageCopy('')
  useMessageOwner(!!gallery)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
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

  const copyCardText = async () => {
    const content = [post.title, post.body].filter(Boolean).join('\n\n').trim()
    if (!content) return
    if (await quickCopy.copy(content)) {
      emitAmbientFeedback({ icon: 'check', tone: 'success', label: uiText('Copied to clipboard') })
    }
  }

  const quickForwardPost = async () => {
    if (!messengerActions) return
    setError('')
    try {
      const value = await resolveCompletePost()
      const mediaCount = value.media.filter(
        (media) =>
          media.id !== value.avatarMediaId &&
          !value.files?.some((file) => file.thumbnailMediaId === media.id) &&
          media.mimeType.startsWith('image/'),
      ).length
      messengerActions.setForward({
        messages: [{ conversation: 'channel:' + value.channelId, id: value.id }],
        text: [value.title, value.body, value.url].filter(Boolean).join('\n\n'),
        images: mediaCount,
      })
      if (
        typeof document !== 'undefined' &&
        document.documentElement.dataset.presentation &&
        document.documentElement.dataset.presentation !== 'messages'
      ) {
        void api.call('view.open', { kind: 'messages', channelId: value.channelId }).catch(() => {})
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    }
  }

  const askBotForPost = async () => {
    if (flowBusy) return
    setFlowBusy('bot')
    setError('')
    try {
      const value = await resolveCompletePost()
      const authorLabel = formatChannelAuthor(value.plugin, value.authorName || value.sourceName)
      const fullText =
        [value.title, value.body].filter(Boolean).join('\n\n').trim() ||
        [...(value.files ?? []).map((f) => f.name)].join('\n')
      if (!fullText) return
      await askBotWithContext({
        title: value.title?.trim() || authorLabel,
        text: fullText,
        url: value.url || undefined,
        sourceRef: {
          kind: 'chat',
          conversation: 'channel:' + value.channelId,
          channelId: value.channelId,
          sourceId: value.sourceId,
          messageId: value.id,
          title: value.title?.trim() || authorLabel,
        },
        // Core grants ephemeral post read access via messenger.reference + direct.send without polluting saved bookmarks.
        channelPost: {
          id: value.id,
          channelId: value.channelId,
          saved: Boolean(value.saved || messengerActions?.prepareReply),
          bodyTruncated: false,
          title: value.title,
          body: value.body,
          url: value.url,
        },
        prepareReply: messengerActions?.prepareReply
          ? (to, reply, textOnly) =>
              messengerActions.prepareReply(to, { conversation: reply.conversation, id: reply.id }, textOnly)
          : undefined,
      })
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    } finally {
      if (alive.current) setFlowBusy(null)
    }
  }

  const pinPostToMindMap = async () => {
    if (flowBusy) return
    setFlowBusy('study')
    setError('')
    try {
      const value = await resolveCompletePost()
      const fullText = [value.title, value.body].filter(Boolean).join('\n\n').trim()
      if (!fullText) return
      const authorLabel = formatChannelAuthor(value.plugin, value.authorName || value.sourceName)
      await saveSnippetToStudyMindMap({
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
      if (alive.current) setPinnedStudy(true)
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
      await saveChatSnippetToMission({
        sourceTitle: value.title?.trim() || value.sourceName || authorLabel,
        authorName: authorLabel,
        text: fullText,
        conversation: 'channel:' + value.channelId,
        messageId: value.id,
        url: value.url || undefined,
      })
      if (alive.current) setPushedMission(true)
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    } finally {
      if (alive.current) setFlowBusy(null)
    }
  }

  const downloadPostToFolder = async () => {
    if (downloadingPost) return
    setDownloadingPost(true)
    setError('')
    try {
      await api.call<ChannelDownloadResult>('channel.download', { id: post.id })
      if (alive.current) {
        setSavedPostToFolder(true)
        emitAmbientFeedback({
          icon: 'check',
          tone: 'success',
          label: uiText('Saved to channel folder'),
          action: { label: uiText('Open in Library'), onClick: () => void openChannelFolderInLibrary(post.channelId) },
        })
      }
    } catch (cause) {
      if (alive.current) setError((cause as Error).message)
    } finally {
      if (alive.current) setDownloadingPost(false)
    }
  }

  const downloadMediaToFolder = async (mediaId: string) => {
    if (downloadingMedia[mediaId]) return
    setDownloadingMedia((prev) => ({ ...prev, [mediaId]: true }))
    setError('')
    try {
      await api.call<ChannelDownloadResult>('channel.download', { id: post.id, mediaId })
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

  // The viewer snapshots its album. Close it when refreshed news changes that album.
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

  const hasText = Boolean(post.title?.trim() || post.body.trim() || post.bodyTruncated)
  const isPureDocumentPost =
    documents.length > 0 &&
    !photos.length &&
    !post.body.trim() &&
    (!post.title?.trim() || documents.some((item) => item.file.name === post.title?.trim()))
  const hasImages = photos.length > 0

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
      className={'channel-news-card' + (documents.length ? ' telegram-document-message' : '')}
      data-platform={post.plugin}
      data-telegram-album={post.telegram?.groupId}
      data-news-id={post.id}
      data-channel-id={post.channelId}
      data-chat-item={chatItemId}
      data-has-images={hasImages ? 'true' : undefined}
    >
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
            <strong>{author}</strong>
            <small>
              {postMode ? (
                showCommunity ? (
                  community
                ) : handle ? (
                  '@' + handle
                ) : (
                  channelPlatform(post.plugin)
                )
              ) : (
                <>
                  {channelPlatform(post.plugin)}
                  {showCommunity && (
                    <>
                      <b>·</b>
                      {community}
                    </>
                  )}
                </>
              )}
              <b>·</b>
              <time dateTime={new Date(post.publishedAt).toISOString()} title={formatMessageDateTime(post.publishedAt, true)}>
                {postMode ? relative : formatMessageDateTime(post.publishedAt)}
              </time>
            </small>
          </span>
        </button>
        {!isPureDocumentPost && (
          <div className="channel-card-header-tools">
            {messengerActions && (
              <button
                type="button"
                className="channel-card-quick-btn"
                data-channel-quick-forward={post.id}
                aria-label={uiText('Quick forward article')}
                title={uiText('Forward to employee or group')}
                onClick={() => void quickForwardPost()}
              >
                <Icon name="arrow-right" />
              </button>
            )}
            {(post.title?.trim() || post.body.trim()) && (
              <button
                type="button"
                className="channel-card-quick-btn"
                data-copied={quickCopy.status === 'Copied' ? 'true' : undefined}
                aria-label={uiText('Quick copy article')}
                title={uiText(quickCopy.status === 'Copied' ? 'Copied to clipboard' : 'Copy text')}
                onClick={() => void copyCardText()}
              >
                <Icon name={quickCopy.status === 'Copied' ? 'check' : 'copy'} />
              </button>
            )}
            <button
              type="button"
              className="channel-card-quick-btn"
              data-channel-bookmark={post.id}
              data-channel-action="save"
              data-triage-action="bookmark"
              disabled={savingBookmark}
              data-active={post.saved ? 'true' : undefined}
              aria-pressed={post.saved}
              aria-label={uiText('Quick save article')}
              title={uiText(post.saved ? 'Remove from saved' : 'Save article')}
              onClick={() => void toggleBookmark()}
            >
              <Icon name="bookmark" />
            </button>
            <button
              type="button"
              className={'channel-card-download' + (savedPostToFolder ? ' is-saved' : '')}
              data-channel-post-download={post.id}
              disabled={downloadingPost}
              aria-label={uiText(savedPostToFolder ? 'Open in Library' : 'Save to channel folder')}
              title={uiText(savedPostToFolder ? 'Open channel folder in Library' : 'Save to channel folder in Library')}
              onClick={() =>
                savedPostToFolder ? void openChannelFolderInLibrary(post.channelId) : void downloadPostToFolder()
              }
            >
              <Icon name={downloadingPost ? 'loading' : savedPostToFolder ? 'folder-library' : 'cloud-download'} />
              <span>{uiText(downloadingPost ? 'Saving…' : savedPostToFolder ? 'Open in Library' : 'Download')}</span>
            </button>
          </div>
        )}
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
      {!isPureDocumentPost && hasText && (
        <div
          className="hub-flow-actions"
          role="group"
          aria-label={isZh ? '跨视图流转操作' : 'Cross-view flow actions'}
          data-channel-flow-bar={post.id}
          style={{ display: 'flex', flexWrap: 'wrap', marginTop: postMode ? 8 : 12, gap: 6 }}
        >
          <button
            type="button"
            className="hub-flow-btn"
            data-channel-ask-bot={post.id}
            data-hub-action="ask-bot"
            data-triage-action="ask-bot"
            disabled={flowBusy !== null}
            aria-label={isZh ? '交给 Bot 研判' : 'Ask Bot'}
            title={isZh ? '交给 Bot 研判 (B)' : 'Ask Bot (B)'}
            onClick={() => void askBotForPost()}
          >
            <Icon name={flowBusy === 'bot' ? 'loading' : 'comment-discussion'} />
            <span>{isZh ? '交给 Bot' : 'Ask Bot'}</span>
          </button>
          <button
            type="button"
            className="hub-flow-btn"
            data-channel-pin-mindmap={post.id}
            data-hub-action="library"
            data-triage-action="to-study"
            data-done={pinnedStudy ? 'true' : undefined}
            disabled={flowBusy !== null}
            aria-label={isZh ? '摘录至精读脑图' : 'Pin to MindMap'}
            title={isZh ? '摘录至 Library 精读脑图 (L)' : 'Pin to Study MindMap (L)'}
            onClick={() => void pinPostToMindMap()}
          >
            <Icon name={flowBusy === 'study' ? 'loading' : pinnedStudy ? 'check' : 'git-merge'} />
            <span>{isZh ? (pinnedStudy ? '已入精读' : '入精读') : pinnedStudy ? 'In Study' : 'To Study'}</span>
          </button>
          <button
            type="button"
            className="hub-flow-btn"
            data-channel-push-mission={post.id}
            data-hub-action="mission"
            data-triage-action="to-mission"
            data-done={pushedMission ? 'true' : undefined}
            disabled={flowBusy !== null}
            aria-label={isZh ? '推入 Mission 议题' : 'Push to Mission'}
            title={isZh ? '推入 Mission 今日议题 (M)' : 'Push to Mission (M)'}
            onClick={() => void pushPostToMission()}
          >
            <Icon name={flowBusy === 'mission' ? 'loading' : pushedMission ? 'check' : 'notebook'} />
            <span>{isZh ? (pushedMission ? '已入议题' : '入议题') : pushedMission ? 'In Mission' : 'To Mission'}</span>
          </button>
          <button
            type="button"
            className="hub-flow-btn is-icon-only"
            data-channel-more={post.id}
            aria-haspopup="menu"
            aria-label={uiText('Article actions')}
            title={uiText('Article actions')}
            onClick={(event) => openMenuRef.current?.(event.currentTarget)}
          >
            <Icon name="ellipsis" />
          </button>
        </div>
      )}
      {error && (
        <p className="channel-inline-error" role="alert">
          {uiText(error)}
        </p>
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
