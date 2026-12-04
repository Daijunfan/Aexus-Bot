import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { APP_HOME } from '../shared/protocol'
import {
  type ChannelRecord,
  type ChannelStorage,
  type ChannelStorageInfo,
  type ChannelStorageInput,
} from '../shared/channels'
import type { RemoteTarget } from '../shared/remote'
import type { StorageMigrationProgress } from '../shared/storage-migration'
import {
  allocateUniqueSlug,
  allocateUniqueSlugSync,
  normalizeFolderSlug,
  RESERVED_WORKSPACE_CONTAINER_SET,
} from '../shared/directory-names'
import { storageFolderName } from '../shared/storage-folder'
import { all, canonicalChannelId, mediaDirectory, one, run } from './channel-store'
import { channelStorageSettings } from './channel-storage-transport'
import { cloudHostTarget, listCloudHosts } from './cloud-hosts'
import { closeRemote, remoteFiles } from './tunnel'
import { readStoreReadOnly } from './store'
import { defaultLocalEntityRoot, inside } from './workspaces'
import { readJson } from './atomic-file'

export const CHANNEL_MANAGED_DIR = '.aexus-channel'
const POOL_SLOTS_PER_TARGET = 4
const POOL_MAX_TARGETS = 8
const POOL_IDLE_MS = 5 * 60_000
const SMALL_PUT_LIMIT = 15 * 1024 * 1024
const CHUNK_SIZE = 256 * 1024

const fail = (message: string, code = 'INVALID_CHANNEL_STORAGE', status = 400) =>
  Object.assign(new Error(message), { code, status })

export function mimeExtension(mimeType?: string): string {
  switch (mimeType) {
    case 'image/png':
      return 'png'
    case 'image/jpeg':
      return 'jpg'
    case 'image/webp':
      return 'webp'
    case 'image/gif':
      return 'gif'
    default:
      return 'bin'
  }
}

export function extMimeType(filePath: string, fallback = 'application/octet-stream'): string {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.pdf') return 'application/pdf'
  if (ext === '.mp4') return 'video/mp4'
  if (ext === '.webm') return 'video/webm'
  if (ext === '.mp3') return 'audio/mpeg'
  if (ext === '.ogg') return 'audio/ogg'
  if (ext === '.m4a') return 'audio/mp4'
  return fallback
}

export function sha256Buffer(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function sha256FileSync(filePath: string): { bytes: number; sha256: string } {
  const fd = fs.openSync(filePath, 'r')
  const hash = createHash('sha256')
  const buf = Buffer.allocUnsafe(256 * 1024)
  let bytes = 0
  try {
    for (;;) {
      const read = fs.readSync(fd, buf, 0, buf.length, null)
      if (!read) break
      bytes += read
      hash.update(buf.subarray(0, read))
    }
  } finally {
    fs.closeSync(fd)
  }
  return { bytes, sha256: hash.digest('hex') }
}

export function channelMediaRelPath(mediaId: string, sha256: string, ext: string): string {
  const bucket = /^[a-f0-9]{2}/i.test(sha256) ? sha256.slice(0, 2).toLowerCase() : '00'
  const safeId = mediaId.replace(/[^a-zA-Z0-9._-]/g, '_')
  const safeExt = ext.replace(/[^a-zA-Z0-9]/g, '') || 'bin'
  return `${CHANNEL_MANAGED_DIR}/media/${bucket}/${safeId}.${safeExt}`
}

export function channelAvatarRelPath(kind: 'channel' | 'source', id: string, ext: string): string {
  const safeExt = ext.replace(/[^a-zA-Z0-9]/g, '') || 'bin'
  if (kind === 'channel') return `${CHANNEL_MANAGED_DIR}/avatars/channel.${safeExt}`
  const safeId = id.replace(/[^a-zA-Z0-9._-]/g, '_')
  return `${CHANNEL_MANAGED_DIR}/avatars/sources/${safeId}.${safeExt}`
}

export function normalizeRelPath(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
  if (!clean || clean === '.' || clean === '..') throw fail('Invalid channel asset relative path')
  const parts = clean.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..' || /[\0\r\n]/.test(p))) {
    throw fail('Invalid channel asset relative path')
  }
  return parts.join('/')
}

// ---------------------------------------------------------------------------
// Per-target Pooled SSH Channel I/O
// ---------------------------------------------------------------------------

type PoolSlot = {
  connId: string
  busy: number
  lastUsed: number
  timer?: ReturnType<typeof setTimeout>
}

type TargetPool = {
  hostId: string
  key: string
  slots: PoolSlot[]
  lastUsed: number
}

const targetPools = new Map<string, TargetPool>()

function evictTargetPool(key: string): void {
  const pool = targetPools.get(key)
  if (!pool) return
  targetPools.delete(key)
  for (const slot of pool.slots) {
    if (slot.timer) {
      clearTimeout(slot.timer)
      slot.timer = undefined
    }
    closeRemote(slot.connId)
  }
}

function scheduleSlotIdle(poolKey: string, slot: PoolSlot): void {
  if (slot.timer) clearTimeout(slot.timer)
  slot.timer = setTimeout(() => {
    slot.timer = undefined
    if (slot.busy > 0) return
    closeRemote(slot.connId)
    const pool = targetPools.get(poolKey)
    if (pool && pool.slots.every((s) => s.busy === 0 && !s.timer)) {
      targetPools.delete(poolKey)
    }
  }, POOL_IDLE_MS)
  slot.timer.unref?.()
}

