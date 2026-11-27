import { memo, type CSSProperties, type ReactNode } from 'react';
import { Download, Eye, FolderOpen, Layers, NotebookText, Sparkles } from 'lucide-react';
import type { AssetNode } from '../../../shared/asset-schema';
import type { CloudHost } from '../../../shared/remote';
import type { Store } from '../../../shared/types';
import { api } from '../api';
import { ChannelAvatar } from '../components/ChannelAvatar';
import { EmployeePortrait } from '../components/EmployeePortrait';
import { GroupAvatar } from '../components/GroupAvatar';
import { Icon } from '../components/Icon';
import { downloadFile, revealFile } from '../file-actions';
import { LibraryFileThumbnail } from './LibraryFileThumbnail';
import { prefetchLocalAssetInfo } from './libraryCache';
import { formatBytes, formatRelativeTime, lt, useI18n } from './libraryText';
import type { ShowToastFn } from './libraryTypes';
import {
  READER_FILE_RE,
  fileIconName,
  localizedEntryTitle,
  localizedFileKind,
  localizedVariety,
  renderHostOSIcon,
  varietyIcon,
  type ShelfFolderCard,
  type StudySetSummary,
} from './libraryViewModel';

type StoredSession = Store['sessions'][number];

export const INLINE_ACTIONS_STYLE: CSSProperties = {
  position: 'static',
  opacity: 1,
  transform: 'none',
  background: 'transparent',
  border: 0,
  padding: 0,
  boxShadow: 'none',
  justifyContent: 'flex-end',
};

export type ShelfCardActionsProps = {
  card: ShelfFolderCard;
  inline?: boolean;
  onAskBotCard?: (card: ShelfFolderCard, anchorRect: DOMRect) => void;
  onEditHost: (host: CloudHost) => void;
  onHostPermissions: (host: CloudHost) => void;
  onRenameStudySet: (set: StudySetSummary) => void;
  onExportStudySet: (set: StudySetSummary) => void;
  onStudySetPermissions: (set: StudySetSummary) => void;
  onTrashStudySet: (set: StudySetSummary) => void;
};

export const ShelfCardActions = memo(function ShelfCardActions({
  card,
  inline = false,
  onAskBotCard,
  onEditHost,
  onHostPermissions,
  onRenameStudySet,
  onExportStudySet,
  onStudySetPermissions,
  onTrashStudySet,
}: ShelfCardActionsProps) {
  useI18n();
  const askButton = onAskBotCard ? (
    <button
      type="button"
      className="is-ask-bot"
      data-ask-bot-card={card.id}
      title={lt('Dispatch to AI Team', '派给 AI 员工处理')}
      aria-label={lt('Dispatch to AI Team', '派给 AI 员工处理')}
      onClick={(e) => onAskBotCard(card, e.currentTarget.getBoundingClientRect())}
    >
      <Sparkles size={13} />
    </button>
  ) : null;
  if (card.host) {
    const host = card.host;
    return (
      <div
        className="library-card-actions"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={inline ? INLINE_ACTIONS_STYLE : undefined}
      >
        {askButton}
        <button
          type="button"
          title={lt('Edit Host', '编辑云主机')}
          aria-label={lt('Edit Host', '编辑云主机')}
          onClick={() => onEditHost(host)}
        >
          <Icon name="edit" />
        </button>
        <button
          type="button"
          title={lt('Host Permissions', '云主机授权')}
          aria-label={lt('Host Permissions', '云主机授权')}
          onClick={() => onHostPermissions(host)}
        >
          <Icon name="shield" />
        </button>
      </div>
    );
  }
  if (card.studySet) {
    const set = card.studySet;
    return (
      <div
        className="library-card-actions"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={inline ? INLINE_ACTIONS_STYLE : undefined}
      >
        {askButton}
        <button
          type="button"
          data-study-card-rename={set.id}
          title={lt('Rename Study Set', '重命名学习集')}
          aria-label={lt('Rename Study Set', '重命名学习集')}
          onClick={() => onRenameStudySet(set)}
        >
          <Icon name="edit" />
        </button>
        <button
          type="button"
          data-study-card-export={set.id}
          title={lt('Export Study Set', '导出学习集')}
          aria-label={lt('Export Study Set', '导出学习集')}
          onClick={() => onExportStudySet(set)}
        >
          <Download size={13} />
        </button>
        <button
          type="button"
          data-study-card-access={set.id}
          title={lt('Study Set Permissions', '学习集授权')}
          aria-label={lt('Study Set Permissions', '学习集授权')}
          onClick={() => onStudySetPermissions(set)}
        >
          <Icon name="shield" />
        </button>
        <button
          type="button"
          data-study-card-trash={set.id}
          title={lt('Move Study Set to Trash', '移入回收站')}
          aria-label={lt('Move Study Set to Trash', '移入回收站')}
          onClick={() => onTrashStudySet(set)}
        >
          <Icon name="trash" />
        </button>
      </div>
    );
  }
  if (askButton) {
    return (
      <div
        className="library-card-actions"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={inline ? INLINE_ACTIONS_STYLE : undefined}
      >
        {askButton}
      </div>
    );
  }
  return null;
});

