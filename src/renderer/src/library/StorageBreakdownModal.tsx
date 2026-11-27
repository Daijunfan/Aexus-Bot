import '../styles/library-modals.css';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import type {
  LibraryDomainId,
  LibraryDomainSummary,
  LibraryFileHighlight,
  LibraryOverview,
} from '../../../shared/library-api';
import { Icon } from '../components/Icon';
import { useDialogFocus } from '../office/useDialogFocus';
import { formatBytes, formatRelativeTime, lt, useI18n } from './libraryText';
import { isLibrarySurfaceActive, libraryPortalRoot } from './studyHelpers';

const DOMAIN_COLORS: Record<LibraryDomainId, string> = {
  employees: '#4c7ef3',
  privateChats: '#8b5cf6',
  groupsAndChannels: '#0ea5e9',
  reader: '#2e9e6b',
  notebook: '#c08a1e',
  shared: '#d0569a',
  hosts: '#6b7a90',
};

const DOMAIN_ICONS: Record<LibraryDomainId, string> = {
  employees: 'person',
  privateChats: 'comment-discussion',
  groupsAndChannels: 'organization',
  reader: 'book',
  notebook: 'checklist',
  shared: 'folder-opened',
  hosts: 'server-environment',
};

const DOMAIN_DESC_ZH: Record<LibraryDomainId, string> = {
  employees: '员工独立编码与产物工作目录（与私聊附件完全解耦）',
  privateChats: '本机独立存储的私聊附件、录音与消息归档',
  groupsAndChannels: '群组共享项目目录、已发布附件与频道归档',
  reader: 'PDF / EPUB / DOCX / MOBI 精读书库、脑图摘录与 FSRS 闪卡',
  notebook: 'Records 富文本规划页、多视图数据库与导出产物',
  shared: '跨团队公共共享资料与参考文档目录',
  hosts: 'SSH 远程云主机、SFTP 远端目录与连接指纹',
};

const MODAL_STYLE = {
  width: 'min(900px, 100%)',
  maxHeight: '90vh',
  overflowY: 'auto' as const,
  padding: 22,
  borderRadius: 16,
  border: '1px solid var(--border)',
  background: 'var(--bg-elev)',
  color: 'var(--fg)',
  boxShadow: '0 24px 70px rgba(0, 0, 0, 0.25)',
};

const BAR_STYLE = {
  display: 'flex' as const,
  height: 12,
  overflow: 'hidden' as const,
  borderRadius: 999,
  background: 'var(--bg-alt)',
  border: '1px solid var(--border-soft)',
};

const DOMAIN_CARD_STYLE = {
  display: 'flex' as const,
  flexDirection: 'column' as const,
  gap: 8,
  textAlign: 'left' as const,
  cursor: 'pointer',
  padding: 14,
  borderRadius: 14,
  border: '1px solid var(--border-soft)',
  background: 'var(--bg-elev)',
  color: 'var(--fg)',
};

const GRID_STYLE = {
  display: 'grid' as const,
  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
  gap: 12,
};

function fileIcon(file: LibraryFileHighlight): string {
  return DOMAIN_ICONS[file.domain] ?? 'file';
}

