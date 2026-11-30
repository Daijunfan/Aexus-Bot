import { memo, type CSSProperties } from 'react'
import { DEFAULT_MESSAGE_WALLPAPER, type MessageWallpaperSettings } from '../../../shared/message-wallpaper'
import { TELEGRAM_WALLPAPERS } from '../../../shared/telegram-wallpapers'
import telegramTile from '../assets/telegram-document-pattern.svg?url'
import { WALLPAPER_FILLERS, WALLPAPER_MOTIFS, WALLPAPER_TILE_SIZE, wallpaperMarks, wallpaperSpeckles, type WallpaperPattern } from './wallpaper-patterns'

const tiles = new Map<string, string>()
const offsets = (value: number, margin: number) => [
  0,
  ...(value < margin ? [WALLPAPER_TILE_SIZE] : []),
  ...(value + margin > WALLPAPER_TILE_SIZE ? [-WALLPAPER_TILE_SIZE] : []),
]

function patternTile(pattern: WallpaperPattern, layout: MessageWallpaperSettings['layout']) {
  const key = pattern + ':' + layout
  const cached = tiles.get(key)
  if (cached) return cached
  const motifs = WALLPAPER_MOTIFS[pattern]
  const marks = wallpaperMarks(pattern, layout).flatMap(mark =>
    offsets(mark.x, mark.size * .72).flatMap(dx => offsets(mark.y, mark.size * .72).map(dy =>
      `<path d="${motifs[mark.motif][1]}" transform="translate(${mark.x + dx} ${mark.y + dy}) rotate(${mark.angle}) scale(${mark.size / 24}) translate(-12 -12)"/>`,
    )),
  )
  const speckles = wallpaperSpeckles(pattern, layout).map((point, index) =>
    `<path d="${WALLPAPER_FILLERS[index % WALLPAPER_FILLERS.length]}" opacity=".55" transform="translate(${point.x} ${point.y})"/>`,
  )
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WALLPAPER_TILE_SIZE}" height="${WALLPAPER_TILE_SIZE}"><g fill="none" stroke="white" stroke-width="1.35" stroke-linejoin="round" stroke-linecap="round">${marks.join('')}${speckles.join('')}</g></svg>`
  const url = 'data:image/svg+xml,' + encodeURIComponent(svg)
  tiles.set(key, url)
  return url
}

export function wallpaperColors(settings: Partial<MessageWallpaperSettings> | undefined, dark: boolean) {
  if (settings?.palette === 'custom') return settings.colors?.length ? settings.colors : ['#b2cee1']
  const preset = TELEGRAM_WALLPAPERS.find(entry => entry.id === settings?.palette)
  return preset?.colors ?? (settings?.pattern === 'telegram' ? TELEGRAM_WALLPAPERS[dark ? 1 : 0].colors : [])
}

export function wallpaperIsDark(colors: readonly string[], fallback: boolean) {
  if (!colors.length) return fallback
  const luminance = colors.map(color => {
    const rgb = Number.parseInt(color.slice(1), 16)
    return (.299 * ((rgb >> 16) & 255) + .587 * ((rgb >> 8) & 255) + .114 * (rgb & 255)) / 255
  })
  return luminance.reduce((sum, value) => sum + value, 0) / colors.length < .46
}

/** One static tile and one color layer are shared by Settings, Bots and News. */
export const MessageWallpaper = memo(function MessageWallpaper({
  settings,
  dark = false,
  className = '',
}: {
  settings?: Partial<MessageWallpaperSettings>
  dark?: boolean
  className?: string
}) {
  const { pattern, layout, density, opacity } = { ...DEFAULT_MESSAGE_WALLPAPER, ...settings }
  const colors = wallpaperColors(settings, dark)
  const isDark = wallpaperIsDark(colors, dark)
  const background = colors.length > 1 ? `linear-gradient(${(settings?.rotation ?? 0) + 135}deg, ${colors.join(', ')})` :
    colors[0] ?? 'var(--bg-elev, var(--surface-canvas))'
  const tile = pattern === 'none' || !opacity ? undefined : pattern === 'telegram' ? telegramTile : patternTile(pattern, layout)
  const size = (pattern === 'telegram' ? 430 : WALLPAPER_TILE_SIZE) * 100 / density
  return <div className={`message-wallpaper ${className}`} aria-hidden="true"
    data-wallpaper-pattern={pattern} data-wallpaper-layout={layout} data-wallpaper-density={density}
    data-wallpaper-opacity={opacity} data-wallpaper-palette={settings?.palette ?? 'theme'}
    data-wallpaper-tone={isDark ? 'dark' : 'light'} style={{ background }}>
    {tile && <span className="message-wallpaper-pattern" style={{
      opacity: opacity / 100,
      background: isDark ? '#f4f7ff' : '#25344e',
      maskImage: `url("${tile}")`,
      maskSize: `${size}px auto`,
    } as CSSProperties} />}
  </div>
})