export type EntryActionsProps = {
  entry: AssetNode;
  inline?: boolean;
  onAskBotEntry?: (entry: AssetNode, anchorRect: DOMRect) => void;
  onPushToMissionEntry?: (entry: AssetNode) => void;
  onOpenEntry: (entry: AssetNode) => void;
  onQuickLookEntry: (entry: AssetNode) => void;
  onAddBookToStudy: (entry: AssetNode) => void;
  onRenameEntry: (entry: AssetNode) => void;
  onTrashEntry: (entry: AssetNode) => void;
  showToast: ShowToastFn;
};

export const EntryActions = memo(function EntryActions({
  entry,
  inline = false,
  onAskBotEntry,
  onPushToMissionEntry,
  onOpenEntry,
  onQuickLookEntry,
  onAddBookToStudy,
  onRenameEntry,
  onTrashEntry,
  showToast,
}: EntryActionsProps) {
  useI18n();
  const askEntryButton = onAskBotEntry ? (
    <button
      type="button"
      className="is-ask-bot"
      data-ask-bot-entry={entry.id}
      title={lt('Dispatch to AI Team', '派给 AI 员工处理')}
      aria-label={lt('Dispatch to AI Team', '派给 AI 员工处理')}
      onClick={(e) => onAskBotEntry(entry, e.currentTarget.getBoundingClientRect())}
    >
      <Sparkles size={13} />
    </button>
  ) : null;
  const pushToMissionButton = onPushToMissionEntry ? (
    <button
      type="button"
      className="is-push-mission"
      data-push-mission-entry={entry.id}
      title={lt('Push to Mission', '推入 Mission')}
      aria-label={lt('Push to Mission', '推入 Mission')}
      onClick={() => onPushToMissionEntry(entry)}
    >
      <NotebookText size={13} />
    </button>
  ) : null;
  if (entry.document && !entry.location) {
    return (
      <div
        className="library-card-actions"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={inline ? INLINE_ACTIONS_STYLE : undefined}
      >
        {askEntryButton}
        {pushToMissionButton}
        <button
          type="button"
          title={lt('Download to channel folder', '下载到频道文件夹')}
          aria-label={lt('Download to channel folder', '下载到频道文件夹')}
          onClick={() => onOpenEntry(entry)}
        >
          <Icon name="cloud-download" />
        </button>
      </div>
    );
  }
  if (!entry.location) return null;
  if (entry.readOnly) {
    if (entry.directory) return null;
    return (
      <div
        className="library-card-actions"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        style={inline ? INLINE_ACTIONS_STYLE : undefined}
      >
        {askEntryButton}
        {pushToMissionButton}
        <button
          type="button"
          title={lt('Download', '下载')}
          aria-label={lt('Download', '下载')}
          onClick={() => void downloadFile(entry.location!)}
        >
          <Icon name="cloud-download" />
        </button>
      </div>
    );
  }
  const isReaderBook =
    !entry.directory &&
    entry.location.asset === 'reader:library' &&
    READER_FILE_RE.test(entry.name);
  return (
    <div
      className="library-card-actions"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      style={inline ? INLINE_ACTIONS_STYLE : undefined}
    >
      {askEntryButton}
      {pushToMissionButton}
      {isReaderBook && (
        <button
          type="button"
          data-entry-add-to-study={entry.name}
          title={lt('Add to Study Set', '加入学习集')}
          aria-label={lt('Add to Study Set', '加入学习集')}
          onClick={() => onAddBookToStudy(entry)}
        >
          <Layers size={13} />
        </button>
      )}
      {!entry.directory && !inline && (
        <button
          type="button"
          title={lt('Quick Look · Space', '快速预览 · 空格')}
          aria-label={lt('Quick Look', '快速预览')}
          onClick={() => onQuickLookEntry(entry)}
        >
          <Eye size={13} />
        </button>
      )}
      {!entry.directory && api.mode !== 'web' && !(entry.location.asset ?? '').startsWith('host:') && (
        <button
          type="button"
          title={lt('Reveal in Finder', '在访达中显示')}
          aria-label={lt('Reveal in Finder', '在访达中显示')}
          onClick={() =>
            void revealFile(entry.location!).catch((err) =>
              showToast(err instanceof Error ? err.message : String(err)),
            )
          }
        >
          <FolderOpen size={13} />
        </button>
      )}
      <button
        type="button"
        title={lt('Rename', '重命名')}
        aria-label={lt('Rename', '重命名')}
        onClick={() => onRenameEntry(entry)}
      >
        <Icon name="edit" />
      </button>
      {!entry.directory && (
        <button
          type="button"
          title={lt('Download', '下载')}
          aria-label={lt('Download', '下载')}
          onClick={() => void downloadFile(entry.location!)}
        >
          <Icon name="cloud-download" />
        </button>
      )}
      <button
        type="button"
        title={lt('Move to Trash', '移入回收站')}
        aria-label={lt('Move to Trash', '移入回收站')}
        onClick={() => onTrashEntry(entry)}
      >
        <Icon name="trash" />
      </button>
    </div>
  );
});

