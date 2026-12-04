import '../styles/library-modals.css';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../office/useDialogFocus';
import { libraryPortalRoot, lt, useI18n } from './libraryText';
import type { FolderDialogState } from './libraryTypes';

export type LibraryDialogsProps = {
  folderDialog: FolderDialogState;
  busyAction: boolean;
  onCloseFolderDialog: () => void;
  onSubmitFolderDialog: (dialog: NonNullable<FolderDialogState>, value: string) => Promise<void>;
};

export function LibraryDialogs({
  folderDialog,
  busyAction,
  onCloseFolderDialog,
  onSubmitFolderDialog,
}: LibraryDialogsProps) {
  useI18n();
  const [folderValue, setFolderValue] = useState('');

  useEffect(() => {
    if (folderDialog) setFolderValue(folderDialog.initialValue);
  }, [folderDialog]);

  useEffect(() => {
    if (!folderDialog) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229 && !busyAction) {
        event.preventDefault();
        event.stopPropagation();
        onCloseFolderDialog();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [folderDialog, busyAction, onCloseFolderDialog]);

  useDialogFocus('.library-modal-backdrop > .library-modal-card', Boolean(folderDialog));

  if (!folderDialog) return null;

  return createPortal(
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
        className="library-modal-card library-folder-dialog"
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
        <div className="library-folder-dialog-header">
          <h2>
            {folderDialog.kind === 'mkdir' ? lt('New Folder', '新建文件夹') : lt('Rename', '重命名')}
          </h2>
          <button
            type="button"
            className="library-folder-dialog-close"
            aria-label={lt('Close', '关闭')}
            disabled={busyAction}
            onClick={onCloseFolderDialog}
          >
            ×
          </button>
        </div>
        <input
          autoFocus
          required
          placeholder={
            folderDialog.kind === 'mkdir'
              ? lt('Folder name', '文件夹名称')
              : lt('New name', '新名称')
          }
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
        />
        <div className="library-folder-dialog-actions">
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
  );
}
