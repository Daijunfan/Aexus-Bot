import { BotGroupAvatar } from './BotGroupAvatar'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import type { BoardTarget, BoardTargetStatus } from './useChatsBoard'

export function BoardTargetAvatar({
  target,
  status,
}: {
  target: BoardTarget
  status?: BoardTargetStatus
}) {
  if (target.kind === 'bot' && target.group) {
    // Scope Board card avatar strictly to this Board turn's status so unrelated background
    // bot activity never morphs a completed/idle card's Grok character into disembodied "•••" dots.
    const avatarState = status === 'sending' || status === 'streaming' ? 'responding' : 'idle'
    return <BotGroupAvatar group={target.group} state={avatarState} followLiveState={false} />
  }
  return (
    <WebAiProviderAvatar
      providerId={target.character?.providerId}
      className="chats-board-portrait"
    />
  )
}
