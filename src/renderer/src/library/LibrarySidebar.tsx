import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderKanban,
  FolderOpen,
  GripVertical,
  Layers,
  MessageSquare,
  NotebookText,
  Plus,
  Radio,
  Server,
  Shield,
  Users,
} from 'lucide-react';
import '../styles/message-sorting.css';
import type { LibraryOverview as OverviewData } from '../../../shared/library-api';
import type { CloudHost } from '../../../shared/remote';
import type { Store } from '../../../shared/types';
import { useSortableList } from '../chat/useSortableList';
import { ChannelAvatar } from '../components/ChannelAvatar';
import { EmployeePortrait } from '../components/EmployeePortrait';
import { GroupAvatar } from '../components/GroupAvatar';
import { loadLibraryPrefs, saveLibraryPrefs } from './libraryCache';
import { formatBytes, lt, useI18n } from './libraryText';
import {
  DOMAIN_COLORS,
  englishCount,
  type ShelfFolderCard,
} from './libraryViewModel';

type StoredSession = Store['sessions'][number];

function renderVarietyLucideIcon(variety: ShelfFolderCard['variety']) {
  switch (variety) {
    case 'reader':
      return <BookOpen size={14} aria-hidden="true" />;
    case 'study-set':
      return <Layers size={14} aria-hidden="true" />;
    case 'employee':
      return <FolderOpen size={14} aria-hidden="true" />;
    case 'group':
      return <Users size={14} aria-hidden="true" />;
    case 'channel':
      return <Radio size={14} aria-hidden="true" />;
    case 'direct':
      return <MessageSquare size={14} aria-hidden="true" />;
    case 'notebook':
      return <NotebookText size={14} aria-hidden="true" />;
    case 'host':
      return <Server size={14} aria-hidden="true" />;
    default:
      return <Folder size={14} aria-hidden="true" />;
  }
}

export type LibrarySidebarProps = {
  collapsed?: boolean;
  hasReturnTo: boolean;
  hasActiveSubView: boolean;
  currentFolderId: string;
  rootCardCount: number;
  workspaceCards: ShelfFolderCard[];
  messageCards: ShelfFolderCard[];
  studySetCount: number;
  readerDocCount?: number;
  savedClipCount?: number;
  cloudHosts?: CloudHost[];
  employeesById: Map<string, StoredSession>;
  overview: OverviewData | null;
  storageSegments: Array<{ id: string; pct: number }>;
  messagesSectionSignal: number;
  onBackToConversation: () => void;
  onCollapseSidebar?: () => void;
  onExpandHosts?: () => void;
  onNavigateToFolder: (folderId: string, label: string) => void;
  onOpenAccess: (target: 'reader' | 'host') => void;
  onOpenCreateStudySet: () => void;
  onOpenHostModal?: (host?: CloudHost | null) => void;
  onOpenStorageModal: () => void;
  onReorderWorkspaces?: (itemIds: string[]) => Promise<boolean>;
  onReorderMessages?: (itemIds: string[]) => Promise<boolean>;
  onReorderHosts?: (hostIds: string[]) => Promise<boolean>;
};