function pickPoolSlot(hostId: string, directory: string): { poolKey: string; slot: PoolSlot } {
  const poolKey = `${hostId}\0${directory}`
  let pool = targetPools.get(poolKey)
  if (!pool) {
    if (targetPools.size >= POOL_MAX_TARGETS) {
      let oldestKey: string | undefined
      let oldestAt = Infinity
      for (const [k, candidate] of targetPools) {
        if (candidate.slots.every((s) => s.busy === 0) && candidate.lastUsed < oldestAt) {
          oldestAt = candidate.lastUsed
          oldestKey = k
        }
      }
      if (oldestKey) evictTargetPool(oldestKey)
    }
    const prefix = 'channel-io-' + createHash('sha256').update(poolKey).digest('hex').slice(0, 16)
    pool = {
      hostId,
      key: poolKey,
      lastUsed: Date.now(),
      slots: Array.from({ length: POOL_SLOTS_PER_TARGET }, (_, idx) => ({
        connId: `${prefix}-${idx}`,
        busy: 0,
        lastUsed: 0,
      })),
    }
    targetPools.set(poolKey, pool)
  }
  pool.lastUsed = Date.now()
  let chosen = pool.slots[0]
  for (let i = 1; i < pool.slots.length; i++) {
    const candidate = pool.slots[i]
    if (candidate.busy < chosen.busy || (candidate.busy === chosen.busy && candidate.lastUsed < chosen.lastUsed)) {
      chosen = candidate
    }
  }
  return { poolKey, slot: chosen }
}

export async function channelRemoteOp<T = any>(
  hostId: string,
  target: RemoteTarget,
  operation: string,
  args: Record<string, unknown>,
  timeout = 60_000,
): Promise<T> {
  const { poolKey, slot } = pickPoolSlot(hostId, target.directory)
  if (slot.timer) {
    clearTimeout(slot.timer)
    slot.timer = undefined
  }
  slot.busy += 1
  slot.lastUsed = Date.now()
  try {
    return (await remoteFiles(slot.connId, target, operation, args, timeout)) as T
  } finally {
    slot.busy = Math.max(0, slot.busy - 1)
    if (slot.busy === 0) scheduleSlotIdle(poolKey, slot)
  }
}

export function closeChannelStoragePool(hostId?: string): void {
  for (const [key, pool] of [...targetPools.entries()]) {
    if (!hostId || pool.hostId === hostId) {
      evictTargetPool(key)
    }
  }
}

// ---------------------------------------------------------------------------
// Asset Location Table Helpers (outside CHANNEL_CONTENT_KEYS)
// ---------------------------------------------------------------------------

export type ChannelAssetKind = 'media' | 'source_avatar' | 'channel_avatar' | 'file_import'

export type ChannelAssetLocation = {
  assetKey: string
  kind: ChannelAssetKind
  assetId: string
  channelId: string
  storageRel: string
  sha256?: string
  bytes?: number
  mimeType?: string
  name?: string
  updatedAt: number
}

export function assetLocationKey(kind: ChannelAssetKind, assetId: string): string {
  return `${kind}:${assetId}`
}

export function getAssetLocation(kind: ChannelAssetKind, assetId: string): ChannelAssetLocation | undefined {
  const row = one('SELECT * FROM channel_asset_locations WHERE asset_key=?', assetLocationKey(kind, assetId))
  if (!row) return undefined
  return {
    assetKey: String(row.asset_key),
    kind: row.kind as ChannelAssetKind,
    assetId: String(row.asset_id),
    channelId: String(row.channel_id),
    storageRel: String(row.storage_rel),
    ...(row.sha256 ? { sha256: String(row.sha256) } : {}),
    ...(row.bytes !== null && row.bytes !== undefined ? { bytes: Number(row.bytes) } : {}),
    ...(row.mime_type ? { mimeType: String(row.mime_type) } : {}),
    ...(row.name ? { name: String(row.name) } : {}),
    updatedAt: Number(row.updated_at),
  }
}

export function setAssetLocation(entry: {
  kind: ChannelAssetKind
  assetId: string
  channelId: string
  storageRel: string
  sha256?: string
  bytes?: number
  mimeType?: string
  name?: string
  updatedAt?: number
}): void {
  const key = assetLocationKey(entry.kind, entry.assetId)
  const rel = normalizeRelPath(entry.storageRel)
  run(
    `INSERT INTO channel_asset_locations(asset_key,kind,asset_id,channel_id,storage_rel,sha256,bytes,mime_type,name,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(asset_key) DO UPDATE SET
      channel_id=excluded.channel_id,
      storage_rel=excluded.storage_rel,
      sha256=COALESCE(excluded.sha256,channel_asset_locations.sha256),
      bytes=COALESCE(excluded.bytes,channel_asset_locations.bytes),
      mime_type=COALESCE(excluded.mime_type,channel_asset_locations.mime_type),
      name=COALESCE(excluded.name,channel_asset_locations.name),
      updated_at=excluded.updated_at`,
    key,
    entry.kind,
    entry.assetId,
    entry.channelId,
    rel,
    entry.sha256 ?? null,
    entry.bytes ?? null,
    entry.mimeType ?? null,
    entry.name ?? null,
    entry.updatedAt ?? Date.now(),
  )
}

export function deleteAssetLocation(kind: ChannelAssetKind, assetId: string): void {
  run('DELETE FROM channel_asset_locations WHERE asset_key=?', assetLocationKey(kind, assetId))
}

export function listChannelAssetLocations(channelId: string, kind?: ChannelAssetKind): ChannelAssetLocation[] {
  const rows = kind
    ? all('SELECT * FROM channel_asset_locations WHERE channel_id=? AND kind=?', channelId, kind)
    : all('SELECT * FROM channel_asset_locations WHERE channel_id=?', channelId)
  return rows.map((row) => ({
    assetKey: String(row.asset_key),
    kind: row.kind as ChannelAssetKind,
    assetId: String(row.asset_id),
    channelId: String(row.channel_id),
    storageRel: String(row.storage_rel),
    ...(row.sha256 ? { sha256: String(row.sha256) } : {}),
    ...(row.bytes !== null && row.bytes !== undefined ? { bytes: Number(row.bytes) } : {}),
    ...(row.mime_type ? { mimeType: String(row.mime_type) } : {}),
    ...(row.name ? { name: String(row.name) } : {}),
    updatedAt: Number(row.updated_at),
  }))
}

// ---------------------------------------------------------------------------
// Channel Storage Resolution & Provisioning
// ---------------------------------------------------------------------------

