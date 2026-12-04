import { BotGroupAvatar } from './BotGroupAvatar'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import type { BoardTarget } from './useChatsBoard'

export function BoardTargetAvatar({ target }: { target: BoardTarget }) {
  if (target.kind === 'bot' && target.group) {
    return <BotGroupAvatar group={target.group} />
  }
  return (
    <WebAiProviderAvatar
      providerId={target.character?.providerId}
      className="chats-board-portrait"
    />
  )
}
