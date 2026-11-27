import type { AssetInfo, AssetNode } from '../../../shared/asset-schema';
import type { ChannelDownloadResult } from '../../../shared/channels';
import type { LibrarySearchItem } from '../../../shared/library-api';
import type { CloudHost } from '../../../shared/remote';
import { api } from '../api';
import {
  fetchAssetInfoCached,
  invalidateLibraryAssetRoot,
  joinWorkspacePath,
  peekAssetInfoCache,
  peekAssetRootWorkspace,
  preloadNativeStudyStudio,
} from './libraryCache';
import { lt } from './libraryText';
import type { ShowToastFn } from './libraryTypes';
import {
  READER_FILE_RE,
  REMOTE_READER_DOC_RE,
  localizedEntryTitle,
  type Action,
  type Crumb,
  type InspectTarget,
} from './libraryViewModel';
import type { StudioTarget } from './NativeStudyStudio';

const ASSET_INFO_STALE_MS = 30_000;

function safeDecodeComponent(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

export type OpenTargetDeps = {
  act: Action;
  cloudHosts: CloudHost[];
  currentCrumb: Crumb;
  currentFolderId: string;
  openSeqRef: React.MutableRefObject<number>;
  resolveCrumbLabel: (crumb: Crumb) => string;
  drillIntoSubfolder: (folderId: string, label: string) => void;
  navigateToFolder: (folderId: string, label: string) => void;
  loadCurrentFolder: () => Promise<void>;
  refreshCatalogs: () => Promise<void>;
  loadOverview: (refresh?: boolean) => Promise<void>;
  setStudioTarget: (target: StudioTarget | null) => void;
  setInspectTarget: (target: InspectTarget | null) => void;
  clearSearch: () => void;
  showToast: ShowToastFn;
};

function buildLocalStudioTarget({
  info,
  nodeId,
  relPath,
  assetRoot,
  readOnly,
}: {
  info: AssetInfo;
  nodeId: string;
  relPath: string;
  assetRoot: string;
  readOnly?: boolean;
}): StudioTarget {
  const isDefaultReader = nodeId.startsWith('reader:library');
  const relInWorkspace = !isDefaultReader && info.workspacePath && relPath;
  const canAttachEditable =
    Boolean(assetRoot && relPath) &&
    !assetRoot.startsWith('published:') &&
    assetRoot !== 'notebook:files';
  return {
    ...(relInWorkspace ? { workspace: info.workspacePath } : {}),
    path: relInWorkspace ? relPath : info.physicalPath,
    ...(isDefaultReader ? {} : { externalSourcePath: info.physicalPath, singlePane: true }),
    ...(canAttachEditable
      ? {
          editableAsset: {
            assetRoot,
            path: relPath,
            readOnly,
          },
        }
      : {}),
  };
}

export async function openAssetNodeTarget(node: AssetNode, deps: OpenTargetDeps): Promise<void> {
  const seq = ++deps.openSeqRef.current;

  if (node.directory) {
    deps.drillIntoSubfolder(node.id, localizedEntryTitle(node));
    return;
  }

  // Cloud-only channel document: download into its channel folder on demand
  if (node.document && !node.location) {
    deps.showToast(
      lt(`Downloading "${node.name}" to channel folder…`, `正在将「${node.name}」下载到频道文件夹…`),
    );
    try {
      const downloaded = await api.call<ChannelDownloadResult>('channel.download', {
        id: node.document.postId,
        fileId: node.document.fileId,
      });
      invalidateLibraryAssetRoot(downloaded.conversation || deps.currentFolderId.split('|')[0]);
      await deps.loadCurrentFolder();
      void deps.refreshCatalogs();
      void deps.loadOverview(true);
      const savedFile = downloaded.files[0];
      if (savedFile && downloaded.conversation) {
        const savedAssetId = `${downloaded.conversation}|${encodeURIComponent(savedFile)}`;
        if (READER_FILE_RE.test(savedFile)) {
          preloadNativeStudyStudio();
          const info = await fetchAssetInfoCached(savedAssetId, undefined, undefined, true);
          if (
            seq === deps.openSeqRef.current &&
            info?.physicalPath &&
            info.verified === 'local' &&
            info.host?.kind !== 'remote'
          ) {
            deps.setStudioTarget({
              ...(info.workspacePath ? { workspace: info.workspacePath } : {}),
              path: info.workspacePath ? savedFile : info.physicalPath,
              externalSourcePath: info.physicalPath,
              singlePane: true,
              editableAsset: {
                assetRoot: downloaded.conversation,
                path: savedFile,
              },
            });
            return;
          }
        }
        deps.showToast(lt(`Saved "${savedFile}" to channel folder`, `已保存「${savedFile}」到频道文件夹`));
      } else {
        deps.showToast(lt('Channel download started…', '已开始下载到频道文件夹…'));
      }
    } catch (err) {
      deps.showToast(err instanceof Error ? err.message : String(err));
    }
    return;
  }

  const isRemoteNode =
    node.storage === 'remote' ||
    node.host?.kind === 'remote' ||
    node.id.startsWith('host:') ||
    Boolean(node.location?.asset?.startsWith('host:'));
  const assetRoot = node.location?.asset || node.id.split('|')[0];
  const relPath =
    node.location?.path ||
    (node.id.includes('|') ? safeDecodeComponent(node.id.slice(node.id.indexOf('|') + 1)) : '');

  if (isRemoteNode) {
    if (REMOTE_READER_DOC_RE.test(node.name || '')) {
      preloadNativeStudyStudio();
      deps.setInspectTarget(null);
      deps.setStudioTarget({ path: node.id, singlePane: true });
      return;
    }
    const slash = relPath.lastIndexOf('/');
    const hostName =
      node.host?.name ||
      (assetRoot.startsWith('host:')
        ? deps.cloudHosts.find((h) => h.id === assetRoot.slice(5))?.name
        : undefined);
    deps.setStudioTarget(null);
    deps.setInspectTarget({
      title: node.name,
      assetRoot,
      folderName: hostName,
      initialFolder: slash >= 0 ? relPath.slice(0, slash) : '',
      initialFile: relPath,
      initialFileName: node.name,
      readOnly: node.readOnly,
      remote: true,
    });
    return;
  }

  if (READER_FILE_RE.test(node.name || '')) {
    preloadNativeStudyStudio();

    // Fast zero-IPC path for files already inside MarginNote Study Library (multi-view Study Studio)
    if (node.location?.asset === 'reader:library' || node.id.startsWith('reader:library|')) {
      const relReaderPath =
        node.location?.path || safeDecodeComponent(node.id.slice('reader:library|'.length));
      if (relReaderPath) {
        deps.setInspectTarget(null);
        deps.setStudioTarget({
          path: relReaderPath,
          editableAsset: {
            assetRoot: 'reader:library',
            path: relReaderPath,
            readOnly: node.readOnly,
          },
        });
        return;
      }
    }

    // Tier 1: Exact assetInfoCache hit -> 0ms synchronous commit
    const cachedInfo = peekAssetInfoCache(node.id, node.bytes, node.modifiedAt);
    if (
      cachedInfo?.info?.physicalPath &&
      cachedInfo.info.verified === 'local' &&
      cachedInfo.info.host?.kind !== 'remote'
    ) {
      deps.setStudioTarget(
        buildLocalStudioTarget({
          info: cachedInfo.info,
          nodeId: node.id,
          relPath: node.location?.path || relPath,
          assetRoot,
          readOnly: node.readOnly,
        }),
      );
      if (Date.now() - cachedInfo.cachedAt > ASSET_INFO_STALE_MS) {
        void fetchAssetInfoCached(node.id, node.bytes, node.modifiedAt, true);
      }
      return;
    }

    // Tier 2: assetRootWorkspaceCache hit -> optimistic immediate studio open + parallel verify
    const cachedWorkspace = relPath ? peekAssetRootWorkspace(assetRoot) : null;
    if (cachedWorkspace && relPath) {
      const predictedPhysical = joinWorkspacePath(cachedWorkspace, relPath);
      const canAttachEditable =
        Boolean(assetRoot && relPath) &&
        !assetRoot.startsWith('published:') &&
        assetRoot !== 'notebook:files';
      deps.setStudioTarget({
        workspace: cachedWorkspace,
        path: relPath,
        externalSourcePath: predictedPhysical,
        singlePane: true,
        ...(canAttachEditable
          ? {
              editableAsset: {
                assetRoot,
                path: relPath,
                readOnly: node.readOnly,
              },
            }
          : {}),
      });
      void fetchAssetInfoCached(node.id, node.bytes, node.modifiedAt, true).then((info) => {
        if (seq !== deps.openSeqRef.current || !info) return;
        if (info.verified === 'local' && info.host?.kind !== 'remote' && info.physicalPath) {
          if (info.physicalPath !== predictedPhysical || info.workspacePath !== cachedWorkspace) {
            deps.setStudioTarget(
              buildLocalStudioTarget({
                info,
                nodeId: node.id,
                relPath: node.location?.path || relPath,
                assetRoot,
                readOnly: node.readOnly,
              }),
            );
          }
          return;
        }
        if (info.host?.kind === 'remote' && REMOTE_READER_DOC_RE.test(node.name || '')) {
          deps.setStudioTarget({ path: node.id, singlePane: true });
          return;
        }
        deps.setStudioTarget(null);
        const slash = relPath.lastIndexOf('/');
        deps.setInspectTarget({
          title: node.name,
          assetRoot,
          folderName: deps.currentCrumb.id !== 'root' ? deps.resolveCrumbLabel(deps.currentCrumb) : undefined,
          initialFolder: slash >= 0 ? relPath.slice(0, slash) : '',
          initialFile: relPath,
          initialFileName: node.name,
          readOnly: node.readOnly,
          remote: info.host?.kind === 'remote',
        });
      });
      return;
    }

    // Tier 3: Cold miss (chunk preload already running in parallel with assets.info)
    try {
      const info = await fetchAssetInfoCached(node.id, node.bytes, node.modifiedAt);
      if (seq !== deps.openSeqRef.current) return;
      if (info?.physicalPath && info.verified === 'local' && info.host?.kind !== 'remote') {
        deps.setStudioTarget(
          buildLocalStudioTarget({
            info,
            nodeId: node.id,
            relPath: node.location?.path || relPath,
            assetRoot,
            readOnly: node.readOnly,
          }),
        );
        return;
      }
      if (info?.host?.kind === 'remote' && REMOTE_READER_DOC_RE.test(node.name || '')) {
        deps.setStudioTarget({ path: node.id, singlePane: true });
        return;
      }
    } catch {
      /* Fallback below if remote or virtual */
    }

    if (node.location?.conversation && node.location?.path) {
      await api.call('conversation.file-open', {
        conversation: node.location.conversation,
        path: node.location.path,
      });
      return;
    }
  }

  if (seq !== deps.openSeqRef.current) return;

  const slash = relPath.lastIndexOf('/');
  deps.setStudioTarget(null);
  deps.setInspectTarget({
    title: node.name,
    assetRoot,
    folderName: deps.currentCrumb.id !== 'root' ? deps.resolveCrumbLabel(deps.currentCrumb) : undefined,
    initialFolder: slash >= 0 ? relPath.slice(0, slash) : '',
    initialFile: relPath,
    initialFileName: node.name,
    readOnly: node.readOnly,
    remote: false,
  });
}

export async function openSearchHitTarget(hit: LibrarySearchItem, deps: OpenTargetDeps): Promise<void> {
  if (hit.domain === 'conversations') {
    deps.clearSearch();
    if (hit.employeeId) {
      await deps.act('view.open', { kind: 'messages', employee: hit.employeeId });
      return;
    }
    if (hit.conversation?.startsWith('group:')) {
      await deps.act('view.open', { kind: 'messages', chatId: hit.conversation.slice(6) });
      return;
    }
    if (hit.conversation?.startsWith('channel:')) {
      await deps.act('view.open', { kind: 'messages', channelId: hit.conversation.slice(8) });
      return;
    }
  }
  if (hit.domain === 'notebook' && hit.pageId) {
    try {
      sessionStorage.setItem('aexus.missionTargetPageId', hit.pageId);
      sessionStorage.removeItem('aexus.missionTargetBlockId');
    } catch {
      /* ignore */
    }
    await deps.act('view.open', { kind: 'plan' });
    return;
  }
  if (hit.studySetId) {
    preloadNativeStudyStudio();
    deps.clearSearch();
    deps.setStudioTarget({
      studySetId: hit.studySetId,
      ...(hit.cardId ? { cardId: hit.cardId } : {}),
    });
    return;
  }
  if (hit.documentId) {
    preloadNativeStudyStudio();
    deps.clearSearch();
    deps.setStudioTarget({ documentId: hit.documentId });
    return;
  }
  if (hit.hostId && hit.domain === 'hosts') {
    const host = deps.cloudHosts.find((h) => h.id === hit.hostId);
    deps.navigateToFolder(`host:${hit.hostId}`, host?.name || hit.title);
    return;
  }
  if (hit.assetId) {
    deps.clearSearch();
    const seq = ++deps.openSeqRef.current;
    const assetRoot = hit.assetId.split('|')[0];
    const relPath =
      hit.assetPath ||
      (hit.assetId.includes('|')
        ? safeDecodeComponent(hit.assetId.slice(hit.assetId.indexOf('|') + 1))
        : '');
    const fullAssetNodeId =
      hit.assetId.includes('|') || !relPath ? hit.assetId : `${assetRoot}|${encodeURIComponent(relPath)}`;
    const isRemoteAsset = assetRoot.startsWith('host:') || Boolean(hit.hostId);
    if (isRemoteAsset) {
      if (REMOTE_READER_DOC_RE.test(hit.title)) {
        preloadNativeStudyStudio();
        deps.setStudioTarget({ path: fullAssetNodeId, singlePane: true });
        return;
      }
      const slash = relPath.lastIndexOf('/');
      const hostName = hit.hostId
        ? deps.cloudHosts.find((h) => h.id === hit.hostId)?.name
        : assetRoot.startsWith('host:')
          ? deps.cloudHosts.find((h) => h.id === assetRoot.slice(5))?.name
          : undefined;
      deps.setStudioTarget(null);
      deps.setInspectTarget({
        title: hit.title,
        assetRoot,
        folderName: hostName,
        initialFolder: slash >= 0 ? relPath.slice(0, slash) : '',
        initialFile: relPath,
        initialFileName: hit.title,
        remote: true,
      });
      return;
    }
    if (hit.canOpenInReader || READER_FILE_RE.test(hit.title)) {
      preloadNativeStudyStudio();
      if (assetRoot === 'reader:library' && relPath) {
        deps.setStudioTarget({
          path: relPath,
          editableAsset: { assetRoot: 'reader:library', path: relPath },
        });
        return;
      }
      const cached = peekAssetInfoCache(fullAssetNodeId, hit.bytes, hit.modifiedAt);
      if (cached?.info?.physicalPath && cached.info.verified === 'local' && cached.info.host?.kind !== 'remote') {
        deps.setStudioTarget(
          buildLocalStudioTarget({
            info: cached.info,
            nodeId: fullAssetNodeId,
            relPath: hit.assetPath || relPath,
            assetRoot,
          }),
        );
        return;
      }
      try {
        const info = await fetchAssetInfoCached(fullAssetNodeId, hit.bytes, hit.modifiedAt);
        if (seq !== deps.openSeqRef.current) return;
        if (info?.physicalPath && info.verified === 'local' && info.host?.kind !== 'remote') {
          deps.setStudioTarget(
            buildLocalStudioTarget({
              info,
              nodeId: fullAssetNodeId,
              relPath: hit.assetPath || relPath,
              assetRoot,
            }),
          );
          return;
        }
        if (info?.host?.kind === 'remote' && REMOTE_READER_DOC_RE.test(hit.title)) {
          deps.setStudioTarget({ path: fullAssetNodeId, singlePane: true });
          return;
        }
      } catch {
        /* fallback to FileWorkspace */
      }
    }
    if (seq !== deps.openSeqRef.current) return;
    const slash = relPath.lastIndexOf('/');
    deps.setStudioTarget(null);
    deps.setInspectTarget({
      title: hit.title,
      assetRoot,
      initialFolder: slash >= 0 ? relPath.slice(0, slash) : '',
      initialFile: relPath,
      initialFileName: hit.title,
      remote: false,
    });
  }
}
