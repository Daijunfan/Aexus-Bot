import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './storage';
import { applyWorkspacePatch, diffWorkspace, hasChanges, type WorkspacePatch } from '../../shared/mission-notebook/core/patch';
import { CommandError } from '../../shared/mission-notebook/core/errors';
import { ChangeStore, type ChangeIndexEntry } from './changeStore';
import type { ApiRequest } from '../../shared/mission-notebook/core/protocol';
import type { Workspace } from '../../shared/mission-notebook/types';

type Change = {
  id: string;
  at: number;
  method: string;
  client?: string;
  patch: WorkspacePatch;
  undoneAt?: number;
};

function validateSingleEntry(entry: unknown): asserts entry is Change {
  const object = (item: any) => !!item && typeof item === 'object' && !Array.isArray(item);
  const candidate = entry as any;
  if (
    !object(candidate) ||
    typeof candidate.id !== 'string' ||
    !candidate.id ||
    typeof candidate.method !== 'string' ||
    !Number.isFinite(candidate.at) ||
    !object(candidate.patch) ||
    typeof candidate.patch.id !== 'string' ||
    !Array.isArray(candidate.patch.pages)
  ) {
    throw new CommandError('INVALID_HISTORY', '操作历史格式无效，原始记录已保留');
  }
  const patch = candidate.patch;
  if (
    patch.pages.some(
      (page: any) =>
        !object(page) ||
        typeof page.id !== 'string' ||
        !page.id ||
        ![page.before, page.after].every((item) => item === null || object(item)),
    ) ||
    (patch.meta !== undefined && (!object(patch.meta) || !object(patch.meta.before) || !object(patch.meta.after))) ||
    (patch.order !== undefined &&
      (!object(patch.order) ||
        ![patch.order.before, patch.order.after].every(
          (items) => Array.isArray(items) && items.every((id: unknown) => typeof id === 'string'),
        )))
  ) {
    throw new CommandError('INVALID_HISTORY', '操作历史格式无效，原始记录已保留');
  }
}

function validateEntries(value: unknown): asserts value is Change[] {
  const ids = new Set<string>();
  if (!Array.isArray(value)) throw new CommandError('INVALID_HISTORY', '操作历史格式无效，原始记录已保留');
  for (const entry of value) {
    validateSingleEntry(entry);
    if (ids.has(entry.id)) throw new CommandError('INVALID_HISTORY', '操作历史格式无效，原始记录已保留');
    ids.add(entry.id);
  }
}

function describeChange(entry: Change): Omit<ChangeIndexEntry, 'id' | 'hash'> {
  return {
    at: entry.at,
    method: entry.method,
    ...(entry.client !== undefined ? { client: entry.client } : {}),
    pageIds: entry.patch.pages.map((page) => page.id),
    ...(entry.undoneAt !== undefined ? { undoneAt: entry.undoneAt } : {}),
  };
}

const nonReversible = new Set([
  'fs.sync',
  'space.sync',
  'file.resolve',
  'file.write-content',
  'agent.rewind',
  'agent.revert',
  'page.purge',
]);

type LazyItem = { ref: ChangeIndexEntry; entry?: Change };

