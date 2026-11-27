import path from 'node:path';
import { assetFileKind } from '../../shared/asset-presentation';
import { type LibrarySearchDomain, type LibrarySearchItem, type LibrarySearchResponse } from '../../shared/library-api';
import { requireAppAdministrator } from '../authorization';
import { cloudHostTarget, listCloudHosts } from '../cloud-hosts';
import { directFiles, directSearch } from '../direct-messages';
import { readerCall } from '../library-reader';
import { notebookCall } from '../mission-notebook';
import { readStore } from '../store';
import { remoteFiles } from '../tunnel';
import { collectDomainRoots, isReaderCompatibleFile, type DomainRootDescriptor } from './scan';
import { queryIndexedLocalRoots, syncLocalRoots } from './search-index';

let latestSearchToken = 0;

type RemoteSearchPayload = {
  files?: Array<{ path: string; name: string; bytes: number; modifiedAt: number }>;
  content?: Array<{ path: string; name: string; bytes: number; modifiedAt: number; line: number; snippet: string }>;
  engine?: string;
  truncated?: boolean;
};

const REMOTE_SEARCH_TIMEOUT_MS = 2500;
const REMOTE_SEARCH_CACHE_TTL_MS = 10_000;
const remoteSearchCache = new Map<string, { at: number; data: RemoteSearchPayload }>();

