import { parseHubEntityUri } from '../../hub-entity.ts';

export const MISSION_VALID_LINK_RE = /^(https?:|mailto:|asset:|aexus:|mission:|mininotion:|file:|#)/i;
export const MISSION_VALID_BOOKMARK_RE = /^(https?:\/\/|aexus:\/\/|(?:mission|mininotion):\/\/page\/)/i;

export function isSupportedMissionLink(href: string): boolean {
  return typeof href === 'string' && MISSION_VALID_LINK_RE.test(href.trim());
}

export function isSupportedBookmarkUrl(url: string): boolean {
  return typeof url === 'string' && MISSION_VALID_BOOKMARK_RE.test(url.trim());
}

export function isLocalMissionPageUrl(url: string): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (/^(?:mission|mininotion):\/\/page\//i.test(trimmed)) return true;
  const parsed = parseHubEntityUri(trimmed);
  return Boolean(parsed && parsed.kind === 'mission' && parsed.pageId);
}

export function pageLink(pageId: string, blockId?: string) {
  return `mininotion://page/${encodeURIComponent(pageId)}${blockId ? '#' + encodeURIComponent(blockId) : ''}`;
}

export function pageReference(value: string): { pageId: string; blockId?: string } {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (/^aexus:\/\//i.test(trimmed)) {
    const parsed = parseHubEntityUri(trimmed);
    if (parsed && parsed.kind === 'mission' && parsed.pageId) {
      return { pageId: parsed.pageId, ...(parsed.blockId ? { blockId: parsed.blockId } : {}) };
    }
  }
  const path = trimmed.replace(/^(?:mission|mininotion):\/\/page\//i, '');
  const [pageId, blockId] = path.split('#', 2);
  return { pageId: decodeURIComponent(pageId), ...(blockId ? { blockId: decodeURIComponent(blockId) } : {}) };
}
