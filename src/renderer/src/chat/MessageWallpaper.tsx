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

function parseHexRgb(color: string): [number, number, number] | null {
  const clean = color.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null
  const rgb = Number.parseInt(clean, 16)
  return [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255]
}

function colorLuminance(color: string): number {
  const parsed = parseHexRgb(color)
  if (!parsed) return 0.5
  const [r, g, b] = parsed
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255
}

/** Map light pastel wallpaper colors into deep, muted low-luminance dark tones so dark mode is never blinded. */
function adaptColorForDarkMode(color: string): string {
  const parsed = parseHexRgb(color)
  if (!parsed) return color
  const lum = colorLuminance(color)
  if (lum <= 0.28) return color
  // Blend the pastel hue into a deep charcoal base (#11141c) at ~18% tint to keep subtle personality without glare.
  const [r, g, b] = parsed
  const baseR = 17
  const baseG = 20
  const baseB = 28
  const mix = lum > 0.72 ? 0.16 : 0.22
  const nr = Math.round(baseR * (1 - mix) + r * mix)
  const ng = Math.round(baseG * (1 - mix) + g * mix)
  const nb = Math.round(baseB * (1 - mix) + b * mix)
  return '#' + [nr, ng, nb].map(v => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')
}

function detectDomDarkTheme(): boolean {
  if (typeof document === 'undefined') return false
  const root = document.documentElement
  if (root.dataset.shellTheme === 'dark') return true
  if (root.dataset.shellTheme === 'light') return false
  return ['default', 'black', 'space', 'midnight', 'sage'].includes(root.dataset.theme ?? '')
}

export function wallpaperColors(settings: Partial<MessageWallpaperSettings> | undefined, dark: boolean) {
  const palette = settings?.palette ?? 'theme'
  if (palette === 'theme') return []
  let raw: readonly string[]
  if (palette === 'custom') {
    raw = settings?.colors?.length ? settings.colors : ['#b2cee1']
  } else {
    const preset = TELEGRAM_WALLPAPERS.find(entry => entry.id === palette)
    raw = preset?.colors ?? []
  }
  if (!dark || !raw.length) return raw
  return raw.map(adaptColorForDarkMode)
}

export function wallpaperIsDark(colors: readonly string[], fallback: boolean) {
  if (!colors.length) return fallback
  const luminance = colors.map(colorLuminance)
  return luminance.reduce((sum, value) => sum + value, 0) / colors.length < .46
}

/** One static tile and one color layer are shared by Settings, Bots and News. */
export const MessageWallpaper = memo(function MessageWallpaper({
  settings,
  dark,
  className = '',
}: {
  settings?: Partial<MessageWallpaperSettings>
  dark?: boolean
  className?: string
}) {
  const effectiveDark = dark ?? detectDomDarkTheme()
  const { pattern, layout, density, opacity } = { ...DEFAULT_MESSAGE_WALLPAPER, ...settings }
  const colors = wallpaperColors(settings, effectiveDark)
  const isDark = wallpaperIsDark(colors, effectiveDark)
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
