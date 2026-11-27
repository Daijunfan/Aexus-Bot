import { memo } from 'react'
import type { MessageWallpaperSettings } from '../../../shared/message-wallpaper'

/**
 * Clean pure reading canvas replacement for the retired Telegram sticker/gradient canvas.
 * Preserves prop signature for backward compatibility with settings & channel views.
 */
export const TelegramWallpaper = memo(function TelegramWallpaper({
  settings = {},
  dark = false,
  className = '',
}: {
  settings?: Partial<MessageWallpaperSettings>
  dark?: boolean
  className?: string
}) {
  return (
    <div
      className={'telegram-wallpaper is-clean-canvas ' + className}
      aria-hidden="true"
      data-wallpaper-pattern="none"
      data-wallpaper-palette={settings.palette ?? 'theme'}
      data-wallpaper-tone={dark ? 'dark' : 'light'}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        background: 'var(--bg-canvas, var(--surface-canvas, transparent))',
      }}
    />
  )
})
