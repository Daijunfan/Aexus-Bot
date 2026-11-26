import { useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useSurfaceMotion } from '../chat/surfaceMotion';
import { lt, useI18n } from './libraryText';
import {
  MN_SCHEMA_COLORS,
  localizedColorLabel,
  resolveStudyColorHex,
} from './studyHelpers';

type FlatOutlineItem = {
  card: any;
  depth: number;
  hasChildren: boolean;
  siblingIndex: number;
  siblings: any[];
  parentCard: any | null;
};

function StudyOutlineImportStrip(props: {
  busy?: boolean;
  targetTitle?: string | null;
  draft: string;
  error: string;
  onChangeDraft: (val: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const { busy, targetTitle, draft, error, onChangeDraft, onClose, onSubmit } = props;
  const stripRef = useSurfaceMotion<HTMLDivElement>('strip');

  return (
    <div
      ref={stripRef}
      className="mn-outline-import-box"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          if (!busy) onClose();
        } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          if (!busy && draft.trim()) onSubmit();
        }
      }}
    >
      <div className="mn-outline-import-head">
        <Sparkles size={14} />
        <span>
          {lt(
            'Paste Markdown headings (# / ## / ###) or 2-space indented bullets to generate MindMap branches',
            '粘贴 Markdown 标题（# / ## / ###）或两空格缩进列表，一键批量生成脑图分支',
          )}
          {targetTitle
            ? ` · ${lt(`Under "${targetTitle}"`, `挂载至「${targetTitle}」下`)}`
            : ` · ${lt('As root topics', '作为根节点生成')}`}
        </span>
      </div>
      <textarea
        autoFocus
        rows={5}
        aria-label={lt('Markdown or indented outline text', 'Markdown 或缩进大纲文本')}
        placeholder={lt(
          '# Chapter 1 Architecture\n## 1.1 Memory Hierarchy\n## 1.2 Latency Numbers',
          '# 第一章 系统架构\n## 1.1 存储层次结构\n## 1.2 关键延迟指标',
        )}
        value={draft}
        disabled={busy}
        onChange={(e) => onChangeDraft(e.target.value)}
      />
      {error && (
        <div className="mn-outline-import-error" role="alert">
          {error}
        </div>
      )}
      <div className="mn-outline-import-actions">
        <button type="button" className="mn-btn mn-btn-ghost" disabled={busy} onClick={onClose}>
          {lt('Cancel', '取消')}
        </button>
        <button
          type="button"
          className="mn-btn mn-primary"
          data-outline-import-submit="true"
          disabled={busy || !draft.trim()}
          onClick={onSubmit}
        >
          {busy ? lt('Generating…', '正在生成…') : lt('Generate Branches', '生成脑图分支')}
        </button>
      </div>
    </div>
  );
}