export class Changes {
  private file: string;
  private loadedEntries?: Change[];
  private indexItems?: LazyItem[];
  private journal?: ChangeStore<Change>;
  constructor(directory: string, segmented = false) {
    this.file = path.join(directory, 'changes.json');
    this.journal = segmented
      ? new ChangeStore<Change>(directory, validateEntries, validateSingleEntry, describeChange)
      : undefined;
  }
  private ensureIndex(): LazyItem[] {
    if (this.indexItems) return this.indexItems;
    const refs = this.journal!.loadIndex();
    this.indexItems = refs.map((ref) => ({ ref }));
    return this.indexItems;
  }
  private hydrate(item: LazyItem): Change {
    if (item.entry) return item.entry;
    const entry = this.journal!.getEntry(item.ref);
    item.entry = entry;
    if (item.ref.at === undefined || item.ref.method === undefined || item.ref.pageIds === undefined) {
      item.ref = { ...item.ref, ...describeChange(entry) };
    }
    return entry;
  }
  // Opening a notebook needs its current pages, not every prior page revision.
  // Do not migrate/read the undo journal until a history operation or real edit.
  private get entries(): Change[] {
    if (this.journal) {
      return this.ensureIndex().map((item) => this.hydrate(item));
    }
    if (this.loadedEntries) return this.loadedEntries;
    const entries = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : [];
    validateEntries(entries);
    return (this.loadedEntries = entries);
  }
  private set entries(entries: Change[]) {
    this.loadedEntries = entries;
  }
  private save(changed?: string[]) {
    if (this.journal) {
      const items = (this.indexItems ?? []).slice(-150);
      const nextRefs = this.journal.saveLazy(items, changed ? new Set(changed) : undefined);
      this.indexItems = items.map((item, idx) => ({ ref: nextRefs[idx], entry: item.entry }));
    } else {
      atomicWrite(this.file, this.entries.slice(-150));
    }
  }
  restore(entries: Change[]) {
    validateEntries(entries);
    const sliced = entries.slice(-150);
    if (this.journal) {
      this.indexItems = sliced.map((entry) => ({
        ref: { id: entry.id, hash: '', ...describeChange(entry) },
        entry,
      }));
      this.save();
    } else {
      this.entries = sliced;
      this.save();
    }
  }
  export() {
    return this.entries;
  }
  record(before: Workspace, after: Workspace, request: ApiRequest) {
    this.prepare(before, after, request)?.();
  }
  /** Check the existing journal before the caller publishes its workspace.
   * The returned operation records history only after that publication succeeds. */
  prepare(before: Workspace, after: Workspace, request: ApiRequest): (() => void) | undefined {
    // These synchronize external bytes; reversing metadata alone cannot restore the files.
    if (
      ['history.undo', 'history.redo'].includes(request.method) ||
      (nonReversible.has(request.method) && request.method !== 'page.purge')
    )
      return;
    const patch = diffWorkspace(before, after);
    if (patch.meta) {
      const keep = (value: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(value).filter(([key]) => ['name', 'settings'].includes(key)));
      patch.meta = { before: keep(patch.meta.before), after: keep(patch.meta.after) };
      if (!Object.keys(patch.meta.before).length && !Object.keys(patch.meta.after).length) delete patch.meta;
    }
    const changed = hasChanges(patch);
    // Organizing can relocate raw file pages only inside FolderWorkspace.save.
    if (!changed && request.method !== 'fs.organize') return;
    // A corrupt history must fail before a new edit reaches disk. Assignment
    // only occurs after a successful load, so a repaired journal can be retried.
    if (this.journal) this.ensureIndex();
    else void this.entries;
    const preparedPages = after.pages;
    return () => {
      // Directory transactions may update sourceFile paths while publishing.
      // The journal is already verified; include the actually committed paths.
      if (after.pages !== preparedPages) this.record(before, after, request);
      else if (changed) this.append(patch, request);
    };
  }
  private append(patch: WorkspacePatch, request: ApiRequest) {
    const now = Date.now();
    const typing = (candidate: WorkspacePatch) => {
      const change = candidate.pages.length === 1 ? candidate.pages[0] : undefined;
      if (!change?.before || !change.after) return false;
      const beforeObj = change.before as Record<string, unknown>;
      const afterObj = change.after as Record<string, unknown>;
      const allKeys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);
      for (const k of allKeys) {
        if (k === 'title' || k === 'blocks' || k === 'updatedAt' || k === 'editedBy') continue;
        const av = beforeObj[k];
        const bv = afterObj[k];
        if (av !== bv && JSON.stringify(av) !== JSON.stringify(bv)) return false;
      }
      return true;
    };
    const canCoalesceBase =
      Boolean(request.client?.startsWith('gui-')) &&
      request.method === 'workspace.patch' &&
      !patch.order &&
      !patch.meta &&
      patch.pages.length === 1 &&
      Boolean(patch.pages[0].after);

    if (this.journal) {
      const items = this.ensureIndex();
      const lastItem = items.at(-1);
      let last: Change | undefined;
      if (canCoalesceBase && lastItem) {
        const ref = lastItem.ref;
        const metaAllows =
          (ref.method === undefined || ref.method === request.method) &&
          (ref.method === undefined || ref.client === request.client) &&
          !ref.undoneAt &&
          (ref.at === undefined || now - ref.at < 800);
        if (metaAllows) {
          last = this.hydrate(lastItem);
        }
      }
      const coalesce =
        canCoalesceBase &&
        last &&
        last.method === request.method &&
        last.client === request.client &&
        !last.undoneAt &&
        now - last.at < 800 &&
        last.patch.pages.length === 1 &&
        last.patch.pages[0].id === patch.pages[0].id &&
        last.patch.pages[0].before &&
        typing(last.patch) &&
        typing(patch);
      if (coalesce && last && lastItem) {
        last.at = now;
        last.patch.pages[0].after = patch.pages[0].after;
        lastItem.ref = { ...lastItem.ref, ...describeChange(last) };
      } else {
        const created: Change = { id: patch.id, at: now, method: request.method, client: request.client, patch };
        items.push({ ref: { id: created.id, hash: '', ...describeChange(created) }, entry: created });
      }
      this.indexItems = items.slice(-150);
      this.save([coalesce && last ? last.id : patch.id]);
      return;
    }

