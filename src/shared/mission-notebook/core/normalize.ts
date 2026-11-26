import type { AgentMessage, DatabaseView, JsonBlock, Space, SpaceFileRecord, SpaceFolder, Workspace, Page } from '../types.ts';
import { activeView, getViews } from '../database/model.ts';
import { flattenBlocks, normalizeBlocks } from './blocks.ts';
import { finalizeProperties } from '../database/propertyData.ts';
import { normalizePageColors } from './appearance.ts';

const MAX_AGENT_MESSAGES = 50;

function validFolders(folders: unknown): SpaceFolder[] {
  if (!Array.isArray(folders)) return [];
  const ids = new Set<string>();
  const result: SpaceFolder[] = [];
  for (const folder of folders) {
    if (!folder || typeof folder !== 'object') continue;
    const { id, name, parentId } = folder as SpaceFolder;
    if (typeof id !== 'string' || !id || ids.has(id)) continue;
    if (typeof name !== 'string' || !name) continue;
    if (parentId !== null && parentId !== undefined && typeof parentId !== 'string') continue;
    ids.add(id);
    result.push({ id, name, parentId: parentId ?? null, ...(folder.path ? { path: folder.path } : {}) });
  }
  const byId = new Map(result.map((folder) => [folder.id, folder]));
  for (const folder of result) {
    const seen = new Set([folder.id]);
    let parentId = folder.parentId;
    while (parentId) {
      if (seen.has(parentId) || !byId.has(parentId)) {
        folder.parentId = null;
        break;
      }
      seen.add(parentId);
      parentId = byId.get(parentId)!.parentId;
    }
  }
  return result;
}

function validFiles(files: unknown, folders: SpaceFolder[]): SpaceFileRecord[] {
  if (!Array.isArray(files)) return [];
  const folderIds = new Set(folders.map((folder) => folder.id));
  const ids = new Set<string>();
  const result: SpaceFileRecord[] = [];
  for (const file of files) {
    if (!file || typeof file !== 'object') continue;
    const entry = file as SpaceFileRecord;
    if (typeof entry.id !== 'string' || !entry.id || ids.has(entry.id)) continue;
    if (typeof entry.name !== 'string' || !entry.name || typeof entry.url !== 'string') continue;
    ids.add(entry.id);
    result.push({
      id: entry.id,
      name: entry.name,
      url: entry.url,
      bytes: Number(entry.bytes) || 0,
      createdAt: Number(entry.createdAt) || 0,
      ...(entry.modifiedAt ? { modifiedAt: entry.modifiedAt } : {}),
      folderId: entry.folderId && folderIds.has(entry.folderId) ? entry.folderId : null,
      ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
    });
  }
  return result;
}

function validAgent(value: unknown, engine: Space['engine']): Space['agent'] {
  const agent = (value && typeof value === 'object' ? value : {}) as Space['agent'];
  const messages = (Array.isArray(agent.messages) ? agent.messages : []).filter(
    (message): message is AgentMessage =>
      !!message &&
      typeof message === 'object' &&
      typeof message.id === 'string' &&
      ['user', 'agent', 'system'].includes(message.role) &&
      ['text', 'activity'].includes(message.kind),
  );
  return {
    engine,
    conversationId: agent.conversationId || agent.sessionId || 'default',
    status: agent.status ?? 'idle',
    messages: messages.slice(-MAX_AGENT_MESSAGES),
    ...(agent.error ? { error: agent.error } : {}),
    ...(agent.sessionId ? { sessionId: agent.sessionId } : {}),
    ...(agent.startedAt ? { startedAt: agent.startedAt } : {}),
    ...(agent.endedAt ? { endedAt: agent.endedAt } : {}),
    ...(agent.usage ? { usage: agent.usage } : {}),
    ...(agent.options ? { options: agent.options } : {}),
    ...(agent.sessions ? { sessions: agent.sessions } : {}),
    ...(agent.capabilities ? { capabilities: agent.capabilities } : {}),
    ...(agent.conversationVersion ? { conversationVersion: agent.conversationVersion } : {}),
    ...(agent.forkSession ? { forkSession: true } : {}),
    ...(agent.queue ? { queue: agent.queue } : {}),
    ...(agent.queuePaused ? { queuePaused: true } : {}),
  };
}

