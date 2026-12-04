import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { APP_HOME } from '../shared/protocol'
import type { ChannelStorage } from '../shared/channels'
import type { RemoteTarget } from '../shared/remote'
import {
  STORAGE_MIGRATION_EVENT,
  type MigrationStage,
  type MigrationStatus,
  type StorageLocationSummary,
  type StorageMigrationPlan,
  type StorageMigrationProgress,
} from '../shared/storage-migration'
import {
  all,
  canonicalChannelId,
  changed,
  db,
  mediaDirectory,
  one,
  run,
  transaction,
} from './channel-store'
import {
  clearDiskSourceAvatarBlobs,
  compactChannelDatabase,
  flushChannelMetadataNow,
} from './channel-persistence'
import { channelAsset } from './channel-content'
import {
  CHANNEL_MANAGED_DIR,
  acquireChannelWriteFence,
  channelAvatarRelPath,
  channelMediaRelPath,
  channelRemoteOp,
  channelRemoteTarget,
  deleteChannelAssetRelPaths,
  drainMigrationDeltas,
  effectiveChannelStorage,
  getAssetLocation,
  legacyChannelWorkspaceDir,
  listAllChannelStorage,
  mimeExtension,
  normalizeChannelStorageInput,
  normalizeRelPath,
  resolveChannelStoragePlan,
  setAssetLocation,
  setChannelStorage,
  sha256Buffer,
  sha256FileSync,
  startMigrationDeltaTracking,
  stopMigrationDeltaTracking,
} from './channel-storage'
import { channelStorageRpc, channelStorageSettings } from './channel-storage-transport'
import { cloudHostTarget, listCloudHosts } from './cloud-hosts'
import { pingRemote } from './tunnel'
import { emitCoreEvent } from './core-events'
import { readStoreReadOnly } from './store'
import { catalogReadOnly as chatGroupsReadOnly } from './chat-group-store'
import { assetIndex } from './asset-index'
import { invalidateLibraryOverview } from './library/overview'
import { requireAppAdministrator } from './authorization'
import { inside } from './workspaces'
import { sharedFilesChanged } from './conversation-workspaces'

const WORKER_CONCURRENCY = 4
const SMALL_BATCH_THRESHOLD = 512 * 1024
const SMALL_BATCH_MAX_ITEMS = 16
const SMALL_BATCH_MAX_BYTES = 4 * 1024 * 1024
const STREAM_CHUNK_SIZE = 256 * 1024
const PROGRESS_THROTTLE_MS = 120

const fail = (message: string, code = 'CHANNEL_MIGRATION_ERROR', status = 400) =>
  Object.assign(new Error(message), { code, status })

export type ChannelMigrateInput = {
  id: string
  hostId?: string | null
  storageDir?: string
  directory?: string
  folderName?: string
  mode?: 'create' | 'bind'
  keepSource?: boolean
  materializeCollectorAssets?: boolean
  expectedRevision?: number
  dryRun?: boolean
  wait?: boolean
  clientRequestId?: string
}

type MigrationSource =
  | { kind: 'local-file'; absPath: string; legacyMediaFile?: string }
  | { kind: 'remote-file'; hostId: string; target: RemoteTarget; relPath: string; absPath?: string }
  | { kind: 'buffer'; data: Buffer }
  | { kind: 'collector-asset'; assetId: string }

type MigrationItem = {
  destRel: string
  bytes: number
  sha256: string
  source: MigrationSource
  assetKind?: 'media' | 'source_avatar' | 'channel_avatar' | 'file_import' | 'workspace'
  assetId?: string
  mimeType?: string
  name?: string
  fileImportKey?: { postId: string; fileId: string; sha256: string }
}

type ActiveJob = {
  jobId: string
  channelId: string
  progress: StorageMigrationProgress
  cancelled: boolean
  promise: Promise<StorageMigrationProgress>
}

const activeJobsByChannel = new Map<string, ActiveJob>()
const jobsById = new Map<string, ActiveJob>()

// Optional test-only hook (never used in production) to inspect/simulate faults before Phase 5 verify.
let preVerifyTestHook: ((ctx: { jobId: string; channelId: string; stageDir: string; target: ChannelStorage }) => Promise<void> | void) | undefined
export function __setChannelMigrationPreVerifyHook(fn: typeof preVerifyTestHook): void {
  preVerifyTestHook = fn
}

function locationSummary(storage: ChannelStorage, osHint?: 'linux' | 'macos' | 'windows'): StorageLocationSummary {
  if (storage.kind === 'remote') {
    const host = storage.hostId ? listCloudHosts().find((h) => h.id === storage.hostId) : undefined
    return {
      kind: 'remote',
      ...(storage.hostId ? { hostId: storage.hostId } : {}),
      ...(storage.hostName || host?.name ? { hostName: storage.hostName ?? host?.name } : {}),
      ...(osHint || host?.os ? { os: osHint ?? host?.os } : {}),
      directory: storage.directory,
      ...(storage.managed !== undefined ? { managed: storage.managed } : {}),
    }
  }
  return {
    kind: 'local',
    directory: storage.directory,
    ...(storage.managed !== undefined ? { managed: storage.managed } : {}),
  }
}

function persistMigrationProgress(
  progress: StorageMigrationProgress,
  meta: { clientRequestId?: string; fingerprint?: string; cleanupPending?: boolean; cleanupPlan?: unknown } = {},
): void {
  const now = Date.now()
  progress.updatedAt = now
  const existing = one('SELECT client_request_id,fingerprint,created_at,cleanup_pending,cleanup_plan FROM channel_migrations WHERE id=?', progress.jobId)
  run(
    `INSERT INTO channel_migrations(id,channel_id,client_request_id,fingerprint,state,progress,cleanup_pending,cleanup_plan,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
      state=excluded.state,
      progress=excluded.progress,
      cleanup_pending=excluded.cleanup_pending,
      cleanup_plan=excluded.cleanup_plan,
      updated_at=excluded.updated_at`,
    progress.jobId,
    progress.entityId,
    meta.clientRequestId ?? existing?.client_request_id ?? null,
    meta.fingerprint ?? existing?.fingerprint ?? null,
    progress.status,
    JSON.stringify(progress),
    meta.cleanupPending !== undefined ? (meta.cleanupPending ? 1 : 0) : Number(existing?.cleanup_pending ?? 0),
    meta.cleanupPlan !== undefined ? JSON.stringify(meta.cleanupPlan) : (existing?.cleanup_plan ?? null),
    Number(existing?.created_at ?? progress.startedAt),
    now,
  )
}

function emitProgress(
  progress: StorageMigrationProgress,
  opts: { persist?: boolean; forceEmit?: boolean; lastEmitRef?: { at: number } } = {},
): void {
  const now = Date.now()
  progress.updatedAt = now
  if (opts.persist) persistMigrationProgress(progress)
  if (!opts.forceEmit && opts.lastEmitRef && now - opts.lastEmitRef.at < PROGRESS_THROTTLE_MS) return
  if (opts.lastEmitRef) opts.lastEmitRef.at = now
  emitCoreEvent({ channel: STORAGE_MIGRATION_EVENT, payload: { ...progress } })
}

function sameStorageLocation(a: ChannelStorage, b: ChannelStorage): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'remote') {
    return a.hostId === b.hostId && path.posix.resolve(a.directory) === path.posix.resolve(b.directory)
  }
  const ra = fs.existsSync(a.directory) ? fs.realpathSync(a.directory) : path.resolve(a.directory)
  const rb = fs.existsSync(b.directory) ? fs.realpathSync(b.directory) : path.resolve(b.directory)
  return ra === rb
}

function pathsOverlapSameHost(a: ChannelStorage, b: ChannelStorage): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'remote') {
    if (a.hostId !== b.hostId) return false
    const pa = path.posix.resolve(a.directory)
    const pb = path.posix.resolve(b.directory)
    return pa === pb || pb.startsWith(pa + '/') || pa.startsWith(pb + '/')
  }
  const pa = fs.existsSync(a.directory) ? fs.realpathSync(a.directory) : path.resolve(a.directory)
  const pb = fs.existsSync(b.directory) ? fs.realpathSync(b.directory) : path.resolve(b.directory)
  return pa === pb || inside(pa, pb) || inside(pb, pa)
}

function buildProtectedPaths(excludeChannelId: string): { local: Set<string>; remote: Map<string, Set<string>> } {
  const local = new Set<string>([
    fs.existsSync(APP_HOME) ? fs.realpathSync(APP_HOME) : path.resolve(APP_HOME),
    fs.existsSync(mediaDirectory) ? fs.realpathSync(mediaDirectory) : path.resolve(mediaDirectory),
  ])
  const remote = new Map<string, Set<string>>()
  const addRemote = (hostId: string, dir: string) => {
    let set = remote.get(hostId)
    if (!set) {
      set = new Set()
      remote.set(hostId, set)
    }
    set.add(path.posix.resolve(dir))
  }
  const addLocal = (dir: string) => {
    if (!dir) return
    try {
      local.add(fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir))
    } catch {
      local.add(path.resolve(dir))
    }
  }
  for (const [cid, st] of listAllChannelStorage()) {
    if (cid === excludeChannelId) continue
    if (st.kind === 'remote' && st.hostId) addRemote(st.hostId, st.directory)
    else addLocal(st.directory)
  }
  try {
    for (const grp of chatGroupsReadOnly().groups) {
      if (grp.storage?.kind === 'remote' && grp.storage.hostId) addRemote(grp.storage.hostId, grp.storage.directory)
      else if (grp.storage?.kind === 'local' && grp.storage.directory) addLocal(grp.storage.directory)
    }
  } catch {
    /* ignore */
  }
  try {
    const store = readStoreReadOnly()
    for (const card of store.sessions) {
      if (card.deleting || !card.cwd) continue
      if (card.hostId) addRemote(card.hostId, card.cwd)
      else addLocal(card.cwd)
    }
  } catch {
    /* ignore */
  }
  return { local, remote }
}

