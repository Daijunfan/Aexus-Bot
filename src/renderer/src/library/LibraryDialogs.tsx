import '../styles/library-modals.css';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../components/Icon';
import { useDialogFocus } from '../office/useDialogFocus';
import { lt, useI18n } from './libraryText';
import { libraryPortalRoot } from './studyHelpers';
import type {
  AddBookModalState,
  FolderDialogState,
  StudySetRenameState,
} from './libraryTypes';
import type { StudySetSummary } from './libraryViewModel';

export type LibraryDialogsProps = {
  studySetCreateOpen: boolean;
  folderDialog: FolderDialogState;
  studySetRename: StudySetRenameState;
  addBookModal: AddBookModalState;
  webImportOpen: boolean;
  studySets: StudySetSummary[];
  busyAction: boolean;
  onCloseStudySetCreate: () => void;
  onCreateStudySet: (title: string, description: string) => Promise<void>;
  onCloseFolderDialog: () => void;
  onSubmitFolderDialog: (dialog: NonNullable<FolderDialogState>, value: string) => Promise<void>;
  onCloseStudySetRename: () => void;
  onSubmitStudySetRename: (id: string, title: string) => Promise<void>;
  onCloseAddBook: () => void;
  onSubmitAddBook: (modal: NonNullable<AddBookModalState>, setId: string) => Promise<void>;
  onCloseWebImport: () => void;
  onSubmitWebImport: (url: string, name: string) => Promise<void>;
};