export function StorageBreakdownModal({
  open,
  overview,
  loading = false,
  onRefresh,
  onSelectDomain,
  onSelectFile,
  onClose,
}: {
  open: boolean;
  overview: LibraryOverview | null;
  loading?: boolean;
  onRefresh: () => void;
  onSelectDomain: (domain: LibraryDomainSummary) => void;
  onSelectFile: (file: LibraryFileHighlight) => void;
  onClose: () => void;
}) {
  const { language, t } = useI18n();
  useDialogFocus('.storage-breakdown-modal-card', open);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (!isLibrarySurfaceActive()) return;
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const domains = overview?.domains ?? [];
  const totalBytes = overview?.totalBytes ?? 0;
  const totalFiles = overview?.totalFiles ?? 0;

  // Server-provided labels are English source keys; use the dictionary in zh-CN.
  const dynamicText = (value: string) => lt(value, t(value));

  const chooseDomain = (domain: LibraryDomainSummary) => {
    onSelectDomain(domain);
    onClose();
  };

  const chooseFile = (file: LibraryFileHighlight) => {
    onSelectFile(file);
    onClose();
  };

  const filesLabel = (count: number) =>
    language === 'zh-CN' ? `${count} 个文件` : `${count} file${count === 1 ? '' : 's'}`;

  const fileList = (files: LibraryFileHighlight[], empty: string) =>
    files.length ? (
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
        {files.map((file) => (
          <li key={`${file.domain}:${file.id}`}>
            <button
              type="button"
              onClick={() => chooseFile(file)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                width: '100%',
                textAlign: 'left',
                padding: '9px 11px',
                borderRadius: 11,
                border: '1px solid var(--border-soft)',
                background: 'var(--bg-alt)',
                color: 'var(--fg)',
                cursor: 'pointer',
              }}
            >
              <Icon name={fileIcon(file)} />
              <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
                <strong
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                  title={file.path}
                >
                  {file.name}
                </strong>
                <small style={{ color: 'var(--fg-faint)', fontSize: 11 }}>
                  {dynamicText(file.domainLabel)} · {formatRelativeTime(file.modifiedAt)}
                </small>
              </span>
              <b style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                {formatBytes(file.bytes)}
              </b>
            </button>
          </li>
        ))}
      </ul>
    ) : (
      <p style={{ color: 'var(--fg-faint)', fontSize: 12, margin: 0 }}>{empty}</p>
    );

  return createPortal(
    <div
      className="library-modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="library-modal-card library-storage-dialog storage-breakdown-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={lt('Storage Overview', '存储空间总览')}
        style={MODAL_STYLE}
      >
        <header className="library-access-header">
          <div>
            <small>{lt('Library', '资料库')}</small>
            <h2>{lt('Storage Overview', '存储空间总览')}</h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn"
              disabled={loading}
              aria-label={lt('Refresh', '刷新')}
              onClick={onRefresh}
            >
              <Icon name={loading ? 'loading' : 'refresh'} />
            </button>
            <button
              type="button"
              className="library-icon-btn"
              aria-label={lt('Close', '关闭')}
              onClick={onClose}
            >
              <Icon name="close" />
            </button>
          </div>
        </header>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px 24px', marginBottom: 12 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <small style={{ color: 'var(--fg-faint)', fontSize: 11 }}>
              {lt('Total size', '总大小')}
            </small>
            <strong style={{ fontSize: 22, fontVariantNumeric: 'tabular-nums' }}>
              {loading && !overview ? '…' : formatBytes(totalBytes)}
            </strong>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <small style={{ color: 'var(--fg-faint)', fontSize: 11 }}>
              {lt('Total files', '文件总数')}
            </small>
            <strong style={{ fontSize: 22, fontVariantNumeric: 'tabular-nums' }}>
              {loading && !overview ? '…' : totalFiles.toLocaleString(language === 'zh-CN' ? 'zh-CN' : 'en-US')}
            </strong>
          </div>
          {overview && (
            <div style={{ marginLeft: 'auto', alignSelf: 'flex-end' }}>
              <small style={{ color: 'var(--fg-faint)', fontSize: 11 }}>
                {lt('Updated', '更新于')} {formatRelativeTime(overview.generatedAt)}
              </small>
            </div>
          )}
        </div>

        <div
          style={BAR_STYLE}
          role="img"
          aria-label={lt('Storage distribution by domain', '各存储域的空间分布')}
        >
          {domains
            .filter((domain) => domain.bytes > 0)
            .map((domain) => (
              <span
                key={domain.id}
                title={`${dynamicText(domain.name)} · ${formatBytes(domain.bytes)}`}
                style={{
                  width: `${totalBytes > 0 ? (domain.bytes / totalBytes) * 100 : 0}%`,
                  background: DOMAIN_COLORS[domain.id],
                  minWidth: 2,
                }}
              />
            ))}
        </div>

        {!overview && !loading ? (
          <div className="library-empty-state" style={{ padding: '28px 0' }}>
            <Icon name="graph" />
            <p>{lt('No storage data available.', '暂无存储数据。')}</p>
            <button type="button" className="btn primary" onClick={onRefresh}>
              {lt('Refresh', '刷新')}
            </button>
          </div>
        ) : (
          <>
            <section aria-label={lt('Storage domains', '存储域')} style={{ marginTop: 18 }}>
              <div style={GRID_STYLE}>
                {domains.map((domain) => {
                  const color = DOMAIN_COLORS[domain.id];
                  const interactive = Boolean(domain.assetRootId);
                  return (
                    <article
                      key={domain.id}
                      className="library-domain-card"
                      data-domain-id={domain.id}
                      role={interactive ? 'button' : undefined}
                      tabIndex={interactive ? 0 : undefined}
                      onClick={interactive ? () => chooseDomain(domain) : undefined}
                      onKeyDown={
                        interactive
                          ? (event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                chooseDomain(domain);
                              }
                            }
                          : undefined
                      }
                      style={{ ...DOMAIN_CARD_STYLE, cursor: interactive ? 'pointer' : 'default' }}
                    >
                      <header style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span
                          className="library-domain-badge"
                          style={{ background: `${color}18`, color, borderRadius: 9, padding: 5 }}
                        >
                          <Icon name={DOMAIN_ICONS[domain.id]} />
                        </span>
                        <h3 style={{ margin: 0, fontSize: 15 }}>{dynamicText(domain.name)}</h3>
                      </header>
                      <p
                        className="library-domain-desc"
                        style={{ margin: 0, color: 'var(--fg-dim)', fontSize: 12, lineHeight: 1.45 }}
                      >
                        {language === 'zh-CN' ? DOMAIN_DESC_ZH[domain.id] ?? dynamicText(domain.description) : domain.description}
                      </p>
                      <footer
                        style={{
                          display: 'flex',
                          alignItems: 'baseline',
                          justifyContent: 'space-between',
                          gap: 8,
                          color: 'var(--fg-faint)',
                          fontSize: 11,
                        }}
                      >
                        <span>
                          {domain.id === 'hosts'
                            ? `${domain.itemCount} ${
                                domain.itemCount === 1
                                  ? lt('Cloud Host', '云主机')
                                  : lt('Cloud Hosts', '云主机')
                              }`
                            : `${formatBytes(domain.bytes)} · ${filesLabel(domain.fileCount)}`}
                        </span>
                        {typeof domain.remoteCount === 'number' && domain.remoteCount > 0 && (
                          <small>
                            {domain.remoteCount} {lt('remote', '远程')}
                          </small>
                        )}
                      </footer>
                    </article>
                  );
                })}
              </div>
              {!domains.length && loading && (
                <p style={{ color: 'var(--fg-faint)', fontSize: 12 }}>
                  {lt('Loading…', '加载中…')}
                </p>
              )}
            </section>

            {overview && (
              <>
                <section aria-label={lt('Recent Files', '最近文件')} style={{ marginTop: 22 }}>
                  <h3 style={{ fontSize: 15, margin: '0 0 10px' }}>{lt('Recent Files', '最近文件')}</h3>
                  {fileList(overview.recentFiles, lt('No recent files yet.', '暂无最近文件。'))}
                </section>

                <section aria-label={lt('Largest Files', '最大文件')} style={{ marginTop: 22 }}>
                  <h3 style={{ fontSize: 15, margin: '0 0 10px' }}>{lt('Largest Files', '最大文件')}</h3>
                  {fileList(overview.largestFiles, lt('No files indexed yet.', '尚未索引任何文件。'))}
                </section>
              </>
            )}
          </>
        )}
      </section>
    </div>,
    libraryPortalRoot(),
  );
}
