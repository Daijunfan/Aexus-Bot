import {useContext, type CSSProperties} from 'react'
import { avatarTint, type Accessory, type AvatarKind } from '../../../shared/office'
import {GROK_BOT_AVATAR,isEngineerAvatar} from '../../../shared/engineer-avatars'
import { useDisplayedAvatar } from '../components/AvatarCatalog'
import {EngineerAvatarImage} from '../components/EngineerAvatarImage'
import {GrokAvatar} from '../components/GrokAvatar'
import {useMessageMotion} from '../chat/surfaceMotion'
import {CanvasMotion} from './motion'

const portraits = import.meta.glob<string>('../assets/pets/portraits/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
})

export type PetPose =
  | 'sleep'
  | 'type'
  | 'think'
  | 'wave'
  | 'pickup'
  | 'idle'
  | 'walk'
  | 'celebrate'
  | string

type Props = {
  compact?: boolean
  kind?: AvatarKind
  accessory?: Accessory
  color?: string
  working?: boolean
  pose?: PetPose
  gaze?: { x: number; y: number }
  subtle?: boolean
}

/**
 * Minimal compatibility stub for legacy Mascot consumers
 * (PortraitImage, AvatarPicker, MessageListAvatar).
 * Renders the geometric bot-avatar badge directly without importing BotAvatar
 * to keep the renderer module graph cycle-free.
 */
export function Mascot({ kind = 'fireball', color, working = false, pose, compact = false }: Props) {
  const display = useDisplayedAvatar(kind, color)
  const allowed = useContext(CanvasMotion)
  const animated = useMessageMotion(allowed && working)
  const portraitUrl = portraits[`../assets/pets/portraits/${display.avatar}.webp`]
  const status = pose === 'think' ? 'approval' : working ? 'thinking' : 'idle'
  const px = compact ? 28 : 36
  const accent = display.color || '#6366f1'
  if (isEngineerAvatar(display.avatar) || display.avatar === GROK_BOT_AVATAR) {
    return <span className="message-avatar portrait-image mascot" data-portrait={display.avatar} data-status={status}
      aria-hidden="true" style={{width:'100%',height:'100%',display:'grid',placeItems:'center'}}>
      {isEngineerAvatar(display.avatar) ? <EngineerAvatarImage id={display.avatar} animated={animated}/> : <GrokAvatar state={working?'working':'idle'}/>}
    </span>
  }
  if (portraitUrl) {
    return (
      <span
        className="message-avatar portrait-image mascot"
        data-portrait={display.avatar}
        data-status={status}
        aria-hidden="true"
        style={{ width: '100%', height: '100%', display: 'grid', placeItems: 'center' }}
      >
        <img
          src={portraitUrl}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          style={{ width: '100%', height: '100%', objectFit: 'contain', filter: avatarTint(display.avatar, display.color) }}
        />
      </span>
    )
  }
  return (
    <span
      className="bot-avatar mascot"
      data-status={status}
      aria-hidden="true"
      style={
        {
          '--bot-avatar-size': `${px}px`,
          '--bot-avatar-accent': accent,
        } as CSSProperties
      }
    >
      <span className="bot-avatar-ring" aria-hidden="true" />
      <span className="bot-avatar-core">
        <svg viewBox="0 0 24 24" width={Math.round(px * 0.56)} height={Math.round(px * 0.56)} aria-hidden="true">
          <circle cx="12" cy="12" r="5" fill="none" stroke="currentColor" strokeWidth="1.9" />
          <circle cx="12" cy="12" r="1.8" fill="currentColor" />
        </svg>
      </span>
    </span>
  )
}
