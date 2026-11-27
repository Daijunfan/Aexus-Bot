import fs from 'node:fs';
import path from 'node:path';
import { type LibraryDomainId, type LibraryDomainSummary, type LibraryFileHighlight, type LibraryOverview } from '../../shared/library-api';
import { APP_HOME } from '../../shared/core-paths';
import { requireAppAdministrator } from '../authorization';
import { listCloudHosts } from '../cloud-hosts';
import { directStorageAsync } from '../direct-messages';
import { ensureLibraryReaderWorkspace, readerStatus } from '../library-reader';
import { missionNotebookRoot, notebookStatus } from '../mission-notebook';
import { sharedDirectory } from '../shared-directory';
import { readStoreReadOnly } from '../store';
import { collectDomainRoots, DIRECT_STORAGE_TTL_MS, insertBounded, isReaderCompatibleFile, MAX_HIGHLIGHT_CANDIDATES, OVERVIEW_TTL_MS, scanDirectory, walkBytesOnly, yieldToEventLoop } from './scan';

let overviewCache: { at: number; value: LibraryOverview } | null = null;
let inFlightOverview: Promise<LibraryOverview> | null = null;
// Newest search wins: a keystroke makes stale walks and content reads stop.
let latestSearchToken = 0;
let directStorageCache: {
  at: number;
  ledgerBytes: number;
  uploadStagingBytes: number;
  messageCount: number;
} | null = null;


export function invalidateLibraryOverview(): void {
  overviewCache = null;
}

export async function libraryOverview(options: { refresh?: boolean } = {}): Promise<LibraryOverview> {
  requireAppAdministrator();
  const refresh = options?.refresh === true;
  if (!refresh && overviewCache && Date.now() - overviewCache.at < OVERVIEW_TTL_MS) return overviewCache.value;
  // Deduplicate concurrent callers onto a single scan instead of stacking
  // multiple full filesystem walks on the Electron main thread.
  if (inFlightOverview) return inFlightOverview;
  const task = buildLibraryOverview(refresh);
  inFlightOverview = task;
  try {
    const value = await task;
    overviewCache = { at: Date.now(), value };
    return value;
  } finally {
    if (inFlightOverview === task) inFlightOverview = null;
  }
}

