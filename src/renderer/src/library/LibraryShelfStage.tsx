import { memo, useMemo } from 'react';
import { Bookmark, ExternalLink, NotebookText, Radio, Sparkles } from 'lucide-react';
import type { AssetNode } from '../../../shared/asset-schema';
import type { ChannelView } from '../../../shared/channels';
import type { ChatGroupView } from '../../../shared/chat-groups';
import type { CloudHost } from '../../../shared/remote';
import type { Store } from '../../../shared/types';
import { ChannelAvatar } from '../components/ChannelAvatar';
import { EmployeePortrait } from '../components/EmployeePortrait';
import { GroupAvatar } from '../components/GroupAvatar';
import { Icon } from '../components/Icon';
import { LibraryListTable, type LibraryListTableHandle } from './LibraryListTable';
import { LibraryShelfGrid, type LibraryShelfGridHandle } from './LibraryShelfGrid';
import { formatRelativeTime, lt, useI18n } from './libraryText';
import type { FolderSort, FolderSortDir, LibraryViewMode, PageHeaderInfo, ShowToastFn } from './libraryTypes';
import {
  employeeMatchesFolderName,
  englishCount,
  renderHostOSIcon,
  resolveHostOSKind,
  type ShelfFolderCard,
  type StudySetSummary,
} from './libraryViewModel';

type StoredSession = Store['sessions'][number];

export type SavedClipItem = {
  id: string;
  conversation: string;
  title: string;
  snippet: string;
  author?: string;
  time?: number;
  url?: string;
  channelId?: string;
};

export type LibraryShelfStageProps = {
  isRootCategory: boolean;
  currentFolderId: string;
  pageHeaderInfo: PageHeaderInfo;
  viewMode: LibraryViewMode;
  displayedRootCards: ShelfFolderCard[];
  folderEntries: AssetNode[];
  folderLoading: boolean;
  folderLoadingMore: boolean;
  folderNextOffset: number | null;
  folderSort: FolderSort;
  folderSortDir: FolderSortDir;
  showHidden: boolean;
  folderError: string;
  selectedId: string | null;
  canWriteCurrentFolder: boolean;
  activeEmployeeInFolder: StoredSession | null;
  activeGroupInFolder?: ChatGroupView | null;
  activeChannelInFolder?: ChannelView | null;
  activeHostInFolder: CloudHost | null;
  cloudHosts: CloudHost[];
  employeesById: Map<string, StoredSession>;
  shelfScrollRef: React.RefObject<HTMLDivElement | null>;
  listScrollRef: React.RefObject<HTMLDivElement | null>;
  shelfGridRef: React.RefObject<LibraryShelfGridHandle | null>;
  listTableRef: React.RefObject<LibraryListTableHandle | null>;
  lastFolderNavAtRef: React.MutableRefObject<number>;
  onSelectId: (id: string | null) => void;
  onSortChange: (sort: FolderSort) => void;
  onHeaderSort: (sort: FolderSort) => void;
  onShowHiddenChange: (hidden: boolean) => void;
  onLoadMore: () => void;
  onOpenShelfCard: (card: ShelfFolderCard) => void;
  onAskBotCard?: (card: ShelfFolderCard, anchorRect: DOMRect) => void;
  onOpenHostModal: (host?: CloudHost | null) => void;
  onOpenCreateStudySet: () => void;
  onEditHost: (host: CloudHost) => void;
  onHostPermissions: (host: CloudHost) => void;
  onRenameStudySet: (set: StudySetSummary) => void;
  onExportStudySet: (set: StudySetSummary) => void;
  onStudySetPermissions: (set: StudySetSummary) => void;
  onTrashStudySet: (set: StudySetSummary) => void;
  onOpenEntry: (entry: AssetNode) => void;
  onAskBotEntry?: (entry: AssetNode, anchorRect: DOMRect) => void;
  onPushToMissionEntry?: (entry: AssetNode) => void;
  onQuickLookEntry: (entry: AssetNode) => void;
  onAddBookToStudy: (entry: AssetNode) => void;
  onRenameEntry: (entry: AssetNode) => void;
  onTrashEntry: (entry: AssetNode) => void;
  onTriggerReaderImport: () => void;
  onTriggerUpload: () => void;
  showToast: ShowToastFn;
  savedClips?: SavedClipItem[];
  savedClipsLoading?: boolean;
  onOpenSavedClip?: (clip: SavedClipItem) => void;
  onPushSavedClipToMission?: (clip: SavedClipItem) => void;
  onAskBotSavedClip?: (clip: SavedClipItem) => void;
};

