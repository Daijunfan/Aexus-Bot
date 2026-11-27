import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  dismissAmbientFeedback,
  dismissAmbientFeedbackByKey,
  dismissAmbientFeedbackForConversation,
  emitAmbientFeedback as emitBaseAmbientFeedback,
  subscribeAmbientFeedbackSnapshot,
  type AmbientFeedbackAction,
  type AmbientFeedbackInput,
  type AmbientFeedbackItem,
  type AmbientFeedbackSource,
  type AmbientFeedbackTone,
} from '../chat/ambientFeedback';
import { motionAllowed, playMessageMotion, springEase } from '../chat/surfaceMotion';
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../chat/telegramRipple';
import { api } from '../api';
import { translate as uiText, useI18n } from '../i18n';
import { Icon } from './Icon';

export type ExtendedAmbientFeedbackInput = AmbientFeedbackInput & {
  /** Shorthand undo callback automatically wired to the feedback pill's action button. */
  undo?: () => void | Promise<unknown>;
  /** Custom label for `undo` (or fallback label for `action`), defaults to translated `'Undo'`. */
  actionLabel?: string;
};

/**
 * Unified global toast & feedback emitter.
 * Supports `{ undo?: () => void, actionLabel?: string }` shorthand in addition to full `AmbientFeedbackInput`.
 */
export function emitAmbientFeedback(input: ExtendedAmbientFeedbackInput): number {
  const { undo, actionLabel, action, ...rest } = input;
  const resolvedAction: AmbientFeedbackAction | undefined = action
    ? { label: action.label || actionLabel || uiText('Undo'), onClick: action.onClick }
    : undo
      ? { label: actionLabel || uiText('Undo'), onClick: undo }
      : undefined;
  return emitBaseAmbientFeedback({
    ...rest,
    ...(resolvedAction ? { action: resolvedAction } : {}),
  });
}

export {
  dismissAmbientFeedback,
  dismissAmbientFeedbackByKey,
  dismissAmbientFeedbackForConversation,
  type AmbientFeedbackAction,
  type AmbientFeedbackInput,
  type AmbientFeedbackItem,
  type AmbientFeedbackSource,
  type AmbientFeedbackTone,
};

const EXIT_MS = 190;

function resolveActiveStage(): HTMLElement | null {
  const layout = document.querySelector<HTMLElement>('.office-layout');
  if (!layout) return null;
  const view = layout.dataset.activeView;
  if (view === 'library') {
    return (
      layout.querySelector<HTMLElement>('.library-view:not([hidden]) > .library-content') ??
      layout.querySelector<HTMLElement>('.library-view:not([hidden])')
    );
  }
  if (view === 'plan') {
    return (
      layout.querySelector<HTMLElement>('.mission-workspace:not([hidden]) .main-pane') ??
      layout.querySelector<HTMLElement>('.mission-workspace:not([hidden])')
    );
  }
  const msgStage = layout.querySelector<HTMLElement>('.message-view:not([hidden]) > .message-stage');
  if (msgStage && msgStage.getBoundingClientRect().width > 0) return msgStage;
  return layout.querySelector<HTMLElement>('.message-view:not([hidden])');
}

