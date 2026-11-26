import { useDeferredValue, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ListTree, PanelRightClose } from 'lucide-react';
import type { JsonBlock } from '../../../../shared/mission-notebook/types';
import { plainText } from '../../../../shared/mission-notebook/model';
import { mt, useI18n } from '../i18nCatalog';
import { motionAllowed } from '../../chat/surfaceMotion';
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../../chat/telegramRipple';

type HeadingEntry = {
  id: string;
  level: number;
  text: string;
};

export const MAX_BLOCK_DEPTH = 64;

export function extractHeadings(blocks: JsonBlock[]): HeadingEntry[] {
  const result: HeadingEntry[] = [];
  const visited = new Set<string>();
  const visitedRefs = new WeakSet<object>();
  const visit = (items: JsonBlock[], depth: number) => {
    if (!Array.isArray(items) || depth >= MAX_BLOCK_DEPTH) return;
    for (const block of items) {
      if (!block || typeof block !== 'object') continue;
      if (visitedRefs.has(block)) continue;
      visitedRefs.add(block);
      if (typeof block.id === 'string' && block.id) {
        if (visited.has(block.id)) continue;
        visited.add(block.id);
      }
      if (block.type === 'heading' && block.id) {
        const level = Math.max(1, Math.min(3, Number(block.props?.level) || 1));
        const text = plainText(block.content).trim();
        if (text) result.push({ id: block.id, level, text });
      }
      if (Array.isArray(block.children) && block.children.length > 0) {
        visit(block.children, depth + 1);
      }
    }
  };
  visit(blocks, 0);
  return result;
}

export function computePageStats(blocks: JsonBlock[]): {
  words: number;
  characters: number;
  readingMinutes: number;
  blockCount: number;
} {
  let blockCount = 0;
  const textParts: string[] = [];
  const visited = new Set<string>();
  const visitedRefs = new WeakSet<object>();
  const countBlocks = (items: JsonBlock[], depth: number) => {
    if (!Array.isArray(items) || depth >= MAX_BLOCK_DEPTH) return;
    for (const b of items) {
      if (!b || typeof b !== 'object') continue;
      if (visitedRefs.has(b)) continue;
      visitedRefs.add(b);
      if (typeof b.id === 'string' && b.id) {
        if (visited.has(b.id)) continue;
        visited.add(b.id);
      }
      blockCount += 1;
      const ownText = plainText({ ...b, children: undefined });
      if (ownText) textParts.push(ownText);
      if (Array.isArray(b.children) && b.children.length > 0) {
        countBlocks(b.children, depth + 1);
      }
    }
  };
  countBlocks(blocks, 0);
  const raw = textParts.join(' ');
  const compact = raw.replace(/\s+/g, '');
  const cjkMatches = raw.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const latinWords = raw
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  const words = cjkCount + latinWords;
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(words / 240));
  return {
    words,
    characters: compact.length,
    readingMinutes,
    blockCount,
  };
}

