import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import type { ChatCharacter, ChatCharacterSummary, ChatProviderId, ChatRound, WebAiChatGroupView } from '../../../../shared/chats'
import { api } from '../../api'
import { MessageBubbleTail } from '../../chat/MessageBubbleTail'
import { formatMessageClock, formatMessageDateTime } from '../../message-time'
import { GroupMonogram } from '../GroupAvatar'
import { Icon } from '../Icon'
import { UserMessageAvatar } from '../MessageIdentity'
import { useMessengerProfile } from '../useMessenger'
import { WebAiRoundAttachment } from './WebAiRoundAttachment'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import { MessageDialog } from './WebAiOutbox'
import { WebAiGridReply, type WebAiOutgoingMessage } from './WebAiTranscript'

export function resolveGroupMembers(
  group: WebAiChatGroupView,
  characters: ChatCharacterSummary[],
): Array<{ id: string; name: string; providerId: ChatProviderId }> {
  const result: Array<{ id: string; name: string; providerId: ChatProviderId }> = []
  const seen = new Set<string>()
  for (const memberId of group.memberIds) {
    if (seen.has(memberId)) continue
    const direct = characters.find((c) => c.id === memberId)
    if (direct) {
      seen.add(memberId)
      result.push({ id: direct.id, name: direct.name, providerId: direct.providerId })
      continue
    }
    const sessionRef = group.sessions.find((s) => s.characterId === memberId)
    const conv = sessionRef ? group.conversations.find((c) => c.id === sessionRef.sessionId) : undefined
    if (conv) {
      seen.add(memberId)
      result.push({ id: memberId, name: conv.name, providerId: conv.providerId })
    }
  }
  if (!result.length) {
    for (const conv of group.conversations) {
      if (seen.has(conv.id)) continue
      seen.add(conv.id)
      result.push({ id: conv.id, name: conv.name, providerId: conv.providerId })
    }
  }
  return result
}

