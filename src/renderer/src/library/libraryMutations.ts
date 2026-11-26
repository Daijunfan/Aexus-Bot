import type { AssetNode } from '../../../shared/asset-schema';
import { api } from '../api';
import {
  invalidateLibraryAssetRoot,
  invalidateLibraryFolderCache,
} from './libraryCache';
import { lt } from './libraryText';
import type {
  AddBookModalState,
  FolderDialogState,
  ShowToastFn,
  StudySetRenameState,
} from './libraryTypes';
import { withOriginalExtension, type StudySetSummary } from './libraryViewModel';
import type { StudioTarget } from './NativeStudyStudio';
import { bytesToBase64 } from '../utils/base64';

export type MutationDeps = {
  currentFolderId: string;
  loadCurrentFolder: () => Promise<void>;
  refreshCatalogs: (force?: boolean) => Promise<void>;
  loadOverview: (refresh?: boolean) => Promise<void>;
  setBusyAction: (busy: boolean) => void;
  setStudioTarget: (target: StudioTarget | null) => void;
  setStudySetCreateOpen: (open: boolean) => void;
  setFolderDialog: (dialog: FolderDialogState) => void;
  setStudySetRename: (state: StudySetRenameState) => void;
  setStudySetExport: (set: any | null) => void;
  setAddBookModal: (state: AddBookModalState) => void;
  setWebImportOpen: (open: boolean) => void;
  showToast: ShowToastFn;
};

export async function importReaderFilesMutation(
  files: FileList | File[] | null,
  deps: MutationDeps,
): Promise<void> {
  const list = Array.from(files ?? []);
  if (!list.length) return;
  deps.setBusyAction(true);
  try {
    let lastDocId: string | undefined;
    for (const file of list) {
      const nativePath = (window as unknown as { agents?: { filePath?: (f: File) => string } }).agents?.filePath?.(file);
      if (nativePath) {
        const opened = await api.call<{ document?: { id?: string } }>('reader.open', {
          path: nativePath,
          importToLibrary: true,
        });
        if (opened?.document?.id) lastDocId = opened.document.id;
        continue;
      }
      const listing = await api
        .call<{ entries?: Array<{ name: string }> }>('reader.call', {
          method: 'fs.list',
          params: { path: '.' },
        })
        .catch(() => ({ entries: [] }));
      const taken = new Set((listing.entries ?? []).map((e) => e.name));
      const dot = file.name.lastIndexOf('.');
      const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
      const ext = dot > 0 ? file.name.slice(dot) : '';
      let candidateName = file.name;
      for (let idx = 2; taken.has(candidateName) && idx < 1000; idx++) {
        candidateName = `${stem} (${idx})${ext}`;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const begin = await api.call<{ uploadId: string }>('reader.call', {
        method: 'import.begin',
        params: { path: candidateName, totalBytes: bytes.byteLength },
      });
      const chunkSize = 3 * 1024 * 1024;
      for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize));
        await api.call('reader.call', {
          method: 'import.chunk',
          params: { uploadId: begin.uploadId, offset, contentBase64: bytesToBase64(slice) },
        });
      }
      const finished = await api.call<{ id?: string; document?: { id: string } }>('reader.call', {
        method: 'import.finish',
        params: { uploadId: begin.uploadId, parse: true, activate: true },
      });
      lastDocId = finished?.document?.id ?? finished?.id;
    }
    invalidateLibraryAssetRoot('reader:library');
    await api.call('assets.search', { refresh: true, limit: 1 }).catch(() => {});
    await deps.refreshCatalogs(true);
    void deps.loadCurrentFolder();
    void deps.loadOverview();
    if (lastDocId) {
      deps.setStudioTarget({ documentId: lastDocId });
    } else {
      deps.showToast(lt('Imported into Study Library', '已导入精读书库'));
    }
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    deps.setBusyAction(false);
  }
}

export async function uploadToCurrentFolderMutation(
  files: FileList | File[] | null,
  deps: MutationDeps,
): Promise<void> {
  const list = Array.from(files ?? []);
  if (!list.length) return;
  if (deps.currentFolderId === 'root' || deps.currentFolderId.startsWith('reader:library')) {
    await importReaderFilesMutation(list, deps);
    return;
  }
  const [assetRoot, encodedRel] = deps.currentFolderId.split('|');
  const relDir = encodedRel ? decodeURIComponent(encodedRel) : '.';
  deps.setBusyAction(true);
  try {
    const { uploadFiles } = await import('../file-transfers');
    await uploadFiles(list, { asset: assetRoot, path: relDir });
    invalidateLibraryFolderCache(deps.currentFolderId);
    await deps.loadCurrentFolder();
    void deps.refreshCatalogs(true);
    void deps.loadOverview();
    deps.showToast(lt('Files uploaded', '文件上传完成'));
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    deps.setBusyAction(false);
  }
}