function isProtectedPath(
  storage: ChannelStorage,
  protectedSet: { local: Set<string>; remote: Map<string, Set<string>> },
): boolean {
  if (storage.kind === 'remote' && storage.hostId) {
    const set = protectedSet.remote.get(storage.hostId)
    if (!set) return false
    const dir = path.posix.resolve(storage.directory)
    for (const p of set) {
      if (dir === p || p.startsWith(dir + '/')) return true
    }
    return false
  }
  const dir = fs.existsSync(storage.directory) ? fs.realpathSync(storage.directory) : path.resolve(storage.directory)
  for (const p of protectedSet.local) {
    if (dir === p || inside(dir, p)) return true
  }
  return false
}

function scanLocalWorkspaceFiles(rootDir: string, includeManaged: boolean): Array<{ relPath: string; absPath: string; bytes: number; sha256: string }> {
  const items: Array<{ relPath: string; absPath: string; bytes: number; sha256: string }> = []
  if (!fs.existsSync(rootDir)) return items
  const stack: Array<{ abs: string; rel: string }> = [{ abs: rootDir, rel: '' }]
  while (stack.length) {
    const cur = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(cur.abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (
        entry.name === '.DS_Store' ||
        entry.name === '.aexus-bot' ||
        entry.name.startsWith('.agents-transfer-') ||
        entry.name.startsWith('.aexus-channel-migrate-')
      ) {
        continue
      }
      const rel = cur.rel ? `${cur.rel}/${entry.name}` : entry.name
      if (!includeManaged && rel === CHANNEL_MANAGED_DIR) continue
      if (rel === `${CHANNEL_MANAGED_DIR}/previews` || rel === `${CHANNEL_MANAGED_DIR}/manifest.json`) continue
      const abs = path.join(cur.abs, entry.name)
      if (entry.isDirectory()) {
        stack.push({ abs, rel })
      } else if (entry.isFile()) {
        const digest = sha256FileSync(abs)
        items.push({ relPath: rel, absPath: abs, bytes: digest.bytes, sha256: digest.sha256 })
      }
    }
  }
  return items
}

async function getFreeSpaceBytes(storage: ChannelStorage, parentDir: string): Promise<number | undefined> {
  try {
    if (storage.kind === 'local') {
      let probe = fs.existsSync(storage.directory) ? storage.directory : parentDir
      while (!fs.existsSync(probe)) {
        const next = path.dirname(probe)
        if (next === probe) break
        probe = next
      }
      const stat = fs.statfsSync(probe)
      return Number(stat.bavail) * Number(stat.bsize)
    }
    const hostId = storage.hostId!
    const hostDefault = cloudHostTarget(hostId)
    const target = cloudHostTarget(hostId, parentDir || hostDefault.directory)
    const info = await channelRemoteOp<{ freeBytes?: number }>(hostId, target, 'disk-free', { path: '.' })
    return typeof info?.freeBytes === 'number' ? info.freeBytes : undefined
  } catch {
    return undefined
  }
}

