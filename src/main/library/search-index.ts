import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assetFileKind } from '../../shared/asset-presentation'
import { APP_HOME } from '../../shared/core-paths'
import { buildHybridQueryTerms, tokenizeHybridSearchText } from '../message-index'
import { buildSnippet, SKIP_DIRS, TEXT_EXTENSIONS, yieldToEventLoop, type DomainRootDescriptor } from './scan'

const SCHEMA_VERSION = 1
const MAX_INDEXED_FILES_PER_ROOT = 50_000
const MAX_CONTENT_BYTES = 512 * 1024
const MAX_STORED_CONTENT_CHARS = 131_072
const MAX_TOKEN_SOURCE_CHARS = 65_536
const BATCH_COMMIT_SIZE = 120

export type IndexedLibraryHit = {
  rootId: string
  relPath: string
  name: string
  kind: string
  bytes: number
  modifiedAt: number
  snippet?: string
  line?: number
  matchedName: boolean
  matchedContent: boolean
  score: number
}

export function librarySearchIndexPath(): string {
  return path.join(APP_HOME, 'cache', 'library-search-index.sqlite')
}

let db: DatabaseSync | null = null
let lifecycleGen = 0
let closing = false
let closePromise: Promise<void> | null = null
const rootSyncState = new Map<string, { lastSyncAt: number; fileCount: number; inFlight?: Promise<void> }>()

function isSyncAborted(runGen: number, expectedConn?: DatabaseSync): boolean {
  if (closing || runGen !== lifecycleGen) return true
  if (expectedConn !== undefined && db !== expectedConn) return true
  return false
}

function finalizeCloseDb(): void {
  rootSyncState.clear()
  const conn = db
  db = null
  if (!conn) return
  try {
    conn.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } catch {
    /* best effort on shutdown */
  }
  try {
    conn.close()
  } catch {
    /* ignore */
  }
}

function openDb(): DatabaseSync {
  if (db) return db
  const file = librarySearchIndexPath()
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) {
    throw Error('Refusing a library search index symlink')
  }
  const conn = new DatabaseSync(file)
  conn.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=3000; PRAGMA wal_autocheckpoint=1000;')
  const version = Number((conn.prepare('PRAGMA user_version').get() as { user_version: number } | undefined)?.user_version ?? 0)
  if (version !== SCHEMA_VERSION) {
    conn.exec(`
      DROP TRIGGER IF EXISTS lib_files_ai;
      DROP TRIGGER IF EXISTS lib_files_ad;
      DROP TRIGGER IF EXISTS lib_files_au;
      DROP TABLE IF EXISTS lib_tok;
      DROP TABLE IF EXISTS lib_tri;
      DROP TABLE IF EXISTS files;
      DROP TABLE IF EXISTS roots;
      CREATE TABLE roots (
        root_id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL,
        synced_at INTEGER NOT NULL,
        file_count INTEGER NOT NULL
      );
      CREATE TABLE files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        root_id TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        name TEXT NOT NULL,
        name_lower TEXT NOT NULL,
        rel_lower TEXT NOT NULL,
        kind TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        mtime_ms REAL NOT NULL,
        content_indexed INTEGER NOT NULL DEFAULT 0,
        content_text TEXT NOT NULL DEFAULT '',
        search_blob TEXT NOT NULL DEFAULT '',
        tokens TEXT NOT NULL DEFAULT '',
        UNIQUE(root_id, rel_path)
      );
      CREATE INDEX idx_lib_files_root ON files(root_id);
      CREATE INDEX idx_lib_files_mtime ON files(root_id, mtime_ms DESC);
      CREATE VIRTUAL TABLE lib_tok USING fts5(
        tokens,
        content='files',
        content_rowid='id',
        tokenize='unicode61 remove_diacritics 2'
      );
      CREATE VIRTUAL TABLE lib_tri USING fts5(
        search_blob,
        content='files',
        content_rowid='id',
        tokenize='trigram case_sensitive 0'
      );
      CREATE TRIGGER lib_files_ai AFTER INSERT ON files BEGIN
        INSERT INTO lib_tok(rowid, tokens) VALUES (new.id, new.tokens);
        INSERT INTO lib_tri(rowid, search_blob) VALUES (new.id, new.search_blob);
      END;
      CREATE TRIGGER lib_files_ad AFTER DELETE ON files BEGIN
        INSERT INTO lib_tok(lib_tok, rowid, tokens) VALUES ('delete', old.id, old.tokens);
        INSERT INTO lib_tri(lib_tri, rowid, search_blob) VALUES ('delete', old.id, old.search_blob);
      END;
      CREATE TRIGGER lib_files_au AFTER UPDATE ON files BEGIN
        INSERT INTO lib_tok(lib_tok, rowid, tokens) VALUES ('delete', old.id, old.tokens);
        INSERT INTO lib_tri(lib_tri, rowid, search_blob) VALUES ('delete', old.id, old.search_blob);
        INSERT INTO lib_tok(rowid, tokens) VALUES (new.id, new.tokens);
        INSERT INTO lib_tri(rowid, search_blob) VALUES (new.id, new.search_blob);
      END;
      PRAGMA user_version = ${SCHEMA_VERSION};
    `)
  }
  db = conn
  return conn
}