const LibrarySculptedFolder = memo(function LibrarySculptedFolder({
  emblemKind,
  children,
}: {
  emblemKind?: 'os' | 'avatar' | 'channel' | 'glyph';
  children?: ReactNode;
}) {
  return (
    <span className="library-sculpted-folder" data-emblem-kind={emblemKind || 'plain'}>
      <svg
        className="library-sculpted-folder-svg"
        viewBox="0 0 112 88"
        fill="none"
        aria-hidden="true"
      >
        <path
          className="library-folder-svg-back"
          d="M10 18C10 13.03 14.03 9 19 9H41C44.6 9 47.95 10.82 49.92 13.84L53.2 18.88C54.15 20.34 55.78 21.22 57.52 21.22H93C97.97 21.22 102 25.25 102 30.22V70C102 74.97 97.97 79 93 79H19C14.03 79 10 74.97 10 70V18Z"
        />
        <rect
          className="library-folder-svg-sheet"
          x="17"
          y="22.5"
          width="78"
          height="18"
          rx="4.5"
        />
        <rect
          className="library-folder-svg-front"
          x="7"
          y="27.5"
          width="98"
          height="53.5"
          rx="11"
        />
        <rect
          className="library-folder-svg-rim"
          x="7.75"
          y="28.25"
          width="96.5"
          height="52"
          rx="10.25"
        />
      </svg>
      {children ? (
        <span className="library-folder-embedded-badge" data-emblem-kind={emblemKind || 'glyph'}>
          {children}
        </span>
      ) : null}
    </span>
  );
});