export function AmbientFeedbackIsland() {
  useI18n();
  const [item, setItem] = useState<AmbientFeedbackItem | null>(null);
  const [queueCount, setQueueCount] = useState(0);
  const [phase, setPhase] = useState<'enter' | 'exit'>('enter');
  const [hovered, setHovered] = useState(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const remainingRef = useRef(0);
  const startedAtRef = useRef(0);
  const activeIdRef = useRef(0);
  const prevRenderedIdRef = useRef<number | null>(null);

  const clearTimers = () => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    if (exitTimerRef.current !== undefined) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = undefined;
    }
  };

  useEffect(() => {
    return subscribeAmbientFeedbackSnapshot(({ item: next, queueCount: nextQueueCount }) => {
      setQueueCount(nextQueueCount);
      // Queue count update alone without changing the active notification should not reset timers.
      if (next && activeIdRef.current === next.id) {
        setItem(next);
        return;
      }
      clearTimers();
      if (!next) {
        activeIdRef.current = 0;
        setPhase('exit');
        exitTimerRef.current = setTimeout(() => {
          exitTimerRef.current = undefined;
          setItem(null);
        }, EXIT_MS);
        return;
      }
      activeIdRef.current = next.id;
      remainingRef.current = next.durationMs;
      startedAtRef.current = Date.now();
      setHovered(false);
      setPhase('enter');
      setItem(next);
    });
  }, []);

  useEffect(() => {
    if (!item || phase === 'exit' || hovered) return;
    const trackedId = item.id;
    startedAtRef.current = Date.now();
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      dismissAmbientFeedback(trackedId);
    }, remainingRef.current);
    return () => {
      if (timerRef.current !== undefined) {
        clearTimeout(timerRef.current);
        timerRef.current = undefined;
        if (activeIdRef.current === trackedId) {
          const elapsed = Date.now() - startedAtRef.current;
          remainingRef.current = Math.max(600, remainingRef.current - elapsed);
        }
      }
    };
  }, [item?.id, phase, hovered]);

  useEffect(() => () => clearTimers(), []);

  // Morphing GPU spring bump when replacing an already-mounted toast.
  useLayoutEffect(() => {
    const pill = pillRef.current;
    if (!item || !pill) {
      prevRenderedIdRef.current = null;
      return;
    }
    const prevId = prevRenderedIdRef.current;
    prevRenderedIdRef.current = item.id;
    if (prevId !== null && prevId !== item.id && motionAllowed()) {
      playMessageMotion(
        pill,
        [{ transform: 'scale(1.032)' }, { transform: 'scale(1)' }],
        170,
        undefined,
        springEase,
      );
    }
  }, [item?.id]);

  // Center relative to active content stage ONLY while item !== null (zero nav-time layout reads).
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!item || !host) return;

    let observedStage: HTMLElement | null = null;
    let rafId = 0;
    const ro = new ResizeObserver(() => updatePosition());

    function syncStageObserver(nextStage: HTMLElement | null) {
      if (observedStage === nextStage) return;
      if (observedStage) ro.unobserve(observedStage);
      observedStage = nextStage;
      if (observedStage) ro.observe(observedStage);
    }

    function updatePosition() {
      const currentHost = hostRef.current;
      if (!currentHost) return;
      const stage = resolveActiveStage();
      syncStageObserver(stage);
      if (!stage) {
        currentHost.style.removeProperty('left');
        currentHost.style.removeProperty('max-width');
        return;
      }
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0) return;
      const zoom =
        api.mode === 'web'
          ? parseFloat(document.documentElement.style.zoom || '1') || 1
          : 1;
      const center = (rect.left + rect.width / 2) / zoom;
      const maxWidth = Math.max(200, Math.min(520, rect.width / zoom - 28));
      currentHost.style.left = `${center}px`;
      currentHost.style.maxWidth = `${maxWidth}px`;
    }

    updatePosition();
    const layout = document.querySelector<HTMLElement>('.office-layout');
    if (layout) ro.observe(layout);
    const mo = layout
      ? new MutationObserver(() => {
          updatePosition();
          if (rafId) cancelAnimationFrame(rafId);
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            updatePosition();
          });
        })
      : null;
    if (layout && mo) {
      mo.observe(layout, { attributes: true, attributeFilter: ['data-active-view', 'class'] });
    }
    window.addEventListener('resize', updatePosition);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      mo?.disconnect();
      ro.disconnect();
      window.removeEventListener('resize', updatePosition);
    };
  }, [item?.id]);

  if (!item) return null;

  const isError = item.tone === 'error' || item.source === 'error';
  const liveRole = item.role ?? (isError ? 'alert' : 'status');
  const iconName =
    item.icon ??
    (item.tone === 'success'
      ? 'check'
      : item.tone === 'warning' || item.tone === 'error'
        ? 'warning'
        : 'info');

  const drawCheck = item.tone === 'success' && iconName === 'check';

  return (
    <div
      ref={hostRef}
      className="ambient-feedback-host"
      data-unified-toast-host="true"
      aria-live={liveRole === 'alert' ? 'assertive' : 'polite'}
      aria-atomic="true"
    >
      <div
        ref={pillRef}
        role={liveRole}
        className={`ambient-feedback-pill${item.source === 'error' ? ' app-error' : ''}`}
        data-tone={item.tone}
        data-toast-source={item.source}
        data-phase={phase}
        data-paused={hovered ? 'true' : 'false'}
        data-has-action={item.action ? 'true' : undefined}
        style={{ '--ambient-duration': `${item.durationMs}ms` } as React.CSSProperties}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocusCapture={() => setHovered(true)}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHovered(false);
        }}
        onPointerDownCapture={(e) => handleTelegramRipplePointerDown(e, '.ambient-feedback-action')}
        onClickCapture={(e) => handleTelegramRippleClick(e, '.ambient-feedback-action')}
      >
        <span className="ambient-feedback-icon" aria-hidden="true">
          {drawCheck ? (
            <svg
              key={item.id}
              className="ambient-check-svg"
              width="14"
              height="14"
              viewBox="0 0 14 14"
              fill="none"
            >
              <path
                d="M3 7.4L5.7 10.1L11 4.3"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <Icon name={iconName} />
          )}
        </span>
        <span className="ambient-feedback-copy">
          <strong>{item.label}</strong>
          {item.detail && <small>{item.detail}</small>}
        </span>
        {queueCount > 0 && (
          <span
            className="ambient-feedback-queue"
            data-toast-queue-count={queueCount}
            title={uiText('{0} more notifications queued', [queueCount])}
          >
            +{queueCount}
          </span>
        )}
        {item.action && (
          <button
            type="button"
            className="ambient-feedback-action"
            onClick={() => {
              const fn = item.action!.onClick;
              dismissAmbientFeedback(item.id);
              void fn();
            }}
          >
            {item.action.label}
          </button>
        )}
        <button
          type="button"
          className="ambient-feedback-close"
          aria-label={isError ? uiText('Dismiss error') : uiText('Dismiss notification')}
          onClick={() => dismissAmbientFeedback(item.id)}
        >
          <Icon name="close" />
        </button>
        <span key={item.id} className="ambient-feedback-progress" aria-hidden="true" />
      </div>
    </div>
  );
}