async function scanChannelMigrationItems(opts: {
  channelId: string
  from: ChannelStorage
  fromLegacyLocal: boolean
  to: ChannelStorage
  materializeCollectorAssets: boolean
}): Promise<{
  items: MigrationItem[]
  postCount: number
  mediaCount: number
  legacyMediaToClean: string[]
  sourceAvatarBlobIds: string[]
  channelAvatarHasBlob: boolean
  fileImportMappings: Array<{ postId: string; fileId: string; sha256: string; destRel: string }>
}> {
  const { channelId, from, to, materializeCollectorAssets } = opts
  const byDest = new Map<string, MigrationItem>()
  const legacyMediaToClean: string[] = []
  const sourceAvatarBlobIds: string[] = []
  let channelAvatarHasBlob = false
  const fileImportMappings: Array<{ postId: string; fileId: string; sha256: string; destRel: string }> = []

  const sources = all('SELECT id FROM sources WHERE channel_id=?', channelId).map((r) => String(r.id))
  const sourcesJson = JSON.stringify(sources)
  const postCountRow = sources.length
    ? one("SELECT COUNT(*) AS n FROM posts WHERE source_id IN (SELECT value FROM json_each(?)) AND state='active'", sourcesJson)
    : undefined
  const postCount = Number(postCountRow?.n ?? 0)

  const fromRemoteTarget = channelRemoteTarget(from)

  // 1. Scan non-managed workspace files in source channel folder
  if (from.kind === 'local') {
    const wsFiles = scanLocalWorkspaceFiles(from.directory, false)
    for (const f of wsFiles) {
      byDest.set(f.relPath, {
        destRel: f.relPath,
        bytes: f.bytes,
        sha256: f.sha256,
        source: { kind: 'local-file', absPath: f.absPath },
        assetKind: 'workspace',
      })
    }
  } else if (fromRemoteTarget && from.hostId) {
    try {
      const inv = await channelRemoteOp<{ entries?: Array<{ path: string; bytes: number; sha256?: string }> }>(
        from.hostId,
        fromRemoteTarget,
        'channel-tree-inventory',
        { includeManaged: false, computeSha256: true },
        180_000,
      )
      const pathsMod = fromRemoteTarget.os === 'windows' ? path.win32 : path.posix
      for (const entry of inv.entries ?? []) {
        const rel = normalizeRelPath(entry.path)
        byDest.set(rel, {
          destRel: rel,
          bytes: Number(entry.bytes),
          sha256: String(entry.sha256 ?? ''),
          source: {
            kind: 'remote-file',
            hostId: from.hostId,
            target: fromRemoteTarget,
            relPath: rel,
            absPath: pathsMod.join(from.directory, rel),
          },
          assetKind: 'workspace',
        })
      }
    } catch {
      /* Source folder may not have workspace files yet */
    }
  }

  // 2. Scan managed media assets (existing in source .aexus-channel, local mediaDirectory, or collector archive)
  const mediaRows = sources.length
    ? all('SELECT * FROM media WHERE source_id IN (SELECT value FROM json_each(?))', sourcesJson)
    : []
  const mediaLocRows = all(
    "SELECT * FROM channel_asset_locations WHERE channel_id=? AND kind='media'",
    channelId,
  )
  const seenMediaIds = new Set<string>()
  const globalArchive = channelStorageSettings()

  // Also grab remote managed inventory if source is remote so we have hashes/sizes in one round-trip
  const remoteManagedMap = new Map<string, { bytes: number; sha256: string }>()
  if (from.kind === 'remote' && fromRemoteTarget && from.hostId) {
    try {
      const inv = await channelRemoteOp<{ entries?: Array<{ path: string; bytes: number; sha256?: string }> }>(
        from.hostId,
        fromRemoteTarget,
        'channel-tree-inventory',
        { includeManaged: true, computeSha256: true },
        180_000,
      )
      for (const entry of inv.entries ?? []) {
        const rel = normalizeRelPath(entry.path)
        if (rel.startsWith(`${CHANNEL_MANAGED_DIR}/`)) {
          remoteManagedMap.set(rel, { bytes: Number(entry.bytes), sha256: String(entry.sha256 ?? '') })
        }
      }
    } catch {
      /* ignore */
    }
  }

  const addMediaCandidate = (m: {
    id: string
    sha256: string
    bytes: number
    mimeType: string
    name: string
    legacyFile?: string
    existingRel?: string
  }) => {
    if (seenMediaIds.has(m.id)) return
    seenMediaIds.add(m.id)
    const ext = mimeExtension(m.mimeType)
    const destRel = m.existingRel ? normalizeRelPath(m.existingRel) : channelMediaRelPath(m.id, m.sha256, ext)

    // Case A: Already stored inside source ChannelStorage
    if (m.existingRel) {
      const rel = normalizeRelPath(m.existingRel)
      if (from.kind === 'local') {
        const abs = path.resolve(from.directory, rel)
        if (inside(from.directory, abs) && fs.existsSync(abs) && !fs.lstatSync(abs).isSymbolicLink()) {
          const digest = sha256FileSync(abs)
          byDest.set(destRel, {
            destRel,
            bytes: digest.bytes,
            sha256: digest.sha256,
            source: { kind: 'local-file', absPath: abs },
            assetKind: 'media',
            assetId: m.id,
            mimeType: m.mimeType,
            name: m.name,
          })
          return
        }
      } else if (fromRemoteTarget && from.hostId) {
        const remoteMeta = remoteManagedMap.get(rel)
        if (remoteMeta) {
          const pathsMod = fromRemoteTarget.os === 'windows' ? path.win32 : path.posix
          byDest.set(destRel, {
            destRel,
            bytes: remoteMeta.bytes,
            sha256: remoteMeta.sha256 || m.sha256,
            source: {
              kind: 'remote-file',
              hostId: from.hostId,
              target: fromRemoteTarget,
              relPath: rel,
              absPath: pathsMod.join(from.directory, rel),
            },
            assetKind: 'media',
            assetId: m.id,
            mimeType: m.mimeType,
            name: m.name,
          })
          return
        }
      }
    }

    // Case B: Exists on Mac in legacy flat mediaDirectory
    if (m.legacyFile) {
      const abs = path.resolve(mediaDirectory, m.legacyFile)
      if (path.dirname(abs) === path.resolve(mediaDirectory) && fs.existsSync(abs) && !fs.lstatSync(abs).isSymbolicLink()) {
        const digest = sha256FileSync(abs)
        legacyMediaToClean.push(m.legacyFile)
        byDest.set(destRel, {
          destRel,
          bytes: digest.bytes,
          sha256: digest.sha256,
          source: { kind: 'local-file', absPath: abs, legacyMediaFile: m.legacyFile },
          assetKind: 'media',
          assetId: m.id,
          mimeType: m.mimeType,
          name: m.name,
        })
        return
      }
    }

    // Case B2: Unsaved post media held in Core RAM LRU cache (e.g. unsaved local channel.media-put)
    const mem = channelAsset(m.id)
    if (mem && mem.data.length > 0) {
      byDest.set(destRel, {
        destRel,
        bytes: mem.data.length,
        sha256: sha256Buffer(mem.data),
        source: { kind: 'buffer', data: mem.data },
        assetKind: 'media',
        assetId: m.id,
        mimeType: m.mimeType || mem.mimeType,
        name: m.name,
      })
      return
    }

    // Case C: Lives in global xhs_publisher content_storage archive — materialize if requested (e.g. moving off archive host)
    if (materializeCollectorAssets && globalArchive) {
      byDest.set(destRel, {
        destRel,
        bytes: m.bytes,
        sha256: m.sha256,
        source: { kind: 'collector-asset', assetId: m.id },
        assetKind: 'media',
        assetId: m.id,
        mimeType: m.mimeType,
        name: m.name,
      })
    }
  }

  for (const row of mediaRows) {
    const loc = getAssetLocation('media', String(row.id))
    addMediaCandidate({
      id: String(row.id),
      sha256: String(row.sha256),
      bytes: Number(row.bytes),
      mimeType: String(row.mime_type),
      name: String(row.name),
      legacyFile: String(row.file),
      existingRel: loc?.storageRel,
    })
  }
  for (const loc of mediaLocRows) {
    if (seenMediaIds.has(String(loc.asset_id))) continue
    addMediaCandidate({
      id: String(loc.asset_id),
      sha256: String(loc.sha256 ?? ''),
      bytes: Number(loc.bytes ?? 0),
      mimeType: String(loc.mime_type ?? 'application/octet-stream'),
      name: String(loc.name ?? loc.asset_id),
      existingRel: String(loc.storage_rel),
    })
  }

  // 3. Channel custom avatar
  const chAv = one('SELECT * FROM channel_avatars WHERE channel_id=?', channelId)
  if (chAv) {
    const loc = getAssetLocation('channel_avatar', channelId)
    const ext = mimeExtension(String(chAv.mime_type))
    const destRel = loc?.storageRel ? normalizeRelPath(loc.storageRel) : channelAvatarRelPath('channel', channelId, ext)
    const blob = chAv.data ? Buffer.from(chAv.data) : Buffer.alloc(0)
    if (blob.length > 0) {
      channelAvatarHasBlob = true
      byDest.set(destRel, {
        destRel,
        bytes: blob.length,
        sha256: sha256Buffer(blob),
        source: { kind: 'buffer', data: blob },
        assetKind: 'channel_avatar',
        assetId: channelId,
        mimeType: String(chAv.mime_type),
        name: String(chAv.name),
      })
    } else if (loc?.storageRel) {
      const rel = normalizeRelPath(loc.storageRel)
      if (from.kind === 'local') {
        const abs = path.resolve(from.directory, rel)
        if (inside(from.directory, abs) && fs.existsSync(abs)) {
          const digest = sha256FileSync(abs)
          byDest.set(destRel, {
            destRel,
            bytes: digest.bytes,
            sha256: digest.sha256,
            source: { kind: 'local-file', absPath: abs },
            assetKind: 'channel_avatar',
            assetId: channelId,
            mimeType: String(chAv.mime_type),
            name: String(chAv.name),
          })
        }
      } else if (fromRemoteTarget && from.hostId && remoteManagedMap.has(rel)) {
        const meta = remoteManagedMap.get(rel)!
        const pathsMod = fromRemoteTarget.os === 'windows' ? path.win32 : path.posix
        byDest.set(destRel, {
          destRel,
          bytes: meta.bytes,
          sha256: meta.sha256 || String(chAv.sha256),
          source: {
            kind: 'remote-file',
            hostId: from.hostId,
            target: fromRemoteTarget,
            relPath: rel,
            absPath: pathsMod.join(from.directory, rel),
          },
          assetKind: 'channel_avatar',
          assetId: channelId,
          mimeType: String(chAv.mime_type),
          name: String(chAv.name),
        })
      }
    }
  }

  // 4. Source avatars
  if (sources.length) {
    const srcAvs = all(
      'SELECT * FROM source_avatars WHERE source_id IN (SELECT value FROM json_each(?))',
      sourcesJson,
    )
    for (const av of srcAvs) {
      const sid = String(av.source_id)
      const loc = getAssetLocation('source_avatar', sid)
      const ext = mimeExtension(String(av.mime_type))
      const destRel = loc?.storageRel ? normalizeRelPath(loc.storageRel) : channelAvatarRelPath('source', sid, ext)
      const blob = av.data ? Buffer.from(av.data) : Buffer.alloc(0)
      if (blob.length > 0) {
        sourceAvatarBlobIds.push(sid)
        byDest.set(destRel, {
          destRel,
          bytes: blob.length,
          sha256: sha256Buffer(blob),
          source: { kind: 'buffer', data: blob },
          assetKind: 'source_avatar',
          assetId: sid,
          mimeType: String(av.mime_type),
          name: String(av.name),
        })
      } else if (loc?.storageRel) {
        const rel = normalizeRelPath(loc.storageRel)
        if (from.kind === 'local') {
          const abs = path.resolve(from.directory, rel)
          if (inside(from.directory, abs) && fs.existsSync(abs)) {
            const digest = sha256FileSync(abs)
            byDest.set(destRel, {
              destRel,
              bytes: digest.bytes,
              sha256: digest.sha256,
              source: { kind: 'local-file', absPath: abs },
              assetKind: 'source_avatar',
              assetId: sid,
              mimeType: String(av.mime_type),
              name: String(av.name),
            })
          }
        } else if (fromRemoteTarget && from.hostId && remoteManagedMap.has(rel)) {
          const meta = remoteManagedMap.get(rel)!
          const pathsMod = fromRemoteTarget.os === 'windows' ? path.win32 : path.posix
          byDest.set(destRel, {
            destRel,
            bytes: meta.bytes,
            sha256: meta.sha256 || String(av.sha256),
            source: {
              kind: 'remote-file',
              hostId: from.hostId,
              target: fromRemoteTarget,
              relPath: rel,
              absPath: pathsMod.join(from.directory, rel),
            },
            assetKind: 'source_avatar',
            assetId: sid,
            mimeType: String(av.mime_type),
            name: String(av.name),
          })
        }
      }
    }
  }

  // 5. Imported document files (channel_file_imports)
  if (sources.length) {
    const imports = all(
      `SELECT fi.post_id, fi.file_id, fi.sha256, fi.path
       FROM channel_file_imports fi
       JOIN posts p ON p.id=fi.post_id
       WHERE p.source_id IN (SELECT value FROM json_each(?))`,
      sourcesJson,
    )
    for (const imp of imports) {
      const postId = String(imp.post_id)
      const fileId = String(imp.file_id)
      const sha256 = String(imp.sha256)
      const savedPath = String(imp.path)
      const loc = getAssetLocation('file_import', `${postId}:${fileId}`)
      let destRel: string | undefined = loc?.storageRel ? normalizeRelPath(loc.storageRel) : undefined
      if (!destRel) {
        if (from.kind === 'local' && path.isAbsolute(savedPath) && inside(from.directory, savedPath)) {
          destRel = normalizeRelPath(path.relative(from.directory, savedPath).split(path.sep).join('/'))
        } else if (!path.isAbsolute(savedPath)) {
          destRel = normalizeRelPath(savedPath)
        } else {
          destRel = normalizeRelPath(path.basename(savedPath))
        }
      }
      // If local file exists outside from.directory and isn't already in byDest, include it!
      if (!byDest.has(destRel) && path.isAbsolute(savedPath) && fs.existsSync(savedPath) && !fs.lstatSync(savedPath).isSymbolicLink()) {
        const digest = sha256FileSync(savedPath)
        byDest.set(destRel, {
          destRel,
          bytes: digest.bytes,
          sha256: digest.sha256,
          source: { kind: 'local-file', absPath: savedPath },
          assetKind: 'file_import',
          assetId: `${postId}:${fileId}`,
          fileImportKey: { postId, fileId, sha256 },
        })
      }
      if (byDest.has(destRel)) {
        fileImportMappings.push({ postId, fileId, sha256, destRel })
      }
    }
  }

  // Suppress unused variable warning for `to` (reserved for future host-specific filtering)
  void to

  return {
    items: [...byDest.values()],
    postCount,
    mediaCount: mediaRows.length,
    legacyMediaToClean,
    sourceAvatarBlobIds,
    channelAvatarHasBlob,
    fileImportMappings,
  }
}

async function readSourceBytes(source: MigrationSource): Promise<Buffer> {
  if (source.kind === 'buffer') return source.data
  if (source.kind === 'local-file') return fs.promises.readFile(source.absPath)
  if (source.kind === 'collector-asset') {
    const res = await channelStorageRpc<{ data: string }>('asset-read', { id: source.assetId })
    return Buffer.from(res.data, 'base64')
  }
  const res = await channelRemoteOp<{ data: string }>(source.hostId, source.target, 'channel-asset-read', {
    path: source.relPath,
  })
  return Buffer.from(res.data, 'base64')
}