export function StudyOutlineView(props: {
  studySetId?: string;
  cards: any[];
  documents?: any[];
  colorMap?: Record<string, string>;
  selectedId: string | null;
  busy?: boolean;
  onSelectCard: (card: any) => void;
  onJumpToSource?: (card: any) => void;
  onToggleCollapse: (card: any) => void;
  onAddNote: (parentId?: string) => void;
  onMoveCard: (cardId: string, parentId: string | null, index?: number, targetSetId?: string) => void;
  onUpdateCard: (cardId: string, patch: Record<string, unknown>, targetSetId?: string) => void;
  onRemoveCard: (cardId: string, targetSetId?: string) => void;
  onImportOutlineText: (text: string, parentId?: string, targetSetId?: string) => Promise<void>;
}) {
  const {
    studySetId = '',
    cards,
    documents = [],
    colorMap,
    selectedId,
    busy,
    onSelectCard,
    onJumpToSource,
    onToggleCollapse,
    onAddNote,
    onMoveCard,
    onUpdateCard,
    onRemoveCard,
    onImportOutlineText,
  } = props;
  const { language } = useI18n();
  const isZh = language === 'zh-CN';

  const [query, setQuery] = useState('');
  const [colorFilter, setColorFilter] = useState('');
  const [docFilter, setDocFilter] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const editingOriginRef = useRef<{ cardId: string; setId: string; committed: boolean } | null>(null);
  const [showImportDrawer, setShowImportDrawer] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importError, setImportError] = useState('');

  // Drag & drop reparenting state
  const dragSourceRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const cardById = useMemo(() => {
    const map = new Map<string, any>();
    for (const c of cards) if (c?.id) map.set(String(c.id), c);
    return map;
  }, [cards]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, any[]>();
    for (const c of cards) {
      const pid = c?.parentId && cardById.has(String(c.parentId)) ? String(c.parentId) : null;
      const bucket = map.get(pid) ?? [];
      bucket.push(c);
      map.set(pid, bucket);
    }
    return map;
  }, [cards, cardById]);

  const isDescendantOrSelf = (candidateId: string, sourceId: string): boolean => {
    let cur: string | null = candidateId;
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) {
      if (cur === sourceId) return true;
      guard.add(cur);
      const item = cardById.get(cur);
      cur = item?.parentId && cardById.has(String(item.parentId)) ? String(item.parentId) : null;
    }
    return false;
  };

  const isFiltering = Boolean(query.trim() || colorFilter || docFilter);

  const matchingSubtreeIds = useMemo<Set<string>>(() => {
    if (!isFiltering) return new Set();
    const needle = query.trim().toLowerCase();
    const memo = new Map<string, boolean>();
    const visiting = new Set<string>();

    const matchesSelf = (c: any): boolean => {
      if (colorFilter && c.color !== colorFilter) return false;
      if (docFilter && (c.source?.documentId || c.anchor?.documentId || '') !== docFilter)
        return false;
      if (!needle) return true;
      const hay = [
        c.title,
        c.editedText ?? c.text,
        c.note,
        ...(Array.isArray(c.tags) ? c.tags : []),
      ]
        .filter(Boolean)
        .join('\n')
        .toLowerCase();
      return hay.includes(needle);
    };

    const check = (id: string): boolean => {
      if (memo.has(id)) return memo.get(id)!;
      if (visiting.has(id)) return false;
      visiting.add(id);
      const c = cardById.get(id);
      let ok = c ? matchesSelf(c) : false;
      for (const kid of childrenByParent.get(id) ?? []) {
        if (check(String(kid.id))) ok = true;
      }
      visiting.delete(id);
      memo.set(id, ok);
      return ok;
    };

    for (const c of cards) {
      if (c?.id) check(String(c.id));
    }
    const result = new Set<string>();
    for (const [id, ok] of memo.entries()) {
      if (ok) result.add(id);
    }
    return result;
  }, [cards, cardById, childrenByParent, query, colorFilter, docFilter, isFiltering]);

  const outlineRows = useMemo<FlatOutlineItem[]>(() => {
    const rows: FlatOutlineItem[] = [];
    const visited = new Set<string>();

    const walk = (parentId: string | null, depth: number) => {
      const siblings = childrenByParent.get(parentId) ?? [];
      siblings.forEach((card, idx) => {
        const id = String(card.id);
        if (visited.has(id)) return;
        visited.add(id);
        if (isFiltering && !matchingSubtreeIds.has(id)) return;
        const kids = childrenByParent.get(id) ?? [];
        rows.push({
          card,
          depth,
          hasChildren: kids.length > 0,
          siblingIndex: idx,
          siblings,
          parentCard: parentId ? cardById.get(parentId) ?? null : null,
        });
        if (!card.collapsed || isFiltering) {
          walk(id, depth + 1);
        }
      });
    };
    walk(null, 0);
    return rows;
  }, [cardById, childrenByParent, isFiltering, matchingSubtreeIds]);

  const startOutlineInlineEdit = (card: any) => {
    const id = String(card.id);
    editingOriginRef.current = { cardId: id, setId: studySetId, committed: false };
    setEditingId(id);
    setEditingTitle(card.title || '');
  };

  const commitInlineEdit = (card: any) => {
    if (editingOriginRef.current?.committed) return;
    const originSetId = editingOriginRef.current?.setId || studySetId;
    if (editingOriginRef.current) editingOriginRef.current.committed = true;
    const trimmed = editingTitle.trim();
    setEditingId(null);
    if (trimmed && trimmed !== card.title) {
      onUpdateCard(String(card.id), { title: trimmed }, originSetId || undefined);
    }
  };

  const indentRow = (item: FlatOutlineItem) => {
    if (item.siblingIndex <= 0) return;
    const prevSibling = item.siblings[item.siblingIndex - 1];
    if (!prevSibling) return;
    onMoveCard(String(item.card.id), String(prevSibling.id));
  };

  const outdentRow = (item: FlatOutlineItem) => {
    if (!item.parentCard) return;
    const grandParentId =
      item.parentCard.parentId && cardById.has(String(item.parentCard.parentId))
        ? String(item.parentCard.parentId)
        : null;
    const grandSiblings = childrenByParent.get(grandParentId) ?? [];
    const parentIdx = grandSiblings.findIndex((s) => String(s.id) === String(item.parentCard.id));
    onMoveCard(
      String(item.card.id),
      grandParentId,
      parentIdx >= 0 ? parentIdx + 1 : undefined,
    );
  };

  const moveRowUpDown = (item: FlatOutlineItem, dir: -1 | 1) => {
    const targetIdx = item.siblingIndex + dir;
    if (targetIdx < 0 || targetIdx >= item.siblings.length) return;
    const pid = item.parentCard ? String(item.parentCard.id) : null;
    onMoveCard(String(item.card.id), pid, targetIdx);
  };

  const handleImportSubmit = async () => {
    const text = importDraft.trim();
    if (!text || busy) return;
    setImportError('');
    try {
      await onImportOutlineText(text, selectedId || undefined);
      setImportDraft('');
      setShowImportDrawer(false);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const resetDragState = () => {
    dragSourceRef.current = null;
    setDraggingId(null);
    setDropTargetId(null);
  };

  const onRowDragStart = (e: ReactDragEvent<HTMLDivElement>, id: string) => {
    if (busy || editingId === id) {
      e.preventDefault();
      return;
    }
    dragSourceRef.current = id;
    setDraggingId(id);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id);
  };

  const onRowDragOver = (e: ReactDragEvent<HTMLDivElement>, targetId: string) => {
    const src = dragSourceRef.current;
    if (!src || isDescendantOrSelf(targetId, src)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetId !== targetId) setDropTargetId(targetId);
  };

  const onRowDrop = (e: ReactDragEvent<HTMLDivElement>, targetId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const src = dragSourceRef.current || e.dataTransfer.getData('text/plain');
    const rect = e.currentTarget.getBoundingClientRect();
    const relY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    resetDragState();
    if (!src || isDescendantOrSelf(targetId, src)) return;
    const targetRow = outlineRows.find((r) => String(r.card.id) === targetId);
    if (targetRow && (relY < 0.28 || relY > 0.72)) {
      const parentId = targetRow.parentCard ? String(targetRow.parentCard.id) : null;
      if (!parentId || !isDescendantOrSelf(parentId, src)) {
        const insertIdx = relY < 0.28 ? targetRow.siblingIndex : targetRow.siblingIndex + 1;
        onMoveCard(src, parentId, insertIdx);
        return;
      }
    }
    onMoveCard(src, targetId);
  };

  const focusAdjacentRow = (currentId: string, delta: -1 | 1) => {
    const idx = outlineRows.findIndex((r) => String(r.card.id) === currentId);
    const next = outlineRows[idx + delta];
    if (!next) return;
    const nextId = String(next.card.id);
    onSelectCard(next.card);
    const el = listRef.current?.querySelector<HTMLElement>(`[data-outline-row="${nextId}"]`);
    el?.focus();
  };

  const selectedCardTitle = selectedId ? cardById.get(selectedId)?.title ?? null : null;

  return (
    <div className="mn-outline mn-outline-view" data-study-outline="true">
      <div className="mn-list-toolbar mn-outline-toolbar">
        <label className="mn-search">
          <Search size={14} />
          <input
            value={query}
            placeholder={lt('Filter outline topics, excerpts or notes…', '筛选大纲节点、摘录或批注…')}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="mn-icon-btn"
              aria-label={lt('Clear filter', '清除筛选')}
              onClick={() => setQuery('')}
            >
              <X size={12} />
            </button>
          )}
        </label>
        <select
          className="mn-color-filter"
          value={colorFilter}
          onChange={(e) => setColorFilter(e.target.value)}
          aria-label={lt('Filter outline by color', '按颜色筛选大纲')}
        >
          <option value="">{lt('All colors', '全部颜色')}</option>
          {MN_SCHEMA_COLORS.map((c) => (
            <option key={c} value={c}>
              {localizedColorLabel(c, isZh)}
            </option>
          ))}
        </select>
        {documents.length > 1 && (
          <select
            className="mn-color-filter"
            value={docFilter}
            onChange={(e) => setDocFilter(e.target.value)}
            aria-label={lt('Filter outline by document', '按文献筛选大纲')}
          >
            <option value="">{lt('All docs', '全部文献')}</option>
            {documents.map((doc) => (
              <option key={String(doc.id)} value={String(doc.id)}>
                {doc.title || doc.path || doc.id}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          className="mn-btn"
          disabled={busy}
          onClick={() => onAddNote(selectedId || undefined)}
        >
          <Plus size={13} />
          <span>{selectedId ? lt('Add Child', '添加子项') : lt('Add Topic', '新建主题')}</span>
        </button>
        <button
          type="button"
          className={`mn-btn${showImportDrawer ? ' is-active' : ''}`}
          data-outline-import-toggle="true"
          aria-expanded={showImportDrawer}
          disabled={busy}
          onClick={() => {
            setImportError('');
            setShowImportDrawer((v) => !v);
          }}
        >
          <FilePlus2 size={13} />
          <span>{lt('Import Outline', '导入大纲')}</span>
        </button>
      </div>

      {showImportDrawer && (
        <StudyOutlineImportStrip
          busy={busy}
          targetTitle={selectedCardTitle}
          draft={importDraft}
          error={importError}
          onChangeDraft={setImportDraft}
          onClose={() => setShowImportDrawer(false)}
          onSubmit={() => void handleImportSubmit()}
        />
      )}

      <div
        ref={listRef}
        className="mn-outline-list"
        role="tree"
        aria-label={lt('Study Outline', '学习集层级大纲')}
        onDragOver={(e) => {
          if (dragSourceRef.current) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
          }
        }}
        onDrop={(e) => {
          const src = dragSourceRef.current || e.dataTransfer.getData('text/plain');
          resetDragState();
          if (src) onMoveCard(src, null);
        }}
      >
        {outlineRows.map((item) => {
          const { card, depth, hasChildren } = item;
          const id = String(card.id);
          const isSelected = selectedId === id;
          const isEditing = editingId === id;
          const isDragging = draggingId === id;
          const isDropTarget = dropTargetId === id;
          const page =
            typeof card?.source?.locator?.page === 'number' ? card.source.locator.page : null;
          const body = (
            typeof card.editedText === 'string' ? card.editedText : card.text || ''
          ).trim();
          const accent = resolveStudyColorHex(card.color, colorMap);

          return (
            <div
              key={id}
              role="treeitem"
              aria-level={depth + 1}
              aria-selected={isSelected}
              aria-expanded={hasChildren ? !card.collapsed : undefined}
              data-outline-row={id}
              draggable={!busy && !isEditing}
              onDragStart={(e) => onRowDragStart(e, id)}
              onDragOver={(e) => onRowDragOver(e, id)}
              onDragLeave={() => {
                if (dropTargetId === id) setDropTargetId(null);
              }}
              onDrop={(e) => onRowDrop(e, id)}
              onDragEnd={resetDragState}
              className={`mn-outline-row${isSelected ? ' is-selected' : ''}${isDragging ? ' is-dragging' : ''}${isDropTarget ? ' is-drop-target' : ''}`}
              style={{ paddingLeft: `${12 + Math.min(depth, 10) * 20}px` }}
              onClick={() => onSelectCard(card)}
              onKeyDown={(e) => {
                if (isEditing || e.target !== e.currentTarget) return;
                if ((e.altKey && e.key === 'ArrowRight') || ((e.metaKey || e.ctrlKey) && e.key === ']')) {
                  e.preventDefault();
                  indentRow(item);
                } else if ((e.altKey && e.key === 'ArrowLeft') || ((e.metaKey || e.ctrlKey) && e.key === '[')) {
                  e.preventDefault();
                  outdentRow(item);
                } else if (e.altKey && e.key === 'ArrowUp') {
                  e.preventDefault();
                  moveRowUpDown(item, -1);
                } else if (e.altKey && e.key === 'ArrowDown') {
                  e.preventDefault();
                  moveRowUpDown(item, 1);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  focusAdjacentRow(id, -1);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  focusAdjacentRow(id, 1);
                } else if (e.key === 'ArrowLeft' && hasChildren && !card.collapsed) {
                  e.preventDefault();
                  onToggleCollapse(card);
                } else if (e.key === 'ArrowRight' && hasChildren && card.collapsed) {
                  e.preventDefault();
                  onToggleCollapse(card);
                } else if (e.key === 'Enter' || e.key === 'F2') {
                  e.preventDefault();
                  startOutlineInlineEdit(card);
                }
              }}
              tabIndex={0}
            >
              {hasChildren ? (
                <button
                  type="button"
                  className="mn-outline-toggle"
                  aria-label={card.collapsed ? lt('Expand', '展开') : lt('Collapse', '折叠')}
                  title={card.collapsed ? lt('Expand', '展开') : lt('Collapse', '折叠')}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleCollapse(card);
                  }}
                >
                  {card.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
              ) : (
                <span className="mn-outline-bullet is-leaf-spacer" aria-hidden="true" />
              )}

              <div className="mn-outline-main">
                <div className="mn-outline-title-line">
                  <span className="mn-outline-dot" style={{ background: accent }} />
                  {isEditing ? (
                    <input
                      autoFocus
                      className="mn-outline-input"
                      aria-label={lt('Topic title', '主题标题')}
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={() => commitInlineEdit(card)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          commitInlineEdit(card);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          e.stopPropagation();
                          if (editingOriginRef.current) editingOriginRef.current.committed = true;
                          setEditingId(null);
                        }
                      }}
                    />
                  ) : (
                    <strong
                      className="mn-outline-title"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        startOutlineInlineEdit(card);
                      }}
                      title={lt('Double-click or press Enter to rename', '双击或按回车重命名标题')}
                    >
                      {card.title || lt('Untitled', '未命名')}
                    </strong>
                  )}

                  {Array.isArray(card.tags) &&
                    card.tags.slice(0, 3).map((tag: string) => (
                      <span key={tag} className="mn-tag">
                        #{tag}
                      </span>
                    ))}

                  {page !== null && (
                    <button
                      type="button"
                      className="mn-source"
                      onClick={(e) => {
                        e.stopPropagation();
                        onJumpToSource?.(card);
                      }}
                    >
                      <span>P.{page}</span>
                      <ArrowUpRight size={10} />
                    </button>
                  )}
                </div>

                {body && body !== card.title && <p className="mn-outline-body">{body}</p>}
                {card.note && <p className="mn-outline-note">{card.note}</p>}
              </div>

              <div className="mn-outline-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="mn-icon-btn"
                  aria-label={lt('Outdent topic', '升级缩进')}
                  title={lt('Outdent (Alt+←)', '升级缩进 (Alt+←)')}
                  disabled={busy || !item.parentCard}
                  onClick={() => outdentRow(item)}
                >
                  <ArrowLeft size={13} />
                </button>
                <button
                  type="button"
                  className="mn-icon-btn"
                  aria-label={lt('Indent topic', '降级缩进')}
                  title={lt('Indent under previous sibling (Alt+→)', '降级为上一项子节点 (Alt+→)')}
                  disabled={busy || item.siblingIndex <= 0}
                  onClick={() => indentRow(item)}
                >
                  <ArrowRight size={13} />
                </button>
                <button
                  type="button"
                  className="mn-icon-btn"
                  aria-label={lt('Move up', '上移')}
                  title={lt('Move up (Alt+↑)', '上移 (Alt+↑)')}
                  disabled={busy || item.siblingIndex <= 0}
                  onClick={() => moveRowUpDown(item, -1)}
                >
                  <ArrowUp size={13} />
                </button>
                <button
                  type="button"
                  className="mn-icon-btn"
                  aria-label={lt('Move down', '下移')}
                  title={lt('Move down (Alt+↓)', '下移 (Alt+↓)')}
                  disabled={busy || item.siblingIndex >= item.siblings.length - 1}
                  onClick={() => moveRowUpDown(item, 1)}
                >
                  <ArrowDown size={13} />
                </button>
                <button
                  type="button"
                  className="mn-icon-btn"
                  aria-label={lt('Add child topic', '添加子主题')}
                  title={lt('Add child topic', '添加子主题')}
                  disabled={busy}
                  onClick={() => onAddNote(id)}
                >
                  <Plus size={13} />
                </button>
                <button
                  type="button"
                  className="mn-icon-btn"
                  aria-label={lt('Delete topic', '删除')}
                  title={lt('Delete topic', '删除')}
                  disabled={busy}
                  onClick={() => onRemoveCard(id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          );
        })}

        {outlineRows.length === 0 && (
          <div className="mn-empty-hint">
            {isFiltering
              ? lt('No outline topics match this filter.', '没有符合当前筛选条件的大纲主题。')
              : lt(
                  'No topics yet — excerpt passages from the document or click "Import Outline".',
                  '暂无大纲节点——可在左侧文献划词/框选摘录，或点击上方「导入大纲」。',
                )}
          </div>
        )}
      </div>
    </div>
  );
}