export function WebAiGroupAvatarCluster({
  group,
  characters,
  compact = false,
  className = '',
}: {
  group: WebAiChatGroupView
  characters: ChatCharacterSummary[]
  compact?: boolean
  className?: string
}) {
  const members = useMemo(() => resolveGroupMembers(group, characters), [group, characters])
  if (!members.length) {
    return <GroupMonogram id={group.id} name={group.name} className={`chats-group-symbol ${className}`.trim()} />
  }
  const visible = members.slice(0, 4)
  const overflow = members.length - visible.length
  const iconSize = compact ? 18 : 20
  return (
    <span
      className={`chats-group-avatar-cluster${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
      data-chats-group-avatars="true"
      aria-label={members.map((m) => m.name).join(', ')}
      title={members.map((m) => m.name).join(' · ')}
    >
      {visible.map((member) => (
        <span key={member.id} className="chats-group-avatar-chip" title={member.name}>
          <WebAiProviderAvatar providerId={member.providerId} size={iconSize} />
        </span>
      ))}
      {overflow > 0 && <span className="chats-group-avatar-more">+{overflow}</span>}
    </span>
  )
}

export function WebAiGroupEditor({ group, characters, isZh, onClose, onSave, onDelete }: {
  group?: WebAiChatGroupView
  characters: ChatCharacterSummary[]
  isZh: boolean
  onClose: () => void
  onSave: (group: WebAiChatGroupView) => void
  onDelete?: (id: string) => void | Promise<void>
}) {
  const [name, setName] = useState(group?.name ?? '')
  const [members, setMembers] = useState(group?.memberIds ?? [])
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState('')
  const eligible = [...characters, ...(group?.sessions ?? []).flatMap(({ characterId, sessionId }) => {
    if (characters.some(character => character.id === characterId)) return []
    const session = group?.conversations.find(item => item.id === sessionId)
    return session ? [{ ...session, id: characterId }] : []
  })]
  const needsMoreMembers = members.length < 2
  const canSave = Boolean(name.trim()) && !needsMoreMembers && !busy
  const save = async () => {
    if (!canSave) return
    setBusy(true)
    setError('')
    try {
      const updated = await api.call<WebAiChatGroupView>('chats.group-save', {
        name: name.trim(), memberIds: members,
        ...(group ? { id: group.id, expectedRevision: group.revision } : {}),
      })
      onSave(updated)
    } catch (cause) {
      setError((cause as Error).message)
      setBusy(false)
    }
  }
  const deleteGroup = async () => {
    if (!group || busy) return
    setBusy(true)
    setError('')
    try {
      await api.call('chats.group-delete', { id: group.id })
      await onDelete?.(group.id)
    } catch (cause) {
      setError((cause as Error).message)
      setBusy(false)
      setConfirmDelete(false)
    }
  }
  return <MessageDialog title={group ? (isZh ? '管理群组' : 'Manage group') : (isZh ? '新建群组' : 'New group')}
    subtitle={isZh ? '成员在各自的会话中接收你的消息。' : 'Members receive your messages in separate conversations.'}
    icon="organization" closeLabel={isZh ? '关闭' : 'Close'} onClose={() => { if (!busy) onClose() }} onSubmit={() => void save()}
    footer={<>
      <div className="chats-group-editor-footer-meta">
        <span>{isZh ? `已选 ${members.length} 位成员` : `${members.length} selected`}</span>
        {needsMoreMembers && (
          <span className="chats-group-min-hint" data-chats-group-min-hint="true">
            {isZh ? '请至少选择 2 位成员' : 'Select at least 2 members'}
          </span>
        )}
      </div>
      <div className="chats-group-editor-footer-actions">
        {group && !confirmDelete && (
          <button
            type="button"
            className="chats-toolbar-btn chats-danger-btn"
            data-chats-group-delete-trigger="true"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
          >
            <Icon name="trash" />
            <span>{isZh ? '删除群组' : 'Delete group'}</span>
          </button>
        )}
        <button className="chats-new-btn chats-primary-btn" type="submit" disabled={!canSave}>
          {group ? (isZh ? '保存' : 'Save group') : (isZh ? '创建群组' : 'Create group')}
        </button>
      </div>
    </>}>
    <div className="chats-batch-fields">
      <label className="chats-batch-entry">{isZh ? '群组名称' : 'Group name'}
        <input
          className="chats-group-name"
          type="text"
          maxLength={80}
          placeholder={isZh ? '例如：架构评审、代码对比…' : 'e.g. Architecture Review, Compare…'}
          value={name}
          onChange={event => setName(event.target.value)}
        />
      </label>
      <div className="chats-group-members" role="group" aria-label={isZh ? '群成员' : 'Group members'}>
        {eligible.map(character => <label key={character.id}>
          <input type="checkbox" checked={members.includes(character.id)} onChange={event => {
            const checked = event.currentTarget.checked
            setMembers(items => checked ? [...items, character.id] : items.filter(id => id !== character.id))
          }} />
          <WebAiProviderAvatar providerId={character.providerId} className="chats-character-avatar" />
          <strong>{character.name}</strong>
        </label>)}
      </div>
      {group && confirmDelete && (
        <div className="chats-group-delete-confirm" role="alert" data-chats-group-delete-confirm-box="true">
          <span>
            {isZh
              ? `确认删除群组「${group.name}」？成员各自的独立会话不会被删除。`
              : `Delete "${group.name}"? Individual member conversations stay intact.`}
          </span>
          <div className="chats-group-delete-confirm-actions">
            <button type="button" className="chats-toolbar-btn" disabled={busy} onClick={() => setConfirmDelete(false)}>
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button
              type="button"
              className="chats-toolbar-btn chats-danger-btn is-solid"
              data-chats-group-delete-confirm="true"
              disabled={busy}
              onClick={() => void deleteGroup()}
            >
              <Icon name="trash" />
              <span>{busy ? (isZh ? '删除中…' : 'Deleting…') : (isZh ? '确认删除' : 'Confirm delete')}</span>
            </button>
          </div>
        </div>
      )}
      {error && <p className="chats-group-editor-error" role="alert">{error}</p>}
    </div>
  </MessageDialog>
}

type ReplyActions = Pick<
  ComponentProps<typeof WebAiGridReply>,
  | 'replies'
  | 'isZh'
  | 'connected'
  | 'chromeConnected'
  | 'syncingChromeAuthFor'
  | 'onExpand'
  | 'onFork'
  | 'onCopy'
  | 'onRetry'
  | 'onImageClick'
  | 'onOpenOriginal'
  | 'onSyncChromeAuth'
  | 'onOpenAuth'
  | 'onOpenWebView'
>

type ActionsImage = ReplyActions['onImageClick']

function Outgoing({ message, isZh, saved }: {
  message: WebAiOutgoingMessage
  isZh: boolean
  saved?: {
    character: ChatCharacterSummary; round: ChatRound; isZh: boolean; onImageClick: ActionsImage
  }
}) {
  const profile = useMessengerProfile()
  const rawCreatedAt = saved?.round.createdAt
  const clockMs = rawCreatedAt ? new Date(rawCreatedAt).getTime() : NaN
  const hasClock = Number.isFinite(clockMs)
  return (
    <div className="chats-outgoing">
      <div className="chats-prompt-bubble" data-chats-group-prompt>
        <MessageBubbleTail />
        <div className="chats-bubble-heading is-outgoing">{isZh ? '我' : 'You'}</div>
        {message.prompt && <div className="chats-prompt-text">{message.prompt}</div>}
        {saved
          ? saved.round.attachments.map(file => (
              <WebAiRoundAttachment
                key={file.id}
                id={saved.character.id}
                roundId={saved.round.id}
                file={file}
                isZh={saved.isZh}
                onImageClick={saved.onImageClick}
              />
            ))
          : message.attachments.map(file => (
              <span className="attachment-pill" key={file.id}>
                <Icon name="attach" />
                {file.name}
              </span>
            ))}
        {hasClock && (
          <time
            className="chats-bubble-time"
            dateTime={new Date(clockMs).toISOString()}
            title={formatMessageDateTime(clockMs, true)}
          >
            {formatMessageClock(clockMs)}
          </time>
        )}
      </div>
      <span
        className="message-author-avatar chats-message-avatar is-outgoing"
        data-author-kind="operator"
        aria-label={isZh ? '我' : 'You'}
      >
        <UserMessageAvatar profile={profile} />
      </span>
    </div>
  )
}

export function WebAiGroupTranscript({ group, details, active, followRequest, pending, ...actions }: ReplyActions & {
  group: WebAiChatGroupView; details: Record<string, ChatCharacter>; active: boolean
  followRequest: number; pending?: WebAiOutgoingMessage
}) {
  const area = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const previousRequest = useRef(followRequest)
  const [away, setAway] = useState(false)
  const turns = useMemo(() => {
    const entries = new Map<string, { character: ChatCharacterSummary; round: ChatRound }[]>()
    for (const character of group.conversations) {
      for (const round of details[character.id]?.rounds ?? []) {
        if (!round.groupTurnId) continue
        const replies = entries.get(round.groupTurnId) ?? []
        replies.push({ character, round })
        entries.set(round.groupTurnId, replies)
      }
    }
    return [...entries].sort(([, left], [, right]) => left[0].round.createdAt.localeCompare(right[0].round.createdAt))
  }, [details, group.conversations])
  const loading = group.conversations.some(character => character.roundCount > 0 && !details[character.id])

  const latest = () => {
    following.current = true
    if (area.current) area.current.scrollTop = area.current.scrollHeight
    setAway(false)
  }
  useLayoutEffect(() => {
    if (previousRequest.current !== followRequest) {
      previousRequest.current = followRequest
      latest()
    } else if (active && following.current && area.current) area.current.scrollTop = area.current.scrollHeight
  }, [active, followRequest, pending, turns])

  useEffect(() => {
    if (!active || !content.current) return
    const resize = new ResizeObserver(() => {
      if (following.current && area.current) area.current.scrollTop = area.current.scrollHeight
    })
    resize.observe(content.current)
    return () => resize.disconnect()
  }, [active])

  return <div className="chats-transcript">
    <div className="chats-stage-body chats-focus-scroll" ref={area} onScroll={event => {
      const node = event.currentTarget
      following.current = node.scrollHeight - node.clientHeight - node.scrollTop < 80
      setAway(!following.current)
    }}>
      <div className="chats-transcript-content" ref={content}>
        {!turns.length && !pending && <div className="chats-thread-empty"><h3>{group.name}</h3>
          <p>{loading ? (actions.isZh ? '正在加载群聊…' : 'Loading conversation…') :
            (actions.isZh ? '发送第一条消息，成员将各自回复。' : 'Send a message to get individual replies from the members.')}</p>
        </div>}
        {turns.map(([id, replies], index) => <section className="chats-group-turn" key={id}>
          <Outgoing message={replies[0].round} isZh={actions.isZh} saved={{...replies[0],isZh:actions.isZh,onImageClick:actions.onImageClick}} />
          {replies.map(({ character, round }) => <WebAiGridReply key={round.id} id={character.id} index={index}
            name={character.name} providerId={character.providerId} round={round} inGroup {...actions} />)}
        </section>)}
        {pending && <div className="chats-group-turn"><Outgoing message={pending} isZh={actions.isZh} />
          <span className="chats-reply-status" role="status">{actions.isZh ? '正在发送…' : 'Sending…'}</span>
        </div>}
      </div>
    </div>
    {away && <button type="button" className="chats-toolbar-btn chats-jump-latest" onClick={latest}>
      <Icon name="arrow-down" />{actions.isZh ? '回到最新消息' : 'Latest messages'}
    </button>}
  </div>
}
