import { memo, type MutableRefObject } from 'react';
import {
  Compass,
  Download,
  Filter,
  FolderTree,
  Map as MapIcon,
  Minus,
  Palette,
  Plus,
  Presentation,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { Icon } from '../../components/Icon';
import { interfaceLanguage } from '../../i18n';
import type { EdgeLineStyle, LayoutStructure } from '../mindmapLayout';
import {
  MN_MAP_TEMPLATES,
  MN_MAP_THEMES,
  localizedColorLabel,
  type MapThemeId,
} from '../studyHelpers';

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export interface MindMapToolbarProps {
  busy: boolean;
  hasSelectedCard: boolean;
  selectedParentId: string | null;
  cardsCount: number;
  hasSourceCards: boolean;
  layoutStructure: LayoutStructure;
  stylePopoverOpen: boolean;
  spotlightOpen: boolean;
  pitchOpen: boolean;
  facetBarOpen: boolean;
  hasActiveFacet: boolean;
  mapSearchOpen: boolean;
  onAddRootNote: () => void;
  onAddChildNote: () => void;
  onAddSiblingNote: () => void;
  onResetAutoLayout: () => void;
  onFitToView: () => void;
  onChangeLayoutStructure: (next: LayoutStructure) => void;
  onToggleStylePopover: () => void;
  onOpenAiGenerator?: () => void;
  onToggleSpotlight: () => void;
  onStartPitchMode: () => void;
  onToggleFacetBar: () => void;
  onToggleSearch: () => void;
  onOrganizeByToc: () => void;
  onOpenExport?: () => void;
}

export const MindMapToolbar = memo(function MindMapToolbar({
  busy,
  hasSelectedCard,
  selectedParentId,
  cardsCount,
  hasSourceCards,
  layoutStructure,
  stylePopoverOpen,
  spotlightOpen,
  pitchOpen,
  facetBarOpen,
  hasActiveFacet,
  mapSearchOpen,
  onAddRootNote,
  onAddChildNote,
  onAddSiblingNote,
  onResetAutoLayout,
  onFitToView,
  onChangeLayoutStructure,
  onToggleStylePopover,
  onOpenAiGenerator,
  onToggleSpotlight,
  onStartPitchMode,
  onToggleFacetBar,
  onToggleSearch,
  onOrganizeByToc,
  onOpenExport,
}: MindMapToolbarProps) {
  return (
    <div
      className="mn-toolbar"
      data-mindmap-floating-toolbar="true"
      role="toolbar"
      aria-label={lt('Mind map tools', '脑图工具栏')}
    >
      <div className="mn-toolbar-group">
        <button
          type="button"
          className="mn-btn"
          aria-label={lt('Root Note', '新建根节点')}
          title={lt('New Root Note', '新建根节点')}
          onClick={onAddRootNote}
          disabled={busy}
        >
          <Icon name="add" />
          <span className="mn-btn-label">{lt('Root Note', '新建根节点')}</span>
        </button>
        <button
          type="button"
          className="mn-btn"
          aria-label={lt('Child', '添加子节点')}
          title={lt('Add Child Note (Tab)', '添加子节点 (Tab)')}
          onClick={onAddChildNote}
          disabled={busy || !hasSelectedCard}
        >
          <Icon name="add" />
          <span className="mn-btn-label">{lt('Child', '添加子节点')}</span>
        </button>
        {selectedParentId && (
          <button
            type="button"
            className="mn-btn mn-btn-ghost"
            aria-label={lt('Sibling', '同级')}
            title={lt('Add Sibling Note (Enter)', '添加同级节点 (Enter)')}
            onClick={onAddSiblingNote}
            disabled={busy}
          >
            <Icon name="add" />
            <span className="mn-btn-collapsible">{lt('Sibling', '同级')}</span>
          </button>
        )}
        <button
          type="button"
          className="mn-btn mn-btn-ghost"
          aria-label={lt('Auto Layout', '自动整理')}
          title={lt('Auto Layout', '自动整理')}
          onClick={onResetAutoLayout}
        >
          <Icon name="layout" />
          <span className="mn-btn-collapsible">{lt('Auto Layout', '自动整理')}</span>
        </button>
        <button
          type="button"
          className="mn-btn mn-btn-ghost"
          aria-label={lt('Fit', '适配视图')}
          title={lt('Fit to View (⌘0)', '适配视图 (⌘0)')}
          onClick={onFitToView}
        >
          <Icon name="zoom-in" />
          <span className="mn-btn-collapsible">{lt('Fit', '适配视图')}</span>
        </button>
        <select
          className="mn-structure-select"
          data-mindmap-structure="true"
          value={layoutStructure}
          aria-label={lt('Map structure', '脑图布局结构')}
          title={lt('Map structure', '脑图布局结构')}
          onChange={(e) => onChangeLayoutStructure(e.target.value as LayoutStructure)}
        >
          <option value="mindmap">{lt('Horizontal Map', '水平脑图')}</option>
          <option value="balanced">{lt('Balanced Map', '均衡思维导图')}</option>
          <option value="org">{lt('Vertical Org', '纵向架构图')}</option>
          <option value="logic">{lt('Logic Chart', '紧凑逻辑图')}</option>
          <option value="tree">{lt('Indented Tree', '阶梯树状图')}</option>
          <option value="fishbone">{lt('Fishbone', '鱼骨因果图')}</option>
          <option value="radial">{lt('Radial Map', '放射发散图')}</option>
        </select>
        <button
          type="button"
          data-mindmap-style-btn="true"
          aria-expanded={stylePopoverOpen}
          className={`mn-icon-btn${stylePopoverOpen ? ' is-active' : ''}`}
          aria-label={lt('Themes & Templates', '主题风格与模板')}
          title={lt('Map Themes, Branch Lines & Templates', '导图主题、连线样式与模板')}
          onClick={onToggleStylePopover}
        >
          <Palette size={14} />
        </button>
        {onOpenAiGenerator && (
          <button
            type="button"
            data-mindmap-ai-generate="true"
            className="mn-btn mn-primary"
            aria-label={lt('AI Generate MindMap', 'AI 智能建图')}
            title={lt(
              'Generate a traceable MindMap from a 100+ page PDF or dozens of news channel intel posts',
              '一键将百页长文档或数十条频道情报生成动态溯源思维导图',
            )}
            onClick={onOpenAiGenerator}
          >
            <Sparkles size={13} />
            <span className="mn-btn-collapsible">{lt('AI Map', 'AI 建图')}</span>
          </button>
        )}
        <button
          type="button"
          data-mindmap-spotlight-btn="true"
          aria-pressed={spotlightOpen}
          className={`mn-btn mn-btn-spotlight${spotlightOpen ? ' is-active' : ''}`}
          disabled={cardsCount === 0}
          aria-label={lt('Spotlight Tour', '聚光巡航')}
          title={lt(
            'Canvas Spotlight Tour: fly camera across branches with live PDF source tracking (←/→/Space, P auto-play, Esc exit)',
            '画布聚光巡航：电影级镜头沿分支飞行并同步定位左侧 PDF 原文（←/→/空格步进，P 自动巡航，Esc 退出）',
          )}
          onClick={onToggleSpotlight}
        >
          <Compass size={13} />
          <span className="mn-btn-collapsible">{lt('Spotlight', '聚光巡航')}</span>
        </button>
        <button
          type="button"
          data-mindmap-pitch-btn="true"
          className={`mn-btn mn-btn-pitch${pitchOpen ? ' is-active' : ''}`}
          disabled={cardsCount === 0}
          aria-label={lt('Pitch Presentation', '演示模式')}
          title={lt(
            'Pitch Mode: present your mind map as animated slides',
            '演说模式：一键将思维导图转为交互式动态幻灯片',
          )}
          onClick={onStartPitchMode}
        >
          <Presentation size={13} />
          <span className="mn-btn-collapsible">{lt('Pitch', '演示')}</span>
        </button>
        <button
          type="button"
          data-mindmap-filter-btn="true"
          aria-pressed={facetBarOpen || hasActiveFacet}
          className={`mn-icon-btn mn-filter-toggle${facetBarOpen || hasActiveFacet ? ' is-active' : ''}`}
          aria-label={lt('Color & FSRS Facet Filter', '多维色卡与 FSRS 记忆筛选')}
          title={lt(
            'Filter & spotlight nodes by color palette, task status, or FSRS memory heatmap',
            '多维筛选舱：按色卡颜色、任务状态与 FSRS 记忆掌握度实时聚光画布节点',
          )}
          onClick={onToggleFacetBar}
        >
          <Filter size={13} />
          {hasActiveFacet && <span className="mn-filter-active-dot" aria-hidden="true" />}
        </button>
        <button
          type="button"
          data-mindmap-search-btn="true"
          aria-pressed={mapSearchOpen}
          className={`mn-icon-btn${mapSearchOpen ? ' is-active' : ''}`}
          aria-label={lt('Search map', '搜索脑图')}
          title={lt('Search & Highlight Nodes (⌘F)', '搜索并高亮节点 (⌘F)')}
          onClick={onToggleSearch}
        >
          <Search size={13} />
        </button>
        {hasSourceCards && (
          <button
            type="button"
            data-organize-by-toc="true"
            className="mn-btn mn-btn-ghost"
            disabled={busy}
            aria-label={lt('Organize by TOC', '按目录归类')}
            title={lt(
              'Organize excerpt cards under document TOC chapters',
              '按文档章节目录自动归类摘录卡片',
            )}
            onClick={onOrganizeByToc}
          >
            <FolderTree size={13} />
            <span className="mn-btn-collapsible">{lt('By TOC', '按目录归类')}</span>
          </button>
        )}
      </div>
      {onOpenExport && (
        <div className="mn-toolbar-actions">
          <button
            type="button"
            data-mindmap-export="true"
            className="mn-icon-btn"
            onClick={onOpenExport}
            title={lt('Export Study Set / Send to Records', '导出学习集 / 发送到 Records')}
            aria-label={lt('Export Study Set', '导出学习集')}
          >
            <Download size={14} />
          </button>
        </div>
      )}
    </div>
  );
});

export interface MindMapStylePopoverProps {
  popoverRef: MutableRefObject<HTMLDivElement | null>;
  mapTheme: MapThemeId;
  edgeLineStyle: EdgeLineStyle;
  minimapVisible: boolean;
  busy: boolean;
  onSelectTheme: (theme: MapThemeId) => void;
  onSelectLineStyle: (line: EdgeLineStyle) => void;
  onApplyTemplate: (templateId: string) => void;
  onToggleMinimapVisible: (visible: boolean) => void;
}

export const MindMapStylePopover = memo(function MindMapStylePopover({
  popoverRef,
  mapTheme,
  edgeLineStyle,
  minimapVisible,
  busy,
  onSelectTheme,
  onSelectLineStyle,
  onApplyTemplate,
  onToggleMinimapVisible,
}: MindMapStylePopoverProps) {
  return (
    <div
      ref={popoverRef}
      className="mn-style-popover"
      data-mindmap-style-popover="true"
      role="dialog"
      aria-label={lt('Map style & templates', '脑图风格与模板')}
    >
      <div className="mn-style-section">
        <span className="mn-style-heading">{lt('Branch Theme', '分支配色主题')}</span>
        <div className="mn-theme-grid">
          {MN_MAP_THEMES.map((theme) => (
            <button
              key={theme.id}
              type="button"
              data-map-theme={theme.id}
              className={`mn-theme-chip${mapTheme === theme.id ? ' is-active' : ''}`}
              onClick={() => onSelectTheme(theme.id)}
            >
              <span className="mn-theme-dots" aria-hidden="true">
                {theme.palette.slice(0, 4).map((hex, i) => (
                  <i key={i} style={{ background: hex }} />
                ))}
              </span>
              <span>{lt(theme.en, theme.zh)}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="mn-style-section">
        <span className="mn-style-heading">{lt('Branch Connector', '分支连线样式')}</span>
        <div className="mn-line-pills">
          {(
            [
              ['tapered', 'Tapered', '渐细有机'],
              ['curve', 'Curve', '流畅曲线'],
              ['elbow', 'Elbow', '圆角折线'],
              ['straight', 'Straight', '直线'],
            ] as const
          ).map(([lineId, en, zh]) => (
            <button
              key={lineId}
              type="button"
              data-map-line={lineId}
              className={`mn-line-pill${edgeLineStyle === lineId ? ' is-active' : ''}`}
              onClick={() => onSelectLineStyle(lineId)}
            >
              {lt(en, zh)}
            </button>
          ))}
        </div>
      </div>
      <div className="mn-style-section">
        <span className="mn-style-heading">{lt('Quick Templates', '思维导图模板')}</span>
        <div className="mn-template-grid">
          {MN_MAP_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              data-map-template={tpl.id}
              disabled={busy}
              className="mn-template-chip"
              onClick={() => onApplyTemplate(tpl.id)}
            >
              <strong>{lt(tpl.en, tpl.zh)}</strong>
              <small>{lt(tpl.descEn, tpl.descZh)}</small>
            </button>
          ))}
        </div>
      </div>
      <div className="mn-style-footer">
        <label className="mn-inline-check">
          <input
            type="checkbox"
            checked={minimapVisible}
            onChange={(e) => onToggleMinimapVisible(e.target.checked)}
          />
          <span>{lt('Show Minimap', '显示小地图导航')}</span>
        </label>
      </div>
    </div>
  );
});

export interface MindMapFacetBarProps {
  isZh: boolean;
  cardsCount: number;
  facetColor: string;
  facetStatus: 'all' | 'todo' | 'doing' | 'done';
  facetFsrs: 'all' | 'due' | 'learning' | 'mastered';
  hasActiveFacet: boolean;
  matchCount: number;
  orderedColors: Array<{ color: string; count: number }>;
  statusCounts: { todo: number; doing: number; done: number };
  fsrsCounts: { due: number; learning: number; mastered: number };
  colorHex: (color?: string) => string;
  onToggleColor: (color: string) => void;
  onToggleStatus: (status: 'todo' | 'doing' | 'done') => void;
  onSelectFsrs: (fsrs: 'all' | 'due' | 'learning' | 'mastered') => void;
  onReset: () => void;
  onCollapse: () => void;
}

export const MindMapFacetBar = memo(function MindMapFacetBar({
  isZh,
  cardsCount,
  facetColor,
  facetStatus,
  facetFsrs,
  hasActiveFacet,
  matchCount,
  orderedColors,
  statusCounts,
  fsrsCounts,
  colorHex,
  onToggleColor,
  onToggleStatus,
  onSelectFsrs,
  onReset,
  onCollapse,
}: MindMapFacetBarProps) {
  return (
    <div
      className="mn-facet-bar"
      data-mindmap-facet-bar="true"
      role="region"
      aria-label={lt('Facet filter bar', '多维色卡与记忆热力筛选舱')}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {orderedColors.length > 0 && (
        <div className="mn-facet-group" role="group" aria-label={lt('Color palette', '卡片色盘')}>
          {orderedColors.map(({ color: col, count }) => {
            const activeSwatch = facetColor === col;
            const label = localizedColorLabel(col, isZh);
            return (
              <button
                key={col}
                type="button"
                data-facet-color={col}
                aria-pressed={activeSwatch}
                className={`mn-facet-swatch${activeSwatch ? ' is-active' : ''}`}
                title={`${label} · ${count}`}
                onClick={() => onToggleColor(col)}
              >
                <span className="mn-facet-swatch-dot" style={{ background: colorHex(col) }} />
                <em>{count}</em>
              </button>
            );
          })}
        </div>
      )}

      <span className="mn-facet-sep" aria-hidden="true" />

      <div className="mn-facet-group" role="group" aria-label={lt('Task status', '任务状态')}>
        {(
          [
            ['todo', lt('Todo', '待办'), statusCounts.todo],
            ['doing', lt('Doing', '进行中'), statusCounts.doing],
            ['done', lt('Done', '已完成'), statusCounts.done],
          ] as const
        ).map(([stKey, stLabel, stCount]) => (
          <button
            key={stKey}
            type="button"
            data-facet-status={stKey}
            aria-pressed={facetStatus === stKey}
            className={`mn-facet-pill${facetStatus === stKey ? ' is-active' : ''}`}
            onClick={() => onToggleStatus(stKey)}
          >
            <span>{stLabel}</span>
            {stCount > 0 && <em>{stCount}</em>}
          </button>
        ))}
      </div>

      <span className="mn-facet-sep" aria-hidden="true" />

      <div className="mn-facet-group" role="group" aria-label={lt('FSRS Memory State', 'FSRS 记忆掌握度')}>
        {(
          [
            ['all', lt('All', '全部'), cardsCount, ''],
            ['due', lt('Due', '待复习'), fsrsCounts.due, 'is-due'],
            ['learning', lt('Learning', '学习中'), fsrsCounts.learning, 'is-learning'],
            ['mastered', lt('Mastered', '已掌握'), fsrsCounts.mastered, 'is-mastered'],
          ] as const
        ).map(([fKey, fLabel, fCount, dotCls]) => (
          <button
            key={fKey}
            type="button"
            data-facet-fsrs={fKey}
            aria-pressed={facetFsrs === fKey}
            className={`mn-facet-pill${facetFsrs === fKey ? ' is-active' : ''}`}
            onClick={() => onSelectFsrs(fKey)}
          >
            {dotCls && <i className={`mn-fsrs-dot ${dotCls}`} aria-hidden="true" />}
            <span>{fLabel}</span>
            {fKey !== 'all' && <em>{fCount}</em>}
          </button>
        ))}
      </div>

      {hasActiveFacet && (
        <>
          <span className="mn-facet-match-count" data-facet-match-count="true">
            {matchCount} / {cardsCount}
          </span>
          <button
            type="button"
            data-facet-reset="true"
            className="mn-facet-reset"
            onClick={onReset}
          >
            {lt('Reset', '重置')}
          </button>
        </>
      )}
      <button
        type="button"
        className="mn-icon-btn"
        aria-label={lt('Collapse filter bar', '收起筛选栏')}
        title={lt('Collapse filter bar', '收起筛选栏')}
        onClick={onCollapse}
      >
        <X size={12} />
      </button>
    </div>
  );
});

export interface MindMapCanvasHudProps {
  busy: boolean;
  canUndo: boolean;
  canRedo: boolean;
  zoom: number;
  cardsCount: number;
  minimapVisible: boolean;
  zoomValueBtnRef: MutableRefObject<HTMLButtonElement | null>;
  onUndo: () => void;
  onRedo: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onZoomIn: () => void;
  onToggleMinimap: () => void;
}

export const MindMapCanvasHud = memo(function MindMapCanvasHud({
  busy,
  canUndo,
  canRedo,
  zoom,
  cardsCount,
  minimapVisible,
  zoomValueBtnRef,
  onUndo,
  onRedo,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onToggleMinimap,
}: MindMapCanvasHudProps) {
  return (
    <div
      className="mn-canvas-hud"
      data-mindmap-canvas-hud="true"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="mn-hud-btn"
        onClick={onUndo}
        disabled={busy || !canUndo}
        title={lt('Undo (⌘Z)', '撤销 (⌘Z)')}
        aria-label={lt('Undo', '撤销')}
      >
        <Icon name="history" />
      </button>
      <button
        type="button"
        className="mn-hud-btn"
        onClick={onRedo}
        disabled={busy || !canRedo}
        title={lt('Redo (⇧⌘Z)', '重做 (⇧⌘Z)')}
        aria-label={lt('Redo', '重做')}
      >
        <Icon name="arrow-right" />
      </button>
      <span className="mn-hud-sep" aria-hidden="true" />
      <button
        type="button"
        className="mn-hud-btn"
        onClick={onZoomOut}
        aria-label={lt('Zoom out', '缩小')}
        title={lt('Zoom out (Pinch)', '缩小（支持双指缩放）')}
      >
        <Minus size={13} />
      </button>
      <button
        ref={zoomValueBtnRef}
        type="button"
        data-mindmap-zoom-pct="true"
        className="mn-hud-btn mn-zoom-value"
        onClick={onZoomReset}
        title={lt('Reset zoom to 100% (Pinch trackpad to zoom)', '重置缩放为 100%（支持双指缩放）')}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        className="mn-hud-btn"
        onClick={onZoomIn}
        aria-label={lt('Zoom in', '放大')}
        title={lt('Zoom in (Pinch)', '放大（支持双指缩放）')}
      >
        <Plus size={13} />
      </button>
      {cardsCount >= 2 && (
        <>
          <span className="mn-hud-sep" aria-hidden="true" />
          <button
            type="button"
            className={`mn-hud-btn${minimapVisible && cardsCount >= 4 ? ' is-active' : ''}`}
            aria-label={lt('Toggle minimap', '开关小地图')}
            title={lt('Toggle minimap', '开关小地图')}
            onClick={onToggleMinimap}
          >
            <MapIcon size={13} />
          </button>
        </>
      )}
    </div>
  );
});
