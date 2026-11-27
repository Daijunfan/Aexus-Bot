import { colorThemes } from '../../../shared/mission-notebook/core/colorThemes';
import type { Page } from '../../../shared/mission-notebook/types';
import type { CSSProperties } from 'react';
import { createContext } from 'react';
import type { AppearanceColor, AppAppearance, ViewAppearance } from '../../../shared/mission-notebook/core/appearance';

import { palette, normalizePageColors, blockBackgrounds } from '../../../shared/mission-notebook/core/appearance';
import { iconColors } from '../../../shared/mission-notebook/core/icons';
export { palette } from '../../../shared/mission-notebook/core/appearance';
type Tone = 'light' | 'dark';
export const AppearanceTheme = createContext<Tone>('light');

const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const mix = (a: string, b: string, ratio: number) =>
  '#' +
  rgb(a)
    .map((n, i) =>
      Math.round(n * (1 - ratio) + rgb(b)[i] * ratio)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');
const luminance = (hex: string) =>
  rgb(hex)
    .map((n) => {
      const s = n / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
export function readableInk(hex: string) {
  const bg = luminance(hex), darkText = bg > 0.179;
  const ink = darkText ? '#37352f' : '#f0f0ef', text = luminance(ink);
  const contrast = (Math.max(bg, text) + 0.05) / (Math.min(bg, text) + 0.05);
  return contrast >= 4.5 ? ink : darkText ? '#000000' : '#ffffff';
}
function readableAccent(color: string, background: string) {
  const bg = luminance(background),
    target = bg > 0.179 ? '#111111' : '#ffffff';
  for (let i = 0; i <= 10; i++) {
    const candidate = mix(color, target, i / 10),
      l = luminance(candidate);
    if ((Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05) >= 4.5) return candidate;
  }
  return target;
}
export function appearanceColor(value: AppearanceColor | undefined, theme: Tone, text = false) {
  if (!value || value === 'default') return undefined;
  if (value.startsWith('#')) return value;
  const p = palette[value as keyof typeof palette];
  if (!p) return undefined;
  return text ? (theme === 'dark' ? p.darkInk : p.ink) : p[theme];
}
export function surfaceColors(surface: AppAppearance['surface'], theme: Tone) {
  const dark = theme === 'dark';
  if (surface === 'warm') return { bg: dark ? '#211e19' : '#fffcf5', sidebar: dark ? '#29251f' : '#f3eee4' };
  if (surface === 'cool') return { bg: dark ? '#191f26' : '#fcfdff', sidebar: dark ? '#212a35' : '#f0f4f8' };
  return { bg: dark ? '#191919' : '#ffffff', sidebar: dark ? '#202020' : '#f7f7f7' };
}
export function themeSurface(a: AppAppearance | null | undefined, theme: Tone) {
  const preset = colorThemes[a?.palette || 'classic'] || colorThemes.classic;
  const base = surfaceColors(a?.surface, theme);
  const bg = a?.surface && a.surface !== 'neutral' ? base.bg : preset[theme];
  const accent = appearanceColor(a?.accentColor, theme, true) || preset.accent;
  const sidebar = !a?.palette || a.palette === 'classic' ? base.sidebar : mix(bg, accent, theme === 'dark' ? .12 : .07);
  return { bg, sidebar, accent, companion: preset.companion };
}
function accentTokens(accent: string, background: string, ink: string) {
  return {
    '--blue': readableAccent(accent, background),
    '--blue-hover': mix(accent, ink, 0.15),
    '--accent-end': mix(accent, readableInk(accent) === '#ffffff' || readableInk(accent) === '#f0f0ef' ? '#000000' : '#ffffff', .08),
    '--accent-solid': accent,
    '--accent-contrast': readableInk(accent),
  };
}
export function contentColorStyle(theme: Tone): CSSProperties {
  const blockTokens = Object.fromEntries(
    Object.entries(blockBackgrounds).flatMap(([color, tones]) => [
      [`--content-${color}-text`, iconColors[color as keyof typeof iconColors][theme]],
      [`--content-${color}-background`, tones[theme]],
    ]),
  );
  return {
    ...blockTokens,
    '--sidebar': 'var(--bg-alt)',
    '--menu': 'var(--bg-elev)',
    '--app-canvas': 'var(--bg)',
    '--app-ink': 'var(--fg)',
    '--text': 'var(--fg)',
    '--muted': 'var(--fg-dim)',
    '--subtle': 'var(--fg-dim)',
    '--line': 'var(--border-soft)',
    '--strong-line': 'var(--border)',
    '--hover': 'color-mix(in srgb, var(--accent) 8%, var(--bg))',
    '--selected': 'color-mix(in srgb, var(--accent) 16%, var(--bg))',
    '--theme-accent': 'var(--accent)',
    '--theme-card': 'var(--bg-elev)',
    '--blue': 'var(--accent)',
    '--blue-hover': 'color-mix(in srgb, var(--accent) 85%, var(--fg))',
    '--accent-solid': 'var(--accent)',
    '--accent-contrast': 'var(--button-ink, #ffffff)',
    '--agent-canvas': 'var(--bg-elev)',
    '--agent-ink': 'var(--fg)',
    '--agent-muted': 'var(--fg-dim)',
    '--agent-link': 'var(--accent)',
    '--agent-soft': 'var(--bg-alt)',
    '--agent-line': 'var(--border-soft)',
    '--agent-strong-line': 'var(--border)',
  } as CSSProperties;
}
function hasCustomAppAppearance(a: AppAppearance | null | undefined): boolean {
  return Boolean(
    (a?.palette && a.palette !== 'classic') ||
      (a?.surface && a.surface !== 'neutral') ||
      (a?.accentColor && a.accentColor !== 'default'),
  );
}
export function appAppearanceStyle(a: AppAppearance | null | undefined, theme: Tone): Record<string, string> {
  if (!hasCustomAppAppearance(a) && (!a?.agentColor || a.agentColor === 'default')) {
    return contentColorStyle(theme) as Record<string, string>;
  }
  const { bg, sidebar, accent, companion } = themeSurface(a, theme),
    ink = theme === 'dark' ? '#d4d4d4' : '#37352f';
  const agent = appearanceColor(a?.agentColor, theme) || bg;
  return {
    ...(contentColorStyle(theme) as Record<string, string>),
    '--bg': bg,
    '--sidebar': sidebar,
    '--menu': theme === 'dark' ? mix(bg, '#ffffff', 0.04) : bg,
    '--app-canvas': bg,
    '--app-ink': ink,
    '--text': ink,
    '--muted': readableAccent(mix(ink, bg, .4), bg),
    '--subtle': mix(ink, bg, .22),
    '--line': mix(bg, ink, .10),
    '--strong-line': mix(bg, ink, .21),
    '--hover': mix(bg, accent, theme === 'dark' ? .14 : .06),
    '--selected': mix(bg, accent, theme === 'dark' ? .24 : .13),
    '--theme-accent': accent,
    '--theme-companion': companion,
    '--theme-wash': mix(bg, accent, theme === 'dark' ? .22 : .17),
    '--theme-wash-secondary': mix(bg, companion, theme === 'dark' ? .23 : .20),
    '--theme-card': theme === 'dark' ? mix(bg, '#ffffff', .035) : '#ffffff',
    '--theme-pattern': mix(bg, accent, theme === 'dark' ? .21 : .15),
    ...accentTokens(accent, bg, ink),
    '--agent-canvas': agent,
    '--agent-ink': readableInk(agent),
    '--agent-muted': readableAccent(mix(readableInk(agent), agent, 0.4), agent),
    '--agent-link': readableAccent(accent, agent),
    '--agent-soft': mix(agent, readableInk(agent), 0.05),
    '--agent-line': mix(agent, readableInk(agent), 0.14),
    '--agent-strong-line': mix(agent, readableInk(agent), 0.24),
  };
}
type PageColors = Pick<Partial<Page>, 'color' | 'textColor' | 'appearance'>;
export function pageAppearanceStyle(
  page: PageColors | undefined,
  theme: Tone,
  application?: AppAppearance | null,
): CSSProperties {
  const value = normalizePageColors(page || {});
  const color = appearanceColor(value.color, theme)!;
  const coverHeight = `${{ compact: 144, standard: 224, large: 320 }[value.appearance?.coverSize || 'standard']}px`;
  const customApp = hasCustomAppAppearance(application);
  const customInk = appearanceColor(value.textColor, theme, true);
  if (!customApp && !customInk) {
    return {
      '--page-color': color,
      '--page-color-ink': readableInk(color),
      '--page-canvas': 'var(--bg)',
      '--page-paper': 'var(--bg)',
      '--page-ink': 'var(--text)',
      '--page-muted': 'var(--muted)',
      '--page-cover-height': coverHeight,
      '--page-link': 'var(--blue)',
    } as CSSProperties;
  }
  const { bg: canvas, accent } = themeSurface(application, theme);
  const ink = customInk || readableInk(canvas);
  return {
    '--page-color': color,
    '--page-color-ink': readableInk(color),
    '--page-canvas': canvas,
    '--page-paper': canvas,
    '--page-ink': ink,
    '--page-muted': readableAccent(mix(ink, canvas, 0.4), canvas),
    '--page-cover-height': coverHeight,
    '--page-link': readableAccent(accent, canvas),
    ...accentTokens(accent, canvas, ink),
  } as CSSProperties;
}
export function viewAppearanceStyle(
  a: ViewAppearance | null | undefined,
  theme: Tone,
  application?: AppAppearance | null,
): CSSProperties {
  if (!a || Object.values(a).every((value) => !value || value === 'default')) return {};
  const accentValue = a.accentColor && a.accentColor !== 'default' ? a.accentColor : application?.accentColor;
  const bg = appearanceColor(a.backgroundColor, theme),
    accent = appearanceColor(accentValue, theme, true) || themeSurface(application, theme).accent;
  const rangeBg = accentValue?.startsWith('#')
    ? mix(bg || themeSurface(application, theme).bg, accent, 0.16)
    : appearanceColor(accentValue || 'blue', theme) || palette.blue[theme];
  return {
    ...(bg
      ? {
          '--view-bg': bg,
          '--bg': bg,
          '--text': readableInk(bg),
          '--subtle': mix(readableInk(bg), bg, 0.2),
          '--muted': mix(readableInk(bg), bg, 0.4),
          '--sidebar': mix(bg, readableInk(bg), 0.04),
          '--line': mix(bg, readableInk(bg), 0.12),
          '--strong-line': mix(bg, readableInk(bg), 0.22),
        }
      : {}),
    ...(accent
      ? {
          ...accentTokens(accent, bg || themeSurface(application, theme).bg, readableInk(bg || themeSurface(application, theme).bg)),
          '--view-range-bg': rangeBg,
          '--view-range-ink': readableAccent(accent, rangeBg),
        }
      : {}),
  } as CSSProperties;
}

export function recordAppearanceStyle(page: PageColors, theme: Tone, application?: AppAppearance | null): CSSProperties {
  const value = normalizePageColors(page);
  const color = appearanceColor(value.color, theme)!;
  const customApp = hasCustomAppAppearance(application);
  const customInk = appearanceColor(value.textColor, theme, true);
  if (!customApp && !customInk) {
    return {
      '--record-accent': value.color === 'white' ? 'var(--strong-line)' : color,
      '--record-accent-width': value.color === 'white' ? '1px' : '3px',
      '--view-card-bg': 'var(--theme-card, var(--menu))',
      '--view-card-ink': 'var(--text)',
      '--view-card-muted': 'var(--muted)',
    } as CSSProperties;
  }
  const surface = themeSurface(application, theme).bg;
  const bg = theme === 'dark' ? mix(surface, '#ffffff', .035) : '#ffffff';
  const ink = customInk || readableInk(bg),
    muted = readableAccent(mix(ink, bg, 0.4), bg);
  return {
    '--record-accent': value.color === 'white' ? 'var(--strong-line)' : color,
    '--record-accent-width': value.color === 'white' ? '1px' : '3px',
    '--view-card-bg': bg,
    '--view-card-ink': ink,
    '--view-card-muted': muted,
    '--bg': bg,
    '--text': ink,
    '--subtle': muted,
    '--muted': muted,
    '--line': mix(bg, ink, 0.12),
    '--strong-line': mix(bg, ink, 0.22),
  } as CSSProperties;
}
