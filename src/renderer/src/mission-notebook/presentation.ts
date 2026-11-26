import type { CSSProperties } from 'react';

/** Cover URLs never become CSS class names. All previews use the same crop. */
export function coverPresentation(cover?: string | null, position = 50, nativeImage = false) {
  const image = !!cover && /^(asset:|https?:\/\/|data:image\/)/i.test(cover);
  const preset = cover && /^[a-z]+(?:-[a-z]+)?$/.test(cover) ? cover : '';
  return {
    className: image ? 'cover-custom' : preset ? `cover-${preset}` : '',
    style: {
      backgroundPosition: `center ${Math.max(0, Math.min(100, position))}%`,
      '--cover-position': `${Math.max(0, Math.min(100, position))}%`,
      ...(image && !nativeImage ? { backgroundImage: `url(${JSON.stringify(cover)})` } : {}),
    } as CSSProperties,
  };
}

/** Shared viewport constraint for menus, selects and image pickers. */
export function surfacePosition(x: number, y: number, width: number, height: number,
  viewport: { width: number; height: number }, above?: number) {
  const margin = 8, maxWidth = Math.max(0, viewport.width - margin * 2);
  const maxHeight = Math.max(0, viewport.height - margin * 2);
  const w = Math.min(width, maxWidth), h = Math.min(height, maxHeight);
  const top = y + h > viewport.height - margin && above !== undefined && above >= h + margin ? above - h : y;
  return { left: Math.max(margin, Math.min(x, viewport.width - w - margin)),
    top: Math.max(margin, Math.min(top, viewport.height - h - margin)), width: w, maxWidth, maxHeight };
}

const HIDDEN_ANCESTOR_SELECTOR = '[hidden], [inert], [data-view-frozen="true"], [aria-hidden="true"]';
const FROZEN_SURFACE_ANCESTOR_SELECTOR = '[hidden], [inert], [data-view-frozen="true"]';
const INLINE_DISPLAY_NONE_RE = /(?:^|;)\s*display\s*:\s*none(?:\s*!important)?\s*(?:;|$)/i;
const INLINE_VISIBILITY_HIDDEN_RE = /(?:^|;)\s*visibility\s*:\s*(?:hidden|collapse)(?:\s*!important)?\s*(?:;|$)/i;

function isInlineStyleHidden(cur: Element): boolean {
  const inlineStyle = (cur as HTMLElement).style;
  if (inlineStyle) {
    if (
      inlineStyle.display === 'none' ||
      inlineStyle.visibility === 'hidden' ||
      inlineStyle.visibility === 'collapse'
    ) {
      return true;
    }
  }
  if (typeof cur.getAttribute === 'function') {
    const rawStyle = cur.getAttribute('style');
    if (rawStyle) {
      if (!inlineStyle?.display && INLINE_DISPLAY_NONE_RE.test(rawStyle)) return true;
      if (!inlineStyle?.visibility && INLINE_VISIBILITY_HIDDEN_RE.test(rawStyle)) return true;
    }
  }
  return false;
}

export function isHiddenByComputedStyle(el: Element): boolean {
  const canCompute = typeof getComputedStyle === 'function';
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (isInlineStyleHidden(cur)) return true;
    if (canCompute) {
      const style = getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
        return true;
      }
    }
  }
  return false;
}

function isHiddenOrFrozenSurfaceNode(el: Element, includeAriaHidden = false): boolean {
  const selector = includeAriaHidden ? HIDDEN_ANCESTOR_SELECTOR : FROZEN_SURFACE_ANCESTOR_SELECTOR;
  if (typeof el.closest === 'function' && el.closest(selector)) {
    return true;
  }
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const htmlEl = cur as HTMLElement & { inert?: boolean };
    if (Boolean(htmlEl.hidden) || htmlEl.inert === true) return true;
    if (typeof cur.hasAttribute === 'function' && (cur.hasAttribute('hidden') || cur.hasAttribute('inert'))) {
      return true;
    }
    if (htmlEl.dataset?.viewFrozen === 'true') return true;
    if (typeof cur.getAttribute === 'function') {
      if (cur.getAttribute('data-view-frozen') === 'true') return true;
      if (includeAriaHidden && cur.getAttribute('aria-hidden') === 'true') return true;
    }
  }
  return isHiddenByComputedStyle(el);
}

export function isVisibleOverlayElement(
  el: Element | null | undefined,
  exclude?: Element | null,
): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (exclude && (el === exclude || exclude.contains(el))) return false;
  if (typeof document !== 'undefined') {
    const pres = document.documentElement?.dataset?.presentation;
    if (pres && typeof el.closest === "function") {
      if (pres !== 'messages' && el.closest('.message-view')) return false;
      if (pres !== 'library' && el.closest('.library-view')) return false;
      if (
        pres !== 'plan' &&
        pres !== 'mission' &&
        (el.closest('.mission-workspace') || el.closest('#aexus-mission-portal'))
      ) {
        return false;
      }
    }
  }
  if (isHiddenOrFrozenSurfaceNode(el, true)) return false;
  return true;
}

export function queryVisibleOverlays(selector: string, exclude?: Element | null): HTMLElement[] {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return [];
  const out: HTMLElement[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    if (isVisibleOverlayElement(el, exclude)) out.push(el);
  }
  return out;
}

export function hasVisibleOverlay(selector: string, exclude?: Element | null): boolean {
  return queryVisibleOverlays(selector, exclude).length > 0;
}

export function isMissionSurfaceActive(el?: Element | null, activeProp?: boolean): boolean {
  if (activeProp === false) return false;
  if (typeof document === 'undefined') return true;
  const pres = document.documentElement?.dataset?.presentation;
  if (pres && pres !== 'plan' && pres !== 'mission') return false;
  if (el) {
    if (el.isConnected === false || isHiddenOrFrozenSurfaceNode(el)) return false;
    const scopedWorkspace = typeof el.closest === 'function' ? el.closest('.mission-workspace') : null;
    if (scopedWorkspace) return true;
  }
  const workspaces =
    typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll('.mission-workspace'))
      : typeof document.querySelector === 'function'
        ? [document.querySelector('.mission-workspace')].filter((v): v is Element => Boolean(v))
        : [];
  if (workspaces.length > 0) {
    return workspaces.some((ws) => ws.isConnected !== false && !isHiddenOrFrozenSurfaceNode(ws));
  }
  const portal =
    typeof document.getElementById === 'function'
      ? document.getElementById('aexus-mission-portal')
      : null;
  if (portal && (portal.isConnected === false || isHiddenOrFrozenSurfaceNode(portal))) {
    return false;
  }
  return true;
}

export function resolveMissionPortalRoot(anchor?: Element | null): HTMLElement {
  if (typeof document !== 'undefined') {
    const dedicated =
      typeof document.getElementById === 'function'
        ? document.getElementById('aexus-mission-portal')
        : null;
    if (dedicated) return dedicated;
  }
  if (anchor && typeof anchor.closest === 'function') {
    const scoped = anchor.closest('.mission-workspace') as HTMLElement | null;
    if (scoped) return scoped;
  }
  if (typeof document !== 'undefined') {
    const workspace =
      typeof document.querySelector === 'function'
        ? (document.querySelector('.mission-workspace') as HTMLElement | null)
        : null;
    return workspace ?? document.body;
  }
  return null as unknown as HTMLElement;
}