export async function closeLibrarySearchIndex(): Promise<void> {
  lifecycleGen += 1
  closing = true
  if (closePromise) {
    await closePromise
    return
  }
  const initialPending: Promise<void>[] = []
  for (const state of rootSyncState.values()) {
    if (state.inFlight) initialPending.push(state.inFlight)
  }
  if (initialPending.length === 0) {
    try {
      finalizeCloseDb()
    } finally {
      closing = false
    }
    return
  }
  const drain = (async () => {
    try {
      while (true) {
        const pending: Promise<void>[] = []
        for (const state of rootSyncState.values()) {
          if (state.inFlight) pending.push(state.inFlight)
        }
        if (pending.length === 0) break
        await Promise.allSettled(pending)
      }
      finalizeCloseDb()
    } finally {
      closePromise = null
      closing = false
    }
  })()
  closePromise = drain
  await drain
}

type PendingUpsert = {
  rootId: string
  relPath: string
  name: string
  nameLower: string
  relLower: string
  kind: string
  bytes: number
  mtimeMs: number
  contentIndexed: number
  contentText: string
  searchBlob: string
  tokens: string
}

function flushUpsertBatch(conn: DatabaseSync, batch: PendingUpsert[], runGen: number): void {
  if (!batch.length || isSyncAborted(runGen, conn)) return
  const stmt = conn.prepare(`
    INSERT INTO files(root_id, rel_path, name, name_lower, rel_lower, kind, bytes, mtime_ms, content_indexed, content_text, search_blob, tokens)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(root_id, rel_path) DO UPDATE SET
      name = excluded.name,
      name_lower = excluded.name_lower,
      rel_lower = excluded.rel_lower,
      kind = excluded.kind,
      bytes = excluded.bytes,
      mtime_ms = excluded.mtime_ms,
      content_indexed = excluded.content_indexed,
      content_text = excluded.content_text,
      search_blob = excluded.search_blob,
      tokens = excluded.tokens
  `)
  conn.exec('BEGIN IMMEDIATE')
  try {
    for (const row of batch) {
      stmt.run(
        row.rootId,
        row.relPath,
        row.name,
        row.nameLower,
        row.relLower,
        row.kind,
        row.bytes,
        row.mtimeMs,
        row.contentIndexed,
        row.contentText,
        row.searchBlob,
        row.tokens,
      )
    }
    conn.exec('COMMIT')
  } catch (error) {
    try { conn.exec('ROLLBACK') } catch {}
    throw error
  }
}