export async function createStudySetMutation(
  title: string,
  description: string,
  deps: MutationDeps,
): Promise<void> {
  try {
    const created = await api.call<{ id: string }>('reader.call', {
      method: 'study.create',
      params: { title, description },
    });
    deps.setStudySetCreateOpen(false);
    await deps.refreshCatalogs(true);
    if (created?.id) deps.setStudioTarget({ studySetId: created.id });
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  }
}

export async function submitFolderDialogMutation(
  dialog: NonNullable<FolderDialogState>,
  rawValue: string,
  deps: MutationDeps,
): Promise<void> {
  const name = rawValue.trim();
  if (!name) return;
  if (name === '.' || name === '..' || /[\\/]/.test(name)) {
    deps.showToast(
      lt(
        'Names cannot contain "/" or "\\" or be "." or ".."',
        '名称不能包含「/」或「\\」，也不能为「.」或「..」',
      ),
    );
    return;
  }
  const renameNode = dialog.kind === 'rename' ? dialog.node : undefined;
  const renameName =
    renameNode && !renameNode.directory ? withOriginalExtension(name, renameNode.name) : name;
  deps.setBusyAction(true);
  try {
    if (dialog.kind === 'mkdir') {
      const [assetRoot, encodedRel] = deps.currentFolderId.split('|');
      const baseRel = encodedRel ? decodeURIComponent(encodedRel) : '';
      const targetPath = baseRel ? `${baseRel}/${name}` : name;
      await api.call('assets.file', { id: assetRoot, operation: 'mkdir', path: targetPath });
      invalidateLibraryFolderCache(deps.currentFolderId);
    } else if (dialog.kind === 'rename' && renameNode) {
      const assetRoot = renameNode.location?.asset || renameNode.id.split('|')[0];
      const oldPath = renameNode.location?.path || renameNode.name;
      const slash = oldPath.lastIndexOf('/');
      const nextPath = slash >= 0 ? `${oldPath.slice(0, slash)}/${renameName}` : renameName;
      await api.call('assets.file', { id: assetRoot, operation: 'move', path: oldPath, to: nextPath });
      invalidateLibraryAssetRoot(assetRoot);
    }
    deps.setFolderDialog(null);
    await deps.loadCurrentFolder();
    void deps.refreshCatalogs(true);
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    deps.setBusyAction(false);
  }
}

export async function trashNodeMutation(node: AssetNode, deps: MutationDeps): Promise<void> {
  const assetRoot = node.location?.asset || node.id.split('|')[0];
  const relPath = node.location?.path || node.name;
  try {
    const res = await api.call<{ id?: string }>('assets.file', {
      id: assetRoot,
      operation: 'trash',
      path: relPath,
    });
    invalidateLibraryAssetRoot(assetRoot);
    await deps.loadCurrentFolder();
    void deps.refreshCatalogs(true);
    void deps.loadOverview();
    deps.showToast(
      lt(`Moved "${node.name}" to trash`, `已将「${node.name}」移入回收站`),
      res?.id
        ? () => {
            void api
              .call('assets.file', { id: assetRoot, operation: 'restore', trashId: res.id })
              .then(() => {
                invalidateLibraryAssetRoot(assetRoot);
                void deps.loadCurrentFolder();
                void deps.refreshCatalogs(true);
                void deps.loadOverview();
              })
              .catch((err) => deps.showToast(err instanceof Error ? err.message : String(err)));
          }
        : undefined,
    );
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  }
}

export async function renameStudySetMutation(
  id: string,
  rawTitle: string,
  busyAction: boolean,
  deps: MutationDeps,
): Promise<void> {
  if (busyAction) return;
  const title = rawTitle.trim();
  if (!title) return;
  deps.setBusyAction(true);
  try {
    const current = await api.call<{ revision?: number }>('reader.call', {
      method: 'study.get',
      params: { setId: id },
    });
    await api.call('reader.call', {
      method: 'study.update',
      params: { setId: id, expectedRevision: Number(current?.revision ?? 1), title },
    });
    deps.setStudySetRename(null);
    await deps.refreshCatalogs(true);
    deps.showToast(lt('Study set renamed', '学习集已重命名'));
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    deps.setBusyAction(false);
  }
}