/** Every user-facing top-level page owns one physical Workspace, including databases. */
export function isSpaceRoot(page: Page): boolean {
  return page.parentId === null && !page.syncedSource && !page.templateFor;
}

function parseLinkedViewState(raw: unknown): DatabaseView | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as DatabaseView;
    return parsed && typeof parsed === 'object' && typeof parsed.type === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function mergeExtraViewsIntoDatabase(existingViews: DatabaseView[], candidateViews: DatabaseView[]): DatabaseView[] {
  let merged = [...existingViews];
  for (const candidate of candidateViews) {
    if (!candidate || typeof candidate.type !== 'string') continue;
    const alreadyCovered = merged.some(
      (v) =>
        v.id === candidate.id ||
        (v.type === candidate.type &&
          (v.name || '') === (candidate.name || '') &&
          (v.groupBy || '') === (candidate.groupBy || '') &&
          (v.calendarBy || '') === (candidate.calendarBy || '') &&
          (v.chartType || '') === (candidate.chartType || '') &&
          (v.planMode || '') === (candidate.planMode || '') &&
          JSON.stringify(v.sorts || null) === JSON.stringify(candidate.sorts || null) &&
          JSON.stringify(v.filters || null) === JSON.stringify(candidate.filters || null)),
    );
    if (!alreadyCovered) {
      merged = [
        ...merged,
        {
          ...candidate,
          id: merged.some((v) => v.id === candidate.id) ? `${candidate.id}_${merged.length + 1}` : candidate.id,
        },
      ];
    }
  }
  return merged;
}

function filterAndRewriteBlocks(
  blocks: JsonBlock[],
  dropBlockIds: Set<string>,
  rewriteBlocks: Map<string, JsonBlock>,
): JsonBlock[] {
  const out: JsonBlock[] = [];
  for (const block of blocks) {
    if (block.id && dropBlockIds.has(block.id)) continue;
    const base = (block.id && rewriteBlocks.get(block.id)) || block;
    const nextChildren = base.children
      ? filterAndRewriteBlocks(base.children, dropBlockIds, rewriteBlocks)
      : undefined;
    if (base !== block || nextChildren !== base.children) {
      out.push({
        ...base,
        ...(nextChildren !== undefined ? { children: nextChildren } : {}),
      });
    } else {
      out.push(block);
    }
  }
  return out;
}

/**
 * Ensures each Mission page embeds at most ONE unified database view-set per database
 * (and fuses multiple child task databases on the same page into a single unified task database
 * while preserving every task row and view tab).
 */
const EMPTY_DB_VIEW_BLOCKS: readonly JsonBlock[] = Object.freeze([]);
const dbViewBlocksCache = new WeakMap<JsonBlock[], readonly JsonBlock[]>();

function collectDatabaseViewBlocks(blocks: JsonBlock[], out: JsonBlock[] | null): JsonBlock[] | null {
  for (const block of blocks) {
    if (block.type === 'databaseView' && typeof block.props?.databaseId === 'string' && block.props.databaseId) {
      out ??= [];
      out.push(block);
    }
    if (block.children?.length) {
      out = collectDatabaseViewBlocks(block.children, out);
    }
  }
  return out;
}

function extractDatabaseViewBlocks(blocks: JsonBlock[]): readonly JsonBlock[] {
  let cached = dbViewBlocksCache.get(blocks);
  if (!cached) {
    cached = collectDatabaseViewBlocks(blocks, null) ?? EMPTY_DB_VIEW_BLOCKS;
    dbViewBlocksCache.set(blocks, cached);
  }
  return cached;
}

