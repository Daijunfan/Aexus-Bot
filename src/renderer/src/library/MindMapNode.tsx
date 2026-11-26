import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ArrowUpRight, MessageCircle, MessageSquare, NotebookText, Plus, Radio } from 'lucide-react';
import { interfaceLanguage, useI18n } from '../i18n';
import {
  MN_CARD_STATUSES,
  buildReaderAssetUrl,
  parseNotionNote,
  sliceUtf16Safe,
  topicSymbolEmoji,
} from './studyHelpers';
import {
  NODE_WIDTH,
  cardExcerpt,
  cardFsrsMastery,
  cardPage,
  cardTags,
  cardTraceChannel,
  cardTraceConversation,
  cardTraceMission,
  type FsrsMasteryState,
  type JumpSourceDomain,
} from './mindmapLayout';

const lt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export type DropZoneKind = 'child' | 'before' | 'after' | 'merge';
export type { JumpSourceDomain };

export type MindMapNodeProps = {
  workspace?: string;
  studySetId?: string;
  card: any;
  x: number;
  y: number;
  depth: number;
  side: 'left' | 'right' | 'center';
  selected: boolean;
  multiSelected: boolean;
  isDragging: boolean;
  dropZone: DropZoneKind | null;
  isRecentArrival: boolean;
  isSearchDimmed: boolean;
  isSearchMatch: boolean;
  isLinkSource: boolean;
  spotlightRole?: 'focus' | 'branch' | 'dimmed' | null;
  fsrsMastery?: FsrsMasteryState | 'new';
  childCount: number;
  hiddenCount: number;
  accent: string;
  editingInline: boolean;
  compactLod?: boolean;
  onMeasureNode: (cardId: string, el: HTMLDivElement | null) => void;
  onSelect: (card: any, additive: boolean) => void;
  onStartInlineEdit: (card: any) => void;
  onCommitInlineEdit: (card: any, nextTitle: string, originSetId?: string) => void;
  onCancelInlineEdit: () => void;
  onToggleCollapse: (card: any) => void;
  onJumpToSource: (card: any, preferredDomain?: JumpSourceDomain) => void;
  onQuickAddChild: (parentId: string) => void;
  onToggleTodo: (card: any, lineIndex: number) => void;
  onCyclePriority: (card: any) => void;
  onCycleStatus: (card: any) => void;
  onNodeContextMenu: (event: ReactMouseEvent<HTMLDivElement>, card: any) => void;
  onNodePointerDown: (event: ReactPointerEvent<HTMLDivElement>, card: any) => void;
  onDragStart: (event: ReactDragEvent<HTMLDivElement>, card: any) => void;
  onDragOver: (event: ReactDragEvent<HTMLDivElement>, card: any) => void;
  onDragLeave: (cardId: string) => void;
  onDrop: (event: ReactDragEvent<HTMLDivElement>, card: any) => void;
  onDragEnd: () => void;
};