async function writeLocalStagedFileStreamed(
  stageDir: string,
  item: MigrationItem,
  isCancelled: () => boolean,
  onBytes: (delta: number) => void,
): Promise<{ bytes: number; sha256: string }> {
  const full = path.resolve(stageDir, item.destRel)
  if (!inside(stageDir, full)) throw fail('Invalid staged destination path')
  fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 })
  const tmp = `${full}.${randomUUID()}.tmp`

  try {
    if (item.source.kind === 'buffer' || item.source.kind === 'collector-asset') {
      if (isCancelled()) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)
      const data = await readSourceBytes(item.source)
      const digest = sha256Buffer(data)
      if (item.sha256 && digest !== item.sha256) throw fail(`Checksum mismatch for ${item.destRel}`, 'CHECKSUM_MISMATCH', 409)
      await fs.promises.writeFile(tmp, data, { mode: 0o600 })
      await fs.promises.rename(tmp, full)
      onBytes(data.length)
      return { bytes: data.length, sha256: digest }
    }

    if (item.source.kind === 'local-file') {
      const hash = createHash('sha256')
      const inFd = await fs.promises.open(item.source.absPath, 'r')
      const outFd = await fs.promises.open(tmp, 'w', 0o600)
      const buf = Buffer.allocUnsafe(STREAM_CHUNK_SIZE)
      let total = 0
      try {
        for (;;) {
          if (isCancelled()) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)
          const { bytesRead } = await inFd.read(buf, 0, buf.length, null)
          if (!bytesRead) break
          const chunk = buf.subarray(0, bytesRead)
          hash.update(chunk)
          await outFd.write(chunk, 0, bytesRead, total)
          total += bytesRead
          onBytes(bytesRead)
        }
      } finally {
        await inFd.close()
        await outFd.close()
      }
      const digest = hash.digest('hex')
      if (item.sha256 && digest !== item.sha256) throw fail(`Checksum mismatch for ${item.destRel}`, 'CHECKSUM_MISMATCH', 409)
      await fs.promises.rename(tmp, full)
      return { bytes: total, sha256: digest }
    }

    // Remote -> Local streaming (zero extra temp copies)
    const hash = createHash('sha256')
    const outFd = await fs.promises.open(tmp, 'w', 0o600)
    let offset = 0
    try {
      for (;;) {
        if (isCancelled()) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)
        const chunkRes = await channelRemoteOp<{ data: string; bytes: number }>(
          item.source.hostId,
          item.source.target,
          'copy-read',
          { path: item.source.relPath, offset, length: STREAM_CHUNK_SIZE, allowManagedChannel: true },
        )
        const buf = Buffer.from(chunkRes.data, 'base64')
        if (!buf.length) break
        hash.update(buf)
        await outFd.write(buf, 0, buf.length, offset)
        offset += buf.length
        onBytes(buf.length)
        if (buf.length < STREAM_CHUNK_SIZE) break
      }
    } finally {
      await outFd.close()
    }
    const digest = hash.digest('hex')
    if (item.sha256 && digest !== item.sha256) throw fail(`Checksum mismatch for ${item.destRel}`, 'CHECKSUM_MISMATCH', 409)
    await fs.promises.rename(tmp, full)
    return { bytes: offset, sha256: digest }
  } finally {
    await fs.promises.rm(tmp, { force: true }).catch(() => {})
  }
}

async function writeRemoteStagedFileStreamed(
  targetHostId: string,
  stageTarget: RemoteTarget,
  item: MigrationItem,
  isCancelled: () => boolean,
  onBytes: (delta: number) => void,
): Promise<{ bytes: number; sha256: string }> {
  if (isCancelled()) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)

  // Fast-path: Same remote host (zero Mac hairpin via channel-asset-import)
  if (item.source.kind === 'remote-file' && item.source.hostId === targetHostId && item.source.absPath && item.bytes > 0 && item.sha256) {
    const imported = await channelRemoteOp<{ imported?: boolean; bytes?: number; sha256?: string; reason?: string }>(
      targetHostId,
      stageTarget,
      'channel-asset-import',
      {
        sourcePath: item.source.absPath,
        to: item.destRel,
        bytes: item.bytes,
        sha256: item.sha256,
        verifyImage: false,
      },
      120_000,
    )
    if (!imported?.imported) {
      throw fail(`Same-host import failed for ${item.destRel}: ${imported?.reason ?? 'unknown'}`, 'IMPORT_FAILED', 409)
    }
    onBytes(Number(imported.bytes ?? item.bytes))
    return { bytes: Number(imported.bytes ?? item.bytes), sha256: String(imported.sha256 ?? item.sha256) }
  }

  // Small / in-memory payloads via single channel-asset-put RPC
  if (item.bytes <= SMALL_BATCH_THRESHOLD || item.source.kind === 'buffer' || item.source.kind === 'collector-asset') {
    const data = await readSourceBytes(item.source)
    const digest = sha256Buffer(data)
    if (item.sha256 && digest !== item.sha256) throw fail(`Checksum mismatch for ${item.destRel}`, 'CHECKSUM_MISMATCH', 409)
    await channelRemoteOp(targetHostId, stageTarget, 'channel-asset-put', {
      path: item.destRel,
      data: data.toString('base64'),
      sha256: digest,
    })
    onBytes(data.length)
    return { bytes: data.length, sha256: digest }
  }

  // Streamed chunked upload (Local -> Remote OR Cloud A -> Cloud B purely in RAM, 0 Mac temp files!)
  const tempRel = `.agents-transfer-${randomUUID()}`
  const hash = createHash('sha256')
  let offset = 0
  try {
    if (item.source.kind === 'local-file') {
      const inFd = await fs.promises.open(item.source.absPath, 'r')
      const buf = Buffer.allocUnsafe(STREAM_CHUNK_SIZE)
      try {
        for (;;) {
          if (isCancelled()) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)
          const { bytesRead } = await inFd.read(buf, 0, buf.length, null)
          if (!bytesRead) break
          const chunk = buf.subarray(0, bytesRead)
          hash.update(chunk)
          await channelRemoteOp(targetHostId, stageTarget, 'copy-write', {
            path: tempRel,
            offset,
            data: chunk.toString('base64'),
            allowManagedChannel: true,
          })
          offset += bytesRead
          onBytes(bytesRead)
        }
      } finally {
        await inFd.close()
      }
    } else if (item.source.kind === 'remote-file') {
      for (;;) {
        if (isCancelled()) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)
        const chunkRes = await channelRemoteOp<{ data: string; bytes: number }>(
          item.source.hostId,
          item.source.target,
          'copy-read',
          { path: item.source.relPath, offset, length: STREAM_CHUNK_SIZE, allowManagedChannel: true },
        )
        const chunk = Buffer.from(chunkRes.data, 'base64')
        if (!chunk.length) break
        hash.update(chunk)
        await channelRemoteOp(targetHostId, stageTarget, 'copy-write', {
          path: tempRel,
          offset,
          data: chunk.toString('base64'),
          allowManagedChannel: true,
        })
        offset += chunk.length
        onBytes(chunk.length)
        if (chunk.length < STREAM_CHUNK_SIZE) break
      }
    }
    const digest = hash.digest('hex')
    if (item.sha256 && digest !== item.sha256) throw fail(`Checksum mismatch for ${item.destRel}`, 'CHECKSUM_MISMATCH', 409)
    const dirPart = path.posix.dirname(item.destRel)
    if (dirPart && dirPart !== '.') {
      await channelRemoteOp(targetHostId, stageTarget, 'mkdir-parents', {
        path: dirPart,
        allowManagedChannel: true,
      })
    }
    await channelRemoteOp(targetHostId, stageTarget, 'copy-replace', {
      path: tempRel,
      to: item.destRel,
      allowManagedChannel: true,
      force: true,
    })
    return { bytes: offset, sha256: digest }
  } catch (error) {
    await channelRemoteOp(targetHostId, stageTarget, 'copy-remove', {
      path: tempRel,
      allowManagedChannel: true,
    }).catch(() => {})
    throw error
  }
}

