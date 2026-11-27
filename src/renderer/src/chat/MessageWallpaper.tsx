import { memo } from 'react'
import type { MessageWallpaperSettings } from '../../../shared/message-wallpaper'

/**
 * Clean pure reading canvas + subtle frosted top/bottom backdrop.
 * Retires noisy scatter/sticker SVG backgrounds for high-SNR editorial reading.
 */
export const MessageWallpaper = memo(function MessageWallpaper({
  settings,
  dark = false,
}: {
  settings?: Partial<MessageWallpaperSettings>
  dark?: boolean
}) {
  return (
    <div
      className="message-wallpaper is-clean-canvas"
      aria-hidden="true"
      data-wallpaper-pattern="none"
      data-wallpaper-palette={settings?.palette ?? 'theme'}
      data-wallpaper-tone={dark ? 'dark' : 'light'}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        background: 'var(--bg-canvas, var(--surface-canvas, transparent))',
      }}
    >
      <div
        className="message-wallpaper-backdrop-top"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 64,
          background: dark
            ? 'linear-gradient(180deg, rgba(15, 23, 42, 0.28) 0%, transparent 100%)'
            : 'linear-gradient(180deg, rgba(255, 255, 255, 0.45) 0%, transparent 100%)',
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
        }}
      />
      <div
        className="message-wallpaper-backdrop-bottom"
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          height: 76,
          background: dark
            ? 'linear-gradient(0deg, rgba(15, 23, 42, 0.28) 0%, transparent 100%)'
            : 'linear-gradient(0deg, rgba(255, 255, 255, 0.45) 0%, transparent 100%)',
          backdropFilter: 'blur(8px)',
          WebkitBackdropFilter: 'blur(8px)',
        }}
      />
    </div>
  )
})
