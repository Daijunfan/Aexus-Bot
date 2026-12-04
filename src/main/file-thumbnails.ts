import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { APP_HOME } from '../shared/core-paths'
import { workspacePath } from './files'
import type { FileEndpoint } from './transfers'

const execFileAsync = promisify(execFile)

const THUMBNAIL_EXTS = new Set(['.pptx', '.ppt', '.key', '.pdf'])
const MAX_THUMBNAIL_SOURCE_BYTES = 128 * 1024 * 1024
const inFlight = new Map<string, Promise<FileThumbnailResult>>()

export type FileThumbnailResult =
  | { supported: true; mimeType: string; data: string; cached: boolean }
  | { supported: false; remote?: boolean; reason?: string }

function cacheDir(): string {
  const dir = path.join(APP_HOME, 'cache', 'file-thumbnails')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

async function generateQuickLookPng(filePath: string, size = 720): Promise<Buffer | null> {
  if (process.platform !== 'darwin') return null
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aexus-thumb-'))
  try {
    await execFileAsync('qlmanage', ['-t', '-s', String(size), '-o', tmpDir, filePath], {
      timeout: 6500,
      maxBuffer: 2 * 1024 * 1024,
    })
    const entries = fs.readdirSync(tmpDir).filter((name) => name.toLowerCase().endsWith('.png'))
    if (!entries.length) return null
    const buf = fs.readFileSync(path.join(tmpDir, entries[0]))
    return buf.length > 0 ? buf : null
  } catch {
    return null
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // Ignore cleanup races.
    }
  }
}

async function extractEmbeddedPptxThumbnail(filePath: string): Promise<{ buf: Buffer; mimeType: string; ext: string } | null> {
  if (path.extname(filePath).toLowerCase() !== '.pptx') return null
  try {
    const zip = await JSZip.loadAsync(fs.readFileSync(filePath))
    const jpeg = zip.file('docProps/thumbnail.jpeg') ?? zip.file('docProps/thumbnail.jpg')
    if (jpeg) {
      const buf = await jpeg.async('nodebuffer')
      if (buf.length > 0) return { buf, mimeType: 'image/jpeg', ext: '.jpg' }
    }
    const png = zip.file('docProps/thumbnail.png')
    if (png) {
      const buf = await png.async('nodebuffer')
      if (buf.length > 0) return { buf, mimeType: 'image/png', ext: '.png' }
    }
    return null
  } catch {
    return null
  }
}

async function buildThumbnail(fullPath: string, cacheKey: string): Promise<FileThumbnailResult> {
  const dir = cacheDir()
  const pngPath = path.join(dir, `${cacheKey}.png`)
  const jpgPath = path.join(dir, `${cacheKey}.jpg`)

  if (fs.existsSync(pngPath)) {
    return { supported: true, mimeType: 'image/png', data: fs.readFileSync(pngPath).toString('base64'), cached: true }
  }
  if (fs.existsSync(jpgPath)) {
    return { supported: true, mimeType: 'image/jpeg', data: fs.readFileSync(jpgPath).toString('base64'), cached: true }
  }

  const qlBuf = await generateQuickLookPng(fullPath)
  if (qlBuf) {
    try {
      fs.writeFileSync(pngPath, qlBuf, { mode: 0o600 })
    } catch {}
    return { supported: true, mimeType: 'image/png', data: qlBuf.toString('base64'), cached: false }
  }

  const embedded = await extractEmbeddedPptxThumbnail(fullPath)
  if (embedded) {
    const target = embedded.ext === '.png' ? pngPath : jpgPath
    try {
      fs.writeFileSync(target, embedded.buf, { mode: 0o600 })
    } catch {}
    return { supported: true, mimeType: embedded.mimeType, data: embedded.buf.toString('base64'), cached: false }
  }

  return { supported: false, reason: 'No thumbnail could be rendered for this document' }
}

/** Generate or read a cached slide/document thumbnail for an authorized local Core-host file. */
export async function generateFileThumbnail(endpoint: FileEndpoint): Promise<FileThumbnailResult> {
  const ext = path.extname(endpoint.name ?? endpoint.path).toLowerCase()
  if (!THUMBNAIL_EXTS.has(ext)) return { supported: false, reason: 'Unsupported thumbnail file type' }
  if (endpoint.remote) return { supported: false, remote: true, reason: 'Remote cloud host files are not thumbnailed automatically' }

  await endpoint.validate?.('copy-info', { path: endpoint.path })
  const fullPath = workspacePath(endpoint.root, endpoint.path)
  const stat = fs.lstatSync(fullPath)
  if (stat.isSymbolicLink() || !stat.isFile()) return { supported: false, reason: 'Not a regular file' }
  if (stat.size <= 0 || stat.size > MAX_THUMBNAIL_SOURCE_BYTES) return { supported: false, reason: 'File too large for thumbnailing' }

  const cacheKey = crypto
    .createHash('sha256')
    .update(`${fullPath}\0${Math.trunc(stat.mtimeMs)}\0${stat.size}`)
    .digest('hex')
    .slice(0, 24)

  const existing = inFlight.get(cacheKey)
  if (existing) return existing

  const task = buildThumbnail(fullPath, cacheKey).finally(() => {
    inFlight.delete(cacheKey)
  })
  inFlight.set(cacheKey, task)
  return task
}