async function transferItemsToStage(opts: {
  items: MigrationItem[]
  target: ChannelStorage
  stageDir: string
  stageRemoteTarget?: RemoteTarget
  progress: StorageMigrationProgress
  isCancelled: () => boolean
  lastEmitRef: { at: number }
  startedTransferAt: number
}): Promise<Map<string, { bytes: number; sha256: string }>> {
  const { items, target, stageDir, stageRemoteTarget, progress, isCancelled, lastEmitRef, startedTransferAt } = opts
  const verifiedMap = new Map<string, { bytes: number; sha256: string }>()

  const bumpSpeed = () => {
    const elapsedSec = Math.max(0.05, (Date.now() - startedTransferAt) / 1000)
    progress.speedBytesPerSec = Math.round(progress.bytesDone / elapsedSec)
  }

  // Group small non-same-host items for batch-put when writing to a remote target
  const batchEligible: MigrationItem[] = []
  const individual: MigrationItem[] = []
  for (const item of items) {
    const sameRemote =
      target.kind === 'remote' && item.source.kind === 'remote-file' && item.source.hostId === target.hostId && !!item.source.absPath
    if (target.kind === 'remote' && !sameRemote && item.bytes <= SMALL_BATCH_THRESHOLD && item.source.kind !== 'collector-asset') {
      batchEligible.push(item)
    } else {
      individual.push(item)
    }
  }

  type Task = { kind: 'batch'; list: MigrationItem[] } | { kind: 'single'; item: MigrationItem }
  const tasks: Task[] = []
  let curBatch: MigrationItem[] = []
  let curBatchBytes = 0
  for (const item of batchEligible) {
    if (curBatch.length >= SMALL_BATCH_MAX_ITEMS || (curBatch.length > 0 && curBatchBytes + item.bytes > SMALL_BATCH_MAX_BYTES)) {
      tasks.push({ kind: 'batch', list: curBatch })
      curBatch = []
      curBatchBytes = 0
    }
    curBatch.push(item)
    curBatchBytes += item.bytes
  }
  if (curBatch.length) tasks.push({ kind: 'batch', list: curBatch })
  for (const item of individual) tasks.push({ kind: 'single', item })

  let cursor = 0
  const runWorker = async () => {
    for (;;) {
      if (isCancelled()) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)
      const idx = cursor++
      if (idx >= tasks.length) return
      const task = tasks[idx]
      if (task.kind === 'batch' && target.kind === 'remote' && stageRemoteTarget && target.hostId) {
        const payloadItems: Array<{ path: string; data: string; sha256: string; bytes: number }> = []
        for (const item of task.list) {
          if (isCancelled()) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)
          const data = await readSourceBytes(item.source)
          const digest = sha256Buffer(data)
          if (item.sha256 && digest !== item.sha256) {
            throw fail(`Checksum mismatch for ${item.destRel}`, 'CHECKSUM_MISMATCH', 409)
          }
          payloadItems.push({ path: item.destRel, data: data.toString('base64'), sha256: digest, bytes: data.length })
        }
        await channelRemoteOp(
          target.hostId,
          stageRemoteTarget,
          'channel-batch-put',
          { items: payloadItems.map(({ path: p, data, sha256 }) => ({ path: p, data, sha256 })) },
          120_000,
        )
        for (const p of payloadItems) {
          verifiedMap.set(p.path, { bytes: p.bytes, sha256: p.sha256 })
          progress.filesDone += 1
          progress.bytesDone += p.bytes
          progress.currentFile = p.path
        }
        bumpSpeed()
        emitProgress(progress, { lastEmitRef })
      } else if (task.kind === 'single') {
        const item = task.item
        progress.currentFile = item.destRel
        const onBytes = (delta: number) => {
          progress.bytesDone += delta
          bumpSpeed()
          emitProgress(progress, { lastEmitRef })
        }
        const res =
          target.kind === 'local'
            ? await writeLocalStagedFileStreamed(stageDir, item, isCancelled, onBytes)
            : await writeRemoteStagedFileStreamed(target.hostId!, stageRemoteTarget!, item, isCancelled, onBytes)
        verifiedMap.set(item.destRel, res)
        progress.filesDone += 1
        bumpSpeed()
        emitProgress(progress, { lastEmitRef })
      }
    }
  }

  const workers = Array.from({ length: Math.min(WORKER_CONCURRENCY, Math.max(1, tasks.length)) }, () => runWorker())
  await Promise.all(workers)
  return verifiedMap
}

async function verifyStageManifest(opts: {
  target: ChannelStorage
  stageDir: string
  stageRemoteTarget?: RemoteTarget
  expected: Map<string, { bytes: number; sha256: string }>
}): Promise<void> {
  const { target, stageDir, stageRemoteTarget, expected } = opts
  const entries = [...expected.entries()].map(([p, meta]) => ({ path: p, bytes: meta.bytes, sha256: meta.sha256 }))

  if (target.kind === 'local') {
    const actualFiles = scanLocalWorkspaceFiles(stageDir, true)
    if (actualFiles.length !== entries.length) {
      throw fail(`Verification file count mismatch: expected ${entries.length}, found ${actualFiles.length}`, 'VERIFY_FAILED', 409)
    }
    const actualMap = new Map(actualFiles.map((f) => [f.relPath, f]))
    for (const exp of entries) {
      const actual = actualMap.get(exp.path)
      if (!actual) throw fail(`Verification missing staged file: ${exp.path}`, 'VERIFY_FAILED', 409)
      if (actual.bytes !== exp.bytes || actual.sha256 !== exp.sha256) {
        throw fail(`Verification checksum mismatch for ${exp.path}`, 'VERIFY_FAILED', 409)
      }
    }
    return
  }

  const hostId = target.hostId!
  if (entries.length === 0) {
    const res = await channelRemoteOp<{ ok?: boolean; failed?: unknown[]; actualCount?: number }>(
      hostId,
      stageRemoteTarget!,
      'channel-verify-manifest',
      { entries: [], exactCount: 0 },
    )
    if (!res?.ok) throw fail('Remote verification failed for empty staging manifest', 'VERIFY_FAILED', 409)
    return
  }
  for (let offset = 0; offset < entries.length; offset += 500) {
    const batch = entries.slice(offset, offset + 500)
    const isLast = offset + 500 >= entries.length
    const res = await channelRemoteOp<{ ok?: boolean; failed?: Array<{ path: string; reason: string }>; actualCount?: number }>(
      hostId,
      stageRemoteTarget!,
      'channel-verify-manifest',
      {
        entries: batch,
        ...(isLast ? { exactCount: entries.length } : {}),
      },
      180_000,
    )
    if (!res?.ok) {
      const first = res?.failed?.[0]
      throw fail(
        first
          ? `Remote verification failed on ${first.path}: ${first.reason}`
          : `Remote verification file count mismatch (expected ${entries.length}, got ${res?.actualCount})`,
        'VERIFY_FAILED',
        409,
      )
    }
  }
}

function promoteLocalStage(stageDir: string, finalDir: string, mode: 'create' | 'bind'): void {
  if (mode === 'create') {
    if (fs.existsSync(finalDir)) throw fail(`Target folder already exists: ${finalDir}`, 'STORAGE_EXISTS', 409)
    fs.renameSync(stageDir, finalDir)
    return
  }
  // Bind mode: merge staged contents into existing finalDir, replacing .aexus-channel atomically
  fs.mkdirSync(finalDir, { recursive: true, mode: 0o700 })
  const stageManaged = path.join(stageDir, CHANNEL_MANAGED_DIR)
  const destManaged = path.join(finalDir, CHANNEL_MANAGED_DIR)
  const backupManaged = `${destManaged}.bak-${randomUUID()}`
  let backedUp = false
  try {
    if (fs.existsSync(stageManaged)) {
      if (fs.existsSync(destManaged)) {
        fs.renameSync(destManaged, backupManaged)
        backedUp = true
      }
      fs.renameSync(stageManaged, destManaged)
    }
    const moveEntries = (srcRoot: string, dstRoot: string) => {
      for (const entry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
        if (entry.name === CHANNEL_MANAGED_DIR && srcRoot === stageDir) continue
        const src = path.join(srcRoot, entry.name)
        const dst = path.join(dstRoot, entry.name)
        if (entry.isDirectory()) {
          fs.mkdirSync(dst, { recursive: true, mode: 0o700 })
          moveEntries(src, dst)
        } else {
          fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 })
          fs.renameSync(src, dst)
        }
      }
    }
    moveEntries(stageDir, finalDir)
    if (backedUp) fs.rmSync(backupManaged, { recursive: true, force: true })
    fs.rmSync(stageDir, { recursive: true, force: true })
  } catch (error) {
    if (backedUp && fs.existsSync(backupManaged)) {
      fs.rmSync(destManaged, { recursive: true, force: true })
      fs.renameSync(backupManaged, destManaged)
    }
    throw error
  }
}

async function cleanupStageDir(target: ChannelStorage, parentDir: string, stageName: string, stageDir: string): Promise<void> {
  if (target.kind === 'local') {
    await fs.promises.rm(stageDir, { recursive: true, force: true }).catch(() => {})
    return
  }
  const hostId = target.hostId
  if (!hostId) return
  try {
    const parentTarget = cloudHostTarget(hostId, parentDir)
    await channelRemoteOp(hostId, parentTarget, 'copy-remove', { path: stageName, allowManagedChannel: true })
  } catch {
    /* Best-effort staging cleanup */
  }
}

