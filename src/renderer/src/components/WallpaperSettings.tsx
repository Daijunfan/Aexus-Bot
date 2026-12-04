import { useState, type CSSProperties } from 'react'
import { DEFAULT_MESSAGE_WALLPAPER, WALLPAPER_PATTERNS, type MessageWallpaperSettings } from '../../../shared/message-wallpaper'
import { TELEGRAM_WALLPAPERS } from '../../../shared/telegram-wallpapers'
import { isDarkThemeId, readableThemeAccent, type ViewAppearance } from '../../../shared/preferences'
import { MessageWallpaper } from '../chat/MessageWallpaper'
import { translate as t } from '../i18n'
import { Icon } from './Icon'
import '../styles/wallpaper-settings.css'

const labels = {
  telegram: 'Telegram', daydream: 'Daydream', botanical: 'Botanical', cosmos: 'Cosmos',
  studio: 'Studio', geometric: 'Geometry', none: 'Pure gradient',
}
const patterns = ['none', ...WALLPAPER_PATTERNS.filter(pattern => pattern !== 'none')] as const
const defaultColors = ['#b2cee1']
const hex = /^#[0-9a-f]{6}$/i

export function WallpaperSettings({ value, appearance, onChange }: {
  value: MessageWallpaperSettings
  appearance: ViewAppearance
  onChange: (patch: Partial<MessageWallpaperSettings>, delay?: number) => void
}) {
  const theme = `theme-sample sample-${appearance.theme}`
  const style = {
    '--custom-theme-color': appearance.themeColor,
    '--custom-theme-accent': readableThemeAccent(appearance.themeColor),
  } as CSSProperties
  const dark = isDarkThemeId(appearance.theme)
  const palette = value.palette ?? 'theme'
  const colors = value.colors?.length ? value.colors : defaultColors
  const setColors = (next: string[]) => onChange({ palette: 'custom', colors: next })
  const swatchPalette = palette
  const swatchColors = palette === 'theme' ? undefined : value.colors

  return <section id="settings-wallpaper" className="wallpaper-settings settings-card" aria-labelledby="settings-wallpaper-title">
    <div className="settings-section-heading">
      <div className="settings-card-title-group">
        <span className="settings-card-icon" aria-hidden="true"><Icon name="symbol-misc" /></span>
        <div>
          <h3 id="settings-wallpaper-title">{t('Chat wallpaper')}</h3>
        </div>
      </div>
      <button type="button" className="settings-ghost-btn" onClick={() => onChange({ ...DEFAULT_MESSAGE_WALLPAPER, palette: 'theme', colors: defaultColors, rotation: 0 })}>
        {t('Reset wallpaper')}
      </button>
    </div>
    <div className="wallpaper-editor-grid">
      <div className={`wallpaper-preview ${theme}`} style={style} role="img" aria-label={t('Chat wallpaper preview')}>
        <MessageWallpaper settings={value} dark={dark} />
        <div className="wallpaper-preview-caption"><Icon name="eye" />{t('Live preview')}</div>
        <div className="wallpaper-preview-bubbles">
          <span>{t('The draft is ready.')}</span>
          <span>{t('I’ll take a look.')}</span>
        </div>
      </div>

      <div className="wallpaper-options">
        <h4>{t('Pattern collection')}</h4>
        <div className="wallpaper-patterns" role="group" aria-label={t('Pattern collection')}>
          {patterns.map(pattern => <button type="button" key={pattern} data-pattern-option={pattern}
            aria-pressed={value.pattern === pattern}
            onClick={() => onChange({ pattern, ...(pattern !== 'none' && value.opacity === 0 ? { opacity: DEFAULT_MESSAGE_WALLPAPER.opacity } : {}) })}>
            <span className={`wallpaper-swatch ${theme}`} style={style} aria-hidden="true">
              <MessageWallpaper settings={{ pattern, opacity: 38, density: 150, layout: value.layout, palette: swatchPalette, colors: swatchColors, rotation: value.rotation }} dark={dark} />
            </span>
            <span className="wallpaper-pattern-label">{t(labels[pattern])}{value.pattern === pattern && <Icon name="check" />}</span>
          </button>)}
        </div>

        <h4>{t('Wallpaper colors')}</h4>
        <div className="wallpaper-palettes wallpaper-primary-colors" role="group" aria-label={t('Wallpaper colors')}>
          <button type="button" data-wallpaper-palette-option="theme" aria-pressed={palette === 'theme'}
            onClick={() => onChange({ palette: 'theme' })}>
            <span className={`wallpaper-palette-swatch wallpaper-theme-swatch ${theme}`} style={style}><Icon name="color-mode" /></span>
            <span>{t('Use theme colors')}</span>{palette === 'theme' && <Icon name="check" />}
          </button>
          <button type="button" data-wallpaper-palette-option="custom" aria-pressed={palette === 'custom'}
            onClick={() => setColors(colors)}>
            <span className="wallpaper-palette-swatch"><MessageWallpaper settings={{ palette: 'custom', colors, rotation: value.rotation }} dark={dark} /></span>
            <span>{t('Custom wallpaper')}</span>{palette === 'custom' && <Icon name="check" />}
          </button>
        </div>
        {palette === 'custom' && <div className="wallpaper-custom">
          <div className="wallpaper-custom-colors" role="group" aria-label={t('Colors')}>
            {colors.map((color, index) => <CustomColor key={index} index={index} color={color} removable={colors.length > 1}
              onChange={next => setColors(colors.map((item, at) => at === index ? next : item))}
              onRemove={() => setColors(colors.filter((_, at) => at !== index))} />)}
          </div>
          {colors.length < 4 && <button type="button" className="wallpaper-color-add"
            onClick={() => setColors([...colors, defaultColors[0]])}><Icon name="add" />{t('Add color')}</button>}
          {colors.length > 1 && <label className="settings-range">
            <span>{t('Angle')}<output>{value.rotation ?? 0}°</output></span>
            <input name="wallpaper-rotation" aria-label={t('Angle')} type="range" min="0" max="360" step="1"
              style={{ '--range-pct': `${Math.round(((value.rotation ?? 0) / 360) * 100)}%` } as CSSProperties}
              value={value.rotation ?? 0} onChange={event => onChange({ rotation: Number(event.target.value) }, 180)} />
          </label>}
        </div>}
        <details className="wallpaper-imported">
          <summary>{t('Color presets')}</summary>
          <div className="wallpaper-palettes wallpaper-preset-grid" role="group" aria-label={t('Color presets')}>
            {TELEGRAM_WALLPAPERS.map(wallpaper => <button type="button" key={wallpaper.id} data-wallpaper-palette-option={wallpaper.id}
              aria-pressed={palette === wallpaper.id} onClick={() => onChange({ palette: wallpaper.id })}>
              <span className="wallpaper-palette-swatch"><MessageWallpaper settings={{ palette: wallpaper.id }} dark={dark} /></span>
              <span>{t(wallpaper.name)}</span>{palette === wallpaper.id && <Icon name="check" />}
            </button>)}
          </div>
        </details>
        {value.pattern !== 'none' && <details className="wallpaper-custom wallpaper-fine-tune">
          <summary>{t('Pattern arrangement')}</summary>
          {value.pattern !== 'telegram' && <div className="wallpaper-layouts" role="group" aria-label={t('Pattern arrangement')}>
            {(['ordered', 'scattered'] as const).map(layout => <button type="button" key={layout}
              data-wallpaper-layout-option={layout} aria-pressed={value.layout === layout} onClick={() => onChange({ layout })}>
              <Icon name={layout === 'ordered' ? 'layout' : 'symbol-misc'} />{t(layout === 'ordered' ? 'Ordered' : 'Scattered')}
            </button>)}
          </div>}
          <div className="wallpaper-adjustments">
            <label className="settings-range">
              <span>{t('Pattern density')}<output>{value.density}%</output></span>
              <input name="wallpaper-density" aria-label={t('Pattern density')} type="range" min="70" max="160" step="5"
                style={{ '--range-pct': `${Math.round(((value.density - 70) / 90) * 100)}%` } as CSSProperties}
                value={value.density} onChange={event => onChange({ density: Number(event.target.value) }, 180)} />
            </label>
            <label className="settings-range">
              <span>{t('Pattern opacity')}<output>{value.opacity}%</output></span>
              <input name="wallpaper-opacity" aria-label={t('Pattern opacity')} type="range" min="0" max="45" step="0.5"
                style={{ '--range-pct': `${Math.round((value.opacity / 45) * 100)}%` } as CSSProperties}
                value={value.opacity} onChange={event => onChange({ opacity: Number(event.target.value) }, 180)} />
            </label>
          </div>
        </details>}
      </div>
    </div>
  </section>
}

function CustomColor({ index, color, removable, onChange, onRemove }: {
  index: number; color: string; removable: boolean; onChange: (color: string) => void; onRemove: () => void
}) {
  const [draft, setDraft] = useState<string>()
  return <div className="wallpaper-color-row">
    <label className="wallpaper-color-chip" style={{ background: color }}>
      <input type="color" aria-label={t('Color {0}', [index + 1])} value={color}
        onChange={event => { setDraft(undefined); onChange(event.target.value) }} />
    </label>
    <input type="text" spellCheck={false} aria-label={t('Color {0} hex value', [index + 1])}
      value={draft ?? color.toUpperCase()} onChange={event => setDraft(event.target.value)}
      onBlur={() => {
        const text = draft?.trim()
        if (text && hex.test(text)) onChange(text.toLowerCase())
        setDraft(undefined)
      }}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() } }} />
    {removable && <button type="button" className="wallpaper-color-remove" aria-label={t('Remove color {0}', [index + 1])}
      onClick={onRemove}><Icon name="trash" /></button>}
  </div>
}