export function fusePageDatabaseViewSets(workspace: Workspace): { workspace: Workspace; changed: boolean } {
  let pageById: Map<string, Page> | undefined;
  const updatedPages = new Map<string, Page>();
  const removedDbIds = new Set<string>();
  const reparentRowsFromDbToDb = new Map<string, string>();
  let changed = false;

  const getLatestPage = (id: string): Page | undefined => {
    if (updatedPages.has(id)) return updatedPages.get(id);
    pageById ??= new Map(workspace.pages.map((p) => [p.id, p]));
    return pageById.get(id);
  };

  for (const host of workspace.pages) {
    if (host.trashedAt || host.database || !Array.isArray(host.blocks) || host.blocks.length === 0) continue;
    const dbBlocks = extractDatabaseViewBlocks(host.blocks);
    if (dbBlocks.length <= 1) continue;

    // 1. If this page embeds >1 distinct child task databases (columns with task_ref), fuse them into the first one
    const referencedTaskDbIds: string[] = [];
    for (const blk of dbBlocks) {
      const dbId = String(blk.props!.databaseId);
      if (referencedTaskDbIds.includes(dbId)) continue;
      const dbPage = getLatestPage(dbId);
      if (
        dbPage &&
        !dbPage.trashedAt &&
        dbPage.parentId === host.id &&
        dbPage.database?.columns?.some((c) => c.id === 'task_ref')
      ) {
        referencedTaskDbIds.push(dbId);
      }
    }

    const dbRedirect = new Map<string, string>();
    if (referencedTaskDbIds.length > 1) {
      const primaryDbId = referencedTaskDbIds[0];
      const primaryDbPage = getLatestPage(primaryDbId)!;
      let mergedColumns = [...primaryDbPage.database!.columns];
      let mergedViews = getViews(primaryDbPage.database!);

      for (const extraDbId of referencedTaskDbIds.slice(1)) {
        const extraDbPage = getLatestPage(extraDbId);
        if (!extraDbPage?.database) continue;
        dbRedirect.set(extraDbId, primaryDbId);
        removedDbIds.add(extraDbId);
        reparentRowsFromDbToDb.set(extraDbId, primaryDbId);
        mergedViews = mergeExtraViewsIntoDatabase(mergedViews, getViews(extraDbPage.database));
        mergedColumns = mergedColumns.map((col) => {
          if (col.type !== 'select' && col.type !== 'multiSelect') return col;
          const otherCol = extraDbPage.database!.columns.find((c) => c.id === col.id);
          if (!otherCol?.options?.length) return col;
          return {
            ...col,
            options: Array.from(new Set([...(col.options ?? []), ...otherCol.options])),
          };
        });
      }

      updatedPages.set(primaryDbId, {
        ...primaryDbPage,
        database: {
          ...primaryDbPage.database!,
          columns: mergedColumns,
          views: mergedViews,
        },
        updatedAt: Date.now(),
      });
      changed = true;
    }

    // 2. Group databaseView blocks on this page by effective databaseId and collapse duplicates into ONE block
    const groups = new Map<string, JsonBlock[]>();
    for (const blk of dbBlocks) {
      const rawId = String(blk.props!.databaseId);
      const effectiveId = dbRedirect.get(rawId) ?? rawId;
      const list = groups.get(effectiveId) ?? [];
      list.push(blk);
      groups.set(effectiveId, list);
    }

    const dropBlockIds = new Set<string>();
    const rewriteBlocks = new Map<string, JsonBlock>();

    for (const [dbId, group] of groups) {
      if (group.length <= 1 && !dbRedirect.has(String(group[0]?.props?.databaseId))) continue;
      const keeper = group.find((b) => !b.props?.linked) ?? group[0];
      const dbPage = getLatestPage(dbId);
      const extraLinkedViews: DatabaseView[] = [];

      for (const blk of group) {
        if (blk !== keeper && blk.id) {
          dropBlockIds.add(blk.id);
        }
        const parsedView = parseLinkedViewState(blk.props?.viewState);
        if (parsedView) extraLinkedViews.push(parsedView);
      }

      if (dbPage?.database && extraLinkedViews.length > 0) {
        const currentViews = getViews(dbPage.database);
        const nextViews = mergeExtraViewsIntoDatabase(currentViews, extraLinkedViews);
        if (nextViews.length !== currentViews.length) {
          updatedPages.set(dbId, {
            ...dbPage,
            database: {
              ...dbPage.database,
              views: nextViews,
            },
          });
        }
      }

      if (keeper.id) {
        const isOwnedChildDb = dbPage?.parentId === host.id;
        const nextProps: Record<string, unknown> = {
          ...keeper.props,
          databaseId: dbId,
          ...(isOwnedChildDb
            ? {
                linked: false,
                title: dbPage?.title || keeper.props?.title || '',
              }
            : {}),
        };
        if (isOwnedChildDb) {
          delete nextProps.viewState;
        }
        rewriteBlocks.set(keeper.id, {
          ...keeper,
          props: nextProps,
        });
      }
      changed = true;
    }

    if (dropBlockIds.size > 0 || rewriteBlocks.size > 0) {
      updatedPages.set(host.id, {
        ...host,
        blocks: filterAndRewriteBlocks(host.blocks, dropBlockIds, rewriteBlocks),
      });
    }
  }

  if (!changed) return { workspace, changed: false };

  const nextPages: Page[] = [];
  for (const p of workspace.pages) {
    if (removedDbIds.has(p.id)) continue;
    const latest = updatedPages.get(p.id) ?? p;
    const reparentTarget = latest.parentId ? reparentRowsFromDbToDb.get(latest.parentId) : undefined;
    if (reparentTarget) {
      nextPages.push({ ...latest, parentId: reparentTarget });
    } else {
      nextPages.push(latest);
    }
  }

  return {
    workspace: {
      ...workspace,
      pages: nextPages,
      recent: workspace.recent.filter((id) => !removedDbIds.has(id)),
      expanded: workspace.expanded.filter((id) => !removedDbIds.has(id)),
    },
    changed: true,
  };
}