async function cleanupOldSourceAfterCommit(opts: {
  channelId: string
  from: ChannelStorage
  fromLegacyLocal: boolean
  items: MigrationItem[]
  legacyMediaToClean: string[]
  protectedPaths: { local: Set<string>; remote: Map<string, Set<string>> }
  reclaimedBlobBytes: number
}): Promise<{ reclaimedBytes: number; warning?: string }> {
  const { channelId, from, fromLegacyLocal, items, legacyMediaToClean, protectedPaths, reclaimedBlobBytes } = opts
  let reclaimedBytes = reclaimedBlobBytes
  const warnings: string[] = []

  // 1. Reclaim legacy flat mediaDirectory files owned exclusively by this channel
  for (const fileName of new Set(legacyMediaToClean)) {
    try {
      const otherRef = one(
        'SELECT 1 FROM media m JOIN sources s ON s.id=m.source_id WHERE m.file=? AND s.channel_id<>? LIMIT 1',
        fileName,
        channelId,
      )
      if (otherRef) continue
      const full = path.resolve(mediaDirectory, fileName)
      if (path.dirname(full) !== path.resolve(mediaDirectory) || !fs.existsSync(full)) continue
      const st = fs.lstatSync(full)
      if (st.isSymbolicLink() || st.isDirectory()) continue
      reclaimedBytes += st.size
      fs.rmSync(full, { force: true })
    } catch (error) {
      warnings.push(`Failed removing legacy media ${fileName}: ${(error as Error).message}`)
    }
  }

  // 2. Clean old channel storage folder
  if (isProtectedPath(from, protectedPaths)) {
    warnings.push(`Skipped removing protected source directory ${from.directory}`)
    return { reclaimedBytes, warning: warnings.join('; ') }
  }

  try {
    if (from.kind === 'local') {
      if (fs.existsSync(from.directory)) {
        if (fromLegacyLocal || from.managed !== false) {
          const walkSize = (dir: string): number => {
            let total = 0
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
              if (entry.isSymbolicLink()) continue
              const full = path.join(dir, entry.name)
              if (entry.isDirectory()) total += walkSize(full)
              else if (entry.isFile()) {
                try {
                  total += fs.lstatSync(full).size
                } catch {
                  /* ignore */
                }
              }
            }
            return total
          }
          reclaimedBytes += walkSize(from.directory)
          fs.rmSync(from.directory, { recursive: true, force: true })
          if (fromLegacyLocal) {
            const wrapper = path.join(APP_HOME, 'conversation-workspaces', 'channel', channelId)
            if (fs.existsSync(wrapper)) {
              fs.rmSync(wrapper, { recursive: true, force: true })
            }
          }
        } else {
          // User-bound folder: remove only managed .aexus-channel + migrated files
          const relsToRemove = items.map((i) => i.destRel)
          const res = await deleteChannelAssetRelPaths(from, relsToRemove)
          reclaimedBytes += res.reclaimedBytes
          const managedDir = path.join(from.directory, CHANNEL_MANAGED_DIR)
          if (fs.existsSync(managedDir)) {
            fs.rmSync(managedDir, { recursive: true, force: true })
          }
        }
      }
    } else if (from.hostId) {
      const fromTarget = channelRemoteTarget(from)
      if (fromTarget) {
        const relsToRemove = [
          ...items.map((i) => i.destRel),
          `${CHANNEL_MANAGED_DIR}/manifest.json`,
        ]
        const res = await deleteChannelAssetRelPaths(from, relsToRemove, {
          removeEmptyRoot: from.managed !== false,
        })
        reclaimedBytes += res.reclaimedBytes
      }
    }
  } catch (error) {
    warnings.push(`Old source cleanup partially failed: ${(error as Error).message}`)
  }

  return { reclaimedBytes, ...(warnings.length ? { warning: warnings.join('; ') } : {}) }
}

