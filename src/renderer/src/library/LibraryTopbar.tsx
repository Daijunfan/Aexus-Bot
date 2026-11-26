import { memo, type ReactNode } from 'react';
import { Globe, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { CloudHost } from '../../../shared/remote';
import { Icon } from '../components/Icon';
import type { LibraryViewMode } from './libraryTypes';
import { lt, useI18n } from './libraryText';
import type { Crumb } from './libraryViewModel';

export type LibraryTopbarProps = {
  sidebarCollapsed?: boolean;
  currentTrail: Crumb[];
  resolveCrumbLabel: (crumb: Crumb) => string;
  canGoBack: boolean;
  canGoForward: boolean;
  searchQuery: string;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  viewMode: LibraryViewMode;
  currentFolderId: string;
  canWriteCurrentFolder: boolean;
  activeHostInFolder: CloudHost | null;
  busyAction: boolean;
  onToggleSidebar: () => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onSelectTrail: (trail: Crumb[]) => void;
  onSearchChange: (value: string) => void;
  onSearchKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onClearSearch: () => void;
  onViewModeChange: (mode: LibraryViewMode) => void;
  onOpenChannelFeed: (channelId: string) => void;
  onOpenHostSettings: (host: CloudHost) => void;
  onOpenMkdir: () => void;
  onOpenWebImport: () => void;
  onTriggerReaderImport: () => void;
  onTriggerUpload: () => void;
  onOpenPrimaryCreate: () => void;
  botActivitySlot?: ReactNode;
};

export const LibraryTopbar = memo(function LibraryTopbar({
  sidebarCollapsed = false,
  currentTrail,
  resolveCrumbLabel,
  canGoBack,
  canGoForward,
  searchQuery,
  searchInputRef,
  viewMode,
  currentFolderId,
  canWriteCurrentFolder,
  activeHostInFolder,
  busyAction,
  onToggleSidebar,
  onGoBack,
  onGoForward,
  onSelectTrail,
  onSearchChange,
  onSearchKeyDown,
  onClearSearch,
  onViewModeChange,
  onOpenChannelFeed,
  onOpenHostSettings,
  onOpenMkdir,
  onOpenWebImport,
  onTriggerReaderImport,
  onTriggerUpload,
  onOpenPrimaryCreate,
  botActivitySlot,
}: LibraryTopbarProps) {
  useI18n();

  const isReaderShelf =
    currentFolderId === 'root' || currentFolderId.startsWith('reader:library');

  return (
    <header className="library-shelf-topbar">
      <div className="library-topbar-group">
        <button
          type="button"
          className={`library-icon-btn${sidebarCollapsed ? ' is-sidebar-expand' : ''}`}
          data-library-sidebar-toggle="true"
          aria-expanded={!sidebarCollapsed}
          aria-pressed={!sidebarCollapsed}
          title={
            sidebarCollapsed
              ? lt('Expand sidebar ⌘\\', '展开侧边栏 ⌘\\')
              : lt('Collapse sidebar ⌘\\', '收起侧边栏 ⌘\\')
          }
          aria-label={
            sidebarCollapsed
              ? lt('Expand sidebar', '展开侧边栏')
              : lt('Collapse sidebar', '收起侧边栏')
          }
          onClick={onToggleSidebar}
        >
          {sidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
        </button>
        <button
          type="button"
          className="library-nav-arrow"
          data-shelf-back="true"
          aria-label={lt('Back', '后退')}
          disabled={!canGoBack}
          onClick={onGoBack}
        >
          <Icon name="arrow-left" />
        </button>
        <button
          type="button"
          className="library-nav-arrow"
          data-shelf-forward="true"
          aria-label={lt('Forward', '前进')}
          disabled={!canGoForward}
          onClick={onGoForward}
        >
          <Icon name="arrow-right" />
        </button>
      </div>

      {/* Interactive Breadcrumbs */}
      <nav className="library-breadcrumbs" aria-label={lt('Folder path', '目录路径')}>
        {currentTrail.map((crumb, idx) => {
          const isLast = idx === currentTrail.length - 1;
          return (
            <span key={crumb.id} style={{ display: 'inline-flex', alignItems: 'center', minWidth: 0 }}>
              {idx > 0 && <span className="library-crumb-sep">/</span>}
              <button
                type="button"
                className={`library-crumb${isLast ? ' is-current' : ''}`}
                onClick={() => {
                  if (!isLast) onSelectTrail(currentTrail.slice(0, idx + 1));
                }}
              >
                {resolveCrumbLabel(crumb)}
              </button>
            </span>
          );
        })}
      </nav>

      {/* Instant Super Search Omnibox */}
      <div className="library-omnibox">
        <Icon name="search" />
        <input
          ref={searchInputRef}
          type="search"
          data-library-omnibox="true"
          value={searchQuery}
          placeholder={lt('Super search files, books, cards, Mission pages…', '超级搜索文件、文献、脑图卡片、Mission 页面…')}
          aria-label={lt('Super search', '超级搜索')}
          onChange={(e) => onSearchChange(e.target.value)}
          onKeyDown={onSearchKeyDown}
        />
        {searchQuery ? (
          <button
            type="button"
            className="library-omnibox-clear"
            aria-label={lt('Clear search', '清空搜索')}
            onClick={onClearSearch}
          >
            <Icon name="close" />
          </button>
        ) : null}
      </div>

      {/* Right Toolbar Controls */}
      <div className="library-topbar-actions">
        <div className="library-view-toggle" role="group" aria-label={lt('View mode', '视图模式')}>
          <button
            type="button"
            className={viewMode === 'grid' ? 'is-active' : ''}
            aria-pressed={viewMode === 'grid'}
            aria-label={lt('Grid view', '网格视图')}
            onClick={() => onViewModeChange('grid')}
          >
            <Icon name="grid" />
          </button>
          <button
            type="button"
            className={viewMode === 'list' ? 'is-active' : ''}
            aria-pressed={viewMode === 'list'}
            aria-label={lt('List view', '列表视图')}
            onClick={() => onViewModeChange('list')}
          >
            <Icon name="list-unordered" />
          </button>
        </div>

        {currentFolderId.startsWith('channel:') && (
          <button
            type="button"
            className="library-topbar-action"
            data-open-channel-feed="true"
            title={lt('Open Channel', '打开频道')}
            aria-label={lt('Open Channel', '打开频道')}
            onClick={() => onOpenChannelFeed(currentFolderId.split('|')[0].slice('channel:'.length))}
          >
            <Icon name="broadcast" />
            <span>{lt('Open Channel', '打开频道')}</span>
          </button>
        )}

        {activeHostInFolder && (
          <button
            type="button"
            className="library-topbar-action"
            title={lt('Host Settings', '主机配置')}
            aria-label={lt('Host Settings', '主机配置')}
            onClick={() => onOpenHostSettings(activeHostInFolder)}
          >
            <Icon name="settings-gear" />
            <span>{lt('Host Settings', '主机配置')}</span>
          </button>
        )}

        {canWriteCurrentFolder && !currentFolderId.startsWith('reader:library') && (
          <button
            type="button"
            className="library-topbar-action"
            disabled={busyAction}
            title={lt('New Folder', '新建文件夹')}
            aria-label={lt('New Folder', '新建文件夹')}
            onClick={onOpenMkdir}
          >
            <Icon name="new-folder" />
            <span>{lt('New Folder', '新建文件夹')}</span>
          </button>
        )}

        {(currentFolderId === 'root' ||
          currentFolderId === 'study-sets' ||
          currentFolderId.startsWith('reader:library')) && (
          <button
            type="button"
            className="library-topbar-action"
            data-topbar-web-import="true"
            disabled={busyAction}
            aria-label={lt('Import URL', '网页导入')}
            title={lt('Import article or PDF from Web URL', '通过网页链接离线抓取文献')}
            onClick={onOpenWebImport}
          >
            <Globe size={14} />
            <span>{lt('Import URL', '网页导入')}</span>
          </button>
        )}

        {(canWriteCurrentFolder || currentFolderId === 'root') && (
          <button
            type="button"
            className="library-topbar-action"
            disabled={busyAction}
            title={isReaderShelf ? lt('Import Book', '导入文献') : lt('Upload', '上传')}
            aria-label={isReaderShelf ? lt('Import Book', '导入文献') : lt('Upload', '上传')}
            onClick={isReaderShelf ? onTriggerReaderImport : onTriggerUpload}
          >
            <Icon name="cloud-upload" />
            <span>{isReaderShelf ? lt('Import Book', '导入文献') : lt('Upload', '上传')}</span>
          </button>
        )}

        {botActivitySlot}

        <button
          type="button"
          className="library-topbar-action is-primary"
          data-topbar-new-study="true"
          onClick={onOpenPrimaryCreate}
        >
          <Icon name="add" />
          <span>
            {currentFolderId === 'hosts'
              ? lt('New Host', '添加云主机')
              : lt('New Study Set', '新建学习集')}
          </span>
        </button>
      </div>
    </header>
  );
});
