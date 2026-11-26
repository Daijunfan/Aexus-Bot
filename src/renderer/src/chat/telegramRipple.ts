import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';

const FADE_IN_DURATION_MS = 85;
const MIN_EXPAND_BEFORE_FADE_MS = 125;
const FADE_OUT_DURATION_MS = 350;
const DRAG_FADE_DURATION_MS = 130;
const KEYBOARD_HOLD_MS = 150;
const FAILSAFE_CLEANUP_MS = 10000;
const MAX_ACTIVE_WAVES = 3;
const EXPAND_EASING = 'cubic-bezier(0.16, 0.84, 0.44, 1)';
const FADE_EASING = 'cubic-bezier(0.25, 0.1, 0.25, 1)';

const reducedMotionMedia =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

function rippleMotionAllowed(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (document.hidden) return false;
  return !(reducedMotionMedia?.matches ?? false);
}

/** Analytical evaluation of CSS `ease-out` (cubic-bezier(0, 0, 0.58, 1)) to avoid forced style recalc. */
function easeOutProgress(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  let u = t;
  for (let i = 0; i < 4; i++) {
    const inv = 1 - u;
    const x = 1.74 * inv * u * u + u * u * u;
    const dx = 3.48 * u - 2.22 * u * u;
    if (Math.abs(dx) < 1e-5) break;
    u = Math.max(0, Math.min(1, u - (x - t) / dx));
  }
  return 3 * u * u - 2 * u * u * u;
}

function ensureRippleLayer(target: HTMLElement): HTMLSpanElement {
  let layer = target.querySelector<HTMLSpanElement>(':scope > .tg-ripple-layer');
  if (!layer) {
    layer = document.createElement('span');
    layer.className = 'tg-ripple-layer';
    layer.setAttribute('aria-hidden', 'true');
    target.prepend(layer);
  }
  return layer;
}

function pruneRippleLayer(layer: HTMLSpanElement) {
  if (layer.isConnected && layer.childElementCount === 0) {
    layer.remove();
  }
}

/**
 * Authentic Telegram-style whisper-soft water ripple:
 * 1) Gently blooms from the exact pointer coordinates with a feathered neutral veil.
 * 2) Scales expansion duration smoothly to element size so small chips feel crisp and wide rows flow gracefully.
 * 3) Dissolves from its exact current opacity while still gliding outward — zero hard ring, zero pop.
 */