export const LibraryShelfStage = memo(function LibraryShelfStage({
  isRootCategory,
  currentFolderId,
  pageHeaderInfo,
  viewMode,
  displayedRootCards,
  folderEntries,
  folderLoading,
  folderLoadingMore,
  folderNextOffset,
  folderSort,
  folderSortDir,
  showHidden,
  folderError,
  selectedId,
  canWriteCurrentFolder,
  activeEmployeeInFolder,
  activeGroupInFolder,
  activeChannelInFolder,
  activeHostInFolder,
  cloudHosts,
  employeesById,
  shelfScrollRef,
  listScrollRef,
  shelfGridRef,
  listTableRef,
  lastFolderNavAtRef,
  onSelectId,
  onSortChange,
  onHeaderSort,
  onShowHiddenChange,
  onLoadMore,
  onOpenShelfCard,
  onAskBotCard,
  onOpenHostModal,
  onOpenCreateStudySet,
  onEditHost,
  onHostPermissions,
  onRenameStudySet,
  onExportStudySet,
  onStudySetPermissions,
  onTrashStudySet,
  onOpenEntry,
  onAskBotEntry,
  onPushToMissionEntry,
  onQuickLookEntry,
  onAddBookToStudy,
  onRenameEntry,
  onTrashEntry,
  onTriggerReaderImport,
  onTriggerUpload,
  showToast,
  savedClips,
  savedClipsLoading = false,
  onOpenSavedClip,
  onPushSavedClipToMission,
  onAskBotSavedClip,
}: LibraryShelfStageProps) {
  useI18n();
  const sessionStore = useMemo(
    () => ({ sessions: Array.from(employeesById.values()) }),
    [employeesById],
  );
  const groupMemberRoster = useMemo(() => {
    if (!activeGroupInFolder?.members?.length) return [];
    return activeGroupInFolder.members
      .map((member) => {
        const emp = employeesById.get(member.id);
        if (!emp) return null;
        const folderEntry = folderEntries.find(
          (entry) =>
            entry.directory &&
            !entry.id.startsWith('published:') &&
            (entry.owner?.employee === emp.id || employeeMatchesFolderName(emp, entry.name)),
        );
        return { emp, folderEntry };
      })
      .filter((item): item is { emp: StoredSession; folderEntry: AssetNode | undefined } => Boolean(item));
  }, [activeGroupInFolder, employeesById, folderEntries]);

  if (currentFolderId === 'saved-clips') {
    const clips = savedClips ?? [];
    return (
      <div ref={shelfScrollRef} className="library-shelf-scroll" data-saved-clips-view="true">
        <header className="library-page-header">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, width: '100%', minWidth: 0 }}>
            <div style={{ minWidth: 0, flex: '1 1 180px' }}>
              <h1 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 700, letterSpacing: '-0.4px', overflowWrap: 'anywhere' }}>
                {pageHeaderInfo.title || lt('Saved Clips', '已收藏情报')}
              </h1>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fg-dim)' }}>
                {pageHeaderInfo.subtitle ||
                  lt(
                    'Bookmarked channel intel and conversation excerpts ready for AI analysis or Mission.',
                    '来自频道与会话的收藏情报，可一键派给 AI 员工分析或推入 Mission。',
                  )}
              </p>
            </div>
          </div>
        </header>

        {savedClipsLoading && clips.length === 0 ? (
          <div
            className="library-skeleton-list"
            role="status"
            aria-label={lt('Loading saved clips…', '正在加载已收藏情报…')}
          >
            {Array.from({ length: 5 }).map((_, idx) => (
              <div key={idx} className="library-skeleton-row" aria-hidden="true">
                <span className="library-skeleton-thumb-sm" />
                <span className="library-skeleton-line is-name" />
                <span className="library-skeleton-line is-meta" />
              </div>
            ))}
          </div>
        ) : clips.length === 0 ? (
          <div className="hub-empty-state library-empty-folder library-empty-state">
            <span className="library-empty-icon" aria-hidden="true">
              <Bookmark size={24} />
            </span>
            <strong>{lt('No saved clips yet', '暂无已收藏情报')}</strong>
            <span>
              {lt(
                'Bookmark valuable channel posts or conversation messages to curate them here for quick AI follow-up or Mission publishing.',
                '在频道或会话中收藏重要情报后，它们会自动沉淀于此，方便随时问 Bot 或推入 Mission。',
              )}
            </span>
          </div>
        ) : (
          <div
            className="library-saved-clips-list"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))',
              gap: 12,
              padding: '4px 0 28px',
            }}
          >
            {clips.map((clip) => {
              const sourceLabel = clip.channelId || clip.conversation || lt('Channel', '频道');
              return (
                <article
                  key={clip.id}
                  className="library-saved-clip-card"
                  data-saved-clip-id={clip.id}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    padding: '14px 16px',
                    borderRadius: 12,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-elevated, var(--surface, transparent))',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 11.5,
                      color: 'var(--fg-dim)',
                    }}
                  >
                    <span
                      className="library-saved-clip-badge"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        padding: '2px 8px',
                        borderRadius: 999,
                        border: '1px solid var(--border)',
                        fontWeight: 500,
                        maxWidth: '65%',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <Radio size={11} aria-hidden="true" />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {sourceLabel}
                      </span>
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      {clip.author && <span>{clip.author}</span>}
                      {typeof clip.time === 'number' && Number.isFinite(clip.time) && (
                        <span>{formatRelativeTime(clip.time)}</span>
                      )}
                    </span>
                  </div>

                  <div style={{ minWidth: 0 }}>
                    <h3
                      style={{
                        margin: '0 0 6px',
                        fontSize: 14,
                        fontWeight: 600,
                        lineHeight: 1.35,
                        color: 'var(--fg)',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {clip.title || lt('Untitled clip', '未命名情报')}
                    </h3>
                    {clip.snippet && (
                      <p
                        style={{
                          margin: 0,
                          fontSize: 12.5,
                          lineHeight: 1.55,
                          color: 'var(--fg-dim)',
                          display: '-webkit-box',
                          WebkitLineClamp: 3,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {clip.snippet}
                      </p>
                    )}
                  </div>

                  <div
                    className="library-saved-clip-actions"
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 6,
                      marginTop: 'auto',
                      paddingTop: 4,
                    }}
                  >
                    {onAskBotSavedClip && (
                      <button
                        type="button"
                        className="library-topbar-action"
                        data-clip-ask-bot={clip.id}
                        onClick={() => onAskBotSavedClip(clip)}
                      >
                        <Sparkles size={13} aria-hidden="true" />
                        <span>{lt('Ask Bot', '问 Bot')}</span>
                      </button>
                    )}
                    {onPushSavedClipToMission && (
                      <button
                        type="button"
                        className="library-topbar-action"
                        data-clip-push-mission={clip.id}
                        onClick={() => onPushSavedClipToMission(clip)}
                      >
                        <NotebookText size={13} aria-hidden="true" />
                        <span>{lt('Push to Mission', '推入 Mission')}</span>
                      </button>
                    )}
                    {(onOpenSavedClip || clip.url) && (
                      <button
                        type="button"
                        className="library-topbar-action"
                        data-clip-open-original={clip.id}
                        onClick={() => {
                          if (onOpenSavedClip) {
                            onOpenSavedClip(clip);
                          } else if (clip.url) {
                            window.open(clip.url, '_blank', 'noopener,noreferrer');
                          }
                        }}
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        <span>{lt('View Original', '查看原帖')}</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  if (isRootCategory) {
    return (
      <div ref={shelfScrollRef} className="library-shelf-scroll">
        <header className="library-page-header">
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, width: '100%', minWidth: 0 }}>
            <div style={{ minWidth: 0, flex: '1 1 180px' }}>
              <h1 style={{ margin: '0 0 4px', fontSize: 22, fontWeight: 700, letterSpacing: '-0.4px', overflowWrap: 'anywhere' }}>
                {pageHeaderInfo.title}
              </h1>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fg-dim)' }}>
                {activeGroupInFolder
                  ? `${lt(englishCount(activeGroupInFolder.members.length, 'member'), `${activeGroupInFolder.members.length} 位成员`)} · ${pageHeaderInfo.subtitle}`
                  : pageHeaderInfo.subtitle}
              </p>
              {groupMemberRoster.length > 0 && currentFolderId === `group:${activeGroupInFolder?.id}` && (
                <div className="library-header-member-strip" aria-label={lt('Group members', '群组成员')}>
                  {groupMemberRoster.slice(0, 8).map(({ emp, folderEntry }) =>
                    folderEntry ? (
                      <button
                        key={emp.id}
                        type="button"
                        className="library-header-member-pill is-interactive"
                        title={lt(`Open ${emp.title}'s folder`, `打开「${emp.title}」角色目录`)}
                        onClick={() => onOpenEntry(folderEntry)}
                      >
                        <EmployeePortrait
                          employeeId={emp.id}
                          avatar={emp.avatar}
                          color={emp.color}
                        />
                        <span>{emp.title}</span>
                      </button>
                    ) : (
                      <span key={emp.id} className="library-header-member-pill">
                        <EmployeePortrait
                          employeeId={emp.id}
                          avatar={emp.avatar}
                          color={emp.color}
                        />
                        <span>{emp.title}</span>
                      </span>
                    ),
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        {displayedRootCards.length === 0 ? (
          <div className="library-empty-folder library-empty-state">
            <span className="library-empty-icon" aria-hidden="true">
              <Icon name={currentFolderId === 'study-sets' ? 'layers' : 'server-environment'} />
            </span>
            <strong>
              {currentFolderId === 'study-sets'
                ? lt('No Study Sets yet', '暂无学习集')
                : lt('No Cloud Hosts configured', '暂未添加云主机')}
            </strong>
            <span>
              {currentFolderId === 'study-sets'
                ? lt(
                    'Create a Study Set to build Study Studio mind maps and FSRS flashcards across your documents.',
                    '新建一个学习集，即可针对文献建立精读摘录脑图与 FSRS 间隔复习卡片。',
                  )
                : lt(
                    'Add a remote SSH server to browse its directories and authorize Agents.',
                    '添加远端 SSH 云主机以作为文件夹浏览并为员工分配权限。',
                  )}
            </span>
            <div className="library-empty-actions">
              <button
                type="button"
                className="library-topbar-action is-primary"
                onClick={() =>
                  currentFolderId === 'study-sets'
                    ? onOpenCreateStudySet()
                    : onOpenHostModal(null)
                }
              >
                <Icon name="add" />
                <span>
                  {currentFolderId === 'study-sets'
                    ? lt('New Study Set', '新建学习集')
                    : lt('Add Cloud Host', '添加云主机')}
                </span>
              </button>
            </div>
          </div>
        ) : viewMode === 'grid' ? (
          <LibraryShelfGrid
            ref={shelfGridRef}
            mode="root"
            currentFolderId={currentFolderId}
            displayedRootCards={displayedRootCards}
            employeesById={employeesById}
            selectedId={selectedId}
            onSelectId={onSelectId}
            onOpenShelfCard={onOpenShelfCard}
            onAskBotCard={onAskBotCard}
            onEditHost={onEditHost}
            onHostPermissions={onHostPermissions}
            onRenameStudySet={onRenameStudySet}
            onExportStudySet={onExportStudySet}
            onStudySetPermissions={onStudySetPermissions}
            onTrashStudySet={onTrashStudySet}
          />
        ) : (
          <LibraryListTable
            ref={listTableRef}
            mode="root"
            displayedRootCards={displayedRootCards}
            employeesById={employeesById}
            selectedId={selectedId}
            onSelectId={onSelectId}
            onOpenShelfCard={onOpenShelfCard}
            onAskBotCard={onAskBotCard}
            onEditHost={onEditHost}
            onHostPermissions={onHostPermissions}
            onRenameStudySet={onRenameStudySet}
            onExportStudySet={onExportStudySet}
            onStudySetPermissions={onStudySetPermissions}
            onTrashStudySet={onTrashStudySet}
          />
        )}
      </div>
    );
  }

  return (
    <div ref={shelfScrollRef} className="library-shelf-scroll">
      <header className="library-page-header">
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, width: '100%', minWidth: 0 }}>
          <div className="library-page-header-identity" style={{ minWidth: 0, flex: '1 1 200px' }}>
            {activeEmployeeInFolder ? (
              <span className="library-header-avatar">
                <EmployeePortrait
                  employeeId={activeEmployeeInFolder.id}
                  avatar={activeEmployeeInFolder.avatar}
                  color={activeEmployeeInFolder.color}
                  large
                />
              </span>
            ) : activeGroupInFolder ? (
              <span className="library-header-avatar is-group-avatar">
                <GroupAvatar group={activeGroupInFolder} store={sessionStore} large />
              </span>
            ) : activeChannelInFolder ? (
              <span className="library-header-avatar is-channel-avatar">
                <ChannelAvatar
                  kind={activeChannelInFolder.kind}
                  avatar={activeChannelInFolder.avatar}
                  name={activeChannelInFolder.name}
                />
              </span>
            ) : activeHostInFolder ? (
              <span className="library-header-os-icon" data-host-os={resolveHostOSKind(activeHostInFolder)}>
                {renderHostOSIcon(activeHostInFolder)}
              </span>
            ) : null}
            <div style={{ minWidth: 0 }}>
              <h1 style={{ margin: '0 0 4px', fontSize: 21, fontWeight: 700, letterSpacing: '-0.35px', overflowWrap: 'anywhere' }}>
                {pageHeaderInfo.title}
              </h1>
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fg-dim)' }}>
                {activeGroupInFolder
                  ? `${lt(englishCount(activeGroupInFolder.members.length, 'member'), `${activeGroupInFolder.members.length} 位成员`)} · ${pageHeaderInfo.subtitle}`
                  : pageHeaderInfo.subtitle}
              </p>
              {groupMemberRoster.length > 0 && currentFolderId === `group:${activeGroupInFolder?.id}` && (
                <div className="library-header-member-strip" aria-label={lt('Group members', '群组成员')}>
                  {groupMemberRoster.slice(0, 8).map(({ emp, folderEntry }) =>
                    folderEntry ? (
                      <button
                        key={emp.id}
                        type="button"
                        className="library-header-member-pill is-interactive"
                        title={lt(`Open ${emp.title}'s folder`, `打开「${emp.title}」角色目录`)}
                        onClick={() => onOpenEntry(folderEntry)}
                      >
                        <EmployeePortrait
                          employeeId={emp.id}
                          avatar={emp.avatar}
                          color={emp.color}
                        />
                        <span>{emp.title}</span>
                      </button>
                    ) : (
                      <span key={emp.id} className="library-header-member-pill">
                        <EmployeePortrait
                          employeeId={emp.id}
                          avatar={emp.avatar}
                          color={emp.color}
                        />
                        <span>{emp.title}</span>
                      </span>
                    ),
                  )}
                </div>
              )}
            </div>
          </div>
          <div className="library-folder-controls">
            <label className="library-sort-pill">
              <span>{lt('Sort', '排序')}</span>
              <select
                data-folder-sort="true"
                value={folderSort}
                onChange={(e) => onSortChange(e.target.value as FolderSort)}
              >
                <option value="name">{lt('Name', '名称')}</option>
                <option value="modified">{lt('Modified', '修改时间')}</option>
                <option value="size">{lt('Size', '大小')}</option>
              </select>
            </label>
            <label className={`library-hidden-toggle${showHidden ? ' is-checked' : ''}`}>
              <input
                type="checkbox"
                checked={showHidden}
                onChange={(e) => onShowHiddenChange(e.target.checked)}
              />
              <span>{lt('Hidden files', '显示隐藏文件')}</span>
            </label>
          </div>
        </div>
      </header>

      {folderError ? (
        <div className="library-folder-error">
          <strong>{lt('Unable to open folder', '无法读取此目录')}</strong>
          <p>{folderError}</p>
          {activeHostInFolder && (
            <button
              type="button"
              className="library-topbar-action"
              onClick={() => onEditHost(activeHostInFolder)}
            >
              <Icon name="settings-gear" />
              <span>{lt('Configure SSH Host', '检查云主机配置')}</span>
            </button>
          )}
        </div>
      ) : folderLoading && folderEntries.length === 0 ? (
        viewMode === 'grid' ? (
          <div
            className="library-skeleton-grid"
            role="status"
            aria-label={lt('Loading folder…', '正在加载目录内容…')}
          >
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="library-skeleton-card" aria-hidden="true">
                <div className="library-skeleton-thumb" />
                <div className="library-skeleton-line is-title" />
                <div className="library-skeleton-line is-sub" />
              </div>
            ))}
          </div>
        ) : (
          <div
            className="library-skeleton-list"
            role="status"
            aria-label={lt('Loading folder…', '正在加载目录内容…')}
          >
            {Array.from({ length: 7 }).map((_, idx) => (
              <div key={idx} className="library-skeleton-row" aria-hidden="true">
                <span className="library-skeleton-thumb-sm" />
                <span className="library-skeleton-line is-name" />
                <span className="library-skeleton-line is-meta" />
                <span className="library-skeleton-line is-meta" />
              </div>
            ))}
          </div>
        )
      ) : folderEntries.length === 0 ? (
        <div className="library-empty-folder library-empty-state">
          <span className="library-empty-icon" aria-hidden="true">
            <Icon name="folder-opened" />
          </span>
          <strong>{lt('This folder is empty.', '此文件夹暂无内容。')}</strong>
          <span>
            {canWriteCurrentFolder
              ? lt(
                  'Drop files anywhere in this view or upload them directly from your computer.',
                  '可直接将文件拖拽至此区域，或点击下方按钮上传文件。',
                )
              : lt(
                  'Files added to this space will appear here automatically.',
                  '添加到此空间的文件将会自动显示在这里。',
                )}
          </span>
          {canWriteCurrentFolder && (
            <div className="library-empty-actions">
              <button
                type="button"
                className="library-topbar-action is-primary"
                onClick={
                  currentFolderId.startsWith('reader:library')
                    ? onTriggerReaderImport
                    : onTriggerUpload
                }
              >
                <Icon name="cloud-upload" />
                <span>{lt('Upload Files', '上传文件')}</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {viewMode === 'grid' ? (
            <LibraryShelfGrid
              ref={shelfGridRef}
              mode="subfolder"
              folderEntries={folderEntries}
              folderLoading={folderLoading}
              selectedId={selectedId}
              activeEmployeeInFolder={activeEmployeeInFolder}
              activeGroupInFolder={activeGroupInFolder}
              activeHostInFolder={activeHostInFolder}
              cloudHosts={cloudHosts}
              employeesById={employeesById}
              shelfScrollRef={shelfScrollRef}
              lastFolderNavAtRef={lastFolderNavAtRef}
              onSelectId={onSelectId}
              onOpenEntry={onOpenEntry}
              onAskBotEntry={onAskBotEntry}
              onQuickLookEntry={onQuickLookEntry}
              onAddBookToStudy={onAddBookToStudy}
              onRenameEntry={onRenameEntry}
              onTrashEntry={onTrashEntry}
              showToast={showToast}
            />
          ) : (
            <LibraryListTable
              ref={listTableRef}
              mode="subfolder"
              folderEntries={folderEntries}
              folderLoading={folderLoading}
              folderSort={folderSort}
              folderSortDir={folderSortDir}
              selectedId={selectedId}
              activeEmployeeInFolder={activeEmployeeInFolder}
              activeGroupInFolder={activeGroupInFolder}
              employeesById={employeesById}
              listScrollRef={listScrollRef}
              lastFolderNavAtRef={lastFolderNavAtRef}
              onHeaderSort={onHeaderSort}
              onSelectId={onSelectId}
              onOpenEntry={onOpenEntry}
              onAskBotEntry={onAskBotEntry}
              onPushToMissionEntry={onPushToMissionEntry}
              onQuickLookEntry={onQuickLookEntry}
              onAddBookToStudy={onAddBookToStudy}
              onRenameEntry={onRenameEntry}
              onTrashEntry={onTrashEntry}
              showToast={showToast}
            />
          )}
          {folderNextOffset !== null && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '6px 0 30px' }}>
              <button
                type="button"
                className="library-topbar-action"
                data-folder-load-more="true"
                disabled={folderLoadingMore || folderLoading}
                onClick={onLoadMore}
              >
                <Icon name={folderLoadingMore ? 'loading' : 'chevron-down'} />
                <span>
                  {folderLoadingMore ? lt('Loading…', '加载中…') : lt('Load more', '加载更多')}
                </span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
});