export async function openStudySetExportMutation(
  set: StudySetSummary,
  busyAction: boolean,
  deps: MutationDeps,
): Promise<void> {
  if (busyAction) return;
  deps.setBusyAction(true);
  try {
    const full = await api.call<any>('reader.call', {
      method: 'study.get',
      params: { setId: set.id },
    });
    if (full?.id) deps.setStudySetExport(full);
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    deps.setBusyAction(false);
  }
}

export async function trashStudySetMutation(
  set: StudySetSummary,
  busyAction: boolean,
  deps: MutationDeps,
): Promise<void> {
  if (busyAction) return;
  deps.setBusyAction(true);
  try {
    const current = await api.call<{ revision?: number }>('reader.call', {
      method: 'study.get',
      params: { setId: set.id },
    });
    const removed = await api.call<{ revision?: number }>('reader.call', {
      method: 'study.remove',
      params: { setId: set.id, expectedRevision: Number(current?.revision ?? 1) },
    });
    const restoreRev = Number(removed?.revision ?? Number(current?.revision ?? 1) + 1);
    await deps.refreshCatalogs(true);
    deps.showToast(
      lt(`Moved "${set.title}" to trash`, `已将学习集「${set.title}」移入回收站`),
      () => {
        void api
          .call('reader.call', {
            method: 'study.restore',
            params: { setId: set.id, expectedRevision: restoreRev },
          })
          .then(() => void deps.refreshCatalogs(true))
          .catch((err) => deps.showToast(err instanceof Error ? err.message : String(err)));
      },
    );
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    deps.setBusyAction(false);
  }
}

export async function submitAddBookMutation(
  modal: NonNullable<AddBookModalState>,
  setId: string,
  busyAction: boolean,
  deps: MutationDeps,
): Promise<void> {
  if (busyAction) return;
  deps.setBusyAction(true);
  try {
    let targetSetId = setId;
    if (!targetSetId || targetSetId === '__new__') {
      const created = await api.call<{ id?: string; setId?: string }>('reader.call', {
        method: 'study.create',
        params: { title: modal.name.replace(/\.[^.]+$/, '') || modal.name },
      });
      targetSetId = String(created?.id || created?.setId || '');
    }
    const fetched = await api.call<{ revision?: number }>('reader.call', {
      method: 'study.get',
      params: { setId: targetSetId },
    });
    await api.call('reader.call', {
      method: 'study.documents.add',
      params: {
        setId: targetSetId,
        expectedRevision: Number(fetched?.revision ?? 1),
        paths: [modal.path],
      },
    });
    deps.setAddBookModal(null);
    await deps.refreshCatalogs(true);
    deps.showToast(lt('Added book to Study Set', '已将文献加入学习集'));
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    deps.setBusyAction(false);
  }
}

export async function submitWebImportMutation(
  rawUrl: string,
  rawName: string,
  busyAction: boolean,
  deps: MutationDeps,
): Promise<void> {
  const url = rawUrl.trim();
  if (!url || busyAction) return;
  deps.setBusyAction(true);
  try {
    const subFolder = deps.currentFolderId.startsWith('reader:library|')
      ? decodeURIComponent(deps.currentFolderId.slice('reader:library|'.length))
      : '.';
    const imported = await api.call<{ title?: string; path?: string }>('reader.call', {
      method: 'web.import',
      params: {
        url,
        folder: subFolder || '.',
        ...(rawName.trim() ? { name: rawName.trim() } : {}),
      },
    });
    deps.setWebImportOpen(false);
    invalidateLibraryAssetRoot('reader:library');
    await deps.refreshCatalogs(true);
    if (deps.currentFolderId.startsWith('reader:library')) {
      await deps.loadCurrentFolder();
    }
    deps.showToast(
      imported?.title
        ? lt(`Imported "${imported.title}"`, `已导入网页文献「${imported.title}」`)
        : lt('Web article imported to Study Library', '已将网页保存至精读书库'),
    );
  } catch (err) {
    deps.showToast(err instanceof Error ? err.message : String(err));
  } finally {
    deps.setBusyAction(false);
  }
}
