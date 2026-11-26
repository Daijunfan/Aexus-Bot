import type { BotBinding, BotProvider } from '../../../shared/bot-workers'
import type { MessageAvatarState } from './MessageListAvatar'
import { GrokAvatar } from './GrokAvatar'
import { DotAvatar } from './DotAvatar'
import '../styles/group-avatar.css'

export function botProviderLabel(provider: BotProvider) {
  return provider === 'grok' ? 'Grok' : 'Dot'
}

export function botConversationSubtitle(bot: BotBinding) {
  const label = `${botProviderLabel(bot.provider)} · Worker`
  if (bot.kind !== 'group') return label
  return `${label} · Group`
}

export function BotAvatar({
  provider,
  bot,
  size,
  state = 'idle',
}: {
  provider: BotProvider
  bot?: BotBinding
  size?: number
  state?: MessageAvatarState
}) {
  return (
    <span
      className="bot-avatar"
      data-provider={provider}
      style={size ? { width: size, height: size } : undefined}
      aria-hidden="true"
    >
      {provider === 'grok' ? (
        <GrokAvatar
          shape={bot?.grokShape}
          color={bot?.grokColor}
          seed={bot?.remoteId}
          state={state === 'working' ? 'thinking' : state === 'responding' ? 'streaming' : 'idle'}
        />
      ) : (
        <DotAvatar state={state} />
      )}
    </span>
  )
}