export function parseChannelStorage(raw: unknown, hostNameMap?: Map<string, string>): ChannelStorage | undefined {
  if (!raw) return undefined
  let parsed: any
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return undefined
    }
  } else if (typeof raw === 'object') {
    parsed = raw
  }
  if (!parsed || (parsed.kind !== 'local' && parsed.kind !== 'remote') || typeof parsed.directory !== 'string' || !parsed.directory.trim()) {
    return undefined
  }
  const storage: ChannelStorage = {
    kind: parsed.kind,
    directory: parsed.directory,
    ...(parsed.kind === 'remote' && typeof parsed.hostId === 'string' && parsed.hostId.trim()
      ? { hostId: parsed.hostId.trim() }
      : {}),
    ...(typeof parsed.hostName === 'string' && parsed.hostName.trim() ? { hostName: parsed.hostName.trim() } : {}),
    ...(typeof parsed.slug === 'string' && parsed.slug.trim() ? { slug: parsed.slug.trim() } : {}),
    ...(typeof parsed.managed === 'boolean' ? { managed: parsed.managed } : {}),
    ...(Number.isSafeInteger(parsed.migratedAt) ? { migratedAt: Number(parsed.migratedAt) } : {}),
    storageVersion: 1,
  }
  if (storage.kind === 'remote' && storage.hostId) {
    let resolvedName = hostNameMap?.get(storage.hostId)
    if (!resolvedName && !hostNameMap) {
      try {
        resolvedName = listCloudHosts().find((h) => h.id === storage.hostId)?.name
      } catch {
        /* ignore */
      }
    }
    if (resolvedName) storage.hostName = resolvedName
  }
  return storage
}

export function getChannelStorage(channelId: string): ChannelStorage | undefined {
  const id = canonicalChannelId(channelId)
  const row = one('SELECT config FROM channel_storage WHERE channel_id=?', id)
  return row ? parseChannelStorage(row.config) : undefined
}

export function listAllChannelStorage(): Map<string, ChannelStorage> {
  const hosts = new Map<string, string>()
  try {
    for (const h of listCloudHosts()) hosts.set(h.id, h.name)
  } catch {
    /* ignore */
  }
  const map = new Map<string, ChannelStorage>()
  for (const row of all('SELECT channel_id,config FROM channel_storage')) {
    const parsed = parseChannelStorage(row.config, hosts)
    if (parsed) map.set(String(row.channel_id), parsed)
  }
  return map
}

export function setChannelStorage(channelId: string, storage: ChannelStorage | null): void {
  const id = canonicalChannelId(channelId)
  if (storage === null) {
    run('DELETE FROM channel_storage WHERE channel_id=?', id)
    return
  }
  const normalized: ChannelStorage = {
    kind: storage.kind,
    directory: storage.directory,
    ...(storage.kind === 'remote' && storage.hostId ? { hostId: storage.hostId } : {}),
    ...(storage.hostName ? { hostName: storage.hostName } : {}),
    ...(storage.slug ? { slug: storage.slug } : {}),
    ...(storage.managed !== undefined ? { managed: storage.managed } : {}),
    ...(storage.migratedAt !== undefined ? { migratedAt: storage.migratedAt } : {}),
    storageVersion: 1,
  }
  run(
    'INSERT INTO channel_storage(channel_id,config,updated_at) VALUES(?,?,?) ON CONFLICT(channel_id) DO UPDATE SET config=excluded.config,updated_at=excluded.updated_at',
    id,
    JSON.stringify(normalized),
    Date.now(),
  )
}

export function legacyChannelWorkspaceDir(channelId: string, channelName?: string): string {
  const id = canonicalChannelId(channelId)
  const metaDir = path.join(APP_HOME, 'conversation-workspaces', 'channel', id)
  const metaFile = path.join(metaDir, 'workspace.json')
  const state = readJson<{ folderName?: string }>(metaFile, () => ({}))
  const name =
    state.folderName?.trim() ||
    normalizeFolderSlug(
      channelName ?? String(one('SELECT name FROM channels WHERE id=?', id)?.name ?? id),
      'channel',
      48,
    )
  return path.join(metaDir, name)
}

export function effectiveChannelStorage(
  channelId: string,
  channelName?: string,
): { storage: ChannelStorage; legacyLocal: boolean } {
  const id = canonicalChannelId(channelId)
  const configured = getChannelStorage(id)
  if (configured) return { storage: configured, legacyLocal: false }
  const dir = legacyChannelWorkspaceDir(id, channelName)
  return {
    storage: {
      kind: 'local',
      directory: dir,
      slug: path.basename(dir),
      managed: true,
      storageVersion: 1,
    },
    legacyLocal: true,
  }
}

export function channelRemoteTarget(storage: ChannelStorage | undefined): RemoteTarget | undefined {
  if (!storage || storage.kind !== 'remote' || !storage.hostId) return undefined
  return cloudHostTarget(storage.hostId, storage.directory)
}

export function assertSafeLocalChannelDir(candidate: string): string {
  if (!candidate || !path.isAbsolute(candidate) || /[\0\r\n]/.test(candidate)) {
    throw fail('Choose an absolute local folder path')
  }
  const resolved = path.resolve(candidate)
  const appHome = fs.existsSync(APP_HOME) ? fs.realpathSync(APP_HOME) : path.resolve(APP_HOME)
  const parsedRoot = path.parse(resolved).root
  if (resolved === parsedRoot) throw fail('Channel storage cannot use the filesystem root')
  if (resolved === appHome || inside(appHome, resolved)) {
    throw fail('Channel storage folder must be outside the Aexus Bot app data directory')
  }
  let ancestor = resolved
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor)
    if (parent === ancestor) break
    ancestor = parent
  }
  if (fs.existsSync(ancestor)) {
    const st = fs.lstatSync(ancestor)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw fail('Choose a physical directory without symbolic links')
    }
    const canonicalAncestor = fs.realpathSync(ancestor)
    const canonical =
      ancestor === resolved ? canonicalAncestor : path.resolve(canonicalAncestor, path.relative(ancestor, resolved))
    if (canonical === appHome || inside(appHome, canonical)) {
      throw fail('Channel storage folder must be outside the Aexus Bot app data directory')
    }
    return canonical
  }
  return resolved
}