export const RootFolderCardItem = memo(function RootFolderCardItem({
  card,
  employee,
  sessionStore,
  isSelected,
  onSelect,
  onOpen,
  onKeyDown,
  onAskBotCard,
  onEditHost,
  onHostPermissions,
  onRenameStudySet,
  onExportStudySet,
  onStudySetPermissions,
  onTrashStudySet,
}: {
  card: ShelfFolderCard;
  employee?: StoredSession;
  sessionStore?: Pick<Store, 'sessions'>;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onOpen: (card: ShelfFolderCard) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>, card: ShelfFolderCard) => void;
  onAskBotCard?: (card: ShelfFolderCard, anchorRect: DOMRect) => void;
  onEditHost: (host: CloudHost) => void;
  onHostPermissions: (host: CloudHost) => void;
  onRenameStudySet: (set: StudySetSummary) => void;
  onExportStudySet: (set: StudySetSummary) => void;
  onStudySetPermissions: (set: StudySetSummary) => void;
  onTrashStudySet: (set: StudySetSummary) => void;
}) {
  useI18n();
  const hostState = card.host?.status
    ? card.host.status.connected
      ? 'online'
      : 'offline'
    : 'unknown';

  return (
    <div
      role="button"
      tabIndex={0}
      className={`library-folder-card${isSelected ? ' is-selected' : ''}`}
      data-nav-card="true"
      data-nav-id={card.id}
      data-folder-kind={card.variety}
      data-channel-platform={card.channel?.kind || undefined}
      data-folder-id={card.id}
      data-study-set-card={card.studySetId || undefined}
      onFocus={() => onSelect(card.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        onSelect(card.id);
      }}
      onClick={() => onOpen(card)}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpen(card);
      }}
      onKeyDown={(e) => onKeyDown(e, card)}
    >
      <div className="library-folder-stage">
        {employee ? (
          <LibrarySculptedFolder emblemKind="avatar">
            <EmployeePortrait
              employeeId={employee.id}
              avatar={employee.avatar}
              color={employee.color}
            />
          </LibrarySculptedFolder>
        ) : card.group && sessionStore ? (
          <LibrarySculptedFolder emblemKind="avatar">
            <GroupAvatar group={card.group} store={sessionStore} />
          </LibrarySculptedFolder>
        ) : card.channel ? (
          <LibrarySculptedFolder emblemKind="channel">
            <ChannelAvatar
              kind={card.channel.kind}
              avatar={card.channel.avatar}
              name={card.channel.name}
            />
          </LibrarySculptedFolder>
        ) : card.host ? (
          <LibrarySculptedFolder emblemKind="os">
            {renderHostOSIcon(card.host)}
          </LibrarySculptedFolder>
        ) : (
          <LibrarySculptedFolder emblemKind="glyph">
            <Icon name={varietyIcon(card.variety)} />
          </LibrarySculptedFolder>
        )}
      </div>

      {card.host && <span className="library-host-dot" data-state={hostState} />}

      <ShelfCardActions
        card={card}
        onAskBotCard={onAskBotCard}
        onEditHost={onEditHost}
        onHostPermissions={onHostPermissions}
        onRenameStudySet={onRenameStudySet}
        onExportStudySet={onExportStudySet}
        onStudySetPermissions={onStudySetPermissions}
        onTrashStudySet={onTrashStudySet}
      />

      <strong className="library-card-title">{card.title}</strong>
      <span className="library-card-subtitle">{card.subtitle}</span>
      <div className="library-card-meta">
        <span>{localizedVariety(card.variety)}</span>
        {card.count !== undefined && <span className="library-card-count">{card.count}</span>}
      </div>
    </div>
  );
});

