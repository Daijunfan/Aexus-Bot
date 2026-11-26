import fs from 'node:fs';
import path from 'node:path';
import { assetFileKind } from '../../shared/asset-presentation';
import { type LibraryDomainId, type LibraryFileHighlight } from '../../shared/library-api';
import { APP_HOME } from '../../shared/core-paths';
import { employeeSettings } from '../../shared/types';
import { catalog as chatCatalog } from '../chat-group-store';
import { groupMediaRoot } from '../chat-groups';
import { all as queryChannels } from '../channel-store';
import { workspaceForMember } from '../conversation-workspaces';
import { directMediaRoot } from '../direct-messages';
import { ensureLibraryReaderWorkspace } from '../library-reader';
import { missionNotebookRoot } from '../mission-notebook';
import { sharedDirectory } from '../shared-directory';
import { readStore } from '../store';

export const TEXT_EXTENSIONS = new Set([
  'md',
  'markdown',
  'txt',
  'json',
  'yaml',
  'yml',
  'toml',
  'csv',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'rs',
  'go',
  'java',
  'c',
  'cpp',
  'h',
  'css',
  'html',
  'htm',
  'sql',
  'sh',
  'log',
  'tex',
  'xml',
]);

export const READER_COMPATIBLE_EXT = new Set([
  'pdf',
  'epub',
  'mobi',
  'azw3',
  'docx',
  'doc',
  'rtf',
  'md',
  'markdown',
  'txt',
  'html',
  'htm',
  'xhtml',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'mp3',
  'm4a',
  'wav',
  'mp4',
  'mov',
  'webm',
]);

export const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.aexus-bot',
  '.margin-reader',
  '.mininotion',
  'dist',
  'build',
  'out',
  'release',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.next',
  '.cache',
  'Pods',
  'backups',
]);

export const OVERVIEW_TTL_MS = 60_000;
export const DIRECT_STORAGE_TTL_MS = 60_000;
export const MAX_WALK_BYTES_ENTRIES = 5000;
export const MAX_HIGHLIGHT_CANDIDATES = 20;

export const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));


export function insertBounded<T>(list: T[], item: T, limit: number, before: (a: T, b: T) => number): void {
  let index = 0;
  while (index < list.length && before(list[index], item) <= 0) index++;
  if (index >= limit) return;
  list.splice(index, 0, item);
  if (list.length > limit) list.pop();
}

export function isReaderCompatibleFile(name: string): boolean {
  const ext = name.split('.').at(-1)?.toLowerCase() ?? '';
  return READER_COMPATIBLE_EXT.has(ext);
}

export type ScannedFile = {
  name: string;
  relPath: string;
  fullPath: string;
  bytes: number;
  modifiedAt: number;
  kind: string;
};

export type WalkResult = {
  files: ScannedFile[];
  totalBytes: number;
  fileCount: number;
};

export async function scanDirectory(
  root: string,
  options: { maxFiles?: number; collectFiles?: boolean; includeHiddenBytes?: boolean } = {},
): Promise<WalkResult> {
  const result: WalkResult = { files: [], totalBytes: 0, fileCount: 0 };
  if (!root) return result;
  try {
    if (!(await fs.promises.stat(root)).isDirectory()) return result;
  } catch {
    return result;
  }
  const maxFiles = options.maxFiles ?? 4000;
  const collectFiles = options.collectFiles !== false;
  const stack: Array<{ dir: string; rel: string; hidden: boolean }> = [{ dir: root, rel: '', hidden: false }];
  let visited = 0;
  let processed = 0;

  while (stack.length && visited < maxFiles) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      // Never monopolize the Electron main thread, even for huge trees.
      if (++processed % 80 === 0) await yieldToEventLoop();
      if (entry.isSymbolicLink() || entry.name === '.DS_Store') continue;
      if (entry.name.startsWith('.agents-transfer-')) continue;
      if (SKIP_DIRS.has(entry.name)) {
        if (options.includeHiddenBytes && ['.margin-reader', '.mininotion'].includes(entry.name)) {
          result.totalBytes += await walkBytesOnly(path.join(current.dir, entry.name));
        }
        continue;
      }
      const fullPath = path.join(current.dir, entry.name);
      const relPath = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      const hidden = current.hidden || entry.name.startsWith('.');
      if (entry.isDirectory()) {
        stack.push({ dir: fullPath, rel: relPath, hidden });
      } else if (entry.isFile()) {
        visited++;
        let stat: fs.Stats;
        try {
          stat = await fs.promises.lstat(fullPath);
        } catch {
          continue;
        }
        result.totalBytes += stat.size;
        if (!hidden) {
          result.fileCount++;
          if (collectFiles) {
            result.files.push({
              name: entry.name,
              relPath,
              fullPath,
              bytes: stat.size,
              modifiedAt: stat.mtimeMs,
              kind: assetFileKind(entry.name),
            });
          }
        }
        if (visited >= maxFiles) break;
      }
    }
  }
  return result;
}

