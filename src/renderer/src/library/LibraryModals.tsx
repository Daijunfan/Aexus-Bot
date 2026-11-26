import { lazy, memo, Suspense, useEffect, useState } from 'react';
import type { AssetNode } from '../../../shared/asset-schema';
import type {
  LibraryDomainSummary,
  LibraryFileHighlight,
  LibraryOverview as OverviewData,
} from '../../../shared/library-api';
import type { CloudHost } from '../../../shared/remote';
import type {
  AccessDialogState,
  AddBookModalState,
  FolderDialogState,
  HostModalState,
  ShowToastFn,
  StudySetRenameState,
} from './libraryTypes';
import type { StudySetSummary } from './libraryViewModel';

const LibraryDialogs = lazy(() =>
  import('./LibraryDialogs').then((m) => ({ default: m.LibraryDialogs })),
);
const CloudHostModal = lazy(() =>
  import('./CloudHostModal').then((m) => ({ default: m.CloudHostModal })),
);
const StorageBreakdownModal = lazy(() =>
  import('./StorageBreakdownModal').then((m) => ({ default: m.StorageBreakdownModal })),
);
const StudyExportModal = lazy(() =>
  import('./StudyExportModal').then((m) => ({ default: m.StudyExportModal })),
);
const LibraryAccessDialog = lazy(() =>
  Promise.all([
    import('../components/LibraryAccessDialog'),
    import('../styles/library-modals.css'),
  ]).then(([m]) => ({ default: m.LibraryAccessDialog })),
);
const LibraryQuickLookModal = lazy(() =>
  import('./LibraryQuickLookModal').then((m) => ({ default: m.LibraryQuickLookModal })),
);

function LibraryQuickLookHost({
  session,
  onOpenFull,
  onClose,
}: {
  session: { files: AssetNode[]; initialIndex: number };
  onOpenFull: (entry: AssetNode) => void;
  onClose: (lastId: string | null) => void;
}) {
  const [index, setIndex] = useState(session.initialIndex);

  useEffect(() => {
    setIndex(session.initialIndex);
  }, [session]);

  const activeId = session.files[index]?.id ?? null;

  return (
    <Suspense fallback={null}>
      <LibraryQuickLookModal
        files={session.files}
        index={index}
        onIndexChange={setIndex}
        onOpenFull={onOpenFull}
        onClose={() => onClose(activeId)}
      />
    </Suspense>
  );
}

export type LibraryModalsProps = {
  active: boolean;
  studySetCreateOpen: boolean;
  folderDialog: FolderDialogState;
  studySetRename: StudySetRenameState;
  addBookModal: AddBookModalState;
  webImportOpen: boolean;
  hostModal: HostModalState;
  storageModalOpen: boolean;
  accessDialog: AccessDialogState;
  studySetExport: any | null;
  quickLook: { files: AssetNode[]; initialIndex: number } | null;
  studySets: StudySetSummary[];
  overview: OverviewData | null;
  overviewLoading: boolean;
  busyAction: boolean;
  currentFolderId: string;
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
  onCloseHostModal: () => void;
  onSavedHost: (saved: CloudHost) => void;
  onRemovedHost: () => void;
  onOpenHostAccessFromModal: (hostId: string) => void;
  onCloseStorageModal: () => void;
  onRefreshOverview: () => void;
  onSelectOverviewDomain: (domain: LibraryDomainSummary) => void;
  onSelectOverviewFile: (file: LibraryFileHighlight) => void;
  onCloseAccessDialog: () => void;
  onCloseStudyExport: () => void;
  onRefreshCatalogs: () => void;
  onQuickLookOpenFull: (entry: AssetNode) => void;
  onQuickLookClose: (lastId: string | null) => void;
  showToast: ShowToastFn;
};

export const LibraryModals = memo(function LibraryModals({
  active,
  studySetCreateOpen,
  folderDialog,
  studySetRename,
  addBookModal,
  webImportOpen,
  hostModal,
  storageModalOpen,
  accessDialog,
  studySetExport,
  quickLook,
  studySets,
  overview,
  overviewLoading,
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
  onCloseHostModal,
  onSavedHost,
  onRemovedHost,
  onOpenHostAccessFromModal,
  onCloseStorageModal,
  onRefreshOverview,
  onSelectOverviewDomain,
  onSelectOverviewFile,
  onCloseAccessDialog,
  onCloseStudyExport,
  onRefreshCatalogs,
  onQuickLookOpenFull,
  onQuickLookClose,
  showToast,
}: LibraryModalsProps) {
  if (!active) return null;

  const hasInlineDialog = Boolean(
    studySetCreateOpen || folderDialog || studySetRename || addBookModal || webImportOpen,
  );

  return (
    <>
      {active && hasInlineDialog && (
        <Suspense fallback={null}>
          <LibraryDialogs
            studySetCreateOpen={studySetCreateOpen}
            folderDialog={folderDialog}
            studySetRename={studySetRename}
            addBookModal={addBookModal}
            webImportOpen={webImportOpen}
            studySets={studySets}
            busyAction={busyAction}
            onCloseStudySetCreate={onCloseStudySetCreate}
            onCreateStudySet={onCreateStudySet}
            onCloseFolderDialog={onCloseFolderDialog}
            onSubmitFolderDialog={onSubmitFolderDialog}
            onCloseStudySetRename={onCloseStudySetRename}
            onSubmitStudySetRename={onSubmitStudySetRename}
            onCloseAddBook={onCloseAddBook}
            onSubmitAddBook={onSubmitAddBook}
            onCloseWebImport={onCloseWebImport}
            onSubmitWebImport={onSubmitWebImport}
          />
        </Suspense>
      )}

      {active && hostModal.open && (
        <Suspense fallback={null}>
          <CloudHostModal
            open={active && hostModal.open}
            host={hostModal.host}
            onClose={onCloseHostModal}
            onSaved={onSavedHost}
            onRemoved={onRemovedHost}
            onOpenAccess={onOpenHostAccessFromModal}
          />
        </Suspense>
      )}

      {active && storageModalOpen && (
        <Suspense fallback={null}>
          <StorageBreakdownModal
            open={active && storageModalOpen}
            overview={overview}
            loading={overviewLoading}
            onRefresh={onRefreshOverview}
            onSelectDomain={onSelectOverviewDomain}
            onSelectFile={onSelectOverviewFile}
            onClose={onCloseStorageModal}
          />
        </Suspense>
      )}

      {active && accessDialog && (
        <Suspense fallback={null}>
          <LibraryAccessDialog
            target={accessDialog.target}
            workspace={accessDialog.workspace}
            initialResourceIds={accessDialog.resourceIds}
            onClose={onCloseAccessDialog}
            onSaved={onRefreshCatalogs}
          />
        </Suspense>
      )}

      {active && studySetExport && (
        <Suspense fallback={null}>
          <StudyExportModal
            studySet={studySetExport}
            onClose={onCloseStudyExport}
            onExported={(msg) => {
              onRefreshCatalogs();
              showToast(msg);
            }}
          />
        </Suspense>
      )}

      {active && quickLook && (
        <LibraryQuickLookHost
          session={quickLook}
          onOpenFull={onQuickLookOpenFull}
          onClose={onQuickLookClose}
        />
      )}
    </>
  );
});