export function LibraryDialogs({
  studySetCreateOpen,
  folderDialog,
  studySetRename,
  addBookModal,
  webImportOpen,
  studySets,
  busyAction,
  onCloseStudySetCreate,
  onCreateStudySet,
  onCloseFolderDialog,
  onSubmitFolderDialog,
  onCloseStudySetRename,
  onSubmitStudySetRename,
  onCloseAddBook,
  onSubmitAddBook,
  onCloseWebImport,
  onSubmitWebImport,
}: LibraryDialogsProps) {
  useI18n();

  const [newSetTitle, setNewSetTitle] = useState('');
  const [newSetDesc, setNewSetDesc] = useState('');
  const [creatingSet, setCreatingSet] = useState(false);

  const [folderValue, setFolderValue] = useState('');
  const [renameTitle, setRenameTitle] = useState('');
  const [bookSetId, setBookSetId] = useState('');
  const [webUrl, setWebUrl] = useState('');
  const [webName, setWebName] = useState('');

  useEffect(() => {
    if (studySetCreateOpen) {
      setNewSetTitle('');
      setNewSetDesc('');
      setCreatingSet(false);
    }
  }, [studySetCreateOpen]);

  useEffect(() => {
    if (folderDialog) setFolderValue(folderDialog.initialValue);
  }, [folderDialog]);

  useEffect(() => {
    if (studySetRename) setRenameTitle(studySetRename.initialTitle);
  }, [studySetRename]);

  useEffect(() => {
    if (addBookModal) setBookSetId(addBookModal.defaultSetId);
  }, [addBookModal]);

  useEffect(() => {
    if (webImportOpen) {
      setWebUrl('');
      setWebName('');
    }
  }, [webImportOpen]);

  const anyDialogOpen = Boolean(
    studySetCreateOpen || folderDialog || studySetRename || addBookModal || webImportOpen,
  );
  useDialogFocus('.library-modal-backdrop > .library-modal-card', anyDialogOpen);

  return (
    <>
      {studySetCreateOpen &&
        createPortal(
          <div
            className="library-modal-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !creatingSet) onCloseStudySetCreate();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && !creatingSet) {
                e.stopPropagation();
                onCloseStudySetCreate();
              }
            }}
          >
            <form
              className="library-modal-card"
              role="dialog"
              aria-modal="true"
              aria-label={lt('New Study Set', '新建学习集')}
              onSubmit={(e) => {
                e.preventDefault();
                if (!newSetTitle.trim() || creatingSet) return;
                setCreatingSet(true);
                void onCreateStudySet(newSetTitle.trim(), newSetDesc.trim()).finally(() =>
                  setCreatingSet(false),
                );
              }}
            >
              <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <h2 style={{ margin: 0, fontSize: 17 }}>{lt('New Study Set', '新建学习集')}</h2>
                <button
                  type="button"
                  className="library-icon-btn"
                  aria-label={lt('Close', '关闭')}
                  onClick={onCloseStudySetCreate}
                >
                  <Icon name="close" />
                </button>
              </header>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
                  <span>{lt('Study Set Title', '学习集名称')}</span>
                  <input
                    name="title"
                    autoFocus
                    required
                    value={newSetTitle}
                    placeholder={lt('e.g. Distributed Systems Reading', '例如：分布式系统精读笔记')}
                    onChange={(e) => setNewSetTitle(e.target.value)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--bg-alt)',
                      color: 'var(--fg)',
                    }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12.5 }}>
                  <span>{lt('Description (optional)', '简介（选填）')}</span>
                  <input
                    name="description"
                    value={newSetDesc}
                    placeholder={lt('Core papers, mind-map & flashcards', '关联文献、脑图与复习卡片')}
                    onChange={(e) => setNewSetDesc(e.target.value)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      border: '1px solid var(--border)',
                      background: 'var(--bg-alt)',
                      color: 'var(--fg)',
                    }}
                  />
                </label>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
                  <button
                    type="button"
                    className="btn"
                    disabled={creatingSet}
                    onClick={onCloseStudySetCreate}
                  >
                    {lt('Cancel', '取消')}
                  </button>
                  <button type="submit" className="btn primary" disabled={creatingSet || !newSetTitle.trim()}>
                    {creatingSet ? lt('Creating…', '创建中…') : lt('Create Study Set', '创建学习集')}
                  </button>
                </div>
              </div>
            </form>
          </div>,
          libraryPortalRoot(),
        )}

      {folderDialog &&
        createPortal(
          <div
            className="library-modal-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !busyAction) onCloseFolderDialog();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && !busyAction) {
                e.stopPropagation();
                onCloseFolderDialog();
              }
            }}
          >
            <form
              className="library-modal-card"
              role="dialog"
              aria-modal="true"
              aria-label={
                folderDialog.kind === 'mkdir'
                  ? lt('New Folder', '新建文件夹')
                  : lt('Rename', '重命名')
              }
              onSubmit={(e) => {
                e.preventDefault();
                void onSubmitFolderDialog(folderDialog, folderValue);
              }}
            >
              <h2 style={{ margin: '0 0 12px', fontSize: 16 }}>
                {folderDialog.kind === 'mkdir' ? lt('New Folder', '新建文件夹') : lt('Rename', '重命名')}
              </h2>
              <input
                autoFocus
                required
                value={folderValue}
                onFocus={(e) => {
                  if (folderDialog.kind === 'rename' && !folderDialog.node?.directory) {
                    const dot = e.target.value.lastIndexOf('.');
                    if (dot > 0) {
                      e.target.setSelectionRange(0, dot);
                      return;
                    }
                  }
                  e.target.select();
                }}
                onChange={(e) => setFolderValue(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-alt)',
                  color: 'var(--fg)',
                  boxSizing: 'border-box',
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                <button type="button" className="btn" onClick={onCloseFolderDialog}>
                  {lt('Cancel', '取消')}
                </button>
                <button type="submit" className="btn primary" disabled={busyAction || !folderValue.trim()}>
                  {lt('Confirm', '确认')}
                </button>
              </div>
            </form>
          </div>,
          libraryPortalRoot(),
        )}

      {studySetRename &&
        createPortal(
          <div
            className="library-modal-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !busyAction) onCloseStudySetRename();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && !busyAction) {
                e.stopPropagation();
                onCloseStudySetRename();
              }
            }}
          >
            <form
              className="library-modal-card"
              role="dialog"
              aria-modal="true"
              aria-label={lt('Rename Study Set', '重命名学习集')}
              onSubmit={(e) => {
                e.preventDefault();
                void onSubmitStudySetRename(studySetRename.id, renameTitle);
              }}
            >
              <h2 style={{ margin: '0 0 12px', fontSize: 16 }}>
                {lt('Rename Study Set', '重命名学习集')}
              </h2>
              <input
                autoFocus
                required
                name="title"
                value={renameTitle}
                onChange={(e) => setRenameTitle(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-alt)',
                  color: 'var(--fg)',
                  boxSizing: 'border-box',
                }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                <button type="button" className="btn" onClick={onCloseStudySetRename}>
                  {lt('Cancel', '取消')}
                </button>
                <button
                  type="submit"
                  className="btn primary"
                  disabled={busyAction || !renameTitle.trim()}
                >
                  {lt('Save', '保存')}
                </button>
              </div>
            </form>
          </div>,
          libraryPortalRoot(),
        )}

      {addBookModal &&
        createPortal(
          <div
            className="library-modal-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !busyAction) onCloseAddBook();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && !busyAction) {
                e.stopPropagation();
                onCloseAddBook();
              }
            }}
          >
            <form
              className="library-modal-card"
              role="dialog"
              aria-modal="true"
              aria-label={lt('Add Book to Study Set', '将文献加入学习集')}
              onSubmit={(e) => {
                e.preventDefault();
                void onSubmitAddBook(addBookModal, bookSetId);
              }}
            >
              <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>
                {lt('Add Book to Study Set', '将文献加入学习集')}
              </h2>
              <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--fg-dim)' }}>
                {addBookModal.name}
              </p>
              <select
                autoFocus
                value={bookSetId}
                onChange={(e) => setBookSetId(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--bg-alt)',
                  color: 'var(--fg)',
                  boxSizing: 'border-box',
                }}
              >
                {studySets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} ({s.cardCount ?? 0} {lt('cards', '卡片')})
                  </option>
                ))}
                <option value="__new__">
                  + {lt('Create New Study Set from Book', '以此文献新建学习集')}
                </option>
              </select>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                <button type="button" className="btn" onClick={onCloseAddBook}>
                  {lt('Cancel', '取消')}
                </button>
                <button type="submit" className="btn primary" disabled={busyAction}>
                  {lt('Add to Study Set', '加入学习集')}
                </button>
              </div>
            </form>
          </div>,
          libraryPortalRoot(),
        )}

      {webImportOpen &&
        createPortal(
          <div
            className="library-modal-backdrop"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget && !busyAction) onCloseWebImport();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && !busyAction) {
                e.stopPropagation();
                onCloseWebImport();
              }
            }}
          >
            <form
              className="library-modal-card"
              role="dialog"
              aria-modal="true"
              aria-label={lt('Import from Web URL', '通过网页链接导入文献')}
              onSubmit={(e) => {
                e.preventDefault();
                void onSubmitWebImport(webUrl, webName);
              }}
            >
              <h2 style={{ margin: '0 0 10px', fontSize: 16 }}>
                {lt('Import Web Article / PDF to Study Library', '抓取网页或在线 PDF 到精读书库')}
              </h2>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                <span style={{ fontSize: 12, color: 'var(--fg-dim)' }}>URL</span>
                <input
                  autoFocus
                  required
                  type="url"
                  name="url"
                  placeholder="https://example.com/paper.pdf"
                  value={webUrl}
                  onChange={(e) => setWebUrl(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-alt)',
                    color: 'var(--fg)',
                    boxSizing: 'border-box',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                <span style={{ fontSize: 12, color: 'var(--fg-dim)' }}>
                  {lt('Custom file name (optional)', '自定义文件名（可选）')}
                </span>
                <input
                  value={webName}
                  placeholder={lt('e.g. Attention Is All You Need', '例如：论文笔记')}
                  onChange={(e) => setWebName(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--bg-alt)',
                    color: 'var(--fg)',
                    boxSizing: 'border-box',
                  }}
                />
              </label>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button
                  type="button"
                  className="btn"
                  disabled={busyAction}
                  onClick={onCloseWebImport}
                >
                  {lt('Cancel', '取消')}
                </button>
                <button type="submit" className="btn primary" disabled={busyAction || !webUrl.trim()}>
                  {busyAction ? lt('Importing…', '正在导入…') : lt('Import to Library', '导入书库')}
                </button>
              </div>
            </form>
          </div>,
          libraryPortalRoot(),
        )}
    </>
  );
}