export async function walkBytesOnly(root: string): Promise<number> {
  let bytes = 0;
  try {
    if (!(await fs.promises.stat(root)).isDirectory()) return 0;
  } catch {
    return 0;
  }
  const stack = [root];
  let scanned = 0;
  while (stack.length && scanned < MAX_WALK_BYTES_ENTRIES) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (scanned >= MAX_WALK_BYTES_ENTRIES) return bytes;
      if (entry.isSymbolicLink()) continue;
      scanned++;
      if (scanned % 200 === 0) await yieldToEventLoop();
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) {
        try {
          bytes += (await fs.promises.lstat(full)).size;
        } catch {
          /* Ignore transient temp files. */
        }
      }
    }
  }
  return bytes;
}

export type DomainRootDescriptor = {
  assetId: string;
  root: string;
  domain: LibraryDomainId;
  domainLabel: string;
  ownerLabel: string;
  employeeId?: string;
  conversation?: string;
  hostId?: string;
  remote?: boolean;
};

export function collectDomainRoots(): { descriptors: DomainRootDescriptor[]; privateCount: number; groupCount: number } {
  const store = readStore();
  const descriptors: DomainRootDescriptor[] = [];

  descriptors.push({
    assetId: 'shared',
    root: sharedDirectory(),
    domain: 'shared',
    domainLabel: 'Shared Workspace',
    ownerLabel: 'Shared',
  });

  const activeEmployees = store.sessions.filter((card) => !card.deleting);
  for (const card of activeEmployees) {
    const settings = employeeSettings(store, card);
    descriptors.push({
      assetId: 'employee:' + card.id,
      root: card.cwd,
      domain: 'employees',
      domainLabel: 'Employee Workspaces',
      ownerLabel: card.title,
      employeeId: card.id,
      hostId: settings.mode === 'cloud' ? settings.hostId : undefined,
      remote: settings.mode === 'cloud',
    });
    if (fs.existsSync(directMediaRoot(card.id))) {
      descriptors.push({
        assetId: 'published:direct:' + card.id,
        root: directMediaRoot(card.id),
        domain: 'privateChats',
        domainLabel: 'Private Chat Storage',
        ownerLabel: `${card.title} (Private)`,
        employeeId: card.id,
      });
    }
  }

  const groups = chatCatalog().groups;
  for (const group of groups) {
    const ref = 'group:' + group.id;
    try {
      const ws = workspaceForMember(ref, undefined, false);
      descriptors.push({
        assetId: ref,
        root: ws.root,
        domain: 'groupsAndChannels',
        domainLabel: 'Groups & Channels',
        ownerLabel: group.name,
        conversation: ref,
        hostId: ws.storage?.kind === 'remote' ? ws.storage.hostId : undefined,
        remote: ws.storage?.kind === 'remote',
      });
    } catch {
      /* Ignore missing workspace during scan. */
    }
    const media = groupMediaRoot(group.id);
    if (fs.existsSync(media)) {
      descriptors.push({
        assetId: 'published:group:' + group.id,
        root: media,
        domain: 'groupsAndChannels',
        domainLabel: 'Groups & Channels',
        ownerLabel: `${group.name} / Media`,
        conversation: ref,
      });
    }
  }

  const channels = queryChannels('SELECT id, name FROM channels');
  for (const ch of channels) {
    const ref = 'channel:' + String(ch.id);
    try {
      const ws = workspaceForMember(ref, undefined, false);
      descriptors.push({
        assetId: ref,
        root: ws.root,
        domain: 'groupsAndChannels',
        domainLabel: 'Groups & Channels',
        ownerLabel: String(ch.name),
        conversation: ref,
        hostId: ws.storage?.kind === 'remote' ? ws.storage.hostId : undefined,
        remote: ws.storage?.kind === 'remote',
      });
    } catch {
      /* Ignore channel without materialized local workspace. */
    }
  }

  const readerRoot = ensureLibraryReaderWorkspace();
  descriptors.push({
    assetId: 'reader:library',
    root: readerRoot,
    domain: 'reader',
    domainLabel: 'Study Reader',
    ownerLabel: 'Study Reader',
  });

  const notebookRoot = missionNotebookRoot(APP_HOME);
  if (fs.existsSync(notebookRoot)) {
    descriptors.push({
      assetId: 'notebook:files',
      root: notebookRoot,
      domain: 'notebook',
      domainLabel: 'Mission Notebook',
      ownerLabel: 'Mission Notebook',
    });
  }

  const planAssets = path.join(APP_HOME, 'plan-assets');
  if (fs.existsSync(planAssets)) {
    descriptors.push({
      assetId: 'plan:exports',
      root: planAssets,
      domain: 'notebook',
      domainLabel: 'Mission Notebook',
      ownerLabel: 'Mission Exports',
    });
  }

  return {
    descriptors,
    privateCount: activeEmployees.length,
    groupCount: groups.length + channels.length,
  };
}


export function buildSnippet(text: string, needleLower: string): { snippet: string; line: number } | null {
  const idx = text.toLowerCase().indexOf(needleLower);
  if (idx < 0) return null;
  const before = text.slice(0, idx);
  const line = before.split('\n').length;
  const start = Math.max(0, idx - 60);
  const end = Math.min(text.length, idx + needleLower.length + 100);
  const raw = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return {
    snippet: (start > 0 ? '…' : '') + raw + (end < text.length ? '…' : ''),
    line,
  };
}

