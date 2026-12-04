import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ChatAttachmentDescriptor } from '../../shared/chats'
import { guessMimeType } from './web-features'

export const MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const UUID_PREFIX_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(.+)$/i
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

export function sanitizeAttachmentName(name: string): string {
  const raw = String(name || 'attachment.bin')
  const base = raw.split(/[\\/]/).filter(Boolean).pop() || 'attachment.bin'
  const cleaned = base.replace(/[/\\:*?"<>|]/g, '_').replace(/^\.+/, '').trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'attachment.bin'
  }
  return cleaned
}

const MIME_TO_IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
}

function defaultAttachmentName(mimeType?: string): string {
  const normalized = String(mimeType || '').split(';')[0].trim().toLowerCase()
  const ext = MIME_TO_IMAGE_EXT[normalized]
  if (ext) return `pasted-image.${ext}`
  if (normalized.startsWith('image/')) return 'pasted-image.png'
  return 'attachment.bin'
}

function decodeStrictBase64(raw: string): { buf: Buffer; dataUriMime?: string } {
  let payload = raw.trim()
  let dataUriMime: string | undefined
  if (/^data:/i.test(payload)) {
    const match = /^data:([^,;\s]*)(?:;[^,\s]*)*;base64,(.*)$/is.exec(payload)
    if (!match) {
      throw Error('Invalid dataBase64: unsupported data URI')
    }
    dataUriMime = match[1]?.trim().toLowerCase() || undefined
    payload = match[2]
  }
  payload = payload.replace(/\s+/g, '')
  if (!payload) {
    throw Error('Attachment content cannot be empty')
  }
  if (payload.length % 4 !== 0 || !STRICT_BASE64_RE.test(payload)) {
    throw Error('Invalid dataBase64: malformed base64 payload')
  }
  const buf = Buffer.from(payload, 'base64')
  if (buf.length === 0) {
    throw Error('Attachment content cannot be empty')
  }
  return { buf, dataUriMime }
}

export function stageAttachment(
  input: { name?: string; mimeType?: string; dataBase64?: string; path?: string },
  attachmentsDir: string,
): ChatAttachmentDescriptor {
  fs.mkdirSync(attachmentsDir, { recursive: true, mode: 0o700 })
  const realDir = fs.realpathSync(attachmentsDir)

  let buf: Buffer
  let fallbackName = 'attachment.bin'
  let resolvedMimeHint = input.mimeType || ''
  if (input.dataBase64 !== undefined) {
    if (typeof input.dataBase64 !== 'string') {
      throw Error('Invalid dataBase64: expected base64 string')
    }
    const decoded = decodeStrictBase64(input.dataBase64)
    buf = decoded.buf
    if (!resolvedMimeHint && decoded.dataUriMime) {
      resolvedMimeHint = decoded.dataUriMime
    }
    const trimmedName = typeof input.name === 'string' ? input.name.trim() : ''
    fallbackName = trimmedName || defaultAttachmentName(resolvedMimeHint)
  } else if (typeof input.path === 'string' && input.path.trim().length > 0) {
    const resolvedSrc = path.resolve(input.path)
    const stat = fs.statSync(resolvedSrc)
    if (!stat.isFile()) {
      throw Error('Attachment path must reference a regular file')
    }
    if (stat.size > MAX_ATTACHMENT_BYTES) {
      throw Error(`Attachment exceeds ${MAX_ATTACHMENT_BYTES} byte limit`)
    }
    buf = fs.readFileSync(resolvedSrc)
    const trimmedName = typeof input.name === 'string' ? input.name.trim() : ''
    fallbackName = trimmedName || path.basename(resolvedSrc)
  } else {
    throw Error('Provide name + dataBase64 or path for attachment upload')
  }

  if (buf.length === 0) {
    throw Error('Attachment content cannot be empty')
  }
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    throw Error(`Attachment exceeds ${MAX_ATTACHMENT_BYTES} byte limit`)
  }

  const rawName = sanitizeAttachmentName(fallbackName)
  const id = randomUUID()
  const storedName = `${id}-${rawName}`
  const fullPath = path.resolve(realDir, storedName)
  if (!fullPath.startsWith(realDir + path.sep)) {
    throw Error('Invalid attachment filename')
  }

  fs.writeFileSync(fullPath, buf, { mode: 0o600 })
  const mimeType = guessMimeType(fullPath, resolvedMimeHint)
  const isImage = mimeType.startsWith('image/')

  return {
    id,
    name: rawName,
    storedName,
    path: fullPath,
    mimeType,
    size: buf.length,
    url: `/api/chats-attachments/${encodeURIComponent(storedName)}`,
    isImage,
  }
}

export function resolveStagedAttachment(
  storedNameOrPath: string,
  attachmentsDir: string,
  opts: { allowAbsolute?: boolean } = {},
): { id: string; storedName: string; fullPath: string; mimeType: string; name: string } {
  const value = String(storedNameOrPath || '').trim()
  if (!value) throw Error('Attachment reference cannot be empty')

  const realDir = fs.existsSync(attachmentsDir) ? fs.realpathSync(attachmentsDir) : path.resolve(attachmentsDir)
  const allowAbsolute = opts.allowAbsolute !== false
  let candidate: string

  if (path.isAbsolute(value)) {
    if (!allowAbsolute) {
      throw Error('Attachment path escapes staging directory')
    }
    candidate = path.resolve(value)
  } else {
    if (
      /[\\/]/.test(value) ||
      value === '.' ||
      value === '..' ||
      /%(?:2e|2f|5c)/i.test(value)
    ) {
      throw Error('Attachment path escapes staging directory')
    }
    candidate = path.resolve(realDir, value)
    if (!fs.existsSync(candidate) && UUID_RE.test(value) && fs.existsSync(realDir)) {
      const prefix = `${value.toLowerCase()}-`
      const match = fs.readdirSync(realDir).find((entry) => entry.toLowerCase().startsWith(prefix))
      if (match) {
        candidate = path.resolve(realDir, match)
      }
    }
  }

  if (!candidate.startsWith(realDir + path.sep)) {
    throw Error('Attachment path escapes staging directory')
  }

  if (!fs.existsSync(candidate)) {
    throw Error(`Attachment not found: ${value}`)
  }
  const realFile = fs.realpathSync(candidate)
  if (!realFile.startsWith(realDir + path.sep) || !fs.statSync(realFile).isFile()) {
    throw Error('Attachment path escapes staging directory')
  }

  const storedName = path.basename(realFile)
  const parts = UUID_PREFIX_RE.exec(storedName)
  return {
    id: parts ? parts[1] : storedName,
    storedName,
    fullPath: realFile,
    mimeType: guessMimeType(realFile),
    name: parts ? parts[2] : storedName,
  }
}
