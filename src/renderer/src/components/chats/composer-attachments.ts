import type { ChatAttachmentDescriptor } from '../../../../shared/chats'
import { api } from '../../api'

export type ChatsDraftFile = Pick<ChatAttachmentDescriptor, 'id' | 'name' | 'storedName' | 'mimeType' | 'isImage'> & {
  preview?: string
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i

export function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true
  if (!file.type && IMAGE_EXT_RE.test(file.name)) return true
  return false
}

function inferMimeType(file: File): string {
  if (file.type) return file.type
  const lower = (file.name || '').toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  return 'application/octet-stream'
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'))
    reader.readAsDataURL(file)
  })
}

export async function stageComposerFile(file: File): Promise<ChatsDraftFile> {
  const dataBase64 = await fileToBase64(file)
  const mimeType = inferMimeType(file)
  const ext = mimeType.startsWith('image/') ? mimeType.slice('image/'.length).replace('jpeg', 'jpg') : 'bin'
  const staged = await api.call<ChatAttachmentDescriptor>('chats.attachment-upload', {
    name: file.name || `pasted-image.${ext}`,
    mimeType,
    dataBase64,
  })
  let preview: string | undefined
  if (staged.isImage) {
    const bitmap = await createImageBitmap(file, { resizeWidth: 72, resizeQuality: 'medium' }).catch(() => null)
    if (bitmap) {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 48
      const scale = Math.min(48 / bitmap.width, 48 / bitmap.height)
      const w = bitmap.width * scale
      const h = bitmap.height * scale
      canvas.getContext('2d')?.drawImage(bitmap, (48 - w) / 2, (48 - h) / 2, w, h)
      bitmap.close()
      preview = canvas.toDataURL('image/webp', 0.78)
    }
  }
  return {
    id: staged.id,
    name: staged.name,
    storedName: staged.storedName,
    mimeType: staged.mimeType,
    isImage: staged.isImage,
    preview,
  }
}

export function pastedFiles(data: DataTransfer | null): File[] {
  if (!data) return []
  const out: File[] = []
  const seen = new Set<string>()
  const push = (file: File | null) => {
    if (!file) return
    const key = `${file.name}:${file.size}:${file.type}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(file)
  }
  if (data.files?.length) {
    for (const file of Array.from(data.files)) push(file)
  }
  if (data.items?.length) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file') push(item.getAsFile())
    }
  }
  return out
}

export async function readNativeClipboardImage(): Promise<File | null> {
  try {
    const res = await api.call<{
      ok?: boolean
      image?: { name: string; mimeType: string; dataBase64: string; sizeBytes: number } | null
    }>('chats.clipboard-image', {})
    const image = res?.image
    if (!image?.dataBase64) return null
    const binary = atob(image.dataBase64.replace(/\s+/g, ''))
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    const mimeType = image.mimeType || 'image/png'
    const name = image.name || 'pasted-image.png'
    return new File([bytes], name, { type: mimeType })
  } catch {
    return null
  }
}
