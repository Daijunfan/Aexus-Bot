import { useContext } from 'react'
import { NativeBotAvatar, NativeBotDirectoryContext } from '../BotDirectory'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import { BotAvatar } from '../BotAvatar'
import '../../styles/group-avatar.css'

export function BotGroupAvatar({ group, large = false }: { group: ChatGroupView; large?: boolean }) {
  const directory = useContext(NativeBotDirectoryContext)
  const bot = group.bot!
  const native =
    bot.kind === 'group'
      ? directory.find(
          (item) =>
            item.provider === bot.provider &&
            (item.nativeId === bot.nativeId || item.messagingId === bot.remoteId),
        )
      : undefined
  return (
    <span className={`group-avatar bot-group-avatar ${large ? 'large' : ''}`} aria-hidden="true">
      {native ? <NativeBotAvatar item={native} items={directory} /> : <BotAvatar provider={bot.provider} bot={bot} />}
    </span>
  )
}