export const RootFolderRowItem = memo(function RootFolderRowItem({
  card,
  employee,
  sessionStore,
  isSelected,
  onSelect,
  onOpen,
  onKeyDown,
  onAskBotCard,
  onEditHost,
  onHostPermissions,
  onRenameStudySet,
  onExportStudySet,
  onStudySetPermissions,
  onTrashStudySet,
}: {
  card: ShelfFolderCard;
  employee?: StoredSession;
  sessionStore?: Pick<Store, 'sessions'>;
  isSelected: boolean;
  onSelect: (id: string) => void;
  onOpen: (card: ShelfFolderCard) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTableRowElement>, card: ShelfFolderCard) => void;
  onAskBotCard?: (card: ShelfFolderCard, anchorRect: DOMRect) => void;
  onEditHost: (host: CloudHost) => void;
  onHostPermissions: (host: CloudHost) => void;
  onRenameStudySet: (set: StudySetSummary) => void;
  onExportStudySet: (set: StudySetSummary) => void;
  onStudySetPermissions: (set: StudySetSummary) => void;
  onTrashStudySet: (set: StudySetSummary) => void;
}) {
  useI18n();
  return (
    <tr
      tabIndex={0}
      className={isSelected ? 'is-selected' : undefined}
      data-nav-row="true"
      data-nav-id={card.id}
      data-folder-kind={card.variety}
      onFocus={() => onSelect(card.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        onSelect(card.id);
      }}
      onClick={() => onOpen(card)}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpen(card);
      }}
      onKeyDown={(e) => onKeyDown(e, card)}
    >
      <td className="is-name">
        <div className="library-list-cell-name">
          {employee ? (
            <span className="library-nav-avatar">
              <EmployeePortrait
                employeeId={employee.id}
                avatar={employee.avatar}
                color={employee.color}
              />
            </span>
          ) : card.group && sessionStore ? (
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
          ) : card.host ? (
            <span className="library-list-cell-icon is-os-icon">
              {renderHostOSIcon(card.host)}
            </span>
          ) : (
            <span className="library-list-cell-icon">
              <Icon name={varietyIcon(card.variety)} />
            </span>
          )}
          <span className="library-list-cell-label">{card.title}</span>
        </div>
      </td>
      <td>{localizedVariety(card.variety)}</td>
      <td>{card.subtitle}</td>
      <td className="is-numeric">{card.count ?? '—'}</td>
      <td className="is-numeric">
        <ShelfCardActions
          card={card}
          inline
          onAskBotCard={onAskBotCard}
          onEditHost={onEditHost}
          onHostPermissions={onHostPermissions}
          onRenameStudySet={onRenameStudySet}
          onExportStudySet={onExportStudySet}
          onStudySetPermissions={onStudySetPermissions}
          onTrashStudySet={onTrashStudySet}
        />
      </td>
    </tr>
  );
});

export type RemoteHostChip = {
  os?: 'linux' | 'macos' | 'windows';
  distribution?: string;
  name?: string;
  status?: { environment?: { distribution?: string } };
};

