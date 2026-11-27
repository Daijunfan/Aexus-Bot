import type { Accessory, AvatarKind } from '../../../shared/office'
import { BotAvatar } from '../components/BotAvatar'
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
 * Minimal compatibility stub delegating legacy Mascot consumers
 * (PortraitImage, AvatarPicker, MessageListAvatar) to geometric <BotAvatar />.
 */
export function Mascot({ kind = 'fireball', color, working = false, pose, compact = false }: Props) {
  const display = useDisplayedAvatar(kind, color)
  const status = pose === 'think' ? 'approval' : working ? 'thinking' : 'idle'
  return (
    <BotAvatar
      color={display.color}
      status={status}
      size={compact ? 'sm' : 'md'}
      className="mascot"
    />
  )
}