export const LibrarySidebar = memo(function LibrarySidebar({
  collapsed = false,
  hasReturnTo,
  hasActiveSubView,
  currentFolderId,
  rootCardCount,
  workspaceCards,
  messageCards,
  studySetCount,
  readerDocCount,
  savedClipCount,
  employeesById,
  overview,
  storageSegments,
  messagesSectionSignal,
  onBackToConversation,
  onCollapseSidebar,
  onNavigateToFolder,
  onOpenAccess,
  onOpenCreateStudySet,
  onOpenStorageModal,
  onReorderWorkspaces,
  onReorderMessages,
}: LibrarySidebarProps) {
  useI18n();

  const [sidebarWidth, setSidebarWidth] = useState(() => loadLibraryPrefs().sidebarWidth);
  const [sectionOpen, setSectionOpen] = useState({
    studies: true,
    workspaces: true,
    messages: true,
  });
  const [reorderingWorkspaces, setReorderingWorkspaces] = useState(false);
  const [reorderingMessages, setReorderingMessages] = useState(false);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const sessionStore = useMemo(
    () => ({ sessions: Array.from(employeesById.values()) }),
    [employeesById],
  );
  const workspacesById = useMemo(
    () => new Map(workspaceCards.map((card) => [card.id, card])),
    [workspaceCards],
  );
  const workspaceKeys = useMemo(() => workspaceCards.map((card) => card.id), [workspaceCards]);
  const workspaceSorting = useSortableList({
    keys: workspaceKeys,
    identity: 'library-workspaces',
    axis: 'y',
    disabled: !onReorderWorkspaces || reorderingWorkspaces || workspaceCards.length < 2,
    label: (id) => workspacesById.get(id)?.title ?? id,
    save: async (ids) => {
      if (!onReorderWorkspaces) return false;
      setReorderingWorkspaces(true);
      try {
        return await onReorderWorkspaces(ids);
      } finally {
        setReorderingWorkspaces(false);
      }
    },
  });

  const messagesById = useMemo(
    () => new Map(messageCards.map((card) => [card.id, card])),
    [messageCards],
  );
  const messageKeys = useMemo(() => messageCards.map((card) => card.id), [messageCards]);
  const messageSorting = useSortableList({
    keys: messageKeys,
    identity: 'library-messages',
    axis: 'y',
    disabled: !onReorderMessages || reorderingMessages || messageCards.length < 2,
    label: (id) => messagesById.get(id)?.title ?? id,
    save: async (ids) => {
      if (!onReorderMessages) return false;
      setReorderingMessages(true);
      try {
        return await onReorderMessages(ids);
      } finally {
        setReorderingMessages(false);
      }
    },
  });

  useEffect(() => {
    if (messagesSectionSignal > 0) {
      setSectionOpen((prev) => (prev.messages ? prev : { ...prev, messages: true }));
    }
  }, [messagesSectionSignal]);

  const sidebarStyle = {
    '--library-sidebar-width': `${sidebarWidth}px`,
  } as CSSProperties;

  return (
    <aside
      className="library-explorer-sidebar"
      ref={sidebarRef}
      style={sidebarStyle}
      aria-hidden={collapsed || undefined}
    >
      {hasReturnTo && !hasActiveSubView && (
        <div className="library-sidebar-head">
          <button
            type="button"
            className="library-topbar-action"
            onClick={onBackToConversation}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{lt('Back to conversation', '返回会话')}</span>
          </button>
        </div>
      )}

      <div className="library-explorer-tree">
        <button
          type="button"
          data-tree-id="root"
          className={`library-nav-row${!hasActiveSubView && currentFolderId === 'root' ? ' is-active' : ''}`}
          onClick={() => onNavigateToFolder('root', lt('All Spaces', '全部空间'))}
        >
          <FolderKanban size={14} aria-hidden="true" />
          <span className="library-nav-label">{lt('All Spaces', '全部空间')}</span>
          <small className="library-nav-count">{rootCardCount}</small>
        </button>

        {/* Study Library & Study Sets */}
        <div className="library-tree-section">
          <div className="library-section-heading">
            <button
              type="button"
              className="library-section-toggle"
              aria-expanded={sectionOpen.studies}
              onClick={() => setSectionOpen((s) => ({ ...s, studies: !s.studies }))}
            >
              {sectionOpen.studies ? (
                <ChevronDown size={13} aria-hidden="true" />
              ) : (
                <ChevronRight size={13} aria-hidden="true" />
              )}
              <span>{lt('Aexus Study', 'Aexus 精读')}</span>
            </button>
            <div className="library-section-actions">
              <button
                type="button"
                className="library-section-perm-btn"
                data-reader-access="true"
                title={lt('Aexus Study Permissions', 'Aexus 精读权限授权')}
                aria-label={lt('Aexus Study Permissions', 'Aexus 精读权限授权')}
                onClick={() => onOpenAccess('reader')}
              >
                <Shield size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                data-create-study-set="true"
                title={lt('New Study Set', '新建学习集')}
                aria-label={lt('New Study Set', '新建学习集')}
                onClick={onOpenCreateStudySet}
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
          {sectionOpen.studies && (
            <div className="library-section-items">
              <button
                type="button"
                data-tree-id="reader:library"
                className={`library-nav-row library-nav-leaf${!hasActiveSubView && currentFolderId.startsWith('reader:library') ? ' is-active' : ''}`}
                onClick={() => onNavigateToFolder('reader:library', lt('Study Library', '精读书库'))}
              >
                <BookOpen size={14} aria-hidden="true" />
                <span className="library-nav-label">{lt('Study Library', '精读书库')}</span>
                {readerDocCount !== undefined && (
                  <small className="library-nav-count">{readerDocCount}</small>
                )}
              </button>
              <button
                type="button"
                data-tree-id="study-sets"
                className={`library-nav-row library-nav-leaf${!hasActiveSubView && currentFolderId === 'study-sets' ? ' is-active' : ''}`}
                onClick={() => onNavigateToFolder('study-sets', lt('Study Sets', '学习集'))}
              >
                <Layers size={14} aria-hidden="true" />
                <span className="library-nav-label">{lt('Study Sets', '学习集')}</span>
                <small className="library-nav-count">{studySetCount}</small>
              </button>
              <button
                type="button"
                data-tree-id="saved-clips"
                className={`library-nav-row library-nav-leaf${!hasActiveSubView && currentFolderId === 'saved-clips' ? ' is-active' : ''}`}
                onClick={() => onNavigateToFolder('saved-clips', lt('Saved Clips', '已收藏情报'))}
              >
                <Bookmark size={14} aria-hidden="true" />
                <span className="library-nav-label">{lt('Saved Clips', '已收藏情报')}</span>
                {savedClipCount !== undefined && (
                  <small className="library-nav-count">{savedClipCount}</small>
                )}
              </button>
            </div>
          )}
        </div>

        {/* Employee, Remote Bot Output & Shared Workspaces */}
        <div className="library-tree-section">
          <div className="library-section-heading">
            <button
              type="button"
              className="library-section-toggle"
              aria-expanded={sectionOpen.workspaces}
              onClick={() => setSectionOpen((s) => ({ ...s, workspaces: !s.workspaces }))}
            >
              {sectionOpen.workspaces ? (
                <ChevronDown size={13} aria-hidden="true" />
              ) : (
                <ChevronRight size={13} aria-hidden="true" />
              )}
              <span>{lt('Workspaces', '工作空间')}</span>
            </button>
          </div>
          {sectionOpen.workspaces && (
            <div
              ref={workspaceSorting.root}
              {...workspaceSorting.bindings}
              className="library-section-items library-sortable-list message-sortable"
              data-library-section="workspaces"
              aria-busy={reorderingWorkspaces || undefined}
            >
              {workspaceSorting.keys.map((cardId) => {
                const card = workspacesById.get(cardId);
                if (!card) return null;
                const emp = card.employeeId ? employeesById.get(card.employeeId) : undefined;
                return (
                  <button
                    key={card.id}
                    type="button"
                    data-sort-key={card.id}
                    data-tree-id={card.id}
                    aria-keyshortcuts={workspaceCards.length > 1 ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                    title={
                      workspaceCards.length > 1
                        ? lt(
                            `${card.title} · Drag to reorder (Alt + ↑/↓)`,
                            `${card.title} · 拖拽调整顺序（Alt + ↑/↓）`,
                          )
                        : card.title
                    }
                    className={`library-nav-row library-nav-leaf library-sortable-row${!hasActiveSubView && (currentFolderId === card.id || currentFolderId.startsWith(card.id + '|')) ? ' is-active' : ''}`}
                    onClick={() => onNavigateToFolder(card.id, card.title)}
                  >
                    {emp ? (
                      <span className="library-nav-avatar">
                        <EmployeePortrait
                          employeeId={emp.id}
                          avatar={emp.avatar}
                          color={emp.color}
                        />
                      </span>
                    ) : (
                      renderVarietyLucideIcon(card.variety)
                    )}
                    <span className="library-nav-label">{card.title}</span>
                    {workspaceCards.length > 1 && (
                      <span className="library-nav-grip" data-sort-handle aria-hidden="true">
                        <GripVertical size={12} aria-hidden="true" />
                      </span>
                    )}
                  </button>
                );
              })}
              {workspaceSorting.announcement && (
                <span className="sr-only" role="status">
                  {workspaceSorting.announcement}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Chats & Channels */}
        {messageCards.length > 0 && (
          <div className="library-tree-section">
            <div className="library-section-heading">
              <button
                type="button"
                className="library-section-toggle"
                aria-expanded={sectionOpen.messages}
                onClick={() => setSectionOpen((s) => ({ ...s, messages: !s.messages }))}
              >
                {sectionOpen.messages ? (
                  <ChevronDown size={13} aria-hidden="true" />
                ) : (
                  <ChevronRight size={13} aria-hidden="true" />
                )}
                <span>{lt('Chats & Channels', '会话与频道')}</span>
              </button>
            </div>
            {sectionOpen.messages && (
              <div
                ref={messageSorting.root}
                {...messageSorting.bindings}
                className="library-section-items library-sortable-list message-sortable"
                data-library-section="messages"
                aria-busy={reorderingMessages || undefined}
              >
                {messageSorting.keys.map((cardId) => {
                  const card = messagesById.get(cardId);
                  if (!card) return null;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      data-sort-key={card.id}
                      data-tree-id={card.id}
                      aria-keyshortcuts={messageCards.length > 1 ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                      title={
                        messageCards.length > 1
                          ? lt(
                              `${card.title} · Drag to reorder (Alt + ↑/↓)`,
                              `${card.title} · 拖拽调整顺序（Alt + ↑/↓）`,
                            )
                          : card.title
                      }
                      className={`library-nav-row library-nav-leaf library-sortable-row${!hasActiveSubView && (currentFolderId === card.id || currentFolderId.startsWith(card.id + '|')) ? ' is-active' : ''}`}
                      onClick={() => onNavigateToFolder(card.id, card.title)}
                    >
                      {card.group ? (
                        <span className="library-nav-avatar is-group-avatar">
                          <GroupAvatar group={card.group} store={sessionStore} />
                        </span>
                      ) : card.channel ? (
                        <span className="library-nav-avatar is-channel-avatar">
                          <ChannelAvatar
                            kind={card.channel.kind}
                            avatar={card.channel.avatar}
                            name={card.channel.name}
                          />
                        </span>
                      ) : (
                        renderVarietyLucideIcon(card.variety)
                      )}
                      <span className="library-nav-label">{card.title}</span>
                      {messageCards.length > 1 && (
                        <span className="library-nav-grip" data-sort-handle aria-hidden="true">
                          <GripVertical size={12} aria-hidden="true" />
                        </span>
                      )}
                    </button>
                  );
                })}
                {messageSorting.announcement && (
                  <span className="sr-only" role="status">
                    {messageSorting.announcement}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Compact Storage Meter Footer */}
      <button
        type="button"
        className="library-storage-meter"
        data-loading={!overview ? 'true' : undefined}
        data-library-overview-trigger="true"
        data-open-storage="true"
        onClick={onOpenStorageModal}
      >
        <div className="library-storage-meter-head">
          <span>{lt('Storage Overview', '存储空间总览')}</span>
          <strong>{overview ? formatBytes(overview.totalBytes) : '—'}</strong>
        </div>
        <div className="library-storage-meter-bar">
          {storageSegments.length > 0 ? (
            storageSegments.map((segment) => (
              <span
                key={segment.id}
                style={{
                  width: `${segment.pct}%`,
                  background:
                    (DOMAIN_COLORS as Record<string, string>)[segment.id] || 'var(--accent)',
                }}
              />
            ))
          ) : (
            <span className="library-storage-meter-shimmer" aria-hidden="true" />
          )}
        </div>
        <div className="library-storage-meter-meta">
          <span>
            {lt(
              englishCount(overview?.totalFiles ?? 0, 'file'),
              `共 ${overview?.totalFiles ?? 0} 个文件`,
            )}
          </span>
        </div>
      </button>

      <div
        className="library-sidebar-resizer"
        title={lt('Drag to resize · Drag left or double-click to collapse', '拖拽调整宽度 · 向左拖到底或双击收起')}
        onDoubleClick={() => onCollapseSidebar?.()}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const startX = e.clientX;
          const startW = sidebarRef.current?.getBoundingClientRect().width ?? sidebarWidth;
          let latestWidth = startW;
          let collapseArmed = false;
          sidebarRef.current?.classList.add('is-resizing');
          const move = (ev: PointerEvent) => {
            if (ev.buttons === 0) {
              up();
              return;
            }
            const rawWidth = startW + ev.clientX - startX;
            collapseArmed = Boolean(onCollapseSidebar) && rawWidth < 115;
            sidebarRef.current?.classList.toggle('is-collapse-armed', collapseArmed);
            latestWidth = Math.max(210, Math.min(360, rawWidth));
            sidebarRef.current?.style.setProperty('--library-sidebar-width', `${latestWidth}px`);
          };
          const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            window.removeEventListener('blur', up);
            sidebarRef.current?.classList.remove('is-resizing', 'is-collapse-armed');
            if (collapseArmed && onCollapseSidebar) {
              sidebarRef.current?.style.setProperty('--library-sidebar-width', `${sidebarWidth}px`);
              onCollapseSidebar();
              return;
            }
            const nextWidth = Math.round(latestWidth);
            setSidebarWidth(nextWidth);
            saveLibraryPrefs({ sidebarWidth: nextWidth });
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
          window.addEventListener('pointercancel', up);
          window.addEventListener('blur', up);
        }}
      />
    </aside>
  );
});