export async function migrateChannelStorage(
  args: ChannelMigrateInput,
): Promise<StorageMigrationPlan | (StorageMigrationProgress & { job: StorageMigrationProgress })> {
  requireAppAdministrator()
  const channelId = canonicalChannelId(String(args.id ?? '').trim())
  const row = one('SELECT * FROM channels WHERE id=?', channelId)
  if (!row) throw fail('Unknown news channel', 'CHANNEL_NOT_FOUND', 404)
  if (args.expectedRevision !== undefined && Number(args.expectedRevision) !== Number(row.revision)) {
    throw fail('Channel changed; reload before migrating storage', 'REVISION_CONFLICT', 409)
  }

  const channelName = String(row.name)
  const storageInput = normalizeChannelStorageInput({
    hostId: args.hostId,
    storageDir: args.storageDir,
    directory: args.directory,
    folderName: args.folderName,
    mode: args.mode,
  })
  const keepSource = args.keepSource === true
  const dryRun = args.dryRun === true
  const wait = args.wait !== false

  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ channelId, storageInput, keepSource, materializeCollectorAssets: args.materializeCollectorAssets ?? null }))
    .digest('hex')

  // Idempotency by clientRequestId
  if (!dryRun && args.clientRequestId) {
    const existingRow = one('SELECT * FROM channel_migrations WHERE client_request_id=?', args.clientRequestId)
    if (existingRow) {
      if (existingRow.fingerprint && existingRow.fingerprint !== fingerprint) {
        throw fail('clientRequestId was already used with different migration parameters', 'IDEMPOTENCY_CONFLICT', 409)
      }
      const active = jobsById.get(String(existingRow.id))
      if (active) {
        const result = wait ? await active.promise : { ...active.progress }
        return { ...result, job: { ...result } }
      }
      const saved = JSON.parse(String(existingRow.progress)) as StorageMigrationProgress
      return { ...saved, job: { ...saved } }
    }
  }

  // Single-flight per channel check
  if (!dryRun && activeJobsByChannel.has(channelId)) {
    throw fail('A storage migration is already running for this channel', 'MIGRATION_IN_PROGRESS', 409)
  }

  const { storage: fromStorage, legacyLocal: fromLegacyLocal } = effectiveChannelStorage(channelId, channelName)
  const plan = await resolveChannelStoragePlan({
    channelId,
    name: channelName,
    input: storageInput,
    checkRemoteExistence: !dryRun,
  })
  const toStorage = plan.storage

  if (sameStorageLocation(fromStorage, toStorage)) {
    throw fail('Target storage location is the same as the current channel storage', 'SOURCE_EQUALS_TARGET', 400)
  }
  if (pathsOverlapSameHost(fromStorage, toStorage)) {
    throw fail('Source and target storage directories cannot overlap on the same host', 'STORAGE_OVERLAP', 400)
  }

  // Smart default for materializeCollectorAssets:
  // If global collector archive (content_storage) is active:
  //  - Moving ONTO the same host as global archive -> false (avoid duplicating 29 GB already on that host)
  //  - Moving OFF the global archive host -> true (make target self-contained!)
  const globalArchive = channelStorageSettings()
  const defaultMaterialize = Boolean(
    globalArchive && (toStorage.kind !== 'remote' || toStorage.hostId !== globalArchive.hostId),
  )
  const materializeCollectorAssets = args.materializeCollectorAssets ?? defaultMaterialize

  const fromSummary = locationSummary(fromStorage)
  const toSummary = locationSummary(toStorage, plan.os)

  // Dry-run: check connectivity, scan sizes, check free space, return plan without modifying anything!
  if (dryRun) {
    let warning: string | undefined
    if (toStorage.kind === 'remote' && toStorage.hostId) {
      await pingRemote(cloudHostTarget(toStorage.hostId))
    }
    if (fromStorage.kind === 'remote' && fromStorage.hostId) {
      await pingRemote(cloudHostTarget(fromStorage.hostId))
    }
    const scan = await scanChannelMigrationItems({
      channelId,
      from: fromStorage,
      fromLegacyLocal,
      to: toStorage,
      materializeCollectorAssets,
    })
    const estimatedBytes = scan.items.reduce((sum, item) => sum + item.bytes, 0)
    const targetFreeBytes = await getFreeSpaceBytes(toStorage, plan.parentDirectory)
    if (targetFreeBytes !== undefined && estimatedBytes > 0 && targetFreeBytes < Math.ceil(estimatedBytes * 1.15)) {
      warning = `Destination free space (${targetFreeBytes} bytes) is below recommended 1.15x headroom (${Math.ceil(estimatedBytes * 1.15)} bytes)`
    }
    return {
      dryRun: true,
      entityKind: 'channel',
      entityId: channelId,
      entityName: channelName,
      from: fromSummary,
      to: toSummary,
      estimatedFiles: scan.items.length,
      estimatedBytes,
      postCount: scan.postCount,
      mediaCount: scan.mediaCount,
      ...(targetFreeBytes !== undefined ? { targetFreeBytes } : {}),
      ...(warning ? { warning } : {}),
    }
  }

  const jobId = 'cmig_' + randomUUID()
  const now = Date.now()
  const progress: StorageMigrationProgress = {
    jobId,
    entityKind: 'channel',
    entityId: channelId,
    entityName: channelName,
    stage: 'queued',
    status: 'running',
    from: fromSummary,
    to: toSummary,
    filesDone: 0,
    filesTotal: 0,
    bytesDone: 0,
    bytesTotal: 0,
    startedAt: now,
    updatedAt: now,
  }

  const job: ActiveJob = {
    jobId,
    channelId,
    progress,
    cancelled: false,
    promise: Promise.resolve(progress),
  }

  const lastEmitRef = { at: 0 }
  const setStage = (stage: MigrationStage, status: MigrationStatus = 'running', persist = true) => {
    progress.stage = stage
    progress.status = status
    emitProgress(progress, { persist, forceEmit: true, lastEmitRef })
  }

  persistMigrationProgress(progress, { clientRequestId: args.clientRequestId, fingerprint })
  emitProgress(progress, { forceEmit: true, lastEmitRef })

  const runMigration = async (): Promise<StorageMigrationProgress> => {
    const stageName = `.aexus-channel-migrate-${jobId}`
    const pathsMod = toStorage.kind === 'remote' && plan.os === 'windows' ? path.win32 : toStorage.kind === 'remote' ? path.posix : path
    const stageDir = pathsMod.join(plan.parentDirectory, stageName)
    let stageCreated = false
    let committed = false
    let releaseFence: (() => void) | undefined
    let stageRemoteTarget: RemoteTarget | undefined

    const checkCancelled = () => {
      if (job.cancelled) throw fail('Channel migration cancelled', 'MIGRATION_CANCELLED', 499)
    }

    try {
      // Phase 1: Preflight
      setStage('preflight')
      checkCancelled()
      if (toStorage.kind === 'remote' && toStorage.hostId) {
        await pingRemote(cloudHostTarget(toStorage.hostId))
      }
      if (fromStorage.kind === 'remote' && fromStorage.hostId && fromStorage.hostId !== toStorage.hostId) {
        await pingRemote(cloudHostTarget(fromStorage.hostId))
      }
      const protectedPaths = buildProtectedPaths(channelId)

      // Phase 2: Scanning
      setStage('scanning')
      checkCancelled()
      const scan = await scanChannelMigrationItems({
        channelId,
        from: fromStorage,
        fromLegacyLocal,
        to: toStorage,
        materializeCollectorAssets,
      })
      const bytesTotal = scan.items.reduce((sum, item) => sum + item.bytes, 0)
      progress.filesTotal = scan.items.length
      progress.bytesTotal = bytesTotal
      emitProgress(progress, { persist: true, forceEmit: true, lastEmitRef })

      // Check destination disk free space (>= 1.15x bytesTotal)
      const freeBytes = await getFreeSpaceBytes(toStorage, plan.parentDirectory)
      if (freeBytes !== undefined && bytesTotal > 0 && freeBytes < Math.ceil(bytesTotal * 1.15)) {
        throw fail(
          `Insufficient disk space on target host: need ${Math.ceil(bytesTotal * 1.15)} bytes, available ${freeBytes} bytes`,
          'INSUFFICIENT_SPACE',
          507,
        )
      }

      // Prepare staging directory on destination
      if (toStorage.kind === 'local') {
        fs.mkdirSync(plan.parentDirectory, { recursive: true, mode: 0o700 })
        if (plan.mode === 'create' && fs.existsSync(toStorage.directory)) {
          throw fail(`Target folder already exists: ${toStorage.directory}`, 'STORAGE_EXISTS', 409)
        }
        if (plan.mode === 'bind' && (!fs.existsSync(toStorage.directory) || !fs.lstatSync(toStorage.directory).isDirectory())) {
          throw fail(`Target bind folder does not exist: ${toStorage.directory}`, 'STORAGE_NOT_FOUND', 404)
        }
        fs.mkdirSync(stageDir, { recursive: true, mode: 0o700 })
        fs.mkdirSync(path.join(stageDir, CHANNEL_MANAGED_DIR), { recursive: true, mode: 0o700 })
        stageCreated = true
      } else {
        const hostId = toStorage.hostId!
        const hostDefault = cloudHostTarget(hostId)
        const hostPaths = hostDefault.os === 'windows' ? path.win32 : path.posix
        const relParent = hostPaths.relative(hostPaths.resolve(hostDefault.directory), hostPaths.resolve(plan.parentDirectory))
        if (relParent && relParent !== '.' && !relParent.startsWith('..') && !hostPaths.isAbsolute(relParent)) {
          await channelRemoteOp(hostId, hostDefault, 'mkdir-parents', {
            path: relParent.split(hostPaths.sep).join('/'),
          })
        } else if (hostPaths.resolve(plan.parentDirectory) !== hostPaths.resolve(hostDefault.directory)) {
          const customParent = cloudHostTarget(hostId, plan.parentDirectory)
          await channelRemoteOp(hostId, customParent, 'directory', { path: '.', create: true })
        }
        const parentScope = cloudHostTarget(hostId, plan.parentDirectory)
        if (plan.mode === 'create') {
          const existsInfo = await channelRemoteOp<{ exists?: boolean }>(hostId, parentScope, 'copy-info', {
            path: plan.relativePath,
          })
          if (existsInfo?.exists) {
            throw fail(`Remote target folder already exists: ${toStorage.directory}`, 'STORAGE_EXISTS', 409)
          }
        } else {
          const bindTarget = cloudHostTarget(hostId, toStorage.directory)
          await channelRemoteOp(hostId, bindTarget, 'directory', { path: '.', create: false })
        }
        const createdStage = await channelRemoteOp<{ path: string }>(hostId, parentScope, 'directory', {
          path: stageName,
          create: true,
          exclusive: true,
        })
        stageRemoteTarget = cloudHostTarget(hostId, createdStage.path)
        stageCreated = true
      }

      // Phase 3: Transferring (with concurrent delta capture)
      setStage('transferring')
      startMigrationDeltaTracking(channelId)
      const startedTransferAt = Date.now()
      const verifiedFiles = await transferItemsToStage({
        items: scan.items,
        target: toStorage,
        stageDir,
        stageRemoteTarget,
        progress,
        isCancelled: () => job.cancelled,
        lastEmitRef,
        startedTransferAt,
      })

      // Phase 4: Quiescing (acquire write fence + catch up any deltas)
      setStage('quiescing')
      checkCancelled()
      releaseFence = await acquireChannelWriteFence(channelId)
      const deltas = drainMigrationDeltas(channelId)
      const deltaItems: MigrationItem[] = []
      for (const delta of deltas) {
        if (delta.data && delta.relPath) {
          const rel = normalizeRelPath(delta.relPath)
          const digest = delta.sha256 || sha256Buffer(delta.data)
          deltaItems.push({
            destRel: rel,
            bytes: delta.data.length,
            sha256: digest,
            source: { kind: 'buffer', data: delta.data },
            assetKind: delta.kind === 'file' ? 'workspace' : delta.kind,
            assetId: delta.assetId,
            mimeType: delta.mimeType,
            name: delta.name,
          })
        }
      }
      if (deltaItems.length) {
        progress.filesTotal += deltaItems.length
        progress.bytesTotal += deltaItems.reduce((s, i) => s + i.bytes, 0)
        const deltaVerified = await transferItemsToStage({
          items: deltaItems,
          target: toStorage,
          stageDir,
          stageRemoteTarget,
          progress,
          isCancelled: () => job.cancelled,
          lastEmitRef,
          startedTransferAt,
        })
        for (const [k, v] of deltaVerified) verifiedFiles.set(k, v)
      }
      stopMigrationDeltaTracking(channelId)

      // Phase 5: Verifying
      setStage('verifying')
      checkCancelled()
      if (preVerifyTestHook) {
        await preVerifyTestHook({ jobId, channelId, stageDir, target: toStorage })
      }
      await verifyStageManifest({
        target: toStorage,
        stageDir,
        stageRemoteTarget,
        expected: verifiedFiles,
      })

      // Write signed/checksummed .aexus-channel/manifest.json into staging
      const migratedAt = Date.now()
      const manifestEntries = [...verifiedFiles.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([p, meta]) => ({ path: p, bytes: meta.bytes, sha256: meta.sha256 }))
      const manifestBuf = Buffer.from(
        JSON.stringify(
          {
            version: 1,
            channelId,
            name: channelName,
            migratedAt,
            from: fromSummary,
            to: toSummary,
            fileCount: manifestEntries.length,
            totalBytes: manifestEntries.reduce((s, e) => s + e.bytes, 0),
            entriesSha256: sha256Buffer(Buffer.from(JSON.stringify(manifestEntries), 'utf8')),
          },
          null,
          2,
        ) + '\n',
        'utf8',
      )
      if (toStorage.kind === 'local') {
        const mPath = path.join(stageDir, CHANNEL_MANAGED_DIR, 'manifest.json')
        fs.mkdirSync(path.dirname(mPath), { recursive: true, mode: 0o700 })
        fs.writeFileSync(mPath, manifestBuf, { mode: 0o600 })
      } else {
        await channelRemoteOp(toStorage.hostId!, stageRemoteTarget!, 'channel-asset-put', {
          path: `${CHANNEL_MANAGED_DIR}/manifest.json`,
          data: manifestBuf.toString('base64'),
          sha256: sha256Buffer(manifestBuf),
        })
      }

      // Phase 6: Atomic Switch
      setStage('switching')
      checkCancelled()

      const committedStorage: ChannelStorage = {
        ...toStorage,
        migratedAt,
        storageVersion: 1,
      }

      if (toStorage.kind === 'local') {
        promoteLocalStage(stageDir, committedStorage.directory, plan.mode)
      } else {
        const hostId = toStorage.hostId!
        const parentScope = cloudHostTarget(hostId, plan.parentDirectory)
        const targetName =
          plan.mode === 'create'
            ? plan.relativePath
            : (plan.os === 'windows' ? path.win32 : path.posix).basename(committedStorage.directory)
        const promoted = await channelRemoteOp<{ path?: string }>(hostId, parentScope, 'channel-promote-stage', {
          stagePath: stageName,
          targetPath: targetName,
          mode: plan.mode,
          allowManagedChannel: true,
        })
        if (promoted?.path) committedStorage.directory = promoted.path
      }
      stageCreated = false

      const allMigratedItems = [...scan.items, ...deltaItems]
      let reclaimedBlobBytes = 0
      const emptyBuf = Buffer.alloc(0)

      transaction(() => {
        setChannelStorage(channelId, committedStorage)
        run('UPDATE channels SET revision=revision+1, updated_at=? WHERE id=?', migratedAt, channelId)

        for (const item of allMigratedItems) {
          const meta = verifiedFiles.get(item.destRel)
          if (item.assetKind === 'media' && item.assetId) {
            setAssetLocation({
              kind: 'media',
              assetId: item.assetId,
              channelId,
              storageRel: item.destRel,
              sha256: meta?.sha256 ?? item.sha256,
              bytes: meta?.bytes ?? item.bytes,
              mimeType: item.mimeType,
              name: item.name,
              updatedAt: migratedAt,
            })
          } else if (item.assetKind === 'channel_avatar') {
            setAssetLocation({
              kind: 'channel_avatar',
              assetId: channelId,
              channelId,
              storageRel: item.destRel,
              sha256: meta?.sha256 ?? item.sha256,
              bytes: meta?.bytes ?? item.bytes,
              mimeType: item.mimeType,
              name: item.name,
              updatedAt: migratedAt,
            })
            if (scan.channelAvatarHasBlob) {
              reclaimedBlobBytes += item.bytes
              run('UPDATE channel_avatars SET data=? WHERE channel_id=?', emptyBuf, channelId)
            }
          } else if (item.assetKind === 'source_avatar' && item.assetId) {
            setAssetLocation({
              kind: 'source_avatar',
              assetId: item.assetId,
              channelId,
              storageRel: item.destRel,
              sha256: meta?.sha256 ?? item.sha256,
              bytes: meta?.bytes ?? item.bytes,
              mimeType: item.mimeType,
              name: item.name,
              updatedAt: migratedAt,
            })
            if (scan.sourceAvatarBlobIds.includes(item.assetId)) {
              reclaimedBlobBytes += item.bytes
              run('UPDATE source_avatars SET data=? WHERE source_id=?', emptyBuf, item.assetId)
            }
          }
        }

        for (const mapping of scan.fileImportMappings) {
          const meta = verifiedFiles.get(mapping.destRel)
          const nextPath =
            committedStorage.kind === 'local'
              ? path.join(committedStorage.directory, mapping.destRel)
              : mapping.destRel
          run(
            'UPDATE channel_file_imports SET path=? WHERE post_id=? AND file_id=?',
            nextPath,
            mapping.postId,
            mapping.fileId,
          )
          setAssetLocation({
            kind: 'file_import',
            assetId: `${mapping.postId}:${mapping.fileId}`,
            channelId,
            storageRel: mapping.destRel,
            sha256: meta?.sha256 ?? mapping.sha256,
            bytes: meta?.bytes,
            updatedAt: migratedAt,
          })
        }

        progress.to = locationSummary(committedStorage, plan.os)
        progress.stage = keepSource ? 'completed' : 'cleaning'
        progress.status = keepSource ? 'completed' : 'running'
        if (keepSource) progress.completedAt = Date.now()
        persistMigrationProgress(progress, {
          cleanupPending: !keepSource,
          cleanupPlan: keepSource ? null : { from: fromStorage, fromLegacyLocal },
        })
      })

      // Synchronously flush metadata to disk BEFORE releasing fence or cleaning old source!
      flushChannelMetadataNow(db())
      if (scan.sourceAvatarBlobIds.length) {
        clearDiskSourceAvatarBlobs(scan.sourceAvatarBlobIds)
      }
      committed = true

      releaseFence()
      releaseFence = undefined

      // Phase 7: Post-Commit Cleanup (non-fatal if anything fails here)
      if (!keepSource) {
        setStage('cleaning', 'running', true)
        try {
          const cleanup = await cleanupOldSourceAfterCommit({
            channelId,
            from: fromStorage,
            fromLegacyLocal,
            items: scan.items,
            legacyMediaToClean: scan.legacyMediaToClean,
            protectedPaths,
            reclaimedBlobBytes,
          })
          progress.reclaimedSourceBytes = cleanup.reclaimedBytes
          if (cleanup.warning) progress.warning = cleanup.warning
        } catch (cleanupErr) {
          progress.warning = `Old source cleanup failed after commit: ${(cleanupErr as Error).message}`
        }
        if (reclaimedBlobBytes > 0) {
          compactChannelDatabase(200)
        }
      } else {
        progress.reclaimedSourceBytes = reclaimedBlobBytes
      }

      progress.completedAt = Date.now()
      progress.currentFile = undefined
      progress.stage = 'completed'
      progress.status = 'completed'
      persistMigrationProgress(progress, { cleanupPending: false, cleanupPlan: null })
      emitProgress(progress, { forceEmit: true, lastEmitRef })

      assetIndex.invalidate()
      invalidateLibraryOverview()
      changed('channels', { channelIds: [channelId] })
      sharedFilesChanged('channel:' + channelId)
      return { ...progress }
    } catch (error) {
      stopMigrationDeltaTracking(channelId)
      if (releaseFence) {
        releaseFence()
        releaseFence = undefined
      }
      if (!committed) {
        if (stageCreated) {
          await cleanupStageDir(toStorage, plan.parentDirectory, stageName, stageDir)
        }
        const isCancel = job.cancelled || (error as { code?: string })?.code === 'MIGRATION_CANCELLED'
        progress.rolledBack = true
        progress.completedAt = Date.now()
        progress.stage = isCancel ? 'cancelled' : 'failed'
        progress.status = isCancel ? 'cancelled' : 'failed'
        progress.error = (error as Error).message
        persistMigrationProgress(progress, { cleanupPending: false, cleanupPlan: null })
        emitProgress(progress, { forceEmit: true, lastEmitRef })
        if (wait) throw error
        return { ...progress }
      }
      // Post-commit unexpected error: still report completed with warning!
      progress.warning = progress.warning ?? (error as Error).message
      progress.completedAt = Date.now()
      progress.stage = 'completed'
      progress.status = 'completed'
      persistMigrationProgress(progress, { cleanupPending: false })
      emitProgress(progress, { forceEmit: true, lastEmitRef })
      return { ...progress }
    } finally {
      if (activeJobsByChannel.get(channelId) === job) {
        activeJobsByChannel.delete(channelId)
      }
    }
  }

  activeJobsByChannel.set(channelId, job)
  jobsById.set(jobId, job)
  if (jobsById.size > 100) {
    for (const [id, entry] of jobsById) {
      if (jobsById.size <= 100) break
      if (entry.progress.status !== 'running') jobsById.delete(id)
    }
  }

  job.promise = runMigration()

  if (!wait) {
    // Prevent unhandled rejection when caller polls status instead of awaiting
    job.promise.catch(() => {})
    const snapshot = { ...progress }
    return { ...snapshot, job: { ...snapshot } }
  }

  const finalProgress = await job.promise
  return { ...finalProgress, job: { ...finalProgress } }
}

