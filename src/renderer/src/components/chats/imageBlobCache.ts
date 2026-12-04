import { api } from '../../api'

export const MAX_ENTRIES = 64

const STORED_ATTACHMENT_RE = /^\/api\/chats-attachments\/([^/?#]+)(?:\?.*)?$/

type CacheEntry = {
  key: string
  blobUrl: string
  refs: number
  pendingRevoke: boolean
  revokeTimer: number | null
}

const cache = new Map<string, CacheEntry>()
const urlToKey = new Map<string, string>()
const inFlight = new Map<string, Promise<string>>()
const decodedUrls = new Set<string>()
const EVICT_REVOKE_GRACE_MS = 4000

export function extractStoredAttachmentName(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const match = STORED_ATTACHMENT_RE.exec(trimmed)
  if (!match) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function normalizeStoredImageKey(keyOrUrl: string): string {
  const trimmed = keyOrUrl.trim()
  return extractStoredAttachmentName(trimmed) ?? trimmed
}

export function resolveWebAttachmentUrl(storedName: string): string {
  const client = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('aexus-bot-client') || '' : ''
  return `/api/chats-attachments/${encodeURIComponent(storedName)}?client=${encodeURIComponent(client)}`
}

function touchEntry(entry: CacheEntry): void {
  if (cache.get(entry.key) === entry) {
    cache.delete(entry.key)
    cache.set(entry.key, entry)
  }
  if (entry.revokeTimer !== null) {
    window.clearTimeout(entry.revokeTimer)
    entry.revokeTimer = null
  }
  entry.pendingRevoke = false
}

function scheduleSafeRevoke(entry: CacheEntry): void {
  if (entry.refs > 0) {
    entry.pendingRevoke = true
    return
  }
  if (entry.revokeTimer !== null) return
  entry.revokeTimer = window.setTimeout(() => {
    entry.revokeTimer = null
    // Never revoke if re-retained or still live in the LRU cache.
    if (entry.refs > 0 || cache.get(entry.key) === entry) return
    if (urlToKey.get(entry.blobUrl) === entry.key) {
      urlToKey.delete(entry.blobUrl)
    }
    decodedUrls.delete(entry.blobUrl)
    try {
      URL.revokeObjectURL(entry.blobUrl)
    } catch {
      // Ignore already-revoked object URLs.
    }
  }, EVICT_REVOKE_GRACE_MS)
}

function evictIfNeeded(): void {
  if (cache.size <= MAX_ENTRIES) return
  for (const [key, entry] of cache) {
    if (cache.size <= MAX_ENTRIES) break
    if (entry.refs > 0) {
      // Active URL (live preview, markdown figure, or open lightbox) — mark for deferred cleanup only.
      entry.pendingRevoke = true
      continue
    }
    cache.delete(key)
    scheduleSafeRevoke(entry)
  }
}

/**
 * Synchronous lookup so transitioning from ImageGenLiveCard -> WebAiMarkdown renders on frame 0
 * with ZERO "Loading image..." skeleton flash.
 */
export function getCachedImageBlobUrl(keyOrUrl: string): string | null {
  const key = normalizeStoredImageKey(keyOrUrl)
  if (!key) return null
  if (api.mode === 'web') {
    return resolveWebAttachmentUrl(key)
  }
  const entry = cache.get(key)
  if (!entry) return null
  touchEntry(entry)
  return entry.blobUrl
}

/**
 * Pin a cached blob URL (by storedName, attachment URL, or blob: URL) while rendered or open in Lightbox.
 * Returns a release function. Safe to call even for external/non-cached URLs.
 */
export function retainImageBlobUrl(keyOrUrlOrBlob: string): () => void {
  const trimmed = keyOrUrlOrBlob.trim()
  if (!trimmed) return () => {}
  const resolvedKey = trimmed.startsWith('blob:') ? urlToKey.get(trimmed) : normalizeStoredImageKey(trimmed)
  if (!resolvedKey) return () => {}
  const entry = cache.get(resolvedKey)
  if (!entry) return () => {}
  entry.refs += 1
  if (entry.revokeTimer !== null) {
    window.clearTimeout(entry.revokeTimer)
    entry.revokeTimer = null
  }
  let released = false
  return () => {
    if (released) return
    released = true
    entry.refs = Math.max(0, entry.refs - 1)
    if (entry.refs === 0 && (entry.pendingRevoke || cache.get(entry.key) !== entry)) {
      if (cache.size > MAX_ENTRIES && cache.get(entry.key) === entry) {
        cache.delete(entry.key)
      }
      if (cache.get(entry.key) !== entry) {
        scheduleSafeRevoke(entry)
      }
    }
  }
}

export function invalidateCachedImageBlob(keyOrUrl: string): void {
  const key = normalizeStoredImageKey(keyOrUrl)
  if (!key) return
  inFlight.delete(key)
  const entry = cache.get(key)
  if (!entry) return
  cache.delete(key)
  scheduleSafeRevoke(entry)
}

export function markImageDecoded(src: string): void {
  if (src) decodedUrls.add(src)
}

export function isImagePredecoded(src: string): boolean {
  return Boolean(src && decodedUrls.has(src))
}

/**
 * Pre-decode an image offscreen before swapping `src` so partial progressive frames
 * and live -> markdown transitions never flash blank or tear mid-paint.
 */
export async function predecodeImage(src: string): Promise<string> {
  if (!src) return src
  if (decodedUrls.has(src)) return src
  if (typeof Image === 'undefined') {
    decodedUrls.add(src)
    return src
  }
  const img = new Image()
  img.decoding = 'async'
  img.src = src
  try {
    if (typeof img.decode === 'function') {
      await img.decode()
    } else if (!img.complete) {
      await new Promise<void>((resolve) => {
        img.onload = () => resolve()
        img.onerror = () => resolve()
      })
    }
    decodedUrls.add(src)
  } catch {
    // Allow native <img> rendering to proceed even if Image.decode rejects.
  }
  return src
}

/**
 * Load a stored attachment image into the shared LRU blob URL cache with in-flight deduplication.
 */
export function loadStoredImageBlobUrl(keyOrUrl: string): Promise<string> {
  const key = normalizeStoredImageKey(keyOrUrl)
  if (!key) return Promise.reject(new Error('Empty attachment name'))
  if (api.mode === 'web') {
    return Promise.resolve(resolveWebAttachmentUrl(key))
  }
  const existing = cache.get(key)
  if (existing) {
    touchEntry(existing)
    return Promise.resolve(existing.blobUrl)
  }
  const pending = inFlight.get(key)
  if (pending) return pending

  const request = api
    .call<{ ok?: boolean; mimeType?: string; dataBase64?: string }>('chats.attachment-read-stored', {
      storedName: key,
    })
    .then((res) => {
      if (!res?.dataBase64) throw new Error('Empty image data')
      const binary = atob(res.dataBase64.replace(/\s+/g, ''))
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: res.mimeType || 'image/png' }))
      const entry: CacheEntry = {
        key,
        blobUrl,
        refs: 0,
        pendingRevoke: false,
        revokeTimer: null,
      }
      cache.set(key, entry)
      urlToKey.set(blobUrl, key)
      evictIfNeeded()
      return blobUrl
    })
    .finally(() => {
      if (inFlight.get(key) === request) {
        inFlight.delete(key)
      }
    })

  inFlight.set(key, request)
  return request
}
