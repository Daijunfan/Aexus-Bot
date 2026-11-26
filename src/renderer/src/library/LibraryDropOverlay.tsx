import { memo, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../components/Icon';
import { lt, useI18n } from './libraryText';

export type LibraryDropOverlayProps = {
  disabled: boolean;
  canWriteCurrentFolder: boolean;
  currentFolderId: string;
  onImportReaderFiles: (files: FileList | File[] | null) => void;
  onUploadToCurrentFolder: (files: FileList | File[] | null) => void;
  children: ReactNode;
};

export const LibraryDropOverlay = memo(function LibraryDropOverlay({
  disabled,
  canWriteCurrentFolder,
  currentFolderId,
  onImportReaderFiles,
  onUploadToCurrentFolder,
  children,
}: LibraryDropOverlayProps) {
  useI18n();
  const [dragOverShelf, setDragOverShelf] = useState(false);
  const dragDepthRef = useRef(0);

  const canAcceptDrop =
    canWriteCurrentFolder || currentFolderId === 'root' || currentFolderId === 'study-sets';
  const isReaderImportTarget =
    currentFolderId === 'root' ||
    currentFolderId === 'study-sets' ||
    currentFolderId.startsWith('reader:library');

  return (
    <div
      className="library-content"
      onDragEnter={(e) => {
        if (disabled) return;
        if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
        if (!canAcceptDrop) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragOverShelf(true);
      }}
      onDragOver={(e) => {
        if (disabled) return;
        if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
        if (!canAcceptDrop) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (disabled) return;
        if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragOverShelf(false);
      }}
      onDrop={(e) => {
        if (disabled) return;
        const list = Array.from(e.dataTransfer.files ?? []);
        if (!list.length) return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragOverShelf(false);
        if (isReaderImportTarget) {
          onImportReaderFiles(list);
        } else if (canWriteCurrentFolder) {
          onUploadToCurrentFolder(list);
        }
      }}
    >
      {dragOverShelf && !disabled && (
        <div className="library-drop-overlay" aria-live="polite">
          <div className="library-drop-card">
            <Icon name="cloud-upload" />
            <strong>
              {isReaderImportTarget
                ? lt('Drop PDF / EPUB / Markdown / Media into Study Library', '松开即可导入到精读书库')
                : lt('Drop files to upload into this folder', '松开即可上传到当前文件夹')}
            </strong>
          </div>
        </div>
      )}
      {children}
    </div>
  );
});