    const last = this.entries.at(-1);
    const coalesce =
      canCoalesceBase &&
      last?.method === request.method &&
      last.client === request.client &&
      !last.undoneAt &&
      now - last.at < 800 &&
      last.patch.pages.length === 1 &&
      last.patch.pages[0].id === patch.pages[0].id &&
      last.patch.pages[0].before &&
      typing(last.patch) &&
      typing(patch);
    if (coalesce && last) {
      last.at = now;
      last.patch.pages[0].after = patch.pages[0].after;
    } else
      this.entries.push({ id: patch.id, at: now, method: request.method, client: request.client, patch });
    this.entries = this.entries.slice(-150);
    this.save([coalesce && last ? last.id : patch.id]);
  }
  list(pageId?: string) {
    if (this.journal) {
      const items = this.ensureIndex();
      const out: Array<{
        id: string;
        at: number;
        method: string;
        client?: string;
        undoneAt?: number;
        reversible: boolean;
        pageIds: string[];
      }> = [];
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        const ref = item.ref;
        if (!item.entry && ref.at !== undefined && ref.method !== undefined && ref.pageIds !== undefined) {
          if (pageId && !ref.pageIds.includes(pageId)) continue;
          out.push({
            id: ref.id,
            at: ref.at,
            method: ref.method,
            ...(ref.client !== undefined ? { client: ref.client } : {}),
            ...(ref.undoneAt !== undefined ? { undoneAt: ref.undoneAt } : {}),
            reversible: !nonReversible.has(ref.method),
            pageIds: ref.pageIds,
          });
        } else {
          const entry = this.hydrate(item);
          if (pageId && !entry.patch.pages.some((page) => page.id === pageId)) continue;
          const { patch, ...rest } = entry;
          out.push({
            ...rest,
            reversible: !nonReversible.has(entry.method),
            pageIds: patch.pages.map((page) => page.id),
          });
        }
      }
      return out;
    }
    return this.entries
      .filter((entry) => !pageId || entry.patch.pages.some((page) => page.id === pageId))
      .slice()
      .reverse()
      .map(({ patch, ...entry }) => ({
        ...entry,
        reversible: !nonReversible.has(entry.method),
        pageIds: patch.pages.map((page) => page.id),
      }));
  }
  apply(workspace: Workspace, redo: boolean, params: { id?: string; pageId?: string }) {
    let entry: Change | undefined;
    let matchedItem: LazyItem | undefined;
    if (this.journal) {
      const items = this.ensureIndex();
      for (let i = items.length - 1; i >= 0; i--) {
        const item = items[i];
        const ref = item.ref;
        if (params.id) {
          if (ref.id !== params.id) continue;
          entry = this.hydrate(item);
          matchedItem = item;
          break;
        }
        if (ref.method !== undefined) {
          if (nonReversible.has(ref.method)) continue;
          if (ref.at !== undefined && !!ref.undoneAt !== redo) continue;
          if (params.pageId && ref.pageIds !== undefined && !ref.pageIds.includes(params.pageId)) continue;
        }
        const candidate = this.hydrate(item);
        if (
          !nonReversible.has(candidate.method) &&
          !!candidate.undoneAt === redo &&
          (!params.pageId || candidate.patch.pages.some((page) => page.id === params.pageId))
        ) {
          entry = candidate;
          matchedItem = item;
          break;
        }
      }
    } else {
      entry = this.entries
        .slice()
        .reverse()
        .find((candidate) =>
          params.id
            ? candidate.id === params.id
            : !nonReversible.has(candidate.method) &&
              !!candidate.undoneAt === redo &&
              (!params.pageId || candidate.patch.pages.some((page) => page.id === params.pageId)),
        );
    }
    if (!entry) throw new CommandError('NO_HISTORY', redo ? '没有可重做的操作' : '没有可撤销的操作');
    if (nonReversible.has(entry.method))
      throw new CommandError('NON_REVERSIBLE_OPERATION', '此操作不能通过页面操作历史撤销');
    if (!!entry.undoneAt !== redo) throw new CommandError('INVALID_HISTORY', '此操作的撤销状态已变化');
    const patch = redo
      ? entry.patch
      : {
          ...entry.patch,
          pages: entry.patch.pages.map((page) => ({ ...page, before: page.after, after: page.before })),
          ...(entry.patch.meta
            ? { meta: { before: entry.patch.meta.after, after: entry.patch.meta.before } }
            : {}),
          ...(entry.patch.order
            ? { order: { before: entry.patch.order.after, after: entry.patch.order.before } }
            : {}),
        };
    const next = applyWorkspacePatch(workspace, patch);
    // Record the marker only after the workspace commit succeeds.
    return {
      workspace: next,
      id: entry.id,
      committed: () => {
        entry!.undoneAt = redo ? undefined : Date.now();
        if (matchedItem) {
          matchedItem.ref = { ...matchedItem.ref, ...describeChange(entry!) };
        }
        this.save([entry!.id]);
      },
    };
  }
}
