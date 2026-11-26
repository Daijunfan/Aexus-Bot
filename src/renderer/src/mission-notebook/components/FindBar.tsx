import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { revealContent } from '../../../../shared/mission-notebook/content/navigation';
import { IconButton } from '../ui';
import { mt, useI18n } from '../i18nCatalog';
import { useSurfaceMotion } from '../../chat/surfaceMotion';

export function FindBar({ onClose, pageId }: { onClose: () => void; pageId?: string }) {
  useI18n();
  const barRef = useSurfaceMotion<HTMLDivElement>('menu');
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [count, setCount] = useState(0);
  const ranges = useRef<Range[]>([]);
  const currentIndex = useRef(index);
  currentIndex.current = index;
  useEffect(() => {
    const css = CSS as any;
    const refresh = () => {
      ranges.current = [];
      const root =
        document.querySelector('.peek-scroll .bn-editor') ||
        document.querySelector('.page-scroll .bn-editor');
      const needle = query.toLocaleLowerCase();
      if (needle && root) {
        for (const block of root.querySelectorAll('.bn-inline-content')) {
          const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
          const nodes: { node: Node; start: number; end: number }[] = [];
          let text = '';
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const start = text.length;
            text += node.textContent || '';
            nodes.push({ node, start, end: text.length });
          }
          const lower = text.toLocaleLowerCase();
          let from = 0;
          for (let at = lower.indexOf(needle, from); at !== -1; at = lower.indexOf(needle, from)) {
            const matchLen = needle.length;
            const start = nodes.find((node) => node.start <= at && node.end > at);
            const end = nodes.find(
              (node) => node.start < at + matchLen && node.end >= at + matchLen,
            );
            if (start && end) {
              const range = document.createRange();
              range.setStart(start.node, Math.min(at - start.start, (start.node.textContent || '').length));
              range.setEnd(end.node, Math.min(at + matchLen - end.start, (end.node.textContent || '').length));
              ranges.current.push(range);
            }
            from = at + matchLen;
          }
        }
      }
      setCount(ranges.current.length);
      setIndex((current) => Math.min(current, Math.max(0, ranges.current.length - 1)));
      if (css.highlights) {
        const Highlight = (window as any).Highlight;
        css.highlights.set('search-results', new Highlight(...ranges.current));
        const active = ranges.current[Math.min(currentIndex.current, ranges.current.length - 1)];
        css.highlights.set('search-current', new Highlight(...(active ? [active] : [])));
      }
    };
    setIndex(0);
    refresh();
    let timer = 0;
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 120);
    });
    const content =
      document.querySelector('.peek-scroll .bn-editor') ||
      document.querySelector('.page-scroll .bn-editor') ||
      document.querySelector('.peek-scroll') ||
      document.querySelector('.page-scroll');
    if (content) observer.observe(content, { subtree: true, characterData: true, childList: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      css.highlights?.delete('search-results');
      css.highlights?.delete('search-current');
    };
  }, [query, pageId]);
  useEffect(() => {
    const range = ranges.current[index];
    if (range) {
      const host = range.startContainer.parentElement;
      if (host) {
        revealContent(host);
        host.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
      (CSS as any).highlights?.set('search-current', new (window as any).Highlight(range));
    }
  }, [index, count]);
  const step = (direction: number) => setIndex((i) => (count ? (i + direction + count) % count : 0));
  return (
    <div ref={barRef} className="find-bar">
      <input
        aria-label={mt('Find in page', '在页面中查找')}
        autoFocus
        placeholder={mt('Find in page…', '在页面中查找…')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <span>
        {count ? index + 1 : 0}/{count}
      </span>
      <IconButton label={mt('Previous match', '上一个匹配')} onClick={() => step(-1)}>
        <ChevronUp size={16} />
      </IconButton>
      <IconButton label={mt('Next match', '下一个匹配')} onClick={() => step(1)}>
        <ChevronDown size={16} />
      </IconButton>
      <IconButton label={mt('Close find', '关闭查找')} onClick={onClose}>
        <X size={16} />
      </IconButton>
    </div>
  );
}