export const SubfolderEntryCardItem = memo(function SubfolderEntryCardItem({
  entry,
  index,
  isSelected,
  ownerEmp,
  isMemberSubfolder = false,
  remoteHostForChip,
  lastFolderNavAtRef,
  onSelect,
  onOpenEntry,
  onQuickLookEntry,
  onKeyDown,
  onAskBotEntry,
  onPushToMissionEntry,
  onAddBookToStudy,
  onRenameEntry,
  onTrashEntry,
  showToast,
}: {
  entry: AssetNode;
  index: number;
  isSelected: boolean;
  ownerEmp: StoredSession | null;
  isMemberSubfolder?: boolean;
  remoteHostForChip: RemoteHostChip | null;
  lastFolderNavAtRef: React.MutableRefObject<number>;
  onSelect: (id: string) => void;
  onOpenEntry: (entry: AssetNode) => void;
  onQuickLookEntry: (entry: AssetNode) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>, entry: AssetNode, index: number) => void;
  onAskBotEntry?: (entry: AssetNode, anchorRect: DOMRect) => void;
  onPushToMissionEntry?: (entry: AssetNode) => void;
  onAddBookToStudy: (entry: AssetNode) => void;
  onRenameEntry: (entry: AssetNode) => void;
  onTrashEntry: (entry: AssetNode) => void;
  showToast: ShowToastFn;
}) {
  useI18n();
  const isDir = entry.directory;
  const isPublishedDir = Boolean(
    isDir && (entry.kind === 'published' || entry.id.startsWith('published:')),
  );
  const hasOwnerAvatar = Boolean(
    isDir && !isPublishedDir && (ownerEmp || entry.owner?.employee || entry.owner?.avatar),
  );
  const rawTitle = localizedEntryTitle(entry);
  const title =
    isDir && isMemberSubfolder && ownerEmp?.title ? ownerEmp.title : rawTitle;
  const folderKind = isDir
    ? isPublishedDir
      ? 'published'
      : hasOwnerAvatar
        ? 'employee'
        : 'folder'
    : undefined;
  const subtitle = !isDir
    ? formatBytes(entry.bytes)
    : isPublishedDir
      ? lt('Shared media & attachments', '共享媒体与附件归档')
      : isMemberSubfolder && ownerEmp
        ? entry.name && entry.name !== title
          ? lt(`Role folder · ${entry.name}`, `角色目录 · ${entry.name}`)
          : lt('Role workspace folder', '角色工作目录')
        : hasOwnerAvatar
          ? lt('Workspace folder', '工作区文件夹')
          : remoteHostForChip?.name
            ? lt(`${remoteHostForChip.name} · Folder`, `${remoteHostForChip.name} · 远端目录`)
            : lt('Folder', '文件夹');
  const metaText =
    typeof entry.modifiedAt === 'number' && Number.isFinite(entry.modifiedAt)
      ? formatRelativeTime(entry.modifiedAt)
      : isPublishedDir
        ? lt('Auto-archived', '自动归档')
        : isDir
          ? lt('Workspace folder', '工作区目录')
          : formatRelativeTime(entry.modifiedAt);

  return (
    <div
      role="button"
      tabIndex={0}
      className={`${
        isDir ? 'library-folder-card is-subfolder-entry' : 'library-file-card'
      }${isSelected ? ' is-selected' : ''}`}
      data-nav-card="true"
      data-nav-id={entry.id}
      data-folder-kind={folderKind}
      data-entry-name={entry.name}
      onPointerEnter={() => prefetchLocalAssetInfo(entry)}
      onFocus={() => {
        onSelect(entry.id);
        prefetchLocalAssetInfo(entry);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onSelect(entry.id);
      }}
      onClick={(e) => {
        if (e.detail >= 2 && performance.now() - lastFolderNavAtRef.current < 500) {
          return;
        }
        onOpenEntry(entry);
      }}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (performance.now() - lastFolderNavAtRef.current < 500) return;
        onOpenEntry(entry);
      }}
      onKeyDown={(e) => onKeyDown(e, entry, index)}
    >
      {isDir ? (
        <div className="library-folder-stage">
          {isPublishedDir ? (
            <LibrarySculptedFolder emblemKind="glyph">
              <Icon name="file-media" />
            </LibrarySculptedFolder>
          ) : hasOwnerAvatar ? (
            <LibrarySculptedFolder emblemKind="avatar">
              <EmployeePortrait
                employeeId={ownerEmp?.id ?? entry.owner?.employee}
                avatar={ownerEmp?.avatar ?? entry.owner?.avatar}
                color={ownerEmp?.color ?? entry.owner?.color}
              />
            </LibrarySculptedFolder>
          ) : remoteHostForChip ? (
            <LibrarySculptedFolder emblemKind="os">
              {renderHostOSIcon(remoteHostForChip)}
            </LibrarySculptedFolder>
          ) : (
            <LibrarySculptedFolder />
          )}
        </div>
      ) : (
        <LibraryFileThumbnail entry={entry} />
      )}

      <EntryActions
        entry={entry}
        onAskBotEntry={onAskBotEntry}
        onPushToMissionEntry={onPushToMissionEntry}
        onOpenEntry={onOpenEntry}
        onQuickLookEntry={onQuickLookEntry}
        onAddBookToStudy={onAddBookToStudy}
        onRenameEntry={onRenameEntry}
        onTrashEntry={onTrashEntry}
        showToast={showToast}
      />

      <strong className="library-card-title">{title}</strong>
      <span className="library-card-subtitle">{subtitle}</span>
      <div className="library-card-meta">
        <span>{metaText}</span>
        {entry.fileCount !== undefined && (
          <span className="library-card-count">{entry.fileCount}</span>
        )}
      </div>
    </div>
  );
});

