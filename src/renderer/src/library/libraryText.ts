import { api } from '../api';
import { interfaceLanguage, useI18n } from '../i18n';

/** Re-exported so Library components re-render when the interface language changes. */
export { useI18n };

/** Pick the English or Chinese literal for the current interface language. */
export function lt(en: string, zh: string): string {
  return interfaceLanguage() === 'zh-CN' ? zh : en;
}

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

/**
 * Format a byte count using binary units. `undefined`/invalid values render as
 * zero so overview cards never show "NaN".
 */
export function formatBytes(bytes?: number): string {
  const value = typeof bytes === 'number' && Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value < 1024) return `${Math.round(value)} ${lt('B', '字节')}`;

  let amount = value;
  let unit = 0;
  while (amount >= 1024 && unit < BYTE_UNITS.length - 1) {
    amount /= 1024;
    unit += 1;
  }

  const digits = amount >= 100 ? 0 : amount >= 10 ? 1 : 2;
  const rounded = Number(amount.toFixed(digits));
  return `${rounded} ${BYTE_UNITS[unit]}`;
}

/**
 * Format a millisecond timestamp relative to now. Chinese and English use the
 * same thresholds but different wording.
 */
export function formatRelativeTime(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return lt('Unknown', '未知');

  const elapsed = Date.now() - ms;
  if (elapsed < 60_000) return lt('Just now', '刚刚');

  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return lt(`${minutes} min ago`, `${minutes} 分钟前`);

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return lt(`${hours} hr ago`, `${hours} 小时前`);

  const days = Math.floor(hours / 24);
  if (days < 7) return lt(`${days} day${days === 1 ? '' : 's'} ago`, `${days} 天前`);

  const weeks = Math.floor(days / 7);
  if (weeks < 5) return lt(`${weeks} week${weeks === 1 ? '' : 's'} ago`, `${weeks} 周前`);

  const months = Math.floor(days / 30);
  if (months < 12) return lt(`${months} month${months === 1 ? '' : 's'} ago`, `${months} 个月前`);

  const years = Math.max(1, Math.floor(days / 365));
  return lt(`${years} year${years === 1 ? '' : 's'} ago`, `${years} 年前`);
}

/**
 * Build the URL used to preview a Study Reader asset. Relative workspace-rooted
 * paths keep their separators; every segment is percent-encoded individually.
 */
export function readerAssetUrl(workspace: string | undefined, assetPath: string): string {
  const encodedAsset = assetPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const query = workspace ? `?workspace=${encodeURIComponent(workspace)}` : '';
  return api.mode === 'web'
    ? `./api/reader-asset/${encodedAsset}${query}`
    : `agents-media://reader/${encodedAsset}${query}`;
}