export function DocumentOutlineRail({
  blocks,
  scrollContainer,
}: {
  blocks: JsonBlock[];
  scrollContainer: RefObject<HTMLDivElement | null>;
}) {
  useI18n();
  const deferredBlocks = useDeferredValue(blocks);
  const prevHeadingsRef = useRef<HeadingEntry[]>([]);
  const headings = useMemo(() => {
    const next = extractHeadings(deferredBlocks);
    const prev = prevHeadingsRef.current;
    if (
      next.length === prev.length &&
      next.every(
        (h, i) => h.id === prev[i].id && h.level === prev[i].level && h.text === prev[i].text,
      )
    ) {
      return prev;
    }
    prevHeadingsRef.current = next;
    return next;
  }, [deferredBlocks]);

  const headingIds = useMemo(() => headings.map((h) => h.id), [headings]);
  const headingIdsKey = headingIds.join('\u0001');

  const [activeId, setActiveId] = useState<string>('');
  const [pinnedOpen, setPinnedOpen] = useState(false);

  useEffect(() => {
    const ids = headingIdsKey ? headingIdsKey.split('\u0001') : [];
    if (ids.length < 2) return;
    const scroller = scrollContainer.current;
    if (!scroller) return;

    setActiveId((prev) => (prev && ids.includes(prev) ? prev : ids[0] || ''));

    let cancelled = false;
    let scrollRaf = 0;
    let bindTimer = 0;
    const elToId = new WeakMap<Element, string>();
    const observedById = new Map<string, HTMLElement>();
    // Passive document-space Y offsets captured exclusively from IntersectionObserverEntry (0 synchronous reflows)
    const docOffsetById = new Map<string, number>();
    const visibleIds = new Set<string>();

    const pickActiveFromOffsets = () => {
      if (cancelled) return;
      const scrollTop = scroller.scrollTop;
      const anchorY = scrollTop + 116;
      let candidate = '';
      for (const id of ids) {
        const y = docOffsetById.get(id);
        if (y === undefined) continue;
        if (y <= anchorY) {
          candidate = id;
        } else {
          break;
        }
      }
      if (!candidate) {
        for (const id of ids) {
          if (visibleIds.has(id)) {
            candidate = id;
            break;
          }
        }
      }
      if (!candidate) candidate = ids[0] || '';
      setActiveId((prev) => (prev === candidate ? prev : candidate));
    };

    const io =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver(
            (entries) => {
              if (cancelled) return;
              const scrollTop = scroller.scrollTop;
              for (const entry of entries) {
                const id = elToId.get(entry.target);
                if (!id) continue;
                const rootTop = entry.rootBounds ? entry.rootBounds.top : 0;
                const docY = entry.boundingClientRect.top - rootTop + scrollTop;
                docOffsetById.set(id, docY);
                if (entry.isIntersecting) visibleIds.add(id);
                else visibleIds.delete(id);
              }
              pickActiveFromOffsets();
            },
            {
              root: scroller,
              rootMargin: '0px 0px -60% 0px',
              threshold: [0, 1],
            },
          )
        : null;

    const bindTargets = () => {
      if (cancelled || !io) return;
      let missing = false;
      for (const id of ids) {
        const existing = observedById.get(id);
        if (existing && existing.isConnected) continue;
        if (existing) {
          io.unobserve(existing);
          observedById.delete(id);
        }
        const found = scroller.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
        if (found) {
          observedById.set(id, found);
          elToId.set(found, id);
          io.observe(found);
        } else {
          missing = true;
        }
      }
      if (missing && !bindTimer) {
        bindTimer = window.setTimeout(() => {
          bindTimer = 0;
          bindTargets();
        }, 280);
      }
    };

    bindTargets();

    const onScroll = () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        if (docOffsetById.size > 0) {
          pickActiveFromOffsets();
        } else {
          bindTargets();
        }
      });
    };

    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelled = true;
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      if (bindTimer) window.clearTimeout(bindTimer);
      io?.disconnect();
      scroller.removeEventListener('scroll', onScroll);
    };
  }, [headingIdsKey, scrollContainer]);

  if (headings.length < 2) return null;

  const jumpTo = (id: string) => {
    const scroller = scrollContainer.current;
    const el = scroller?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
    if (el) {
      setActiveId(id);
      el.scrollIntoView({ behavior: motionAllowed() ? 'smooth' : 'auto', block: 'start' });
      if (motionAllowed()) {
        el.dataset.outlineFlash = 'true';
        window.setTimeout(() => {
          if (el.isConnected && el.dataset.outlineFlash === 'true') {
            delete el.dataset.outlineFlash;
          }
        }, 1450);
      }
    }
  };

  return (
    <aside
      className={`mission-outline-rail ${pinnedOpen ? 'is-pinned' : ''}`}
      data-mission-outline="true"
      aria-label={mt('Page outline', '页面大纲')}
    >
      <div className="mission-outline-ticks" aria-hidden="true">
        {headings.map((h) => (
          <span
            key={h.id}
            className={`outline-tick level-${h.level} ${activeId === h.id ? 'active' : ''}`}
          />
        ))}
      </div>
      <div className="mission-outline-popover">
        <header className="mission-outline-header">
          <span>
            <ListTree size={13} />
            {mt('Outline', '页面目录')}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label={pinnedOpen ? mt('Unpin outline', '取消固定目录') : mt('Pin outline', '固定目录')}
            aria-pressed={pinnedOpen}
            onClick={() => setPinnedOpen((v) => !v)}
          >
            <PanelRightClose size={13} />
          </button>
        </header>
        <nav
          className="mission-outline-list"
          onPointerDownCapture={(e) => handleTelegramRipplePointerDown(e, '.mission-outline-item')}
          onClickCapture={(e) => handleTelegramRippleClick(e, '.mission-outline-item')}
        >
          {headings.map((h) => (
            <button
              key={h.id}
              type="button"
              className={`mission-outline-item level-${h.level} ${activeId === h.id ? 'active' : ''}`}
              style={{ paddingLeft: 8 + (h.level - 1) * 12 }}
              onClick={() => jumpTo(h.id)}
            >
              {h.text}
            </button>
          ))}
        </nav>
      </div>
    </aside>
  );
}