async function searchRemoteDescriptor(
  desc: DomainRootDescriptor,
  query: string,
  includeFiles: boolean,
  includeContent: boolean,
  limit: number,
): Promise<RemoteSearchPayload | null> {
  if (!desc.remote || !desc.hostId || !desc.root) return null;
  const cacheKey = JSON.stringify([desc.assetId, desc.hostId, desc.root, query, includeFiles, includeContent, limit]);
  const cached = remoteSearchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < REMOTE_SEARCH_CACHE_TTL_MS) return cached.data;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const target = cloudHostTarget(desc.hostId, desc.root);
    const data = await Promise.race<RemoteSearchPayload | null>([
      remoteFiles('library-search-' + desc.assetId, target, 'search', {
        query,
        limit,
        includeFiles,
        includeContent,
      }) as Promise<RemoteSearchPayload>,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), REMOTE_SEARCH_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    if (data) {
      if (remoteSearchCache.size > 128) remoteSearchCache.clear();
      remoteSearchCache.set(cacheKey, { at: Date.now(), data });
    }
    return data;
  } catch {
    /* Cloud host offline or unreachable; degrade cleanly without failing local search. */
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function librarySearch(args: {
  query?: string;
  domains?: LibrarySearchDomain[];
  kind?: string;
  employeeId?: string;
  hostId?: string;
  minBytes?: number;
  maxBytes?: number;
  updatedAfter?: number;
  sort?: 'relevance' | 'recent' | 'largest' | 'name';
  limit?: number;
} = {}): Promise<LibrarySearchResponse> {
  requireAppAdministrator();
  const searchToken = ++latestSearchToken;
  const query = String(args.query ?? '').trim();
  const needle = query.toLowerCase();
  const selectedDomains = new Set<LibrarySearchDomain>(
    args.domains?.length ? args.domains : ['files', 'content', 'conversations', 'notebook', 'reader', 'hosts'],
  );
  const limit = Math.max(1, Math.min(200, Number(args.limit ?? 80)));
  const items: LibrarySearchItem[] = [];
  const counts: Record<LibrarySearchDomain, number> = {
    files: 0,
    content: 0,
    conversations: 0,
    notebook: 0,
    reader: 0,
    hosts: 0,
  };

  const { descriptors } = collectDomainRoots();
  const store = readStore();
  const matchesFileConstraints = (bytes?: number, modifiedAt?: number, kind?: string) => {
    if (args.kind && args.kind !== 'all' && kind !== args.kind) return false;
    if (args.minBytes !== undefined && (bytes ?? 0) < args.minBytes) return false;
    if (args.maxBytes !== undefined && (bytes ?? 0) > args.maxBytes) return false;
    if (args.updatedAfter !== undefined && (modifiedAt ?? 0) < args.updatedAfter) return false;
    return true;
  };

  // 1 & 2. Files & Full-Text Content across all local roots (persistent SQLite WAL index) + remote SSH cloud roots
  let indexing = false;
  if (selectedDomains.has('files') || selectedDomains.has('content')) {
    const eligibleLocal: DomainRootDescriptor[] = [];
    const eligibleRemote: DomainRootDescriptor[] = [];
    const descriptorById = new Map<string, DomainRootDescriptor>();
    for (const desc of descriptors) {
      if (args.employeeId && desc.employeeId !== args.employeeId) continue;
      if (args.hostId && desc.hostId !== args.hostId) continue;
      descriptorById.set(desc.assetId, desc);
      if (desc.remote) eligibleRemote.push(desc);
      else eligibleLocal.push(desc);
    }

    if (eligibleLocal.length && searchToken === latestSearchToken) {
      const syncResult = await syncLocalRoots(eligibleLocal);
      indexing = syncResult.indexing;
      if (searchToken === latestSearchToken) {
        const indexedHits = queryIndexedLocalRoots({
          rootIds: eligibleLocal.map((d) => d.assetId),
          query,
          includeFiles: selectedDomains.has('files'),
          includeContent: selectedDomains.has('content') && Boolean(needle),
          kind: args.kind,
          minBytes: args.minBytes,
          maxBytes: args.maxBytes,
          updatedAfter: args.updatedAfter,
          limit,
        });
        for (const hit of indexedHits) {
          const desc = descriptorById.get(hit.rootId);
          if (!desc) continue;
          const assetNodeId = `${desc.assetId}|${encodeURIComponent(hit.relPath)}`;
          if (selectedDomains.has('files') && hit.matchedName) {
            const exactName =
              needle && hit.name.toLowerCase() === needle
                ? 100
                : needle && hit.name.toLowerCase().includes(needle)
                  ? 75
                  : needle
                    ? 45
                    : Math.round(hit.modifiedAt / 1e9);
            counts.files++;
            items.push({
              id: 'file:' + assetNodeId,
              domain: 'files',
              title: hit.name,
              subtitle: `${desc.domainLabel} · ${desc.ownerLabel} · ${hit.relPath}`,
              kind: hit.kind,
              bytes: hit.bytes,
              modifiedAt: hit.modifiedAt,
              assetId: desc.assetId,
              assetPath: hit.relPath,
              employeeId: desc.employeeId,
              conversation: desc.conversation,
              hostId: desc.hostId,
              storage: 'local',
              score: exactName,
              canOpenInReader: isReaderCompatibleFile(hit.name),
            });
          }
          if (selectedDomains.has('content') && hit.matchedContent && hit.snippet) {
            counts.content++;
            items.push({
              id: 'content:' + assetNodeId,
              domain: 'content',
              title: hit.name,
              subtitle: `${desc.ownerLabel} · Line ${hit.line ?? 1} · ${hit.relPath}`,
              snippet: hit.snippet,
              line: hit.line ?? 1,
              kind: hit.kind,
              bytes: hit.bytes,
              modifiedAt: hit.modifiedAt,
              assetId: desc.assetId,
              assetPath: hit.relPath,
              employeeId: desc.employeeId,
              conversation: desc.conversation,
              hostId: desc.hostId,
              storage: 'local',
              score: 82,
              canOpenInReader: isReaderCompatibleFile(hit.name),
            });
          }
        }
      }
    }

    // Fan out remote SSH cloud host search via Tunnel rg/fd (bounded concurrency, graceful timeout)
    if (eligibleRemote.length && searchToken === latestSearchToken) {
      const remoteResults = await Promise.all(
        eligibleRemote.slice(0, 8).map(async (desc) => ({
          desc,
          data: await searchRemoteDescriptor(
            desc,
            query,
            selectedDomains.has('files'),
            selectedDomains.has('content') && Boolean(needle),
            Math.min(limit, 40),
          ),
        })),
      );
      if (searchToken === latestSearchToken) {
        for (const { desc, data } of remoteResults) {
          if (!data) continue;
          if (selectedDomains.has('files')) {
            for (const f of data.files ?? []) {
              const kind = assetFileKind(f.name);
              if (!matchesFileConstraints(f.bytes, f.modifiedAt, kind)) continue;
              const assetNodeId = `${desc.assetId}|${encodeURIComponent(f.path)}`;
              const exactName = needle && f.name.toLowerCase() === needle ? 100 : needle && f.name.toLowerCase().includes(needle) ? 75 : 45;
              counts.files++;
              items.push({
                id: 'file:' + assetNodeId,
                domain: 'files',
                title: f.name,
                subtitle: `${desc.domainLabel} · ${desc.ownerLabel} (SSH) · ${f.path}`,
                kind,
                bytes: f.bytes,
                modifiedAt: f.modifiedAt,
                assetId: desc.assetId,
                assetPath: f.path,
                employeeId: desc.employeeId,
                conversation: desc.conversation,
                hostId: desc.hostId,
                storage: 'remote',
                score: needle ? exactName : Math.round((f.modifiedAt ?? 0) / 1e9),
                canOpenInReader: isReaderCompatibleFile(f.name),
              });
            }
          }
          if (selectedDomains.has('content') && needle) {
            for (const c of data.content ?? []) {
              const kind = assetFileKind(c.name);
              if (!matchesFileConstraints(c.bytes, c.modifiedAt, kind)) continue;
              const assetNodeId = `${desc.assetId}|${encodeURIComponent(c.path)}`;
              counts.content++;
              items.push({
                id: 'content:' + assetNodeId,
                domain: 'content',
                title: c.name,
                subtitle: `${desc.ownerLabel} (SSH) · Line ${c.line} · ${c.path}`,
                snippet: c.snippet,
                line: c.line,
                kind,
                bytes: c.bytes,
                modifiedAt: c.modifiedAt,
                assetId: desc.assetId,
                assetPath: c.path,
                employeeId: desc.employeeId,
                conversation: desc.conversation,
                hostId: desc.hostId,
                storage: 'remote',
                score: 82,
                canOpenInReader: isReaderCompatibleFile(c.name),
              });
            }
          }
        }
      }
    }
  }

  // 3. Conversations (private chat messages/attachments)
  if (selectedDomains.has('conversations') && !args.hostId) {
    for (const card of store.sessions.filter((c) => !c.deleting)) {
      if (searchToken !== latestSearchToken) break;
      if (args.employeeId && card.id !== args.employeeId) continue;
      try {
        if (!args.kind || args.kind === 'all') {
          const found = directSearch({ employee: card.id, ...(query ? { query } : {}), limit: 12 });
          for (const msg of found.items) {
            if (args.updatedAfter !== undefined && msg.createdAt < args.updatedAfter) continue;
            counts.conversations++;
            items.push({
              id: 'direct-msg:' + card.id + ':' + msg.id,
              domain: 'conversations',
              title: msg.text.slice(0, 80) || msg.attachments[0]?.name || 'Private message',
              subtitle: `Private Chat · ${card.title}`,
              snippet: msg.text.slice(0, 180),
              kind: msg.attachments.length ? 'document' : 'other',
              modifiedAt: msg.createdAt,
              conversation: 'employee:' + card.id,
              messageId: msg.id,
              employeeId: card.id,
              storage: 'local',
              score: 68,
            });
          }
        }
        const att = directFiles({ employee: card.id, ...(query ? { query } : {}), limit: 12 });
        for (const f of att.files) {
          const kind = assetFileKind(f.name);
          if (!matchesFileConstraints(f.bytes, f.createdAt, kind)) continue;
          counts.conversations++;
          items.push({
            id: 'direct-file:' + card.id + ':' + f.id,
            domain: 'conversations',
            title: f.name,
            subtitle: `Private Chat Attachment · ${card.title}`,
            kind,
            bytes: f.bytes,
            modifiedAt: f.createdAt,
            conversation: 'employee:' + card.id,
            messageId: f.messageId,
            employeeId: card.id,
            storage: 'local',
            score: 76,
            canOpenInReader: isReaderCompatibleFile(f.name),
          });
        }
      } catch {
        /* Skip employee without initialized direct history. */
      }
    }
  }

  // 4. Mission Notebook Pages & Databases
  if (selectedDomains.has('notebook') && !args.hostId && !args.employeeId && (!args.kind || args.kind === 'all' || args.kind === 'document')) {
    try {
      if (needle) {
        // One Core search call replaces a serial page.read-markdown loop over
        // every page in the workspace.
        const found = (await notebookCall('search', { query, limit: 30 })) as Array<any>;
        for (const page of (found ?? []).filter((p) => !p.trashedAt)) {
          const title = String(page.title ?? 'Untitled');
          const modifiedAt = page.updatedAt ?? page.createdAt;
          if (args.updatedAfter !== undefined && (modifiedAt ?? 0) < args.updatedAfter) continue;
          const titleLower = title.toLowerCase();
          let score = titleLower === needle ? 95 : titleLower.includes(needle) ? 80 : 0;
          const snippet = typeof page.excerpt === 'string' && page.excerpt ? page.excerpt : undefined;
          if (score === 0) score = snippet ? 78 : 0;
          if (score === 0) continue;
          counts.notebook++;
          items.push({
            id: 'notebook:' + page.id,
            domain: 'notebook',
            title,
            subtitle: `Mission Notebook · ${page.database ? 'Database' : 'Page'}`,
            snippet,
            kind: 'document',
            modifiedAt,
            pageId: page.id,
            storage: 'local',
            score,
          });
        }
      } else {
        const ws = (await notebookCall('workspace.get', {})) as { pages?: Array<any> };
        for (const page of (ws?.pages ?? []).filter((p) => !p.trashedAt)) {
          const title = String(page.title ?? 'Untitled');
          const modifiedAt = page.updatedAt ?? page.createdAt;
          if (args.updatedAfter !== undefined && (modifiedAt ?? 0) < args.updatedAfter) continue;
          counts.notebook++;
          items.push({
            id: 'notebook:' + page.id,
            domain: 'notebook',
            title,
            subtitle: `Mission Notebook · ${page.kind === 'database' ? 'Database' : 'Page'}`,
            kind: 'document',
            modifiedAt,
            pageId: page.id,
            storage: 'local',
            score: 50,
          });
        }
      }
    } catch {
      /* Ignore if Mission Notebook is empty or unavailable. */
    }
  }

  // 5. Study Reader Documents, Study Sets, Cards & Mindmaps
  if (selectedDomains.has('reader') && !args.hostId && !args.employeeId && (!args.kind || args.kind === 'all' || args.kind === 'document')) {
    try {
      const docs = (await readerCall('document.list', {})) as { documents?: Array<any> };
      const seenDocIds = new Set<string>();
      if (needle) {
        const readerHits = (await readerCall('library.search', { query, limit: 30 })) as {
          hits?: Array<{
            kind?: string;
            setId?: string;
            cardId?: string;
            documentId?: string;
            title?: string;
            subtitle?: string;
            snippet?: string;
          }>;
        };
        for (const hit of readerHits?.hits ?? []) {
          if (hit.kind === 'card') {
            counts.reader++;
            items.push({
              id: 'reader-card:' + (hit.cardId || randomFallbackId(hit)),
              domain: 'reader',
              title: hit.title || 'Study Card',
              subtitle: `Aexus Study Card · ${hit.subtitle || 'Study Set'}`,
              snippet: hit.snippet,
              kind: 'document',
              studySetId: hit.setId,
              cardId: hit.cardId,
              storage: 'local',
              score: 86,
              canOpenInReader: true,
            });
          } else {
            const docItemId = 'reader-doc:' + (hit.documentId || randomFallbackId(hit));
            if (seenDocIds.has(docItemId)) continue;
            seenDocIds.add(docItemId);
            counts.reader++;
            items.push({
              id: docItemId,
              domain: 'reader',
              title: hit.title || path.basename(hit.subtitle || 'Document'),
              subtitle: `Aexus Study · ${hit.subtitle || 'Document'}`,
              snippet: hit.snippet,
              kind: 'document',
              assetId: 'reader:library',
              assetPath: hit.subtitle,
              documentId: hit.documentId,
              storage: 'local',
              score: 88,
              canOpenInReader: true,
            });
          }
        }
        for (const doc of (docs.documents ?? []).filter((d) => !d.trashed)) {
          const docItemId = 'reader-doc:' + doc.id;
          if (seenDocIds.has(docItemId)) continue;
          const title = String(doc.title ?? '');
          const relPath = String(doc.path ?? '');
          if (`${title} ${relPath}`.toLowerCase().includes(needle)) {
            seenDocIds.add(docItemId);
            counts.reader++;
            items.push({
              id: docItemId,
              domain: 'reader',
              title: title || path.basename(relPath || 'Document'),
              subtitle: `Aexus Study · ${relPath || doc.format || 'Document'}`,
              kind: 'document',
              assetId: 'reader:library',
              assetPath: relPath,
              documentId: doc.id,
              storage: 'local',
              score: 84,
              canOpenInReader: true,
            });
          }
        }
      } else {
        for (const doc of (docs.documents ?? []).filter((d) => !d.trashed).slice(0, 20)) {
          counts.reader++;
          items.push({
            id: 'reader-doc:' + doc.id,
            domain: 'reader',
            title: doc.title || path.basename(doc.path || 'Document'),
            subtitle: `Aexus Study · ${doc.path || doc.format || 'Document'}`,
            kind: 'document',
            assetId: 'reader:library',
            assetPath: doc.path,
            documentId: doc.id,
            storage: 'local',
            score: 70,
            canOpenInReader: true,
          });
        }
      }
      const studies = (await readerCall('study.list', {})) as { sets?: Array<any>; studySets?: Array<any> };
      for (const set of (studies.sets ?? studies.studySets ?? []).filter((s) => !s.deletedAt)) {
        const title = String(set.title ?? '');
        const desc = String(set.description ?? '');
        if (!needle || `${title} ${desc}`.toLowerCase().includes(needle)) {
          counts.reader++;
          items.push({
            id: 'reader-study:' + set.id,
            domain: 'reader',
            title: title || 'Study Set',
            subtitle: `Aexus Study Mindmap · ${set.cardCount ?? 0} cards`,
            snippet: desc || undefined,
            kind: 'document',
            studySetId: set.id,
            modifiedAt: set.updatedAt ?? set.createdAt,
            storage: 'local',
            score: 84,
            canOpenInReader: true,
          });
        }
      }
    } catch {
      /* Ignore if Study Reader workspace has no indexed state yet. */
    }
  }

  // 6. Cloud Hosts
  if (selectedDomains.has('hosts') && !args.employeeId && (!args.kind || args.kind === 'all')) {
    for (const host of listCloudHosts()) {
      if (args.hostId && host.id !== args.hostId) continue;
      if (args.updatedAfter !== undefined && host.updatedAt < args.updatedAfter) continue;
      const haystack = `${host.name} ${host.host} ${host.os} ${host.distribution ?? ''} ${host.defaultDirectory} ${(host.tags ?? []).join(' ')} ${host.notes ?? ''} ${host.vm?.name ?? ''}`.toLowerCase();
      if (!needle || haystack.includes(needle)) {
        counts.hosts++;
        items.push({
          id: 'host:' + host.id,
          domain: 'hosts',
          title: host.name,
          subtitle: `Cloud Host · ${host.os} · ${host.host} · ${host.defaultDirectory}`,
          snippet: host.notes || host.vm?.notes,
          kind: 'folder',
          modifiedAt: host.updatedAt,
          hostId: host.id,
          storage: 'remote',
          score: needle && host.name.toLowerCase().includes(needle) ? 90 : 65,
        });
      }
    }
  }

  const sort = args.sort ?? 'relevance';
  const sorted = items.sort((a, b) => {
    if (sort === 'recent') return (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0) || b.score - a.score;
    if (sort === 'largest') return (b.bytes ?? 0) - (a.bytes ?? 0) || b.score - a.score;
    if (sort === 'name') return a.title.localeCompare(b.title);
    return b.score - a.score || (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0);
  });

  return {
    query,
    total: sorted.length,
    countsByDomain: counts,
    indexing,
    items: sorted.slice(0, limit),
  };
}

function randomFallbackId(match: Record<string, any>): string {
  return String(match.id ?? match.path ?? Math.random().toString(36).slice(2));
}

export type FastLibraryIndexHit = {
  id: string;
  title: string;
  subtitle: string;
  snippet?: string;
  modifiedAt: number;
  assetNodeId: string;
  canOpenInReader: boolean;
  score: number;
};

/**
 * Synchronous, sub-5ms query against the local SQLite WAL library search index.
 * Triggers a background refresh if roots are stale without blocking the hot Cmd+K path.
 */
export function queryLibrarySearchIndexFast(query: string, limit = 24): FastLibraryIndexHit[] {
  const trimmed = query.trim();
  const { descriptors } = collectDomainRoots();
  const eligibleLocal = descriptors.filter((d) => !d.remote);
  if (!eligibleLocal.length) return [];

  // Keep index fresh asynchronously without stalling the <15ms hot query.
  void syncLocalRoots(eligibleLocal).catch(() => {});

  const descriptorById = new Map(eligibleLocal.map((d) => [d.assetId, d]));
  const indexedHits = queryIndexedLocalRoots({
    rootIds: eligibleLocal.map((d) => d.assetId),
    query: trimmed,
    includeFiles: true,
    includeContent: Boolean(trimmed),
    limit: Math.max(1, Math.min(60, limit)),
  });

  const out: FastLibraryIndexHit[] = [];
  const seen = new Set<string>();
  for (const hit of indexedHits) {
    const desc = descriptorById.get(hit.rootId);
    if (!desc) continue;
    const assetNodeId = `${desc.assetId}|${encodeURIComponent(hit.relPath)}`;
    if (seen.has(assetNodeId)) continue;
    seen.add(assetNodeId);
    const subtitle = hit.matchedContent && hit.line
      ? `${desc.ownerLabel} · Line ${hit.line} · ${hit.relPath}`
      : `${desc.domainLabel} · ${desc.ownerLabel} · ${hit.relPath}`;
    out.push({
      id: `${hit.matchedContent ? 'content' : 'file'}:${assetNodeId}`,
      title: hit.name,
      subtitle,
      snippet: hit.snippet,
      modifiedAt: hit.modifiedAt,
      assetNodeId,
      canOpenInReader: isReaderCompatibleFile(hit.name),
      score: hit.score,
    });
  }
  return out;
}