function channelUsedPaths(hostId: string | undefined, excludeChannelId?: string): Set<string> {
  const used = new Set<string>()
  const allStorage = listAllChannelStorage()
  for (const [cid, st] of allStorage) {
    if (excludeChannelId && cid === excludeChannelId) continue
    if (hostId) {
      if (st.kind === 'remote' && st.hostId === hostId) used.add(path.posix.resolve(st.directory))
    } else if (st.kind === 'local') {
      used.add(fs.existsSync(st.directory) ? fs.realpathSync(st.directory) : path.resolve(st.directory))
    }
  }
  return used
}

export function normalizeChannelStorageInput(args: {
  storage?: ChannelStorageInput
  hostId?: string | null
  storageDir?: string
  directory?: string
  folderName?: string
  mode?: 'create' | 'bind'
}): ChannelStorageInput | undefined {
  const base = args.storage ?? {}
  const hasTop =
    args.hostId !== undefined ||
    args.storageDir !== undefined ||
    args.directory !== undefined ||
    args.folderName !== undefined ||
    args.mode !== undefined
  if (!args.storage && !hasTop) return undefined
  const hostId = args.hostId !== undefined ? args.hostId : base.hostId
  const directory = args.storageDir ?? args.directory ?? base.directory
  const folderName = args.folderName ?? base.folderName
  const mode = args.mode ?? base.mode
  return {
    ...(hostId !== undefined ? { hostId } : {}),
    ...(directory !== undefined ? { directory } : {}),
    ...(folderName !== undefined ? { folderName } : {}),
    ...(mode !== undefined ? { mode } : {}),
  }
}

export type ResolvedChannelStoragePlan = {
  storage: ChannelStorage
  mode: 'create' | 'bind'
  parentDirectory: string
  relativePath: string
  hostName?: string
  os?: 'linux' | 'macos' | 'windows'
}

export async function resolveChannelStoragePlan(opts: {
  channelId?: string
  name: string
  input?: ChannelStorageInput
  checkRemoteExistence?: boolean
}): Promise<ResolvedChannelStoragePlan> {
  const input = opts.input ?? {}
  const mode: 'create' | 'bind' = input.mode ?? 'create'
  if (mode !== 'create' && mode !== 'bind') throw fail('Storage mode must be create or bind')
  if (mode === 'bind' && input.folderName !== undefined) {
    throw fail('folderName applies only when creating a new storage folder')
  }
  const hostId = typeof input.hostId === 'string' && input.hostId.trim() ? input.hostId.trim() : undefined
  const explicitDir = typeof input.directory === 'string' && input.directory.trim() ? input.directory.trim() : undefined
  const explicitFolder = typeof input.folderName === 'string' && input.folderName.trim() ? input.folderName.trim() : undefined

  if (mode === 'bind' && !explicitDir) {
    throw fail('Choose an existing storage directory when mode is bind')
  }

  const baseSlug = explicitFolder ? storageFolderName(explicitFolder) : normalizeFolderSlug(opts.name, 'channel', 64)

  if (hostId) {
    const hostRecord = listCloudHosts().find((h) => h.id === hostId)
    const baseTarget = cloudHostTarget(hostId, explicitDir || undefined)
    const paths = baseTarget.os === 'windows' ? path.win32 : path.posix
    if (mode === 'bind') {
      const boundDir = paths.resolve(baseTarget.directory)
      const slug = paths.basename(boundDir) || baseSlug
      return {
        storage: {
          kind: 'remote',
          hostId,
          ...(hostRecord?.name ? { hostName: hostRecord.name } : {}),
          directory: boundDir,
          slug,
          managed: false,
          storageVersion: 1,
        },
        mode: 'bind',
        parentDirectory: paths.dirname(boundDir),
        relativePath: '.',
        hostName: hostRecord?.name,
        os: baseTarget.os,
      }
    }

    const parentDir = explicitDir
      ? paths.resolve(baseTarget.directory)
      : paths.join(paths.resolve(baseTarget.directory), 'channels')
    const used = channelUsedPaths(hostId, opts.channelId)
    const chosenSlug = explicitFolder
      ? baseSlug
      : await allocateUniqueSlug(
          baseSlug,
          async (candidate) => {
            if (RESERVED_WORKSPACE_CONTAINER_SET.has(candidate)) return true
            const full = paths.resolve(parentDir, candidate)
            if (used.has(full)) return true
            if (opts.checkRemoteExistence) {
              try {
                const probeTarget = cloudHostTarget(hostId, parentDir)
                const info = await channelRemoteOp<{ exists?: boolean }>(hostId, probeTarget, 'copy-info', {
                  path: candidate,
                })
                return Boolean(info?.exists)
              } catch {
                return false
              }
            }
            return false
          },
          opts.channelId ?? opts.name,
        )
    const fullDir = paths.resolve(parentDir, chosenSlug)
    if (used.has(fullDir)) {
      throw fail(`Remote folder is already assigned to another channel: ${fullDir}`, 'STORAGE_PATH_CONFLICT', 409)
    }
    return {
      storage: {
        kind: 'remote',
        hostId,
        ...(hostRecord?.name ? { hostName: hostRecord.name } : {}),
        directory: fullDir,
        slug: chosenSlug,
        managed: true,
        storageVersion: 1,
      },
      mode: 'create',
      parentDirectory: parentDir,
      relativePath: chosenSlug,
      hostName: hostRecord?.name,
      os: baseTarget.os,
    }
  }

  // Local storage
  const store = readStoreReadOnly()
  if (mode === 'bind') {
    const boundDir = assertSafeLocalChannelDir(explicitDir!)
    return {
      storage: {
        kind: 'local',
        directory: boundDir,
        slug: path.basename(boundDir) || baseSlug,
        managed: false,
        storageVersion: 1,
      },
      mode: 'bind',
      parentDirectory: path.dirname(boundDir),
      relativePath: '.',
    }
  }

  const parentDir = explicitDir
    ? assertSafeLocalChannelDir(explicitDir)
    : assertSafeLocalChannelDir(defaultLocalEntityRoot(store, 'channel'))
  const used = channelUsedPaths(undefined, opts.channelId)
  const chosenSlug = explicitFolder
    ? baseSlug
    : allocateUniqueSlugSync(
        baseSlug,
        (candidate) => {
          if (RESERVED_WORKSPACE_CONTAINER_SET.has(candidate)) return true
          const full = path.resolve(parentDir, candidate)
          return used.has(full) || fs.existsSync(full)
        },
        opts.channelId ?? opts.name,
      )
  const fullDir = assertSafeLocalChannelDir(path.resolve(parentDir, chosenSlug))
  if (used.has(fullDir)) {
    throw fail(`Local folder is already assigned to another channel: ${fullDir}`, 'STORAGE_PATH_CONFLICT', 409)
  }
  return {
    storage: {
      kind: 'local',
      directory: fullDir,
      slug: chosenSlug,
      managed: true,
      storageVersion: 1,
    },
    mode: 'create',
    parentDirectory: parentDir,
    relativePath: chosenSlug,
  }
}