async function performRootSync(
  desc: DomainRootDescriptor,
  maxFiles = MAX_INDEXED_FILES_PER_ROOT,
  runGen = lifecycleGen,
): Promise<void> {
  if (!desc.root || desc.remote || isSyncAborted(runGen)) return
  let rootExists = false
  try {
    rootExists = (await fs.promises.stat(desc.root)).isDirectory()
  } catch {
    rootExists = false
  }
  if (isSyncAborted(runGen)) return
  const conn = openDb()
  if (isSyncAborted(runGen, conn)) return
  if (!rootExists) {
    conn.exec('BEGIN IMMEDIATE')
    try {
      conn.prepare('DELETE FROM files WHERE root_id = ?').run(desc.assetId)
      conn.prepare('DELETE FROM roots WHERE root_id = ?').run(desc.assetId)
      conn.exec('COMMIT')
    } catch (error) {
      try { conn.exec('ROLLBACK') } catch {}
      throw error
    }
    if (!isSyncAborted(runGen, conn)) {
      rootSyncState.set(desc.assetId, { lastSyncAt: Date.now(), fileCount: 0 })
    }
    return
  }

  const existingRows = conn
    .prepare('SELECT rel_path, mtime_ms, bytes FROM files WHERE root_id = ?')
    .all(desc.assetId) as Array<{ rel_path: string; mtime_ms: number; bytes: number }>
  const existing = new Map<string, { mtimeMs: number; bytes: number }>()
  for (const row of existingRows) existing.set(row.rel_path, { mtimeMs: row.mtime_ms, bytes: row.bytes })

  const seen = new Set<string>()
  const batch: PendingUpsert[] = []
  const stack: Array<{ dir: string; rel: string; hidden: boolean }> = [{ dir: desc.root, rel: '', hidden: false }]
  let visited = 0
  let processed = 0

  while (stack.length && visited < maxFiles) {
    if (isSyncAborted(runGen, conn)) return
    const current = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = await fs.promises.readdir(current.dir, { withFileTypes: true })
    } catch {
      if (isSyncAborted(runGen, conn)) return
      continue
    }
    if (isSyncAborted(runGen, conn)) return
    for (const entry of entries) {
      if (++processed % 120 === 0) {
        await yieldToEventLoop()
        if (isSyncAborted(runGen, conn)) return
      }
      if (entry.isSymbolicLink() || entry.name === '.DS_Store' || entry.name.startsWith('.agents-transfer-')) continue
      if (SKIP_DIRS.has(entry.name)) continue
      const hidden = current.hidden || entry.name.startsWith('.')
      if (hidden) continue
      const fullPath = path.join(current.dir, entry.name)
      const relPath = current.rel ? `${current.rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        stack.push({ dir: fullPath, rel: relPath, hidden })
      } else if (entry.isFile()) {
        visited++
        let stat: fs.Stats
        try {
          stat = await fs.promises.lstat(fullPath)
        } catch {
          if (isSyncAborted(runGen, conn)) return
          continue
        }
        if (isSyncAborted(runGen, conn)) return
        seen.add(relPath)
        const prior = existing.get(relPath)
        if (prior && prior.mtimeMs === stat.mtimeMs && prior.bytes === stat.size) {
          if (visited >= maxFiles) break
          continue
        }
        const nameLower = entry.name.toLowerCase()
        const relLower = relPath.toLowerCase()
        const ext = entry.name.split('.').at(-1)?.toLowerCase() ?? ''
        let contentText = ''
        let contentIndexed = 0
        if (TEXT_EXTENSIONS.has(ext) && stat.size > 0 && stat.size <= MAX_CONTENT_BYTES) {
          try {
            const buf = await fs.promises.readFile(fullPath)
            if (isSyncAborted(runGen, conn)) return
            if (!buf.includes(0)) {
              contentText = buf.toString('utf8').slice(0, MAX_STORED_CONTENT_CHARS)
              contentIndexed = 1
            }
          } catch {
            if (isSyncAborted(runGen, conn)) return
            /* skip unreadable file */
          }
        }
        if (isSyncAborted(runGen, conn)) return
        const searchBlob = `${nameLower}\n${relLower}\n${contentText.toLowerCase()}`
        const tokens = tokenizeHybridSearchText(`${entry.name} ${relPath} ${contentText.slice(0, MAX_TOKEN_SOURCE_CHARS)}`)
        batch.push({
          rootId: desc.assetId,
          relPath,
          name: entry.name,
          nameLower,
          relLower,
          kind: assetFileKind(entry.name),
          bytes: stat.size,
          mtimeMs: stat.mtimeMs,
          contentIndexed,
          contentText,
          searchBlob,
          tokens,
        })
        if (batch.length >= BATCH_COMMIT_SIZE) {
          if (isSyncAborted(runGen, conn)) return
          flushUpsertBatch(conn, batch.splice(0, batch.length), runGen)
          await yieldToEventLoop()
          if (isSyncAborted(runGen, conn)) return
        }
        if (visited >= maxFiles) break
      }
    }
  }

  if (isSyncAborted(runGen, conn)) return
  if (batch.length) flushUpsertBatch(conn, batch.splice(0, batch.length), runGen)
  if (isSyncAborted(runGen, conn)) return

  const removed: string[] = []
  for (const relPath of existing.keys()) {
    if (!seen.has(relPath)) removed.push(relPath)
  }
  if (isSyncAborted(runGen, conn)) return
  conn.exec('BEGIN IMMEDIATE')
  try {
    if (removed.length) {
      const del = conn.prepare('DELETE FROM files WHERE root_id = ? AND rel_path = ?')
      for (const relPath of removed) del.run(desc.assetId, relPath)
    }
    conn
      .prepare('INSERT INTO roots(root_id, root_path, synced_at, file_count) VALUES(?, ?, ?, ?) ON CONFLICT(root_id) DO UPDATE SET root_path = excluded.root_path, synced_at = excluded.synced_at, file_count = excluded.file_count')
      .run(desc.assetId, desc.root, Date.now(), seen.size)
    conn.exec('COMMIT')
  } catch (error) {
    try { conn.exec('ROLLBACK') } catch {}
    throw error
  }
  if (!isSyncAborted(runGen, conn)) {
    rootSyncState.set(desc.assetId, { lastSyncAt: Date.now(), fileCount: seen.size })
  }
}

/** Ensure local roots are indexed incrementally. Small/new roots sync before returning; huge already-indexed roots refresh in the background. */
export async function syncLocalRoots(descriptors: DomainRootDescriptor[]): Promise<{ indexing: boolean }> {
  if (closing) return { indexing: false }
  const localDescriptors = descriptors.filter((d) => !d.remote && Boolean(d.root))
  if (!localDescriptors.length) return { indexing: false }
  const runGen = lifecycleGen
  const conn = openDb()
  if (isSyncAborted(runGen, conn)) return { indexing: false }
  const now = Date.now()
  let backgroundIndexing = false
  for (const desc of localDescriptors) {
    if (isSyncAborted(runGen, conn)) return { indexing: false }
    const mem = rootSyncState.get(desc.assetId)
    if (mem?.inFlight) {
      if (mem.fileCount === 0) {
        await mem.inFlight
        if (isSyncAborted(runGen, conn)) return { indexing: false }
      } else {
        backgroundIndexing = true
      }
      continue
    }
    const persisted = conn.prepare('SELECT synced_at, file_count, root_path FROM roots WHERE root_id = ?').get(desc.assetId) as
      | { synced_at: number; file_count: number; root_path: string }
      | undefined
    const pathChanged = persisted && persisted.root_path !== desc.root
    const lastSyncAt = pathChanged ? 0 : Math.max(mem?.lastSyncAt ?? 0, persisted?.synced_at ?? 0)
    const fileCount = pathChanged ? 0 : (mem?.fileCount ?? persisted?.file_count ?? 0)
    const staleMs = fileCount > 8000 ? 15_000 : 1_500
    if (persisted && !pathChanged && now - lastSyncAt < staleMs) continue

    if (isSyncAborted(runGen, conn)) return { indexing: false }
    const job = performRootSync(desc, MAX_INDEXED_FILES_PER_ROOT, runGen).finally(() => {
      const cur = rootSyncState.get(desc.assetId)
      if (cur?.inFlight === job) delete cur.inFlight
    })
    rootSyncState.set(desc.assetId, { lastSyncAt, fileCount, inFlight: job })
    if (!persisted || pathChanged || fileCount <= 8000) {
      await job
      if (isSyncAborted(runGen, conn)) return { indexing: false }
    } else {
      backgroundIndexing = true
      void job.catch(() => {})
    }
  }
  return { indexing: backgroundIndexing }
}

const ftsQuote = (term: string) => '"' + term.replace(/"/g, '""') + '"'

export function queryIndexedLocalRoots(args: {
  rootIds: string[]
  query: string
  includeFiles: boolean
  includeContent: boolean
  kind?: string
  minBytes?: number
  maxBytes?: number
  updatedAfter?: number
  limit: number
}): IndexedLibraryHit[] {
  if (!args.rootIds.length || closing) return []
  const conn = openDb()
  const needle = args.query.trim().toLowerCase()
  const placeholders = args.rootIds.map(() => '?').join(',')
  const where: string[] = [`f.root_id IN (${placeholders})`]
  const params: Array<string | number> = [...args.rootIds]
  if (args.kind && args.kind !== 'all') {
    where.push('f.kind = ?')
    params.push(args.kind)
  }
  if (args.minBytes !== undefined) {
    where.push('f.bytes >= ?')
    params.push(args.minBytes)
  }
  if (args.maxBytes !== undefined) {
    where.push('f.bytes <= ?')
    params.push(args.maxBytes)
  }
  if (args.updatedAfter !== undefined) {
    where.push('f.mtime_ms >= ?')
    params.push(args.updatedAfter)
  }

  const candidateLimit = Math.max(args.limit * 4, 240)
  let rows: Array<{
    root_id: string
    rel_path: string
    name: string
    name_lower: string
    rel_lower: string
    kind: string
    bytes: number
    mtime_ms: number
    content_indexed: number
    content_text: string
  }>

  if (!needle) {
    if (!args.includeFiles) return []
    rows = conn
      .prepare(
        `SELECT f.root_id, f.rel_path, f.name, f.name_lower, f.rel_lower, f.kind, f.bytes, f.mtime_ms, f.content_indexed, '' AS content_text
         FROM files f
         WHERE ${where.join(' AND ')}
         ORDER BY f.mtime_ms DESC
         LIMIT ?`,
      )
      .all(...params, candidateLimit) as typeof rows
  } else {
    const terms = buildHybridQueryTerms(args.query)
    const hasCjk = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(args.query)
    let joinSql = ''
    const queryParams: Array<string | number> = []
    if (terms.length) {
      joinSql = 'JOIN lib_tok ON lib_tok.rowid = f.id'
      where.push('lib_tok MATCH ?')
      queryParams.push(terms.map(ftsQuote).join(' AND '))
    } else if (!hasCjk && Array.from(needle).length >= 3) {
      joinSql = 'JOIN lib_tri ON lib_tri.rowid = f.id'
      where.push('lib_tri MATCH ?')
      queryParams.push(ftsQuote(needle))
    }
    where.push('instr(f.search_blob, ?) > 0')
    queryParams.push(needle)
    rows = conn
      .prepare(
        `SELECT f.root_id, f.rel_path, f.name, f.name_lower, f.rel_lower, f.kind, f.bytes, f.mtime_ms, f.content_indexed, f.content_text
         FROM files f
         ${joinSql}
         WHERE ${where.join(' AND ')}
         ORDER BY f.mtime_ms DESC
         LIMIT ?`,
      )
      .all(...params, ...queryParams, candidateLimit) as typeof rows
  }

  const hits: IndexedLibraryHit[] = []
  for (const row of rows) {
    const matchedName = !needle || row.name_lower.includes(needle) || row.rel_lower.includes(needle)
    let snippet: string | undefined
    let line: number | undefined
    let matchedContent = false
    if (needle && args.includeContent && row.content_indexed && row.content_text) {
      const hit = buildSnippet(row.content_text, needle)
      if (hit) {
        matchedContent = true
        snippet = hit.snippet
        line = hit.line
      }
    }
    if ((!args.includeFiles || !matchedName) && (!args.includeContent || !matchedContent)) continue
    const nameScore = !needle
      ? Math.round(row.mtime_ms / 1e9)
      : row.name_lower === needle
        ? 100
        : row.name_lower.includes(needle)
          ? 75
          : 45
    hits.push({
      rootId: row.root_id,
      relPath: row.rel_path,
      name: row.name,
      kind: row.kind,
      bytes: row.bytes,
      modifiedAt: row.mtime_ms,
      snippet,
      line,
      matchedName,
      matchedContent,
      score: Math.max(matchedName ? nameScore : 0, matchedContent ? 82 : 0),
    })
  }
  return hits
}