export const MindMapNode = memo(function MindMapNode({
  workspace,
  studySetId,
  card,
  x,
  y,
  depth,
  side,
  selected,
  multiSelected,
  isDragging,
  dropZone,
  isRecentArrival,
  isSearchDimmed,
  isSearchMatch,
  isLinkSource,
  spotlightRole = null,
  fsrsMastery: fsrsMasteryProp,
  childCount,
  hiddenCount,
  accent,
  editingInline,
  compactLod = false,
  onMeasureNode,
  onSelect,
  onStartInlineEdit,
  onCommitInlineEdit,
  onCancelInlineEdit,
  onToggleCollapse,
  onJumpToSource,
  onQuickAddChild,
  onToggleTodo,
  onCyclePriority,
  onCycleStatus,
  onNodeContextMenu,
  onNodePointerDown,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
}: MindMapNodeProps) {
  useI18n();
  const [inlineTitle, setInlineTitle] = useState(card.title || '');
  const wasEditingRef = useRef(false);
  const committedOrCancelledRef = useRef(false);
  const editOriginSetIdRef = useRef<string>(studySetId || '');
  if (editingInline && !wasEditingRef.current) {
    wasEditingRef.current = true;
    committedOrCancelledRef.current = false;
    editOriginSetIdRef.current = studySetId || '';
  } else if (!editingInline && wasEditingRef.current) {
    wasEditingRef.current = false;
  }
  useEffect(() => {
    if (editingInline) setInlineTitle(card.title || '');
  }, [editingInline, card.title]);

  const cardIdStr = String(card.id);
  const nodeDomRef = useRef<HTMLDivElement | null>(null);
  const bindRef = useCallback(
    (el: HTMLDivElement | null) => {
      nodeDomRef.current = el;
      onMeasureNode(cardIdStr, el);
    },
    [cardIdStr, onMeasureNode],
  );
  const targetTransform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  useLayoutEffect(() => {
    if (!isDragging && nodeDomRef.current && nodeDomRef.current.style.transform !== targetTransform) {
      nodeDomRef.current.style.transform = targetTransform;
    }
  }, [isDragging, targetTransform]);
  const effectiveCompactLod = Boolean(
    compactLod && !selected && !multiSelected && !editingInline && spotlightRole !== 'focus',
  );

  const page = cardPage(card);
  const channelTrace = cardTraceChannel(card);
  const convTrace = cardTraceConversation(card);
  const missionTrace = cardTraceMission(card);
  const fsrsMastery = fsrsMasteryProp ?? cardFsrsMastery(card);
  const tags = cardTags(card);
  const excerpt = cardExcerpt(card, 160);
  const rawAsset = typeof card?.imageAsset === 'string' ? card.imageAsset : '';
  const isVisualImageCard = Boolean(
    card?.image &&
      rawAsset &&
      card?.image?.kind !== 'text-image' &&
      !rawAsset.toLowerCase().endsWith('.svg') &&
      !String(card?.text || '').trim(),
  );
  const imageUrl = isVisualImageCard
    ? buildReaderAssetUrl(workspace, rawAsset, card.updatedAt)
    : '';
  const rawTitle = String(card.title || '').trim();
  const rawExcerpt = excerpt.trim();
  const normTitle = rawTitle.replace(/\s+/g, ' ').replace(/[…\.]+$/, '');
  const normExcerpt = rawExcerpt.replace(/\s+/g, ' ');
  const isAutoTitleFromExcerpt = Boolean(
    rawExcerpt &&
      (normExcerpt === normTitle ||
        (normTitle.length >= 6 && normExcerpt.startsWith(normTitle))),
  );
  const displayHeadline = isAutoTitleFromExcerpt
    ? rawExcerpt
    : rawTitle || rawExcerpt || lt('Untitled', '未命名');
  const displayExcerpt =
    rawExcerpt && !isAutoTitleFromExcerpt && normExcerpt !== normTitle ? rawExcerpt : '';
  const commentCount = Array.isArray(card?.comments)
    ? card.comments.filter((c: any) => !c?.deletedAt).length
    : 0;
  const partCount = Array.isArray(card?.excerptParts) ? card.excerptParts.length : 0;

  const parsedNote = useMemo(() => parseNotionNote(card?.note), [card?.note]);
  const symbolEmoji = topicSymbolEmoji(card?.mindmap?.symbol);
  const priority = typeof card?.mindmap?.priority === 'number' ? card.mindmap.priority : 0;
  const statusId = typeof card?.mindmap?.status === 'string' ? card.mindmap.status : 'none';
  const statusMeta =
    statusId !== 'none' ? MN_CARD_STATUSES.find((s) => s.id === statusId) : undefined;
  const shapeId = typeof card?.mindmap?.shape === 'string' ? card.mindmap.shape : 'rounded';
  const explicitProgress = typeof card?.mindmap?.progress === 'number' ? card.mindmap.progress : 0;
  const checklistProgress =
    parsedNote.totalTodos > 0
      ? Math.round((parsedNote.doneTodos / parsedNote.totalTodos) * 100)
      : 0;
  const effectiveProgress = parsedNote.totalTodos > 0 ? checklistProgress : explicitProgress;

  const depthClass = depth === 0 ? ' is-depth-0' : depth === 1 ? ' is-depth-1' : ' is-depth-sub';
  const dropClass =
    dropZone === 'child'
      ? ' is-drop-target'
      : dropZone === 'merge'
        ? ' is-drop-merge'
        : dropZone === 'before'
          ? ' is-drop-before'
          : dropZone === 'after'
            ? ' is-drop-after'
            : '';

  const spotlightClass =
    spotlightRole === 'focus'
      ? ' is-spotlight-focus'
      : spotlightRole === 'branch'
        ? ' is-spotlight-branch'
        : spotlightRole === 'dimmed'
          ? ' is-spotlight-dimmed'
          : '';

  const fsrsTitle =
    fsrsMastery === 'due'
      ? lt('FSRS: Due for review', 'FSRS 记忆状态：待复习')
      : fsrsMastery === 'mastered'
        ? lt('FSRS: Mastered', 'FSRS 记忆状态：已掌握')
        : fsrsMastery === 'learning'
          ? lt('FSRS: Learning', 'FSRS 记忆状态：学习记忆中')
          : '';

  return (
    <div
      ref={bindRef}
      className={`mn-node${depthClass} is-shape-${shapeId}${effectiveCompactLod ? ' is-lod-compact' : ''}${editingInline ? ' is-editing' : ''}${selected ? ' is-selected' : ''}${multiSelected ? ' is-multi-selected' : ''}${isDragging ? ' is-dragging' : ''}${dropClass}${isRecentArrival ? ' is-arriving' : ''}${isSearchDimmed ? ' is-search-dimmed' : ''}${isSearchMatch ? ' is-search-match' : ''}${isLinkSource ? ' is-link-source' : ''}${spotlightClass}`}
      data-card-id={card.id}
      data-depth={depth}
      data-lod={effectiveCompactLod ? 'compact' : undefined}
      data-spotlight-role={spotlightRole ?? undefined}
      data-fsrs-state={fsrsMastery !== 'none' ? fsrsMastery : undefined}
      data-drop-zone={dropZone ?? undefined}
      style={{
        left: 0,
        top: 0,
        width: NODE_WIDTH,
        transform: targetTransform,
        ['--mn-node-accent' as string]: accent,
      }}
      draggable={false}
      tabIndex={0}
      onPointerDown={(event) => onNodePointerDown(event, card)}
      onDragStart={(event) => onDragStart(event, card)}
      onDragOver={(event) => onDragOver(event, card)}
      onDragLeave={() => onDragLeave(cardIdStr)}
      onDrop={(event) => onDrop(event, card)}
      onDragEnd={onDragEnd}
      onClick={(event) => {
        event.stopPropagation();
        onSelect(card, event.shiftKey || event.metaKey || event.ctrlKey);
      }}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onStartInlineEdit(card);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onNodeContextMenu(event, card);
      }}
      onKeyDown={(event) => {
        if (editingInline || event.target !== event.currentTarget) return;
        if (event.key === 'F2') {
          event.preventDefault();
          onStartInlineEdit(card);
        } else if (event.key === ' ' || event.key === 'Spacebar') {
          event.preventDefault();
          if (childCount > 0) onToggleCollapse(card);
          else onStartInlineEdit(card);
        }
      }}
    >
      <span className="mn-node-accent" style={{ background: accent }} />

      {dropZone && (
        <span className={`mn-drop-pill is-${dropZone}`} aria-hidden="true">
          {dropZone === 'child'
            ? lt('Drop as Child', '成为子节点')
            : dropZone === 'merge'
              ? lt('Merge Cards', '合并到此卡')
              : dropZone === 'before'
                ? lt('Insert Above', '移到上方')
                : lt('Insert Below', '移到下方')}
        </span>
      )}

      <div className="mn-node-head">
        {symbolEmoji && (
          <span className="mn-node-symbol" aria-hidden="true">
            {symbolEmoji}
          </span>
        )}
        {editingInline ? (
          <input
            className="mn-node-inline-input"
            aria-label={lt('Card title', '卡片标题')}
            value={inlineTitle}
            autoFocus
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setInlineTitle(e.target.value)}
            onBlur={() => {
              if (committedOrCancelledRef.current) return;
              committedOrCancelledRef.current = true;
              onCommitInlineEdit(card, inlineTitle, editOriginSetIdRef.current || studySetId);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                if (committedOrCancelledRef.current) return;
                committedOrCancelledRef.current = true;
                onCommitInlineEdit(card, inlineTitle, editOriginSetIdRef.current || studySetId);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                committedOrCancelledRef.current = true;
                onCancelInlineEdit();
              }
            }}
          />
        ) : (
          <strong title={lt('Double-click to rename · Drag onto another node to attach', '双击重命名 · 拖拽到其它节点可设为子卡或排序')}>
            {displayHeadline}
          </strong>
        )}
        {fsrsMastery !== 'none' && (
          <span
            className={`mn-fsrs-dot is-${fsrsMastery}`}
            data-fsrs-mastery={fsrsMastery}
            title={fsrsTitle}
            aria-label={fsrsTitle}
          />
        )}
        {childCount > 0 && (
          <button
            type="button"
            className="mn-collapse"
            aria-label={
              card.collapsed ? lt('Expand branch', '展开分支') : lt('Collapse branch', '折叠分支')
            }
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onToggleCollapse(card);
            }}
            title={
              card.collapsed ? lt('Expand branch', '展开分支') : lt('Collapse branch', '折叠分支')
            }
          >
            {card.collapsed ? `+${hiddenCount}` : '−'}
          </button>
        )}
      </div>

      {/* Inline Markers Row (Priority / Status / Progress) */}
      {!effectiveCompactLod && (priority > 0 || statusMeta || effectiveProgress > 0) && (
        <div className="mn-node-markers">
          {priority > 0 && (
            <button
              type="button"
              className={`mn-marker-prio is-p${Math.min(3, priority)}`}
              title={lt('Click to cycle priority', '点击切换优先级')}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onCyclePriority(card);
              }}
            >
              P{priority}
            </button>
          )}
          {statusMeta && (
            <button
              type="button"
              className={`mn-marker-status is-${statusMeta.id}`}
              style={statusMeta.color ? { ['--status-color' as string]: statusMeta.color } : undefined}
              title={lt('Click to cycle status', '点击切换状态')}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onCycleStatus(card);
              }}
            >
              <i aria-hidden="true" />
              <span>{lt(statusMeta.en, statusMeta.zh)}</span>
            </button>
          )}
          {effectiveProgress > 0 && (
            <span className="mn-marker-progress" title={`${effectiveProgress}%`}>
              <span className="mn-marker-progress-bar">
                <i style={{ width: `${Math.min(100, effectiveProgress)}%`, background: accent }} />
              </span>
              <em>{effectiveProgress}%</em>
            </span>
          )}
        </div>
      )}

      {imageUrl && (
        <div className="mn-node-thumb">
          <img
            src={imageUrl}
            alt={card.title || lt('Excerpt', '摘录截图')}
            loading="lazy"
            draggable={false}
          />
        </div>
      )}

      {!effectiveCompactLod && displayExcerpt && <p className="mn-node-text">{displayExcerpt}</p>}

      {/* Interactive Checklist directly on MindMap Node */}
      {effectiveCompactLod ? null : parsedNote.todos.length > 0 ? (
        <div className="mn-node-todos" data-node-todos="true">
          {parsedNote.todos.slice(0, 3).map((todo) => (
            <label
              key={todo.lineIndex}
              className={`mn-node-todo-item${todo.checked ? ' is-done' : ''}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <input
                type="checkbox"
                checked={todo.checked}
                onChange={() => onToggleTodo(card, todo.lineIndex)}
              />
              <span>{todo.text || lt('Task', '待办')}</span>
            </label>
          ))}
          {parsedNote.todos.length > 3 && (
            <small className="mn-node-todo-more">
              +{parsedNote.todos.length - 3} {lt('more', '项')}
            </small>
          )}
        </div>
      ) : parsedNote.firstCallout ? (
        <div className="mn-node-callout">{parsedNote.firstCallout}</div>
      ) : card.note ? (
        <p className="mn-node-note">{card.note}</p>
      ) : null}

      <div className="mn-node-foot">
        {tags.slice(0, 2).map((tag) => (
          <span className={`mn-tag${tag === 'AI' || tag.startsWith('AI:') ? ' mn-tag-ai' : ''}`} key={tag}>
            {tag === 'AI' ? '✨ AI' : tag}
          </span>
        ))}
        {partCount > 1 && <span className="mn-tag mn-tag-subtle">+{partCount}</span>}
        {commentCount > 0 && (
          <span className="mn-tag mn-tag-subtle mn-tag-icon" title={lt('Comments', '批注评论')}>
            <MessageSquare size={10} />
            <span>{commentCount}</span>
          </span>
        )}
        {card?.review?.cloze && <span className="mn-tag mn-tag-subtle">{lt('Cloze', '挖空')}</span>}
        {page !== null && (
          <button
            type="button"
            className="mn-source"
            data-source-page={page}
            title={lt(`Jump to PDF page ${page}`, `平滑跳转并高亮 PDF 第 ${page} 页原文`)}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onJumpToSource(card, 'document');
            }}
          >
            <span>P.{page}</span>
            <ArrowUpRight size={10} />
          </button>
        )}
        {channelTrace && (
          <button
            type="button"
            className="mn-channel-trace-pill"
            data-channel-trace={channelTrace.channelPostId}
            title={lt(
              `Trace back to channel post (${channelTrace.author || channelTrace.channelName || 'Channel'})`,
              `溯源至频道原帖（${channelTrace.author || channelTrace.channelName || '频道情报'}）`,
            )}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onJumpToSource(card, 'channel');
            }}
          >
            <Radio size={10} />
            <span>{sliceUtf16Safe(channelTrace.author || channelTrace.channelName || lt('Intel', '情报'), 18)}</span>
            <ArrowUpRight size={10} />
          </button>
        )}
        {convTrace && (
          <button
            type="button"
            className="mn-chat-trace-pill"
            data-chat-trace={convTrace.conversation}
            title={lt(
              `Jump to conversation (${convTrace.conversationTitle || convTrace.author || convTrace.conversation})`,
              `回跳至对话来源（${convTrace.conversationTitle || convTrace.author || convTrace.conversation}）`,
            )}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onJumpToSource(card, 'chat');
            }}
          >
            <MessageCircle size={10} />
            <span>
              {sliceUtf16Safe(convTrace.author || convTrace.conversationTitle || convTrace.conversation.replace(/^(employee|group|channel):/, '') || lt('Chat', '对话'), 18)}
            </span>
            <ArrowUpRight size={10} />
          </button>
        )}
        {missionTrace && (
          <button
            type="button"
            className="mn-mission-trace-pill"
            data-mission-trace={missionTrace.missionPageId}
            title={lt(
              `Jump to Mission Notebook page (${missionTrace.missionPageTitle || 'Notebook'})`,
              `回跳至 Mission 笔记页（${missionTrace.missionPageTitle || '笔记页'}）`,
            )}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              onJumpToSource(card, 'mission');
            }}
          >
            <NotebookText size={10} />
            <span>{sliceUtf16Safe(missionTrace.missionPageTitle || lt('Mission', '笔记页'), 18)}</span>
            <ArrowUpRight size={10} />
          </button>
        )}
      </div>

      {/* Hover Quick-Add Child Pill (+) — omitted in far-zoom compact LOD */}
      {!editingInline && !effectiveCompactLod && (
        <button
          type="button"
          className={`mn-node-quick-add${side === 'left' ? ' is-left' : ' is-right'}`}
          data-node-quick-add={card.id}
          aria-label={lt('Add child topic', '快速添加子节点')}
          title={lt('Add child topic (Tab)', '快速添加子节点 (Tab)')}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onQuickAddChild(cardIdStr);
          }}
        >
          <Plus size={12} />
        </button>
      )}
    </div>
  );
});