function initLocalManagedScaffold(rootDir: string, channelId: string, name: string): void {
  for (const sub of [
    CHANNEL_MANAGED_DIR,
    `${CHANNEL_MANAGED_DIR}/media`,
    `${CHANNEL_MANAGED_DIR}/previews`,
    `${CHANNEL_MANAGED_DIR}/avatars`,
    `${CHANNEL_MANAGED_DIR}/avatars/sources`,
    `${CHANNEL_MANAGED_DIR}/documents`,
  ]) {
    fs.mkdirSync(path.join(rootDir, sub), { recursive: true, mode: 0o700 })
  }
  const manifestPath = path.join(rootDir, CHANNEL_MANAGED_DIR, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    const tmp = `${manifestPath}.${randomUUID()}.tmp`
    fs.writeFileSync(
      tmp,
      JSON.stringify({ version: 1, channelId, name, createdAt: Date.now() }, null, 2) + '\n',
      { mode: 0o600 },
    )
    fs.renameSync(tmp, manifestPath)
  }
}

export function prepareChannelStorageLocalSync(
  channelId: string,
  name: string,
  input?: ChannelStorageInput,
): ChannelStorage {
  if (input?.hostId) {
    throw fail('Remote channel storage requires asynchronous channel creation')
  }
  const mode: 'create' | 'bind' = input?.mode ?? 'create'
  if (mode === 'bind' && input?.folderName !== undefined) {
    throw fail('folderName applies only when creating a new storage folder')
  }
  const explicitDir = typeof input?.directory === 'string' && input.directory.trim() ? input.directory.trim() : undefined
  const explicitFolder =
    typeof input?.folderName === 'string' && input.folderName.trim() ? input.folderName.trim() : undefined
  if (mode === 'bind' && !explicitDir) throw fail('Choose an existing storage directory when mode is bind')

  const baseSlug = explicitFolder ? storageFolderName(explicitFolder) : normalizeFolderSlug(name, 'channel', 64)
  let directory: string
  let slug: string
  let managed: boolean

  if (mode === 'bind') {
    directory = assertSafeLocalChannelDir(explicitDir!)
    if (!fs.existsSync(directory)) throw fail('Selected local channel directory does not exist')
    const st = fs.lstatSync(directory)
    if (!st.isDirectory() || st.isSymbolicLink()) throw fail('Choose a physical directory without symbolic links')
    slug = path.basename(directory) || baseSlug
    managed = false
  } else {
    const store = readStoreReadOnly()
    const parentDir = explicitDir
      ? assertSafeLocalChannelDir(explicitDir)
      : assertSafeLocalChannelDir(defaultLocalEntityRoot(store, 'channel'))
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 })
    const used = channelUsedPaths(undefined, channelId)
    slug = explicitFolder
      ? baseSlug
      : allocateUniqueSlugSync(
          baseSlug,
          (candidate) => {
            if (RESERVED_WORKSPACE_CONTAINER_SET.has(candidate)) return true
            const full = path.resolve(parentDir, candidate)
            return used.has(full) || fs.existsSync(full)
          },
          channelId,
        )
    directory = assertSafeLocalChannelDir(path.resolve(parentDir, slug))
    if (used.has(directory)) throw fail('Local folder is already assigned to another channel', 'STORAGE_PATH_CONFLICT', 409)
    if (fs.existsSync(directory)) throw fail('Folder already exists; use bind mode or another folder name', 'STORAGE_EXISTS', 409)
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    managed = true
  }

  initLocalManagedScaffold(directory, channelId, name)
  return { kind: 'local', directory, slug, managed, storageVersion: 1 }
}

export async function prepareChannelStorage(
  channelId: string,
  name: string,
  input?: ChannelStorageInput,
): Promise<ChannelStorage> {
  if (!input?.hostId) {
    return prepareChannelStorageLocalSync(channelId, name, input)
  }
  const plan = await resolveChannelStoragePlan({
    channelId,
    name,
    input,
    checkRemoteExistence: true,
  })
  const hostId = plan.storage.hostId!
  const hostDefault = cloudHostTarget(hostId)
  const paths = hostDefault.os === 'windows' ? path.win32 : path.posix

  if (plan.mode === 'create') {
    // Ensure parent directory exists on the cloud host first.
    const parentTarget = cloudHostTarget(hostId, hostDefault.directory)
    const relParent = paths.relative(paths.resolve(hostDefault.directory), paths.resolve(plan.parentDirectory))
    if (relParent && relParent !== '.' && !relParent.startsWith('..') && !paths.isAbsolute(relParent)) {
      await channelRemoteOp(hostId, parentTarget, 'mkdir-parents', {
        path: relParent.split(paths.sep).join('/'),
      })
    } else if (paths.resolve(plan.parentDirectory) !== paths.resolve(hostDefault.directory)) {
      // Custom absolute parent outside defaultDirectory: verify it exists via directory check.
      const customParentTarget = cloudHostTarget(hostId, plan.parentDirectory)
      await channelRemoteOp(hostId, customParentTarget, 'directory', { path: '.', create: true })
    }
    const parentScope = cloudHostTarget(hostId, plan.parentDirectory)
    const created = await channelRemoteOp<{ path: string }>(hostId, parentScope, 'directory', {
      path: plan.relativePath,
      create: true,
      exclusive: true,
    })
    plan.storage.directory = created.path
  } else {
    const boundTarget = cloudHostTarget(hostId, plan.storage.directory)
    const verified = await channelRemoteOp<{ path: string }>(hostId, boundTarget, 'directory', {
      path: '.',
      create: false,
    })
    plan.storage.directory = verified.path
  }

  // Provision managed .aexus-channel manifest remotely
  const channelTarget = cloudHostTarget(hostId, plan.storage.directory)
  const manifestData = Buffer.from(
    JSON.stringify({ version: 1, channelId, name, createdAt: Date.now() }, null, 2) + '\n',
    'utf8',
  )
  await channelRemoteOp(hostId, channelTarget, 'channel-asset-put', {
    path: `${CHANNEL_MANAGED_DIR}/manifest.json`,
    data: manifestData.toString('base64'),
    sha256: sha256Buffer(manifestData),
  })
  return plan.storage
}