export function getChannelMigrationStatus(args: {
  jobId?: string
  id?: string
  channelId?: string
  entityId?: string
  cancel?: boolean
} = {}): StorageMigrationProgress | { jobs: StorageMigrationProgress[] } {
  requireAppAdministrator()
  const lookupJobId = args.jobId?.trim() || (args.id?.startsWith('cmig_') ? args.id.trim() : undefined)
  const lookupChannelId =
    args.channelId?.trim() ||
    args.entityId?.trim() ||
    (args.id && !args.id.startsWith('cmig_') ? args.id.trim() : undefined)

  if (args.cancel) {
    let targetJob: ActiveJob | undefined
    if (lookupJobId) targetJob = jobsById.get(lookupJobId)
    else if (lookupChannelId) targetJob = activeJobsByChannel.get(canonicalChannelId(lookupChannelId))
    if (!targetJob) throw fail('No active channel migration found to cancel', 'MIGRATION_NOT_FOUND', 404)
    targetJob.cancelled = true
    return { ...targetJob.progress }
  }

  if (lookupJobId) {
    const active = jobsById.get(lookupJobId)
    if (active) return { ...active.progress }
    const row = one('SELECT progress FROM channel_migrations WHERE id=?', lookupJobId)
    if (!row) throw fail('Unknown channel migration job', 'MIGRATION_NOT_FOUND', 404)
    return JSON.parse(String(row.progress)) as StorageMigrationProgress
  }

  if (lookupChannelId) {
    const cid = canonicalChannelId(lookupChannelId)
    const active = activeJobsByChannel.get(cid)
    if (active) return { ...active.progress }
    const row = one('SELECT progress FROM channel_migrations WHERE channel_id=? ORDER BY updated_at DESC LIMIT 1', cid)
    if (!row) throw fail('No migration history found for this channel', 'MIGRATION_NOT_FOUND', 404)
    return JSON.parse(String(row.progress)) as StorageMigrationProgress
  }

  const rows = all('SELECT progress FROM channel_migrations ORDER BY updated_at DESC LIMIT 50')
  const jobs: StorageMigrationProgress[] = []
  const seen = new Set<string>()
  for (const active of activeJobsByChannel.values()) {
    seen.add(active.jobId)
    jobs.push({ ...active.progress })
  }
  for (const row of rows) {
    try {
      const parsed = JSON.parse(String(row.progress)) as StorageMigrationProgress
      if (!seen.has(parsed.jobId)) {
        seen.add(parsed.jobId)
        jobs.push(parsed)
      }
    } catch {
      /* ignore */
    }
  }
  return { jobs }
}

/** Recover any channel migrations interrupted by a crash/restart before Core shutdown. */
export function recoverInterruptedChannelMigrations(): { interrupted: number } {
  const running = all("SELECT id,progress FROM channel_migrations WHERE state='running'")
  let interrupted = 0
  const now = Date.now()
  for (const row of running) {
    const id = String(row.id)
    if (jobsById.has(id)) continue
    try {
      const progress = JSON.parse(String(row.progress)) as StorageMigrationProgress
      progress.stage = 'interrupted'
      progress.status = 'interrupted'
      progress.updatedAt = now
      progress.completedAt = now
      progress.error = progress.error ?? 'Core restarted while channel migration was in progress; original storage remains intact'
      progress.rolledBack = true
      run(
        "UPDATE channel_migrations SET state='interrupted', progress=?, cleanup_pending=0, updated_at=? WHERE id=?",
        JSON.stringify(progress),
        now,
        id,
      )
      // Best-effort cleanup of local staging dir if target was local
      if (progress.to.kind === 'local' && progress.to.directory) {
        const parent = path.dirname(progress.to.directory)
        const stage = path.join(parent, `.aexus-channel-migrate-${id}`)
        fs.rmSync(stage, { recursive: true, force: true })
      }
      interrupted += 1
    } catch {
      /* ignore */
    }
  }
  if (interrupted > 0) flushChannelMetadataNow(db())
  return { interrupted }
}
