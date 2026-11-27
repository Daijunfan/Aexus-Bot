import { memo } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowRight,
  Moon,
  Pause,
  Play,
  Presentation,
  Sun,
  X,
} from 'lucide-react';
import { interfaceLanguage } from '../../i18n';
import { cardExcerpt, cardPage } from '../mindmapLayout';
import {
  buildReaderAssetUrl,
  libraryPortalRoot,
  parseNotionNote,
  topicSymbolEmoji,
} from '../studyHelpers';

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export interface PitchSlide {
  id: string;
  kind: 'cover' | 'topic';
  card?: any;
  title: string;
  subtitle?: string;
  breadcrumb: string[];
  accent: string;
  children: any[];
}

export function buildPitchSlides(params: {
  studySet: any | null;
  cards: any[];
  cardById: Map<string, any>;
  pitchRootId: string | null;
  colorHex: (color?: string) => string;
  themePalette: readonly string[];
}): PitchSlide[] {
  const { studySet, cards, cardById, pitchRootId, colorHex, themePalette } = params;
  if (!studySet) return [];
  const childrenMap = new Map<string, any[]>();
  const roots: any[] = [];
  for (const c of cards) {
    if (c.parentId && cardById.has(c.parentId)) {
      const arr = childrenMap.get(String(c.parentId)) || [];
      arr.push(c);
      childrenMap.set(String(c.parentId), arr);
    } else {
      roots.push(c);
    }
  }
  const slides: PitchSlide[] = [];
  const startNodes = pitchRootId && cardById.has(pitchRootId) ? [cardById.get(pitchRootId)] : roots;

  if (!pitchRootId) {
    slides.push({
      id: '__cover__',
      kind: 'cover',
      title: String(studySet.title || lt('Mind Map Presentation', '思维导图演示')),
      subtitle:
        typeof studySet.description === 'string' && studySet.description.trim()
          ? studySet.description.trim()
          : lt(
              `${cards.length} knowledge cards · ${roots.length} core branches`,
              `${cards.length} 张知识卡片 · ${roots.length} 个核心主题`,
            ),
      breadcrumb: [lt('Pitch Deck', '演示封面')],
      accent: themePalette[0] || '#3b82f6',
      children: roots,
    });
  }

  const visited = new Set<string>();
  const walk = (node: any, trail: string[]) => {
    const nid = String(node.id);
    if (visited.has(nid)) return;
    visited.add(nid);
    const kids = childrenMap.get(nid) || [];
    const title = String(node.title || lt('Untitled', '未命名'));
    const hasBody = Boolean(cardExcerpt(node, 400) || node.note || node.image);
    if (kids.length > 0 || trail.length === 0 || hasBody) {
      slides.push({
        id: nid,
        kind: 'topic',
        card: node,
        title,
        breadcrumb: trail,
        accent: colorHex(node.color),
        children: kids,
      });
    }
    for (const child of kids) {
      walk(child, [...trail, title]);
    }
  };
  for (const r of startNodes) {
    if (r) walk(r, []);
  }
  return slides;
}

export interface MindMapSpotlightHudProps {
  safeSpotlightIndex: number;
  totalSteps: number;
  currentCard: any;
  autoPlay: boolean;
  syncSource: boolean;
  colorHex: (color?: string) => string;
  onPrev: () => void;
  onToggleAutoPlay: () => void;
  onNext: () => void;
  onToggleSyncSource: (checked: boolean) => void;
  onClose: () => void;
}