export function normalizeWorkspace(
  workspace: Workspace,
  migrateLegacyViews = false,
  previous?: Workspace | null,
  skipFinalize = false,
): Workspace {
  if (!migrateLegacyViews && previous && workspace.pages === previous.pages &&
      workspace.spaces === previous.spaces && workspace.uniqueIds === previous.uniqueIds) {
    const revision = workspace.revision || 0;
    return workspace.revision === revision ? workspace : { ...workspace, revision };
  }
  const fused = fusePageDatabaseViewSets(workspace);
  if (fused.changed) {
    workspace = fused.workspace;
  }
  const before = new Map(previous?.pages.map(page => [page.id, page]));
  const spaces: Record<string, Space> = { ...(workspace.spaces || {}) };
  const pages: Page[] = workspace.pages.map((page) => {
    const old = before.get(page.id);
    if (old === page && workspace.spaces?.[page.id] === previous?.spaces?.[page.id]) return page;
    if (!isSpaceRoot(page)) {
      if (page.space === undefined && page.folders === undefined && page.files === undefined) return page;
      const { space: _space, folders: _folders, files: _files, ...rest } = page;
      return rest;
    }
    const folders = old && old.folders === page.folders ? old.folders || [] : validFolders(page.folders);
    const files = old && old.files === page.files && old.folders === folders ? old.files || [] : validFiles(page.files, folders);
    const previousSpace = spaces[page.id];
    const engine = previousSpace?.engine === 'codex' ? 'codex' : 'claude';
    spaces[page.id] = {
      engine,
      title: page.title,
      agent: validAgent(previousSpace?.agent, engine),
    };
    return { ...page, space: true, folders, files };
  });
  const roots = new Set(pages.filter(page => page.space).map(page => page.id));
  for (const id of Object.keys(spaces))
    if (!roots.has(id)) delete spaces[id];
  const normalized: Workspace = {
    ...workspace,
    revision: workspace.revision || 0,
    spaces,
    pages: pages.map((page) => {
      const old = before.get(page.id);
      if (page === old && !migrateLegacyViews) return page;
      return {
        ...normalizePageColors(page),
        blocks: old && page.blocks === old.blocks ? page.blocks : normalizeBlocks(page.blocks),
        ...(page.database && (page.database !== old?.database || migrateLegacyViews)
          ? {
              database: {
                ...page.database,
                // Older CLI versions accepted pie even though the renderer uses donut.
                // Migrate stored data only; new API writes still reject unsupported values.
                views: getViews(page.database).map((view) =>
                  migrateLegacyViews && (view.chartType as string) === 'pie'
                    ? { ...view, chartType: 'donut' as const }
                    : view,
                ),
                activeViewId: activeView(page.database).id,
              },
            }
          : {}),
      };
    }),
  };
  if (skipFinalize && !fused.changed && !migrateLegacyViews) {
    return normalized;
  }
  return finalizeProperties(previous || null, normalized, 'normalize');
}
