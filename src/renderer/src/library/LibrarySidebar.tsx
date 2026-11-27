import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Bookmark } from 'lucide-react';
import '../styles/message-sorting.css';
import type { LibraryOverview as OverviewData } from '../../../shared/library-api';
import type { CloudHost } from '../../../shared/remote';
import type { Store } from '../../../shared/types';
import { useSortableList } from '../chat/useSortableList';
import { ChannelAvatar } from '../components/ChannelAvatar';
import { EmployeePortrait } from '../components/EmployeePortrait';
import { GroupAvatar } from '../components/GroupAvatar';
import { Icon } from '../components/Icon';
import { loadLibraryPrefs, saveLibraryPrefs } from './libraryCache';
import { formatBytes, lt, useI18n } from './libraryText';
import {
  DOMAIN_COLORS,
  englishCount,
  renderHostOSIcon,
  varietyIcon,
  type ShelfFolderCard,
} from './libraryViewModel';

type StoredSession = Store['sessions'][number];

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
  cloudHosts: CloudHost[];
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
  onOpenHostModal: (host?: CloudHost | null) => void;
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
  cloudHosts,
  employeesById,
  overview,
  storageSegments,
  messagesSectionSignal,
  onBackToConversation,
  onCollapseSidebar,
  onExpandHosts,
  onNavigateToFolder,
  onOpenAccess,
  onOpenCreateStudySet,
  onOpenHostModal,
  onOpenStorageModal,
  onReorderWorkspaces,
  onReorderMessages,
  onReorderHosts,
}: LibrarySidebarProps) {
  useI18n();

  const [sidebarWidth, setSidebarWidth] = useState(() => loadLibraryPrefs().sidebarWidth);
  const [sectionOpen, setSectionOpen] = useState({
    studies: true,
    workspaces: true,
    messages: true,
    hosts: true,
  });
  const [reorderingWorkspaces, setReorderingWorkspaces] = useState(false);
  const [reorderingMessages, setReorderingMessages] = useState(false);
  const [reorderingHosts, setReorderingHosts] = useState(false);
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

  const hostsById = useMemo(
    () => new Map(cloudHosts.map((host) => [host.id, host])),
    [cloudHosts],
  );
  const hostKeys = useMemo(() => cloudHosts.map((host) => host.id), [cloudHosts]);
  const hostSorting = useSortableList({
    keys: hostKeys,
    identity: 'library-cloud-hosts',
    axis: 'y',
    disabled: !onReorderHosts || reorderingHosts || cloudHosts.length < 2,
    label: (id) => hostsById.get(id)?.name ?? id,
    save: async (ids) => {
      if (!onReorderHosts) return false;
      setReorderingHosts(true);
      try {
        return await onReorderHosts(ids);
      } finally {
        setReorderingHosts(false);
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
            <Icon name="arrow-left" />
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
          <Icon name="folder-library" />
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
              <Icon name={sectionOpen.studies ? 'chevron-down' : 'chevron-right'} />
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
                <Icon name="shield" />
              </button>
              <button
                type="button"
                data-create-study-set="true"
                title={lt('New Study Set', '新建学习集')}
                aria-label={lt('New Study Set', '新建学习集')}
                onClick={onOpenCreateStudySet}
              >
                <Icon name="add" />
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
                <Icon name="book" />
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
                <Icon name="layers" />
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

        {/* Employee & Shared Workspaces */}
        <div className="library-tree-section">
          <div className="library-section-heading">
            <button
              type="button"
              className="library-section-toggle"
              onClick={() => setSectionOpen((s) => ({ ...s, workspaces: !s.workspaces }))}
            >
              <Icon name={sectionOpen.workspaces ? 'chevron-down' : 'chevron-right'} />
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
                      <Icon name={varietyIcon(card.variety)} />
                    )}
                    <span className="library-nav-label">{card.title}</span>
                    {workspaceCards.length > 1 && (
                      <span className="library-nav-grip" data-sort-handle aria-hidden="true">
                        <Icon name="gripper" />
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
                onClick={() => setSectionOpen((s) => ({ ...s, messages: !s.messages }))}
              >
                <Icon name={sectionOpen.messages ? 'chevron-down' : 'chevron-right'} />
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
                        <Icon name={varietyIcon(card.variety)} />
                      )}
                      <span className="library-nav-label">{card.title}</span>
                      {messageCards.length > 1 && (
                        <span className="library-nav-grip" data-sort-handle aria-hidden="true">
                          <Icon name="gripper" />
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

        {/* Cloud Hosts */}
        <div className="library-tree-section">
          <div className="library-section-heading">
            <button
              type="button"
              className="library-section-toggle"
              aria-expanded={sectionOpen.hosts}
              onClick={() => {
                const nextOpen = !sectionOpen.hosts;
                setSectionOpen((s) => ({ ...s, hosts: nextOpen }));
                if (nextOpen) onExpandHosts?.();
              }}
            >
              <Icon name={sectionOpen.hosts ? 'chevron-down' : 'chevron-right'} />
              <span>{lt('Cloud Hosts', '云主机')}</span>
              <small>{cloudHosts.length}</small>
            </button>
            <div className="library-section-actions">
              <button
                type="button"
                className="library-section-perm-btn"
                data-host-access="true"
                title={lt('Cloud Host Permissions', '云主机访问授权')}
                aria-label={lt('Cloud Host Permissions', '云主机访问授权')}
                onClick={() => onOpenAccess('host')}
              >
                <Icon name="shield" />
              </button>
              <button
                type="button"
                data-create-host="true"
                title={lt('Add Cloud Host', '添加云主机')}
                aria-label={lt('Add Cloud Host', '添加云主机')}
                onClick={() => onOpenHostModal(null)}
              >
                <Icon name="add" />
              </button>
            </div>
          </div>
          {sectionOpen.hosts && (
            <div className="library-section-items">
              <button
                type="button"
                data-tree-id="hosts"
                className={`library-nav-row library-nav-leaf${!hasActiveSubView && currentFolderId === 'hosts' ? ' is-active' : ''}`}
                onClick={() => onNavigateToFolder('hosts', lt('Cloud Hosts', '云主机'))}
              >
                <Icon name="server-environment" />
                <span className="library-nav-label">{lt('All Cloud Hosts', '全部云主机')}</span>
                <small className="library-nav-count">{cloudHosts.length}</small>
              </button>
              {cloudHosts.length === 0 ? (
                <button
                  type="button"
                  className="library-nav-row library-nav-leaf"
                  onClick={() => onOpenHostModal(null)}
                >
                  <Icon name="add" />
                  <span className="library-nav-label">{lt('Add SSH Host…', '添加 SSH 云主机…')}</span>
                </button>
              ) : (
                <div
                  ref={hostSorting.root}
                  {...hostSorting.bindings}
                  className="library-host-list message-sortable"
                  aria-busy={reorderingHosts || undefined}
                >
                  {hostSorting.keys.map((hostId) => {
                    const host = hostsById.get(hostId);
                    if (!host) return null;
                    return (
                      <button
                        key={host.id}
                        type="button"
                        data-sort-key={host.id}
                        data-tree-id={`host:${host.id}`}
                        aria-keyshortcuts={cloudHosts.length > 1 ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                        title={
                          cloudHosts.length > 1
                            ? lt(
                                `${host.name} · Drag to reorder (Alt + ↑/↓)`,
                                `${host.name} · 拖拽调整顺序（Alt + ↑/↓）`,
                              )
                            : host.name
                        }
                        className={`library-nav-row library-nav-leaf library-host-sortable-row${!hasActiveSubView && (currentFolderId === `host:${host.id}` || currentFolderId.startsWith(`host:${host.id}|`)) ? ' is-active' : ''}`}
                        onClick={() => onNavigateToFolder(`host:${host.id}`, host.name)}
                      >
                        <span className="library-nav-os-icon">{renderHostOSIcon(host)}</span>
                        <span className="library-nav-label">{host.name}</span>
                        {cloudHosts.length > 1 && (
                          <span className="library-nav-grip" data-sort-handle aria-hidden="true">
                            <Icon name="gripper" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                  {hostSorting.announcement && (
                    <span className="sr-only" role="status">
                      {hostSorting.announcement}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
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
          <span>
            {lt(englishCount(cloudHosts.length, 'host'), `${cloudHosts.length} 台云主机`)}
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