export const MindMapSpotlightHud = memo(function MindMapSpotlightHud({
  safeSpotlightIndex,
  totalSteps,
  currentCard,
  autoPlay,
  syncSource,
  colorHex,
  onPrev,
  onToggleAutoPlay,
  onNext,
  onToggleSyncSource,
  onClose,
}: MindMapSpotlightHudProps) {
  return (
    <div
      className="mn-spotlight-hud"
      data-spotlight-hud="true"
      role="region"
      aria-label={lt('Spotlight Tour Controls', '画布聚光巡航控制舱')}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="mn-spotlight-step" data-spotlight-progress="true">
        {safeSpotlightIndex + 1} / {totalSteps}
      </span>
      <span
        className="mn-spotlight-dot"
        style={{ background: colorHex(currentCard.color) }}
        aria-hidden="true"
      />
      <strong className="mn-spotlight-title" title={currentCard.title || ''}>
        {currentCard.title || cardExcerpt(currentCard, 42) || lt('Untitled', '未命名')}
      </strong>
      {cardPage(currentCard) !== null && (
        <span className="mn-spotlight-page-pill">P.{cardPage(currentCard)}</span>
      )}
      <div className="mn-spotlight-nav">
        <button
          type="button"
          className="mn-spotlight-btn"
          data-spotlight-prev="true"
          disabled={safeSpotlightIndex <= 0}
          title={lt('Previous branch (←)', '上一站 (←)')}
          aria-label={lt('Previous branch', '上一站')}
          onClick={onPrev}
        >
          <ArrowLeft size={13} />
        </button>
        <button
          type="button"
          className={`mn-spotlight-btn${autoPlay ? ' is-playing' : ''}`}
          data-spotlight-autoplay="true"
          aria-pressed={autoPlay}
          title={
            autoPlay
              ? lt('Pause auto-cruise (P)', '暂停自动巡航 (P)')
              : lt('Auto-cruise branches (P)', '自动巡航播放 (P)')
          }
          aria-label={lt('Auto-cruise', '自动巡航')}
          onClick={onToggleAutoPlay}
        >
          {autoPlay ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button
          type="button"
          className="mn-spotlight-btn"
          data-spotlight-next="true"
          disabled={safeSpotlightIndex >= totalSteps - 1}
          title={lt('Next branch (→ / Space)', '下一站 (→ / 空格)')}
          aria-label={lt('Next branch', '下一站')}
          onClick={onNext}
        >
          <ArrowRight size={13} />
        </button>
      </div>
      <label
        className={`mn-spotlight-sync${syncSource ? ' is-on' : ''}`}
        title={lt(
          'Automatically scroll & highlight left PDF evidence on each tour stop',
          '巡航飞抵带页码溯源的节点时，左侧 PDF 自动平滑滚动并脉冲高亮对应段落',
        )}
      >
        <input
          type="checkbox"
          data-spotlight-sync-toggle="true"
          checked={syncSource}
          onChange={(e) => onToggleSyncSource(e.target.checked)}
        />
        <span>{lt('Sync Source', '同步定位原文')}</span>
      </label>
      <button
        type="button"
        className="mn-spotlight-btn is-close"
        data-spotlight-close="true"
        title={lt('Exit Spotlight Tour (Esc)', '退出聚光巡航 (Esc)')}
        aria-label={lt('Exit Spotlight Tour', '退出聚光巡航')}
        onClick={onClose}
      >
        <X size={13} />
      </button>
    </div>
  );
});

export interface MindMapPitchOverlayProps {
  active: boolean;
  open: boolean;
  workspace?: string;
  studySetTitle?: string;
  slides: PitchSlide[];
  pitchIndex: number;
  pitchDark: boolean;
  portalAnchorEl: HTMLElement | null;
  colorHex: (color?: string) => string;
  onToggleTheme: () => void;
  onClose: () => void;
  onSelectIndex: (index: number) => void;
  onPrev: () => void;
  onNext: () => void;
}

export const MindMapPitchOverlay = memo(function MindMapPitchOverlay({
  active,
  open,
  workspace,
  studySetTitle,
  slides,
  pitchIndex,
  pitchDark,
  portalAnchorEl,
  colorHex,
  onToggleTheme,
  onClose,
  onSelectIndex,
  onPrev,
  onNext,
}: MindMapPitchOverlayProps) {
  if (!active || !open || slides.length === 0 || typeof document === 'undefined') {
    return null;
  }

  const safeIdx = Math.min(pitchIndex, slides.length - 1);
  const slide = slides[safeIdx];
  const progress = Math.round(((safeIdx + 1) / slides.length) * 100);
  const slideExcerpt = slide.card ? cardExcerpt(slide.card, 420) : '';
  const slideParsed = slide.card ? parseNotionNote(slide.card.note) : null;
  const slideImg =
    slide.card?.image && typeof slide.card?.imageAsset === 'string' && slide.card.imageAsset
      ? buildReaderAssetUrl(workspace, slide.card.imageAsset, slide.card.updatedAt)
      : '';

  return createPortal(
    <div
      className={`mn-pitch-overlay${pitchDark ? ' is-theater' : ' is-keynote'}`}
      data-mindmap-pitch-overlay="true"
      role="dialog"
      aria-modal="true"
      aria-label={lt('Mind Map Pitch Presentation', '思维导图演说模式')}
      style={{ ['--pitch-accent' as string]: slide.accent }}
    >
      <header className="mn-pitch-topbar">
        <div className="mn-pitch-brand">
          <Presentation size={15} />
          <strong>{studySetTitle || lt('Pitch Mode', '演说模式')}</strong>
          <span className="mn-pitch-counter" data-pitch-counter="true">
            {safeIdx + 1} / {slides.length}
          </span>
        </div>
        <div className="mn-pitch-actions">
          <button
            type="button"
            className="mn-pitch-tool"
            onClick={onToggleTheme}
            title={
              pitchDark
                ? lt('Switch to Light Keynote', '切换浅色简约主题')
                : lt('Switch to Dark Theater', '切换暗夜剧场主题')
            }
          >
            {pitchDark ? <Sun size={14} /> : <Moon size={14} />}
            <span>{pitchDark ? lt('Keynote', '浅色') : lt('Theater', '暗夜')}</span>
          </button>
          <button
            type="button"
            className="mn-pitch-tool is-close"
            data-pitch-close="true"
            onClick={onClose}
          >
            <X size={14} />
            <span>{lt('Exit (Esc)', '退出 (Esc)')}</span>
          </button>
        </div>
      </header>

      <main className="mn-pitch-stage" key={`${slide.id}-${safeIdx}`}>
        {slide.breadcrumb.length > 0 && (
          <div className="mn-pitch-crumb">{slide.breadcrumb.join('  ›  ')}</div>
        )}
        <h1 className="mn-pitch-title">
          {slide.card && topicSymbolEmoji(slide.card?.mindmap?.symbol) && (
            <span className="mn-pitch-symbol">{topicSymbolEmoji(slide.card?.mindmap?.symbol)}</span>
          )}
          <span>{slide.title}</span>
        </h1>
        {slide.subtitle && <p className="mn-pitch-subtitle">{slide.subtitle}</p>}
        {slideExcerpt && <blockquote className="mn-pitch-quote">{slideExcerpt}</blockquote>}
        {slideImg && (
          <div className="mn-pitch-media">
            <img src={slideImg} alt={slide.title} />
          </div>
        )}
        {slideParsed && (slideParsed.todos.length > 0 || slideParsed.plainPreview) && (
          <div className="mn-pitch-notes">
            {slideParsed.plainPreview && <p>{slideParsed.plainPreview}</p>}
            {slideParsed.todos.length > 0 && (
              <ul>
                {slideParsed.todos.slice(0, 6).map((t) => (
                  <li key={t.lineIndex} className={t.checked ? 'is-done' : ''}>
                    <span>{t.checked ? '✓' : '○'}</span>
                    <span>{t.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {slide.children.length > 0 && (
          <div className="mn-pitch-cards" data-pitch-children="true">
            {slide.children.map((child: any, ci: number) => {
              const childSlideIdx = slides.findIndex((s) => s.id === String(child.id));
              return (
                <button
                  key={child.id}
                  type="button"
                  className="mn-pitch-card"
                  style={{
                    borderTopColor: colorHex(child.color),
                    animationDelay: `${Math.min(ci, 6) * 45}ms`,
                  }}
                  onClick={() => {
                    if (childSlideIdx >= 0) onSelectIndex(childSlideIdx);
                  }}
                >
                  <span className="mn-pitch-card-num">0{ci + 1}</span>
                  <strong>{child.title || lt('Untitled', '未命名')}</strong>
                  {cardExcerpt(child, 96) && <small>{cardExcerpt(child, 96)}</small>}
                </button>
              );
            })}
          </div>
        )}
      </main>

      <footer className="mn-pitch-footer">
        <div className="mn-pitch-progress">
          <span style={{ width: `${progress}%` }} />
        </div>
        <div className="mn-pitch-nav">
          <button
            type="button"
            className="mn-pitch-nav-btn"
            data-pitch-prev="true"
            disabled={safeIdx <= 0}
            onClick={onPrev}
          >
            <ArrowLeft size={14} />
            <span>{lt('Prev', '上一页')}</span>
          </button>
          <div className="mn-pitch-dots" aria-hidden="true">
            {slides.slice(0, 14).map((s, idx) => (
              <button
                key={s.id}
                type="button"
                className={idx === safeIdx ? 'is-active' : ''}
                onClick={() => onSelectIndex(idx)}
                tabIndex={-1}
              />
            ))}
          </div>
          <button
            type="button"
            className="mn-pitch-nav-btn is-primary"
            data-pitch-next="true"
            disabled={safeIdx >= slides.length - 1}
            onClick={onNext}
          >
            <span>{lt('Next', '下一页')}</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </footer>
    </div>,
    libraryPortalRoot(portalAnchorEl),
  );
});
