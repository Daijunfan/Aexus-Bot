import type { Page } from './types';

export type ParsedTaskRef = {
  kind: 'schedule' | 'mission';
  id: string;
  ref: string;
};

export function parseTaskRefValue(value: unknown): ParsedTaskRef | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.startsWith('schedule:')) {
    const id = trimmed.slice('schedule:'.length).trim();
    return id ? { kind: 'schedule', id, ref: `schedule:${id}` } : null;
  }
  if (trimmed.startsWith('mission:')) {
    const id = trimmed.slice('mission:'.length).trim();
    return id ? { kind: 'mission', id, ref: `mission:${id}` } : null;
  }
  return null;
}

export function extractPageTaskRefs(page: Pick<Page, 'values'> | null | undefined): ParsedTaskRef[] {
  const values = page?.values;
  if (!values || typeof values !== 'object') return [];
  const seen = new Set<string>();
  const refs: ParsedTaskRef[] = [];
  const pushValue = (candidate: unknown) => {
    if (typeof candidate === 'string') {
      const parsed = parseTaskRefValue(candidate);
      if (parsed && !seen.has(parsed.ref)) {
        seen.add(parsed.ref);
        refs.push(parsed);
      }
      return;
    }
    if (Array.isArray(candidate)) {
      for (const item of candidate) {
        const parsed = parseTaskRefValue(item);
        if (parsed && !seen.has(parsed.ref)) {
          seen.add(parsed.ref);
          refs.push(parsed);
        }
      }
    }
  };
  if (Object.hasOwn(values, 'task_ref')) {
    pushValue(values.task_ref);
  }
  for (const [key, val] of Object.entries(values)) {
    if (key === 'task_ref') continue;
    pushValue(val);
  }
  return refs;
}

export function getPrimaryPageTaskRef(page: Pick<Page, 'values'> | null | undefined): ParsedTaskRef | null {
  return extractPageTaskRefs(page)[0] ?? null;
}

export function stripPageTaskRefs(values: Page['values'] | undefined): Page['values'] {
  if (!values || typeof values !== 'object') return {};
  const next: Page['values'] = {};
  for (const [key, val] of Object.entries(values)) {
    if (typeof val === 'string' && parseTaskRefValue(val)) {
      continue;
    }
    if (Array.isArray(val) && val.some((item) => parseTaskRefValue(item))) {
      next[key] = val.filter((item) => !parseTaskRefValue(item)) as Page['values'][string];
      continue;
    }
    next[key] = val;
  }
  return next;
}

export function collectTaskRefsForPages(
  pages: Page[],
  rootIds: string[],
  options: { includeTrashed?: boolean } = {},
): ParsedTaskRef[] {
  if (!pages.length || !rootIds.length) return [];
  const includeTrashed = Boolean(options.includeTrashed);
  const byId = new Map<string, Page>(pages.map((p) => [p.id, p]));
  const childrenByParent = new Map<string, Page[]>();
  for (const page of pages) {
    if (page.parentId) {
      const list = childrenByParent.get(page.parentId) ?? [];
      list.push(page);
      childrenByParent.set(page.parentId, list);
    }
    if (page.subItemOf) {
      const list = childrenByParent.get(page.subItemOf) ?? [];
      list.push(page);
      childrenByParent.set(page.subItemOf, list);
    }
  }

  const visited = new Set<string>();
  const refsByKey = new Map<string, ParsedTaskRef>();

  const walk = (id: string, requiredTrashGroupId?: string | null, requiredTrashedAt?: number | null) => {
    if (visited.has(id)) return;
    const page = byId.get(id);
    if (!page) return;
    if (!includeTrashed && page.trashedAt) return;
    if (includeTrashed && requiredTrashedAt !== undefined) {
      const sameTrashGroup = requiredTrashGroupId
        ? page.trashGroupId === requiredTrashGroupId
        : page.trashedAt === requiredTrashedAt;
      if (!sameTrashGroup) return;
    }
    visited.add(id);
    for (const parsed of extractPageTaskRefs(page)) {
      if (!refsByKey.has(parsed.ref)) refsByKey.set(parsed.ref, parsed);
    }
    for (const child of childrenByParent.get(id) ?? []) {
      walk(child.id, requiredTrashGroupId, requiredTrashedAt);
    }
  };

  for (const rootId of rootIds) {
    const root = byId.get(rootId);
    if (!root) continue;
    if (includeTrashed && root.trashedAt) {
      walk(root.id, root.trashGroupId ?? null, root.trashedAt);
    } else {
      walk(root.id);
    }
  }
  return [...refsByKey.values()];
}