async function buildLibraryOverview(refresh: boolean): Promise<LibraryOverview> {
  const { descriptors, privateCount, groupCount } = collectDomainRoots();
  const hosts = listCloudHosts();
  const readerStats = await readerStatus().catch(() => ({
    root: ensureLibraryReaderWorkspace(),
    documentCount: 0,
    studySetCount: 0,
    cardCount: 0,
    reviewDueCount: 0,
    revision: 0,
  }));
  const notebookStats = await notebookStatus().catch(() => ({
    root: missionNotebookRoot(APP_HOME),
    pageCount: 0,
    revision: 0,
  }));

  const domainBytes: Record<LibraryDomainId, number> = {
    employees: 0,
    privateChats: 0,
    groupsAndChannels: 0,
    reader: 0,
    notebook: 0,
    shared: 0,
    hosts: 0,
  };
  const domainFiles: Record<LibraryDomainId, number> = {
    employees: 0,
    privateChats: 0,
    groupsAndChannels: 0,
    reader: 0,
    notebook: 0,
    shared: 0,
    hosts: 0,
  };
  const remoteCounts: Partial<Record<LibraryDomainId, number>> = {};
  const kindMap = new Map<string, { count: number; bytes: number }>();
  // Bounded top-N instead of accumulating every scanned file (tens of
  // thousands) and sorting the full set at the end.
  const recentHighlights: LibraryFileHighlight[] = [];
  const largestHighlights: LibraryFileHighlight[] = [];

  for (const desc of descriptors) {
    if (desc.remote) {
      remoteCounts[desc.domain] = (remoteCounts[desc.domain] ?? 0) + 1;
      continue;
    }
    const scanned = await scanDirectory(desc.root, {
      maxFiles: 600,
      collectFiles: true,
      includeHiddenBytes: desc.domain === 'reader' || desc.domain === 'notebook',
    });
    domainBytes[desc.domain] += scanned.totalBytes;
    domainFiles[desc.domain] += scanned.fileCount;

    for (const file of scanned.files) {
      const k = kindMap.get(file.kind) ?? { count: 0, bytes: 0 };
      k.count++;
      k.bytes += file.bytes;
      kindMap.set(file.kind, k);

      const highlight: LibraryFileHighlight = {
        id: `${desc.assetId}|${encodeURIComponent(file.relPath)}`,
        name: file.name,
        path: file.relPath,
        assetId: desc.assetId,
        domain: desc.domain,
        domainLabel: desc.domainLabel,
        kind: file.kind,
        bytes: file.bytes,
        modifiedAt: file.modifiedAt,
        storage: 'local',
        ownerLabel: desc.ownerLabel,
        employeeId: desc.employeeId,
        conversation: desc.conversation,
        hostId: desc.hostId,
        canOpenInReader: isReaderCompatibleFile(file.name),
      };
      insertBounded(recentHighlights, highlight, MAX_HIGHLIGHT_CANDIDATES, (a, b) => b.modifiedAt - a.modifiedAt);
      insertBounded(
        largestHighlights,
        highlight,
        MAX_HIGHLIGHT_CANDIDATES,
        (a, b) => b.bytes - a.bytes || b.modifiedAt - a.modifiedAt,
      );
    }
  }

  // Add decoupled private chat message ledgers & staging uploads without touching employee workspaces
  const store = readStoreReadOnly();
  const activeCards = store.sessions.filter((c) => !c.deleting);
  const privateTotals = await privateChatStorageTotals(activeCards, refresh);
  domainBytes.privateChats += privateTotals.ledgerBytes + privateTotals.uploadStagingBytes;
  const privateMessageCount = privateTotals.messageCount;

  const domains: LibraryDomainSummary[] = [
    {
      id: 'employees',
      name: 'Employee Workspaces',
      description: 'Unified Agent coding & artifact workspaces decoupled from private chat storage',
      section: 'files',
      assetRootId: 'agents',
      path: store.preferences?.employeeWorkspacesRoot || '~/Aexus-bot-workspaces',
      bytes: domainBytes.employees,
      fileCount: domainFiles.employees,
      itemCount: descriptors.filter((d) => d.domain === 'employees').length,
      remoteCount: remoteCounts.employees ?? 0,
    },
    {
      id: 'privateChats',
      name: 'Private Chat Storage',
      description: 'Local Mac direct chat attachments, recordings & message logs',
      section: 'files',
      assetRootId: 'messages',
      path: path.join(APP_HOME, 'direct'),
      bytes: domainBytes.privateChats,
      fileCount: domainFiles.privateChats,
      itemCount: privateMessageCount || privateCount,
      decoupled: true,
      readOnly: true,
    },
    {
      id: 'groupsAndChannels',
      name: 'Groups & Channels',
      description: 'Shared group project folders, published attachments & channel archives',
      section: 'files',
      assetRootId: 'messages',
      path: path.join(APP_HOME, 'conversation-workspaces'),
      bytes: domainBytes.groupsAndChannels,
      fileCount: domainFiles.groupsAndChannels,
      itemCount: groupCount,
      remoteCount: remoteCounts.groupsAndChannels ?? 0,
    },
    {
      id: 'reader',
      name: 'Aexus Study Library',
      description: 'PDF/EPUB/DOCX/MOBI reading library, excerpts, mind maps & FSRS cards',
      section: 'reader',
      assetRootId: 'reader:library',
      path: readerStats.root,
      bytes: domainBytes.reader,
      fileCount: domainFiles.reader,
      itemCount: readerStats.documentCount + readerStats.studySetCount,
    },
    {
      id: 'notebook',
      name: 'Mission Notebook & Exports',
      description: 'Block pages, structured databases, automation & Plan exports',
      section: 'files',
      assetRootId: 'plan',
      path: missionNotebookRoot(APP_HOME),
      bytes: domainBytes.notebook,
      fileCount: domainFiles.notebook,
      itemCount: Number((notebookStats as any).pageCount ?? 0),
    },
    {
      id: 'shared',
      name: 'Shared Workspace',
      description: 'Cross-team exchange hub and dropped reference materials',
      section: 'files',
      assetRootId: 'shared',
      path: sharedDirectory(),
      bytes: domainBytes.shared,
      fileCount: domainFiles.shared,
      itemCount: 1,
    },
    {
      id: 'hosts',
      name: 'Cloud Hosts',
      description: 'SSH servers, SFTP remote directories, fingerprints & live terminals',
      section: 'hosts',
      assetRootId: 'hosts',
      path: path.join(APP_HOME, 'cloud-hosts'),
      bytes: 0,
      fileCount: 0,
      itemCount: hosts.length,
      remoteCount: hosts.length,
    },
  ];

  const osBreakdown: Record<string, number> = {};
  let connected = 0;
  for (const host of hosts) {
    const key = host.os || 'linux';
    osBreakdown[key] = (osBreakdown[key] ?? 0) + 1;
    if (host.status?.connected) connected++;
  }

  const byKind = [...kindMap.entries()]
    .map(([kind, stats]) => ({ kind, count: stats.count, bytes: stats.bytes }))
    .sort((a, b) => b.bytes - a.bytes || b.count - a.count);

  const recentFiles = recentHighlights.slice(0, 16);
  const largestFiles = largestHighlights.slice(0, 12);

  return {
    totalBytes: Object.values(domainBytes).reduce((sum, n) => sum + n, 0),
    totalFiles: Object.values(domainFiles).reduce((sum, n) => sum + n, 0),
    domains,
    byKind,
    recentFiles,
    largestFiles,
    reader: {
      root: readerStats.root,
      documentCount: readerStats.documentCount,
      studySetCount: readerStats.studySetCount,
      cardCount: readerStats.cardCount,
      reviewDueCount: readerStats.reviewDueCount,
      revision: readerStats.revision,
    },
    notebook: {
      root: missionNotebookRoot(APP_HOME),
      pageCount: Number((notebookStats as any).pageCount ?? 0),
      revision: Number((notebookStats as any).revision ?? 0),
    },
    hosts: {
      total: hosts.length,
      connected,
      osBreakdown,
    },
    generatedAt: Date.now(),
  };
}

async function privateChatStorageTotals(
  cards: Array<{ id: string }>,
  refresh: boolean,
): Promise<{ ledgerBytes: number; uploadStagingBytes: number; messageCount: number }> {
  if (!refresh && directStorageCache && Date.now() - directStorageCache.at < DIRECT_STORAGE_TTL_MS) {
    return directStorageCache;
  }
  let ledgerBytes = 0;
  let uploadStagingBytes = 0;
  let messageCount = 0;
  let index = 0;
  for (const card of cards) {
    try {
      const info = await directStorageAsync({ employee: card.id });
      ledgerBytes += info.ledgerBytes;
      uploadStagingBytes += info.uploadStagingBytes;
      // mediaBytes already accounted for in published:direct:<id>; staging is
      // counted separately because it is not yet published.
      messageCount += info.messageCount;
    } catch {
      /* Ignore unreadable direct storage. */
    }
    if (++index % 10 === 0) await yieldToEventLoop();
  }
  directStorageCache = { at: Date.now(), ledgerBytes, uploadStagingBytes, messageCount };
  return directStorageCache;
}

