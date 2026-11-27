import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowLeft,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderKanban,
  FolderOpen,
  GripVertical,
  MessageSquare,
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
  renderHostOSIcon,
  type ShelfFolderCard,
} from './libraryViewModel';

type StoredSession = Store['sessions'][number];

function renderVarietyLucideIcon(variety: ShelfFolderCard['variety']) {
  switch (variety) {
    case 'employee':
      return <FolderOpen size={14} aria-hidden="true" />;
    case 'group':
      return <Users size={14} aria-hidden="true" />;
    case 'channel':
      return <Radio size={14} aria-hidden="true" />;
    case 'direct':
      return <MessageSquare size={14} aria-hidden="true" />;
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
  onOpenAccess: (target: 'host') => void;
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
  savedClipCount,
  cloudHosts = [],
  employeesById,
  overview,
  storageSegments,
  messagesSectionSignal,
  onBackToConversation,
  onCollapseSidebar,
  onExpandHosts,
  onNavigateToFolder,
  onOpenAccess,
  onOpenHostModal,
  onOpenStorageModal,
  onReorderWorkspaces,
  onReorderMessages,
  onReorderHosts,
}: LibrarySidebarProps) {
  useI18n();

  const [sidebarWidth, setSidebarWidth] = useState(() => loadLibraryPrefs().sidebarWidth);
  const [sectionOpen, setSectionOpen] = useState({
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
    identity: 'library-hosts',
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

  useEffect(() => {
    if (sectionOpen.hosts) {
      onExpandHosts?.();
    }
  }, [sectionOpen.hosts, onExpandHosts]);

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

        <button
          type="button"
          data-tree-id="saved-clips"
          className={`library-nav-row${!hasActiveSubView && currentFolderId === 'saved-clips' ? ' is-active' : ''}`}
          onClick={() => onNavigateToFolder('saved-clips', lt('Saved Clips', '已收藏情报'))}
        >
          <Bookmark size={14} aria-hidden="true" />
          <span className="library-nav-label">{lt('Saved Clips', '已收藏情报')}</span>
          {savedClipCount !== undefined && (
            <small className="library-nav-count">{savedClipCount}</small>
          )}
        </button>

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

        {/* Cloud Hosts */}
        <div className="library-tree-section" data-library-hosts-section="true">
          <div className="library-section-heading">
            <button
              type="button"
              className="library-section-toggle"
              aria-expanded={sectionOpen.hosts}
              onClick={() =>
                setSectionOpen((s) => {
                  const next = !s.hosts;
                  if (next) onExpandHosts?.();
                  return { ...s, hosts: next };
                })
              }
            >
              {sectionOpen.hosts ? (
                <ChevronDown size={13} aria-hidden="true" />
              ) : (
                <ChevronRight size={13} aria-hidden="true" />
              )}
              <span>{lt('Cloud Hosts', '云主机')}</span>
            </button>
            <div className="library-section-actions">
              <button
                type="button"
                className="library-section-perm-btn"
                data-host-access="true"
                title={lt('Host Permissions', '云主机授权')}
                aria-label={lt('Host Permissions', '云主机授权')}
                onClick={() => onOpenAccess('host')}
              >
                <Shield size={13} aria-hidden="true" />
              </button>
              {onOpenHostModal && (
                <button
                  type="button"
                  data-add-cloud-host="true"
                  title={lt('Add Cloud Host', '添加云主机')}
                  aria-label={lt('Add Cloud Host', '添加云主机')}
                  onClick={() => onOpenHostModal(null)}
                >
                  <Plus size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          {sectionOpen.hosts && (
            <div
              ref={hostSorting.root}
              {...hostSorting.bindings}
              className="library-section-items library-sortable-list message-sortable"
              data-library-section="hosts"
              aria-busy={reorderingHosts || undefined}
            >
              <button
                type="button"
                data-tree-id="hosts"
                className={`library-nav-row library-nav-leaf${!hasActiveSubView && currentFolderId === 'hosts' ? ' is-active' : ''}`}
                onClick={() => onNavigateToFolder('hosts', lt('Cloud Hosts', '云主机'))}
              >
                <Server size={14} aria-hidden="true" />
                <span className="library-nav-label">{lt('All Cloud Hosts', '全部云主机')}</span>
                <small className="library-nav-count">{cloudHosts.length}</small>
              </button>
              {hostSorting.keys.map((hostId) => {
                const host = hostsById.get(hostId);
                if (!host) return null;
                const folderId = `host:${host.id}`;
                const hostState = host.status
                  ? host.status.connected
                    ? 'online'
                    : 'offline'
                  : 'unknown';
                return (
                  <button
                    key={host.id}
                    type="button"
                    data-sort-key={host.id}
                    data-tree-id={folderId}
                    aria-keyshortcuts={cloudHosts.length > 1 ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
                    title={
                      cloudHosts.length > 1
                        ? lt(
                            `${host.name} (${host.host}) · Drag to reorder (Alt + ↑/↓)`,
                            `${host.name} (${host.host}) · 拖拽调整顺序（Alt + ↑/↓）`,
                          )
                        : `${host.name} (${host.host})`
                    }
                    className={`library-nav-row library-nav-leaf library-sortable-row${!hasActiveSubView && (currentFolderId === folderId || currentFolderId.startsWith(folderId + '|')) ? ' is-active' : ''}`}
                    onClick={() => onNavigateToFolder(folderId, host.name)}
                  >
                    <span className="library-nav-os-icon">{renderHostOSIcon(host)}</span>
                    <span className="library-nav-label">{host.name}</span>
                    <span className="library-host-dot" data-state={hostState} aria-hidden="true" />
                    {cloudHosts.length > 1 && (
                      <span className="library-nav-grip" data-sort-handle aria-hidden="true">
                        <GripVertical size={12} aria-hidden="true" />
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
