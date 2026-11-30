import { memo, useContext, useEffect, useRef, useState } from 'react'
import { isAnimeAvatar, type AvatarKind } from '../../../shared/office'
import { AnimeCompanion } from '../office/AnimeCompanion'
import { CanvasMotion } from '../office/motion'
import { watchMessageAvatar } from './avatarVisibility'
import { useDisplayedAvatar } from './AvatarCatalog'
import { PortraitImage } from './PortraitImage'

export type MessageAvatarState = 'idle' | 'working' | 'responding' | 'attention'
export const useMessageAvatarMotion = (active = true) => active

export const MessageListAvatar = memo(function MessageListAvatar({
  avatar, color, state, className = '',
}: { avatar?: AvatarKind; color?: string; state: MessageAvatarState; continuous?: boolean; className?: string }) {
  const allowed = useContext(CanvasMotion)
  const root = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const [hovered, setHovered] = useState(false)
  const { avatar: kind } = useDisplayedAvatar(avatar, color)
  const wantsMotion = allowed && isAnimeAvatar(kind) && (hovered || state !== 'idle')
  useEffect(() => {
    if (!wantsMotion || !root.current) return
    return watchMessageAvatar(root.current, setVisible)
  }, [wantsMotion])
  const pose = state === 'working' ? 'work' : state === 'responding' || hovered ? 'greet' : 'idle'
  return <span ref={root} className={`message-list-avatar ${className}`} data-avatar-state={state} aria-hidden="true"
    onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
    <PortraitImage avatar={avatar} color={color} />
    {wantsMotion && visible && isAnimeAvatar(kind) && <AnimeCompanion id={kind} pose={pose} cropped />}
  </span>
})
