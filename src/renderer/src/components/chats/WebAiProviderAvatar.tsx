import { memo } from 'react'
import type { AvatarKind } from '../../../../shared/office'
import { PortraitImage } from '../PortraitImage'
import type { ChatProviderId } from '../../../../shared/chats'
import { getProviderProfile } from '../../../../shared/chats-capabilities'

import aistudio from '../../assets/chat-providers/aistudio.png'
import chatgpt from '../../assets/chat-providers/chatgpt.svg'
import claude from '../../assets/chat-providers/claude.svg'
import deepseek from '../../assets/chat-providers/deepseek.svg'
import doubao from '../../assets/chat-providers/doubao.png'
import gemini from '../../assets/chat-providers/gemini.png'
import grok from '../../assets/chat-providers/grok.svg'
import kimi from '../../assets/chat-providers/kimi.png'
import perplexity from '../../assets/chat-providers/perplexity.png'
import qwen from '../../assets/chat-providers/qwen.png'

const providerIcons: Record<Exclude<ChatProviderId, 'fixture'>, string> = {
  aistudio, chatgpt, claude, claude_code: claude, deepseek, doubao, gemini, grok, kimi, perplexity, qwen,
}

type Props = {
  avatar?: AvatarKind
  providerId?: ChatProviderId
  state?: 'idle' | 'working'
  className?: string
  size?: number
}

export const WebAiProviderAvatar = memo(function WebAiProviderAvatar({
  avatar,
  providerId = 'fixture',
  state = 'idle',
  className = '',
  size,
}: Props) {
  if (avatar) return <PortraitImage avatar={avatar} className={className} />
  const profile = getProviderProfile(providerId)
  return (
    <span
      className={`web-ai-provider-avatar is-provider-${providerId}${state === 'working' ? ' is-working' : ''}${className ? ' ' + className : ''}`}
      data-provider-avatar={providerId}
      data-avatar-state={state}
      role="img"
      aria-label={profile.label}
      style={size ? { width: size, height: size } : undefined}
    >
      {providerId === 'fixture' ? (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="4" y="5" width="16" height="12" rx="3.5" fill="none" stroke="currentColor" strokeWidth="2" />
          <path d="M8.5 11h7M9 19.5l3-2.5 3 2.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" />
        </svg>
      ) : (
        <img src={providerIcons[providerId]} alt="" draggable={false} />
      )}
    </span>
  )
})
