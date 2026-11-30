import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import type { ChatCharacter, ChatCharacterSummary, ChatRound, WebAiChatGroupView } from '../../../../shared/chats'
import { api } from '../../api'
import { Icon } from '../Icon'
import { PortraitImage } from '../PortraitImage'
import { MessageDialog } from './WebAiOutbox'
import { WebAiGridReply, type WebAiOutgoingMessage } from './WebAiTranscript'

export function WebAiGroupEditor({ group, characters, isZh, onClose, onSave }: {
  group?: WebAiChatGroupView; characters: ChatCharacterSummary[]; isZh: boolean
  onClose: () => void; onSave: (group: WebAiChatGroupView) => void
}) {
  const [name, setName] = useState(group?.name ?? '')
  const [members, setMembers] = useState(group?.memberIds ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const eligible = [...characters, ...(group?.sessions ?? []).flatMap(({ characterId, sessionId }) => {
    if (characters.some(character => character.id === characterId)) return []
    const session = group?.conversations.find(item => item.id === sessionId)
    return session ? [{ ...session, id: characterId }] : []
  })]
  const canSave = name.trim() && members.length >= 2 && !busy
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
  return <MessageDialog title={group ? (isZh ? '管理 Chats 群组' : 'Manage Chats group') : (isZh ? '新建 Chats 群组' : 'New Chats group')}
    subtitle={isZh ? '成员在各自的会话中接收你的消息。' : 'Members receive your messages in separate conversations.'}
    icon="organization" closeLabel={isZh ? '关闭' : 'Close'} onClose={() => { if (!busy) onClose() }} onSubmit={() => void save()}
    footer={<>
      <span>{isZh ? `已选 ${members.length} 位成员` : `${members.length} selected`}</span>
      <button className="chats-new-btn" type="submit" disabled={!canSave}>{group ? (isZh ? '保存' : 'Save group') : (isZh ? '创建群组' : 'Create group')}</button>
    </>}>
    <div className="chats-batch-fields">
      <label className="chats-batch-entry">{isZh ? '群组名称' : 'Group name'}
        <input className="chats-group-name" type="text" maxLength={80} value={name} onChange={event => setName(event.target.value)} />
      </label>
      <div className="chats-group-members" role="group" aria-label={isZh ? '群成员' : 'Group members'}>
        {eligible.map(character => <label key={character.id}>
          <input type="checkbox" checked={members.includes(character.id)} onChange={event => {
            const checked = event.currentTarget.checked
            setMembers(items => checked ? [...items, character.id] : items.filter(id => id !== character.id))
          }} />
          <PortraitImage avatar={character.avatar} className="chats-character-avatar" />
          <strong>{character.name}</strong>
        </label>)}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  </MessageDialog>
}

type ReplyActions = Pick<ComponentProps<typeof WebAiGridReply>, 'replies' | 'isZh' | 'connected' | 'onExpand' | 'onFork' | 'onCopy' | 'onRetry' | 'onImageClick'>

function Outgoing({ message }: { message: WebAiOutgoingMessage }) {
  return <div className="chats-outgoing"><div className="chats-prompt-bubble" data-chats-group-prompt>
    {message.prompt}
    {message.attachments.map(file => <span className="attachment-pill" key={file.id}><Icon name="attach" />{file.name}</span>)}
  </div></div>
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
          <Outgoing message={replies[0].round} />
          {replies.map(({ character, round }) => <WebAiGridReply key={round.id} id={character.id} index={index}
            name={character.name} avatar={character.avatar} round={round} inGroup {...actions} />)}
        </section>)}
        {pending && <div className="chats-group-turn"><Outgoing message={pending} />
          <span className="chats-reply-status" role="status">{actions.isZh ? '正在发送…' : 'Sending…'}</span>
        </div>}
      </div>
    </div>
    {away && <button type="button" className="chats-toolbar-btn chats-jump-latest" onClick={latest}>
      <Icon name="arrow-down" />{actions.isZh ? '回到最新消息' : 'Latest messages'}
    </button>}
  </div>
}
