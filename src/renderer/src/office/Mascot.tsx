import type { CSSProperties } from 'react'
import type { Accessory, AvatarKind } from '../../../shared/office'
import { useDisplayedAvatar } from '../components/AvatarCatalog'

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
  const status = pose === 'think' ? 'approval' : working ? 'thinking' : 'idle'
  const px = compact ? 28 : 36
  const accent = display.color || '#6366f1'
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