export const SubfolderEntryRowItem = memo(function SubfolderEntryRowItem({
  entry,
  index,
  isSelected,
  ownerEmp,
  isMemberSubfolder = false,
  lastFolderNavAtRef,
  onSelect,
  onOpenEntry,
  onQuickLookEntry,
  onKeyDown,
  onAskBotEntry,
  onPushToMissionEntry,
  onAddBookToStudy,
  onRenameEntry,
  onTrashEntry,
  showToast,
}: {
  entry: AssetNode;
  index: number;
  isSelected: boolean;
  ownerEmp: StoredSession | null;
  isMemberSubfolder?: boolean;
  lastFolderNavAtRef: React.MutableRefObject<number>;
  onSelect: (id: string) => void;
  onOpenEntry: (entry: AssetNode) => void;
  onQuickLookEntry: (entry: AssetNode) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTableRowElement>, entry: AssetNode, index: number) => void;
  onAskBotEntry?: (entry: AssetNode, anchorRect: DOMRect) => void;
  onPushToMissionEntry?: (entry: AssetNode) => void;
  onAddBookToStudy: (entry: AssetNode) => void;
  onRenameEntry: (entry: AssetNode) => void;
  onTrashEntry: (entry: AssetNode) => void;
  showToast: ShowToastFn;
}) {
  useI18n();
  const isDir = entry.directory;
  const isPublishedDir = Boolean(
    isDir && (entry.kind === 'published' || entry.id.startsWith('published:')),
  );
  const hasOwnerAvatar = Boolean(
    isDir && !isPublishedDir && (ownerEmp || entry.owner?.employee || entry.owner?.avatar),
  );
  const rawTitle = localizedEntryTitle(entry);
  const displayTitle =
    isDir && isMemberSubfolder && ownerEmp?.title ? ownerEmp.title : rawTitle;
  const metaText =
    typeof entry.modifiedAt === 'number' && Number.isFinite(entry.modifiedAt)
      ? formatRelativeTime(entry.modifiedAt)
      : isPublishedDir
        ? lt('Auto-archived', '自动归档')
        : isDir
          ? '—'
          : formatRelativeTime(entry.modifiedAt);

  return (
    <tr
      tabIndex={0}
      className={isSelected ? 'is-selected' : undefined}
      data-nav-row="true"
      data-nav-id={entry.id}
      data-entry-name={entry.name}
      onPointerEnter={() => prefetchLocalAssetInfo(entry)}
      onFocus={() => {
        onSelect(entry.id);
        prefetchLocalAssetInfo(entry);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onSelect(entry.id);
      }}
      onClick={(e) => {
        if (e.detail >= 2 && performance.now() - lastFolderNavAtRef.current < 500) {
          return;
        }
        onOpenEntry(entry);
      }}
      onDoubleClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (performance.now() - lastFolderNavAtRef.current < 500) return;
        onOpenEntry(entry);
      }}
      onKeyDown={(e) => onKeyDown(e, entry, index)}
    >
      <td className="is-name">
        <div className="library-list-cell-name">
          {isDir ? (
            isPublishedDir ? (
              <span className="library-list-cell-icon">
                <Icon name="file-media" />
              </span>
            ) : hasOwnerAvatar ? (
              <span className="library-nav-avatar">
                <EmployeePortrait
                  employeeId={ownerEmp?.id ?? entry.owner?.employee}
                  avatar={ownerEmp?.avatar ?? entry.owner?.avatar}
                  color={ownerEmp?.color ?? entry.owner?.color}
                />
              </span>
            ) : (
              <span className="library-list-cell-icon">
                <Icon name={fileIconName(entry)} />
              </span>
            )
          ) : (
            <LibraryFileThumbnail entry={entry} compact />
          )}
          <span className="library-list-cell-label">{displayTitle}</span>
        </div>
      </td>
      <td>
        {isPublishedDir
          ? lt('Attachment Vault', '共享附件库')
          : isMemberSubfolder && ownerEmp
            ? lt('Role Folder', '角色目录')
            : localizedFileKind(entry)}
      </td>
      <td className="is-numeric">{entry.directory ? '—' : formatBytes(entry.bytes)}</td>
      <td className="is-numeric">{metaText}</td>
      <td className="is-numeric">
        <EntryActions
          entry={entry}
          inline
          onAskBotEntry={onAskBotEntry}
          onPushToMissionEntry={onPushToMissionEntry}
          onOpenEntry={onOpenEntry}
          onQuickLookEntry={onQuickLookEntry}
          onAddBookToStudy={onAddBookToStudy}
          onRenameEntry={onRenameEntry}
          onTrashEntry={onTrashEntry}
          showToast={showToast}
        />
      </td>
    </tr>
  );
});
