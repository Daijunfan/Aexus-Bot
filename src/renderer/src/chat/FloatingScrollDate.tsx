import { useEffect, useRef, useState, type RefObject } from 'react';
import { translate as uiText } from '../i18n';
import { formatMessageDateHeading } from '../message-time';

/**
 * Native Telegram-style floating scroll-only date pill.
 * Tracks the topmost visible `.message-date` inside `scrollRef` in rAF
 * and fades out gracefully after scrolling pauses.
 */
export function FloatingScrollDate({
  scrollRef,
  active = true,
  className = '',
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  active?: boolean;
  className?: string;
}) {
  const [label, setLabel] = useState('');
  const [visible, setVisible] = useState(false);
  const rafRef = useRef(0);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastLabelRef = useRef('');
  const lastMetricsRef = useRef<{ top: number; width: number } | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !active) {
      if (hideTimerRef.current !== undefined) {
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = undefined;
      }
      setVisible(false);
      lastMetricsRef.current = null;
      return;
    }

    lastMetricsRef.current = { top: el.scrollTop, width: el.clientWidth };

    const update = () => {
      rafRef.current = 0;
      const container = scrollRef.current;
      if (!container) return;
      const top = container.scrollTop;
      const width = container.clientWidth;
      const prev = lastMetricsRef.current;
      lastMetricsRef.current = { top, width };
      // Ignore viewport resize reflows that clamp scrollTop without user scrolling.
      if (prev && Math.abs(prev.width - width) > 1) {
        setVisible(false);
        return;
      }
      if (prev && Math.abs(top - prev.top) < 6) {
        return;
      }
      const maxScroll = container.scrollHeight - container.clientHeight;
      if (top < 28 || maxScroll < 140) {
        setVisible(false);
        return;
      }
      const containerTop = container.getBoundingClientRect().top;
      const readInset = parseFloat(getComputedStyle(container).getPropertyValue('--message-read-inset')) || 84;
      const threshold = containerTop + Math.max(82, readInset);
      const markers = container.querySelectorAll<HTMLElement>('.message-date');
      let currentText = '';
      let inlineMarkerVisible = false;
      if (markers.length > 0) {
        let lo = 0;
        let hi = markers.length - 1;
        let firstAfter = markers.length;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (markers[mid].getBoundingClientRect().top > threshold) {
            firstAfter = mid;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        const lastBeforeIdx = firstAfter - 1;
        if (lastBeforeIdx >= 0) {
          const rect = markers[lastBeforeIdx].getBoundingClientRect();
          if (rect.top >= threshold - 12) inlineMarkerVisible = true;
          currentText = markers[lastBeforeIdx].textContent?.trim() ?? '';
        }
        if (!inlineMarkerVisible && firstAfter < markers.length) {
          const rect = markers[firstAfter].getBoundingClientRect();
          if (rect.top <= threshold + 44) inlineMarkerVisible = true;
        }
      }
      if (inlineMarkerVisible) {
        setVisible(false);
        return;
      }
      if (!currentText) {
        const datedItems = container.querySelectorAll<HTMLElement>('[data-chat-item][data-post-time]');
        if (datedItems.length > 0) {
          let lo = 0;
          let hi = datedItems.length - 1;
          let foundIdx = -1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (datedItems[mid].getBoundingClientRect().bottom > threshold - 12) {
              foundIdx = mid;
              hi = mid - 1;
            } else {
              lo = mid + 1;
            }
          }
          if (foundIdx >= 0) {
            const postTime = Number(datedItems[foundIdx].dataset.postTime);
            if (Number.isFinite(postTime) && postTime > 0) {
              currentText = uiText(formatMessageDateHeading(postTime));
            }
          }
        }
      }
      if (!currentText && markers.length > 0) {
        currentText = markers[0].textContent?.trim() ?? '';
      }
      if (!currentText) {
        setVisible(false);
        return;
      }
      if (currentText !== lastLabelRef.current) {
        lastLabelRef.current = currentText;
        setLabel(currentText);
      }
      setVisible(true);
      if (hideTimerRef.current !== undefined) clearTimeout(hideTimerRef.current);
      hideTimerRef.current = setTimeout(() => {
        hideTimerRef.current = undefined;
        setVisible(false);
      }, 1100);
    };

    const onScroll = () => {
      if (rafRef.current) return;
      rafRef.current = requestAnimationFrame(update);
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (hideTimerRef.current !== undefined) clearTimeout(hideTimerRef.current);
    };
  }, [scrollRef, active]);

  if (!label) return null;

  return (
    <div
      className={`floating-scroll-date${className ? ` ${className}` : ''}`}
      data-visible={visible ? 'true' : 'false'}
      aria-hidden="true"
    >
      <span className="floating-scroll-date-pill">
        <span key={label} className="floating-scroll-date-text">{label}</span>
      </span>
    </div>
  );
}
