import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { ChatCharacter, ChatCharacterSummary, ChatRound } from '../../../../shared/chats'
import type { AvatarKind } from '../../../../shared/office'
import { isImeComposing } from '../../utils/clientPlatform'
import { readingPosition, useReadingPosition } from '../../chat/useReadingPosition'
import { Icon } from '../Icon'
import { PortraitImage } from '../PortraitImage'
import { MessageListAvatar } from '../MessageListAvatar'
import { WebAiMarkdown } from './WebAiMarkdown'
import { useLiveReplyText, useLiveSearchVersion, type LiveReplies } from './webAiLiveReplies'

const NO_ROUNDS: ChatRound[] = []

export type WebAiOutgoingMessage = Pick<ChatRound, 'prompt' | 'composerSelections'> & {
  attachments: Pick<ChatRound['attachments'][number], 'id' | 'name'>[]
}

type Actions = {
  replies: LiveReplies
  isZh: boolean
  connected: boolean
  onExpand: (title: string, text: string) => void
  onFork: (id: string, roundId?: string) => void
  onRetry: (id: string, round: ChatRound) => void
  onCopy: (text: string) => void
  onImageClick: (src: string, alt: string) => void
}

const Reply = memo(function Reply({
  id, name, provider, avatar, index, replies, round, pending, loading, isZh, connected, highlighted, inGroup, onExpand, onFork, onRetry, onImageClick, onCopy,
}: Actions & {
  id: string; name: string; provider?: string; avatar: AvatarKind; index: number; round?: ChatRound
  pending?: WebAiOutgoingMessage; loading?: boolean; highlighted?: boolean; inGroup?: boolean
}) {
  const streaming = round?.status === 'streaming'
  const streamedText = useLiveReplyText(replies, streaming ? round?.id : undefined)
  const body = streamedText ?? round?.assistantText ?? ''
  const interrupted = round?.status === 'interrupted'
  const outgoing = inGroup ? undefined : pending ?? round
  const oldDisconnect = connected && /Chrome (?:中继未连接|中继连接已断开|relay (?:disconnected|not connected))/i.test(round?.error ?? '')
  const phase = round?.statusPhase
  const streamLabel = body ? (isZh ? '正在生成…' : 'Generating…') :
    phase === 'waiting_reply' ? (isZh ? '正在等待回复…' : 'Waiting for a reply…') :
    phase && phase !== 'sending' && isZh ? phase : (isZh ? '正在发送…' : 'Sending…')
  return (
    <article
      className="reply-card round-card"
      data-character-card={provider ? id : undefined}
      data-chat-item={round?.id}
      data-find-current={highlighted || undefined}
      data-round-index={index}
      data-round-status={pending ? 'sending' : round?.status}
    >
      {(outgoing?.prompt || Boolean(outgoing?.attachments.length)) && (
        <div className="chats-outgoing">
          {round && !streaming && <div className="chats-prompt-actions">
            {round.prompt && <button type="button" className="chats-icon-btn"
              title={isZh ? '复制消息' : 'Copy message'} aria-label={isZh ? '复制消息' : 'Copy message'}
              onClick={() => onCopy(round.prompt)}><Icon name="copy" /></button>}
            {!round.error && !interrupted && <button type="button" className="chats-icon-btn"
              title={isZh ? '用于草稿' : 'Use as draft'} aria-label={isZh ? '用于草稿' : 'Use as draft'}
              onClick={() => onRetry(id, round)}><Icon name="edit" /></button>}
          </div>}
          <div className="chats-prompt-bubble">
            {Boolean(outgoing?.composerSelections?.length) && <div className="chats-sent-mentions">
              {outgoing?.composerSelections?.map(selection => {
                const confirmed = round?.nativeSelections?.includes(selection.label) === true
                const label = confirmed ? (isZh ? '网页已确认' : 'Confirmed in browser') :
                  pending || streaming ? (isZh ? '等待网页确认' : 'Awaiting browser confirmation') :
                    (isZh ? '无网页确认记录' : 'No browser receipt')
                return <span className="native-composer-chip" key={`${selection.kind}:${selection.label}`}
                  data-native-confirmed={confirmed || undefined}>
                  <Icon name={confirmed ? 'check' : 'plug'} />
                  <span>{selection.trigger}{selection.label}</span>
                  <small>{label}</small>
                </span>
              })}
            </div>}
            {outgoing?.prompt}
            {outgoing?.attachments.map((file) => (
              <span className="attachment-pill" key={file.id}><Icon name="attach" />{file.name}</span>
            ))}
          </div>
        </div>
      )}
      {pending ? (
        <div className="chats-pending-reply" role="status">
          <PortraitImage avatar={avatar} className="chats-character-avatar" />
          <span>{isZh ? '正在发送…' : 'Sending…'}</span>
        </div>
      ) : <div className="chats-assistant-reply">
        <header className="reply-card-header">
          <MessageListAvatar avatar={avatar} state={streaming ? 'working' : 'idle'} className="chats-character-avatar" />
          <strong>{name}</strong>
          {(provider || round?.model) && <span className="chats-provider-tag">{round?.model || provider}</span>}
          <div className="chats-reply-actions">
            {body && (
              <button type="button" className="chats-icon-btn"
                title={isZh ? '复制这条回复' : 'Copy reply'} aria-label={isZh ? '复制这条回复' : 'Copy reply'}
                onClick={() => onCopy(body)}><Icon name="copy" /></button>
            )}
            <button
              type="button" className="chats-icon-btn" data-chats-expand="true" data-reader-open="true"
              title={isZh ? '全屏阅读' : 'Expand'} aria-label={isZh ? '全屏阅读' : 'Expand'}
              disabled={!body}
              onClick={() => onExpand(name, body)}
            ><Icon name="screen-full" /></button>
            {!inGroup && <button
              type="button" className="chats-icon-btn" data-chats-fork="true" data-round-fork="true"
              title={isZh ? '从此处分支' : 'Fork from here'} aria-label={isZh ? '从此处分支' : 'Fork from here'}
              disabled={!round || streaming}
              onClick={() => onFork(id, round?.id)}
            ><Icon name="git-branch" /></button>}
          </div>
        </header>
        <div className="reply-card-body">
          {body && <WebAiMarkdown text={body} streaming={streaming} onImageClick={onImageClick} />}
          {(streaming || loading || !round) && (
            <div className="chats-reply-status" role="status">
              {loading ? (isZh ? '正在加载会话…' : 'Loading conversation…') :
                streaming ? streamLabel : (isZh ? '等待发送消息' : 'Ready for a message')}
            </div>
          )}
          {(round?.error || interrupted) && (
            <div className="chats-round-error" data-interrupted={interrupted || undefined}>
              <span>{interrupted ? (isZh ? '已停止生成' : 'Generation stopped') :
                oldDisconnect ? (isZh ? '这轮发送中断，连接已恢复。' : 'This send was interrupted. Connection restored.') :
                  round?.error}</span>
              {round && (round.prompt || round.attachments.length > 0) && (
                <button type="button" className="chats-toolbar-btn" data-retry-card onClick={() => onRetry(id, round)}>
                  <Icon name="edit" />{isZh ? '恢复草稿' : 'Restore draft'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>}
    </article>
  )
})

export const WebAiTranscript = memo(function WebAiTranscript({
  active, character, summary, followRequest, pending, unavailable, findOpen, findInput, onCloseFind, ...actions
}: Actions & {
  active: boolean; character?: ChatCharacter; summary: ChatCharacterSummary; followRequest: number
  pending?: WebAiOutgoingMessage; unavailable: boolean; findOpen: boolean
  findInput: RefObject<HTMLInputElement | null>; onCloseFind: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const request = useRef(followRequest)
  const [away, setAway] = useState(false)
  const rounds = character?.rounds ?? NO_ROUNDS
  const [query, setQuery] = useState('')
  const [hit, setHit] = useState(0)
  const term = findOpen ? query.trim().toLocaleLowerCase() : ''
  const liveVersion = useLiveSearchVersion(actions.replies, Boolean(term))
  const matches = useMemo(() => {
    return term ? rounds.filter((round) =>
      round.prompt.toLocaleLowerCase().includes(term) || ((round.status === 'streaming' ? actions.replies.read(round.id) : undefined) ?? round.assistantText).toLocaleLowerCase().includes(term)
    ).map((round) => round.id).reverse() : []
  }, [term, rounds, liveVersion, actions.replies])
  const matchIndex = Math.min(hit, matches.length - 1)
  const currentMatch = matches[matchIndex]
  const seek = (direction: number) => {
    if (matches.length) setHit((matchIndex + direction + matches.length) % matches.length)
  }
  const identity = `web-ai:${summary.id}`
  const [initial] = useState(() => readingPosition(identity))
  const onRestore = useCallback((follow: boolean) => {
    following.current = follow
    setAway(!follow)
  }, [])
  const camera = useReadingPosition({
    identity, initial, ready: Boolean(character) && active, items: rounds, root, onRestore,
  })

  const goToLatest = useCallback(() => {
    const area = root.current
    following.current = true
    if (area) area.scrollTop = area.scrollHeight
    setAway(false)
  }, [])

  useLayoutEffect(() => {
    if (request.current !== followRequest) {
      request.current = followRequest
      camera.cancelRestore()
      goToLatest()
    } else if (active && !camera.restoring && following.current) goToLatest()
  }, [active, camera, followRequest, goToLatest, pending, rounds])

  useEffect(() => {
    if (!active || camera.restoring || !content.current || !root.current) return
    const resize = new ResizeObserver(() => {
      if (following.current) goToLatest()
    })
    resize.observe(content.current)
    resize.observe(root.current)
    return () => resize.disconnect()
  }, [active, camera.restoring, goToLatest])

  const positionedMatch = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (positionedMatch.current === currentMatch) return
    positionedMatch.current = currentMatch
    const area = root.current
    const item = area?.querySelector<HTMLElement>('[data-find-current="true"]')
    if (!area || !item || !currentMatch) return
    camera.cancelRestore()
    following.current = false
    area.scrollTop += item.getBoundingClientRect().top - area.getBoundingClientRect().top - 18
  }, [camera.cancelRestore, currentMatch])

  return (
    <div className="chats-transcript">
      {findOpen && <div className="chats-find" role="search" aria-label={actions.isZh ? '搜索对话' : 'Find in conversation'}>
        <Icon name="search" />
        <input type="search" ref={findInput} value={query}
          aria-label={actions.isZh ? '搜索消息和回复' : 'Search messages and replies'}
          placeholder={actions.isZh ? '搜索消息和回复' : 'Search messages and replies'}
          onChange={(event) => { setQuery(event.target.value); setHit(0) }}
          onKeyDown={(event) => {
            if (isImeComposing(event.nativeEvent)) return
            if (event.key === 'Escape' || event.key === 'Enter') {
              event.preventDefault()
              event.stopPropagation()
              if (event.key === 'Escape') onCloseFind()
              else seek(event.shiftKey ? -1 : 1)
            }
          }} />
        <span aria-live="polite">{!query.trim() ? '' : matches.length ? `${matchIndex + 1} / ${matches.length}` :
          (actions.isZh ? '无结果' : 'No results')}</span>
        <button type="button" className="chats-icon-btn" disabled={matches.length < 2} onClick={() => seek(-1)}
          aria-label={actions.isZh ? '上一个结果' : 'Previous result'}><Icon name="arrow-up" /></button>
        <button type="button" className="chats-icon-btn" disabled={matches.length < 2} onClick={() => seek(1)}
          aria-label={actions.isZh ? '下一个结果' : 'Next result'}><Icon name="arrow-down" /></button>
        <button type="button" className="chats-icon-btn" onClick={onCloseFind}
          aria-label={actions.isZh ? '关闭搜索' : 'Close search'}><Icon name="close" /></button>
      </div>}
      <div
        className="chats-stage-body chats-focus-scroll"
        ref={root}
        data-reading-key={identity}
        onScroll={(event) => {
          if (!active || camera.restoring) return
          const area = event.currentTarget
          const distance = area.scrollHeight - area.clientHeight - area.scrollTop
          following.current = distance < 32
          setAway(!following.current)
          camera.remember()
        }}
      >
        <div className="chats-transcript-content" ref={content}>
          {rounds.map((round, index) => (
            <Reply key={round.id} id={summary.id} name={summary.name} avatar={summary.avatar}
              index={index} round={round} highlighted={round.id === currentMatch} {...actions} />
          ))}
          {pending && <Reply id={summary.id} name={summary.name} avatar={summary.avatar}
            index={rounds.length} pending={pending} {...actions} />}
          {!rounds.length && !pending && (
            <div className="chats-thread-empty">
              <PortraitImage avatar={summary.avatar} className="chats-character-avatar" />
              <h3>{actions.isZh ? `与 ${summary.name} 对话` : `Chat with ${summary.name}`}</h3>
              {!unavailable && <p role="status">
                {character ? (actions.isZh ? '发送第一条消息' : 'Send your first message') :
                  (actions.isZh ? '正在加载会话…' : 'Loading conversation…')}
              </p>}
            </div>
          )}
        </div>
      </div>
      {away && (
        <button type="button" className="chats-toolbar-btn chats-jump-latest" onClick={goToLatest}>
          <Icon name="arrow-down" />{actions.isZh ? '回到最新消息' : 'Latest messages'}
        </button>
      )}
    </div>
  )
})

export const WebAiGridReply = Reply
