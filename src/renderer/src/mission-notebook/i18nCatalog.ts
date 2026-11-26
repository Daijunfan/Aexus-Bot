import { interfaceLanguage, useI18n } from '../i18n';

/** Mission workspace helper: pick the English or Simplified Chinese string. */
export function mt(en: string, zh: string): string {
  return interfaceLanguage() === 'zh-CN' ? zh : en;
}

export function isZh(): boolean {
  return interfaceLanguage() === 'zh-CN';
}

export function missionLocale(): string {
  return isZh() ? 'zh-CN' : 'en-US';
}

export { useI18n };