// ---------------------------------------------------------------------------
// Unified Binary Asset I/O (Local FS & Remote SSH)
// ---------------------------------------------------------------------------

function resolveLocalRel(rootDir: string, relPath: string): string {
  const clean = normalizeRelPath(relPath)
  const root = path.resolve(rootDir)
  const full = path.resolve(root, clean)
  if (!inside(root, full)) throw fail('Channel asset path escapes storage root', 'INVALID_PATH', 403)
  return full
}

function ensureNoLocalSymlinks(rootDir: string, relPath: string): void {
  const clean = normalizeRelPath(relPath)
  let current = path.resolve(rootDir)
  for (const part of clean.split('/')) {
    current = path.join(current, part)
    if (fs.existsSync(current) && fs.lstatSync(current).isSymbolicLink()) {
      throw fail('Refusing symbolic link inside channel storage', 'SYMLINK_FORBIDDEN', 403)
    }
  }
}

export function putChannelAssetBytesLocalSync(
  storage: ChannelStorage,
  relPath: string,
  data: Buffer,
  expectedSha256?: string,
): { bytes: number; sha256: string } {
  if (storage.kind !== 'local') throw fail('Cannot synchronously write to remote channel storage')
  const sha256 = sha256Buffer(data)
  if (expectedSha256 && sha256 !== expectedSha256) throw fail('Channel asset checksum mismatch', 'CHECKSUM_MISMATCH', 409)
  const full = resolveLocalRel(storage.directory, relPath)
  ensureNoLocalSymlinks(storage.directory, relPath)
  fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o700 })
  const tmp = `${full}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600 })
    fs.renameSync(tmp, full)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
  return { bytes: data.length, sha256 }
}

export async function putChannelAssetBytes(
  storage: ChannelStorage,
  relPath: string,
  data: Buffer,
  expectedSha256?: string,
): Promise<{ bytes: number; sha256: string }> {
  const clean = normalizeRelPath(relPath)
  const sha256 = sha256Buffer(data)
  if (expectedSha256 && sha256 !== expectedSha256) throw fail('Channel asset checksum mismatch', 'CHECKSUM_MISMATCH', 409)
  if (storage.kind === 'local') {
    return putChannelAssetBytesLocalSync(storage, clean, data, sha256)
  }
  const target = channelRemoteTarget(storage)
  if (!target || !storage.hostId) throw fail('Remote channel storage missing cloud host')
  if (data.length <= SMALL_PUT_LIMIT) {
    await channelRemoteOp(storage.hostId, target, 'channel-asset-put', {
      path: clean,
      data: data.toString('base64'),
      sha256,
    })
    return { bytes: data.length, sha256 }
  }
  // Streamed chunked upload for large (> 15 MiB) payloads
  const stageRel = `.agents-transfer-${randomUUID()}`
  try {
    for (let offset = 0; offset < data.length; offset += CHUNK_SIZE) {
      const slice = data.subarray(offset, Math.min(data.length, offset + CHUNK_SIZE))
      await channelRemoteOp(storage.hostId, target, 'copy-write', {
        path: stageRel,
        offset,
        data: slice.toString('base64'),
        allowManagedChannel: true,
      })
    }
    const dirPart = path.posix.dirname(clean)
    if (dirPart && dirPart !== '.') {
      await channelRemoteOp(storage.hostId, target, 'mkdir-parents', {
        path: dirPart,
        allowManagedChannel: true,
      })
    }
    await channelRemoteOp(storage.hostId, target, 'copy-replace', {
      path: stageRel,
      to: clean,
      allowManagedChannel: true,
      force: true,
    })
    return { bytes: data.length, sha256 }
  } catch (error) {
    await channelRemoteOp(storage.hostId, target, 'copy-remove', {
      path: stageRel,
      allowManagedChannel: true,
    }).catch(() => {})
    throw error
  }
}

export function readChannelAssetBytesLocalSync(
  storage: ChannelStorage,
  relPath: string,
  mimeType?: string,
): { data: Buffer; mimeType: string } {
  if (storage.kind !== 'local') throw fail('Cannot synchronously read remote channel storage')
  const full = resolveLocalRel(storage.directory, relPath)
  ensureNoLocalSymlinks(storage.directory, relPath)
  if (!fs.existsSync(full)) throw fail('Channel asset file not found', 'ASSET_NOT_FOUND', 404)
  const data = fs.readFileSync(full)
  return { data, mimeType: mimeType || extMimeType(full) }
}

export async function readChannelAssetBytes(
  storage: ChannelStorage,
  relPath: string,
  opts?: { maxEdge?: number; mimeType?: string; sha256?: string },
): Promise<{ data: Buffer; mimeType: string }> {
  const clean = normalizeRelPath(relPath)
  if (storage.kind === 'local') {
    return readChannelAssetBytesLocalSync(storage, clean, opts?.mimeType)
  }
  const target = channelRemoteTarget(storage)
  if (!target || !storage.hostId) throw fail('Remote channel storage missing cloud host')
  const res = await channelRemoteOp<{ data: string; mimeType?: string }>(storage.hostId, target, 'channel-asset-read', {
    path: clean,
    ...(opts?.maxEdge ? { maxEdge: opts.maxEdge } : {}),
    ...(opts?.mimeType ? { mimeType: opts.mimeType } : {}),
    ...(opts?.sha256 ? { sha256: opts.sha256 } : {}),
  })
  return {
    data: Buffer.from(res.data, 'base64'),
    mimeType: res.mimeType || opts?.mimeType || extMimeType(clean),
  }
}

export async function deleteChannelAssetRelPaths(
  storage: ChannelStorage,
  relPaths: string[],
  opts?: { removeEmptyRoot?: boolean },
): Promise<{ removed: number; reclaimedBytes: number }> {
  const unique = [...new Set(relPaths.map((p) => normalizeRelPath(p)))]
  if (!unique.length && !opts?.removeEmptyRoot) return { removed: 0, reclaimedBytes: 0 }
  if (storage.kind === 'local') {
    let removed = 0
    let reclaimedBytes = 0
    for (const rel of unique) {
      try {
        const full = resolveLocalRel(storage.directory, rel)
        if (!fs.existsSync(full)) continue
        const st = fs.lstatSync(full)
        if (st.isSymbolicLink() || st.isDirectory()) continue
        reclaimedBytes += st.size
        fs.rmSync(full, { force: true })
        removed += 1
      } catch {
        /* ignore */
      }
    }
    return { removed, reclaimedBytes }
  }
  const target = channelRemoteTarget(storage)
  if (!target || !storage.hostId) return { removed: 0, reclaimedBytes: 0 }
  let removed = 0
  let reclaimedBytes = 0
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += 500) chunks.push(unique.slice(i, i + 500))
  if (!chunks.length) chunks.push([])
  for (let idx = 0; idx < chunks.length; idx++) {
    const isLast = idx === chunks.length - 1
    const res = await channelRemoteOp<{ removed?: number; reclaimedBytes?: number }>(
      storage.hostId,
      target,
      'channel-delete-files',
      { paths: chunks[idx], ...(isLast && opts?.removeEmptyRoot ? { removeEmptyRoot: true } : {}) },
    )
    removed += Number(res?.removed ?? 0)
    reclaimedBytes += Number(res?.reclaimedBytes ?? 0)
  }
  return { removed, reclaimedBytes }
}

// ---------------------------------------------------------------------------
// Per-Channel Write Fence & Migration Delta Tracking
// ---------------------------------------------------------------------------

type FenceState = {
  inFlight: number
  fenced: boolean
  drainWaiters: Array<() => void>
  fenceWaiters: Array<() => void>
}

export type ChannelMigrationDelta = {
  kind: 'media' | 'source_avatar' | 'channel_avatar' | 'file'
  assetId: string
  relPath?: string
  data?: Buffer
  mimeType?: string
  name?: string
  sha256?: string
}

const channelFences = new Map<string, FenceState>()
const migrationDeltas = new Map<string, ChannelMigrationDelta[]>()

function getFence(channelId: string): FenceState {
  let state = channelFences.get(channelId)
  if (!state) {
    state = { inFlight: 0, fenced: false, drainWaiters: [], fenceWaiters: [] }
    channelFences.set(channelId, state)
  }
  return state
}

export async function withChannelWriteGuard<T>(channelId: string, work: () => Promise<T> | T): Promise<T> {
  const id = canonicalChannelId(channelId)
  const state = getFence(id)
  while (state.fenced) {
    await new Promise<void>((resolve) => state.fenceWaiters.push(resolve))
  }
  state.inFlight += 1
  try {
    return await work()
  } finally {
    state.inFlight = Math.max(0, state.inFlight - 1)
    if (state.inFlight === 0 && state.drainWaiters.length) {
      const waiters = state.drainWaiters.splice(0)
      for (const wake of waiters) wake()
    }
    if (!state.fenced && state.inFlight === 0 && !state.fenceWaiters.length && !state.drainWaiters.length) {
      channelFences.delete(id)
    }
  }
}

export async function acquireChannelWriteFence(channelId: string): Promise<() => void> {
  const id = canonicalChannelId(channelId)
  const state = getFence(id)
  while (state.fenced) {
    await new Promise<void>((resolve) => state.fenceWaiters.push(resolve))
  }
  state.fenced = true
  if (state.inFlight > 0) {
    await new Promise<void>((resolve) => state.drainWaiters.push(resolve))
  }
  let released = false
  return () => {
    if (released) return
    released = true
    state.fenced = false
    const waiters = state.fenceWaiters.splice(0)
    for (const wake of waiters) wake()
    if (state.inFlight === 0 && !state.drainWaiters.length && !state.fenceWaiters.length) {
      channelFences.delete(id)
    }
  }
}

export function startMigrationDeltaTracking(channelId: string): void {
  migrationDeltas.set(canonicalChannelId(channelId), [])
}

export function recordMigrationDelta(channelId: string, entry: ChannelMigrationDelta): void {
  const bucket = migrationDeltas.get(canonicalChannelId(channelId))
  if (bucket) bucket.push(entry)
}

export function drainMigrationDeltas(channelId: string): ChannelMigrationDelta[] {
  const id = canonicalChannelId(channelId)
  const bucket = migrationDeltas.get(id)
  if (!bucket || !bucket.length) return []
  return bucket.splice(0)
}

export function stopMigrationDeltaTracking(channelId: string): void {
  migrationDeltas.delete(canonicalChannelId(channelId))
}

// ---------------------------------------------------------------------------
// Storage Info Inspection
// ---------------------------------------------------------------------------

function scanLocalDirBytes(rootDir: string, skipManaged = true): { files: number; bytes: number } {
  if (!fs.existsSync(rootDir)) return { files: 0, bytes: 0 }
  let files = 0
  let bytes = 0
  const stack = [rootDir]
  while (stack.length) {
    const dir = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      if (
        entry.name === '.aexus-bot' ||
        entry.name.startsWith('.agents-transfer-') ||
        entry.name.startsWith('.aexus-channel-migrate-')
      ) {
        continue
      }
      if (skipManaged && dir === rootDir && entry.name === CHANNEL_MANAGED_DIR) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        try {
          bytes += fs.lstatSync(full).size
          files += 1
        } catch {
          /* ignore */
        }
      }
    }
  }
  return { files, bytes }
}

function activeMigrationForChannel(channelId: string): StorageMigrationProgress | null {
  const row = one(
    "SELECT progress FROM channel_migrations WHERE channel_id=? AND state='running' ORDER BY updated_at DESC LIMIT 1",
    channelId,
  )
  if (!row?.progress) return null
  try {
    return JSON.parse(String(row.progress)) as StorageMigrationProgress
  } catch {
    return null
  }
}

export function buildChannelStorageInfo(channelId: string): ChannelStorageInfo {
  const id = canonicalChannelId(channelId)
  const row = one('SELECT id,name,kind FROM channels WHERE id=?', id)
  if (!row) throw fail('Unknown news channel', 'CHANNEL_NOT_FOUND', 404)
  const { storage, legacyLocal } = effectiveChannelStorage(id, String(row.name))
  const sources = all('SELECT id FROM sources WHERE channel_id=?', id).map((r) => String(r.id))
  const sourcesJson = JSON.stringify(sources)

  const mediaStats = sources.length
    ? one(
        'SELECT COUNT(*) AS count, COALESCE(SUM(bytes),0) AS bytes FROM media WHERE source_id IN (SELECT value FROM json_each(?))',
        sourcesJson,
      )
    : undefined
  const mediaLocStats = one(
    "SELECT COUNT(*) AS count, COALESCE(SUM(COALESCE(bytes,0)),0) AS bytes FROM channel_asset_locations WHERE channel_id=? AND kind='media'",
    id,
  )
  const mediaCount = Math.max(Number(mediaStats?.count ?? 0), Number(mediaLocStats?.count ?? 0))
  const mediaBytes = Math.max(Number(mediaStats?.bytes ?? 0), Number(mediaLocStats?.bytes ?? 0))

  let documentCount = 0
  let documentBytes = 0
  if (sources.length) {
    const docPosts = all(
      "SELECT remote_files FROM posts WHERE source_id IN (SELECT value FROM json_each(?)) AND state='active' AND remote_files<>'[]'",
      sourcesJson,
    )
    for (const p of docPosts) {
      try {
        const list = JSON.parse(String(p.remote_files)) as Array<{ bytes?: number }>
        documentCount += list.length
        for (const item of list) documentBytes += Number(item?.bytes ?? 0)
      } catch {
        /* ignore */
      }
    }
  }

  let avatarCount = one('SELECT 1 FROM channel_avatars WHERE channel_id=?', id) ? 1 : 0
  if (sources.length) {
    const srcAv = one(
      'SELECT COUNT(*) AS count FROM source_avatars WHERE source_id IN (SELECT value FROM json_each(?))',
      sourcesJson,
    )
    avatarCount += Number(srcAv?.count ?? 0)
  }

  let workspaceFiles = 0
  let workspaceBytes = 0
  if (storage.kind === 'local') {
    const scanned = scanLocalDirBytes(storage.directory, true)
    workspaceFiles = scanned.files
    workspaceBytes = scanned.bytes
  } else {
    const importLocs = all(
      "SELECT COALESCE(bytes,0) AS bytes FROM channel_asset_locations WHERE channel_id=? AND kind='file_import'",
      id,
    )
    workspaceFiles = importLocs.length
    workspaceBytes = importLocs.reduce((sum, item) => sum + Number(item.bytes ?? 0), 0)
  }

  // Compute remaining local bytes (legacy conversation-workspaces + local mediaDirectory + SQLite avatar BLOBs)
  let legacyLocalBytes = 0
  const legacyDir = legacyChannelWorkspaceDir(id, String(row.name))
  if (fs.existsSync(legacyDir)) {
    legacyLocalBytes += scanLocalDirBytes(legacyDir, false).bytes
  }
  if (sources.length) {
    for (const m of all('SELECT file FROM media WHERE source_id IN (SELECT value FROM json_each(?))', sourcesJson)) {
      const full = path.resolve(mediaDirectory, String(m.file))
      if (path.dirname(full) === path.resolve(mediaDirectory) && fs.existsSync(full)) {
        try {
          legacyLocalBytes += fs.lstatSync(full).size
        } catch {
          /* ignore */
        }
      }
    }
    const blobBytes = one(
      'SELECT COALESCE(SUM(length(data)),0) AS bytes FROM source_avatars WHERE source_id IN (SELECT value FROM json_each(?))',
      sourcesJson,
    )
    legacyLocalBytes += Number(blobBytes?.bytes ?? 0)
  }
  const chAvBlob = one('SELECT COALESCE(length(data),0) AS bytes FROM channel_avatars WHERE channel_id=?', id)
  legacyLocalBytes += Number(chAvBlob?.bytes ?? 0)
  if (storage.kind === 'local' && !legacyLocal && fs.existsSync(storage.directory)) {
    // Dedicated local folder holds local files, not "legacy" bloat, unless counting legacyDir above.
  }

  return {
    channelId: id,
    name: String(row.name),
    kind: row.kind as ChannelRecord['kind'],
    storage,
    legacyLocal,
    mediaCount,
    mediaBytes,
    documentCount,
    documentBytes,
    avatarCount,
    workspaceFiles,
    workspaceBytes,
    legacyLocalBytes,
    usesGlobalCollectorArchive: Boolean(channelStorageSettings()),
    activeMigration: activeMigrationForChannel(id),
  }
}

export function getChannelStorageInfo(channelId?: string): ChannelStorageInfo | ChannelStorageInfo[] {
  if (channelId !== undefined) return buildChannelStorageInfo(channelId)
  const rows = all('SELECT id FROM channels WHERE id NOT IN (SELECT alias FROM channel_aliases) ORDER BY created_at,id')
  return rows.map((r) => buildChannelStorageInfo(String(r.id)))
}