export function spawnTelegramRipple(
  target: HTMLElement | null,
  origin?: { clientX: number; clientY: number; pointerId?: number },
): void {
  if (!target || !target.isConnected || !rippleMotionAllowed()) return;
  if (target.matches(':disabled') || target.getAttribute('aria-disabled') === 'true') return;

  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const width = target.offsetWidth || rect.width;
  const height = target.offsetHeight || rect.height;
  const scaleX = width ? rect.width / width : 1;
  const scaleY = height ? rect.height / height : 1;
  const x = origin ? Math.max(0, Math.min(width, (origin.clientX - rect.left) / scaleX)) : width / 2;
  const y = origin ? Math.max(0, Math.min(height, (origin.clientY - rect.top) / scaleY)) : height / 2;
  // Slightly wider radius keeps the feathered 82%..100% halo softly washing over corners
  const radius = Math.hypot(Math.max(x, width - x), Math.max(y, height - y)) * 1.18;
  const expandDuration = Math.round(Math.min(460, Math.max(290, radius * 1.45)));

  const layer = ensureRippleLayer(target);
  while (layer.childElementCount >= MAX_ACTIVE_WAVES) {
    layer.firstElementChild?.remove();
  }

  const wave = document.createElement('span');
  wave.className = 'tg-ripple-wave';
  wave.dataset.tgRipple = 'expanding';
  wave.style.left = `${x - radius}px`;
  wave.style.top = `${y - radius}px`;
  wave.style.width = `${radius * 2}px`;
  wave.style.height = `${radius * 2}px`;
  layer.append(wave);

  const startedAt = performance.now();
  const expandAnim = wave.animate(
    [{ transform: 'scale(0.14)' }, { transform: 'scale(1)' }],
    { duration: expandDuration, easing: EXPAND_EASING, fill: 'forwards' },
  );
  const fadeInAnim = wave.animate(
    [{ opacity: 0 }, { opacity: 1 }],
    { duration: FADE_IN_DURATION_MS, easing: 'ease-out', fill: 'forwards' },
  );

  let released = false;
  let destroyed = false;
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  let failsafeTimer: ReturnType<typeof setTimeout> | undefined;
  let fadeOutAnim: Animation | undefined;
  let sortObserver: MutationObserver | undefined;

  const cleanupListeners = () => {
    window.removeEventListener('pointerup', onPointerEnd, true);
    window.removeEventListener('pointercancel', onPointerEnd, true);
    window.removeEventListener('blur', onBlur);
    target.removeEventListener('pointerleave', onPointerLeave);
    sortObserver?.disconnect();
    sortObserver = undefined;
  };

  const destroyWave = () => {
    if (destroyed) return;
    destroyed = true;
    cleanupListeners();
    if (fadeTimer !== undefined) {
      clearTimeout(fadeTimer);
      fadeTimer = undefined;
    }
    if (failsafeTimer !== undefined) {
      clearTimeout(failsafeTimer);
      failsafeTimer = undefined;
    }
    expandAnim.cancel();
    fadeInAnim.cancel();
    fadeOutAnim?.cancel();
    wave.remove();
    pruneRippleLayer(layer);
  };

  const beginFade = (fast: boolean) => {
    if (destroyed || !wave.isConnected) {
      destroyWave();
      return;
    }
    wave.dataset.tgRipple = 'fading';
    const elapsed = performance.now() - startedAt;
    const t = elapsed / FADE_IN_DURATION_MS;
    const currentOpacity = t >= 1 ? 1 : Math.max(0.05, Math.min(1, easeOutProgress(t)));
    fadeInAnim.cancel();
    fadeOutAnim = wave.animate(
      [{ opacity: currentOpacity }, { opacity: 0 }],
      { duration: fast ? DRAG_FADE_DURATION_MS : FADE_OUT_DURATION_MS, easing: FADE_EASING, fill: 'forwards' },
    );
    fadeOutAnim.addEventListener('finish', destroyWave, { once: true });
    fadeOutAnim.addEventListener('cancel', destroyWave, { once: true });
  };

  const release = (fast = false) => {
    if (released || destroyed) return;
    released = true;
    cleanupListeners();
    if (fast) {
      beginFade(true);
      return;
    }
    const elapsed = performance.now() - startedAt;
    const delay = Math.max(0, MIN_EXPAND_BEFORE_FADE_MS - elapsed);
    if (delay <= 8) {
      beginFade(false);
    } else {
      fadeTimer = setTimeout(() => {
        fadeTimer = undefined;
        beginFade(false);
      }, delay);
    }
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (origin?.pointerId !== undefined && event.pointerId !== origin.pointerId) return;
    release(false);
  };

  const onPointerLeave = (event: PointerEvent) => {
    if (origin?.pointerId !== undefined && event.pointerId !== origin.pointerId) return;
    release(false);
  };

  const onBlur = () => release(true);

  failsafeTimer = setTimeout(destroyWave, FAILSAFE_CLEANUP_MS);

  if (origin) {
    window.addEventListener('pointerup', onPointerEnd, true);
    window.addEventListener('pointercancel', onPointerEnd, true);
    window.addEventListener('blur', onBlur);
    target.addEventListener('pointerleave', onPointerLeave);
    const sortRow = target.closest<HTMLElement>('[data-sort-key]');
    if (sortRow) {
      sortObserver = new MutationObserver(() => {
        if (sortRow.dataset.sortDragging === 'true') release(true);
      });
      sortObserver.observe(sortRow, { attributes: true, attributeFilter: ['data-sort-dragging'] });
    }
  } else {
    fadeTimer = setTimeout(() => {
      fadeTimer = undefined;
      release(false);
    }, KEYBOARD_HOLD_MS);
  }
}

export function handleTelegramRipplePointerDown(
  event: ReactPointerEvent<HTMLElement>,
  selector: string,
): void {
  if (event.button !== 0 || !event.isPrimary) return;
  const host = (event.target as Element | null)?.closest<HTMLElement>(selector);
  if (!host || !event.currentTarget.contains(host)) return;
  spawnTelegramRipple(host, {
    clientX: event.clientX,
    clientY: event.clientY,
    pointerId: event.pointerId,
  });
}

export function handleTelegramRippleClick(
  event: ReactMouseEvent<HTMLElement>,
  selector: string,
): void {
  // Pointer clicks already started their ripple on pointerdown; spawn centered ripple for keyboard activation.
  if (event.detail !== 0) return;
  const host = (event.target as Element | null)?.closest<HTMLElement>(selector);
  if (!host || !event.currentTarget.contains(host)) return;
  spawnTelegramRipple(host);
}
