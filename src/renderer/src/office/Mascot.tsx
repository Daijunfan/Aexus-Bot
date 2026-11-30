import type {CSSProperties} from 'react'
import { avatarTint, isAnimeAvatar, type Accessory, type AvatarKind } from '../../../shared/office'
import {isEngineerAvatar} from '../../../shared/engineer-avatars'
import { useDisplayedAvatar } from '../components/AvatarCatalog'
import {EngineerAvatarImage} from '../components/EngineerAvatarImage'
import {AnimeCompanion} from './AnimeCompanion'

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
 * Full-size companion preview, alongside the legacy portrait fallback.
 */
export function Mascot({ kind = 'fireball', color, working = false, pose, compact = false }: Props) {
  const display = useDisplayedAvatar(kind, color)
  if (isAnimeAvatar(display.avatar)) {
    return <AnimeCompanion id={display.avatar} pose={pose === 'sleep' ? 'sleep' : pose === 'wave' || pose === 'pickup' ? 'greet' : working || pose === 'type' || pose === 'think' ? 'work' : 'idle'} />
  }
  const portraitUrl = portraits[`../assets/pets/portraits/${display.avatar}.webp`]
  const status = pose === 'think' ? 'approval' : working ? 'thinking' : 'idle'
  const px = compact ? 28 : 36
  const accent = display.color || '#6366f1'
  if (isEngineerAvatar(display.avatar)) {
    return <span className="message-avatar portrait-image mascot" data-portrait={display.avatar} data-status={status}
      aria-hidden="true" style={{width:'100%',height:'100%',display:'grid',placeItems:'center'}}>
      <EngineerAvatarImage id={display.avatar}/>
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
