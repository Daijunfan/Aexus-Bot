import { api } from '../../api'

export const READER_INK_KEY = 'aexus.reader.ink.v1'

export type InkStroke = {
  id: string
  color: string
  width: number
  points: Array<[number, number]>
}

export const INK_COLORS = [
  { hex: '#ef4444', en: 'Crimson', zh: '朱红' },
  { hex: '#2563eb', en: 'Cobalt', zh: '钴蓝' },
  { hex: '#16a34a', en: 'Emerald', zh: '翠绿' },
  { hex: '#f59e0b', en: 'Amber', zh: '琥珀' },
] as const

export function readLegacyDocInk(docId: string): Record<number, InkStroke[]> {
  if (!docId) return {}
  try {
    const raw = localStorage.getItem(READER_INK_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, Record<string, InkStroke[]>>
    const entry = parsed?.[docId]
    if (!entry || typeof entry !== 'object') return {}
    const result: Record<number, InkStroke[]> = {}
    for (const [k, v] of Object.entries(entry)) {
      const p = Number(k)
      if (Number.isInteger(p) && p >= 1 && Array.isArray(v) && v.length > 0) {
        result[p] = v.filter((s) => s && Array.isArray(s.points) && s.points.length >= 2)
      }
    }
    return result
  } catch {
    return {}
  }
}

export function clearLegacyDocInk(docId: string): void {
  if (!docId) return
  try {
    const raw = localStorage.getItem(READER_INK_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, Record<string, InkStroke[]>>
    if (!parsed || typeof parsed !== 'object' || !(docId in parsed)) return
    delete parsed[docId]
    if (Object.keys(parsed).length === 0) localStorage.removeItem(READER_INK_KEY)
    else localStorage.setItem(READER_INK_KEY, JSON.stringify(parsed))
  } catch {
    /* ignore storage failures */
  }
}

export function normalizeCoreInk(raw: unknown): Record<number, InkStroke[]> {
  const byPage = (raw as { strokesByPage?: Record<string, unknown[]> } | null)?.strokesByPage
  if (!byPage || typeof byPage !== 'object') return {}
  const result: Record<number, InkStroke[]> = {}
  for (const [k, list] of Object.entries(byPage)) {
    const pageNum = Number(k)
    if (!Number.isInteger(pageNum) || pageNum < 1 || !Array.isArray(list) || !list.length) continue
    const strokes: InkStroke[] = []
    for (const item of list as Array<Record<string, unknown>>) {
      if (!item || !Array.isArray(item.points) || item.points.length < 2) continue
      strokes.push({
        id: String(item.id || `ink_${strokes.length}`),
        color: typeof item.color === 'string' && item.color ? item.color : INK_COLORS[0].hex,
        width: typeof item.width === 'number' && Number.isFinite(item.width) ? item.width : 2.4,
        points: item.points as Array<[number, number]>,
      })
    }
    if (strokes.length) result[pageNum] = strokes
  }
  return result
}

export function strokeToSvgPath(points: Array<[number, number]>): string {
  if (points.length < 2) return ''
  let d = `M ${(points[0][0] * 1000).toFixed(1)} ${(points[0][1] * 1000).toFixed(1)}`
  for (let i = 1; i < points.length; i += 1) {
    const prev = points[i - 1]
    const cur = points[i]
    const mx = ((prev[0] + cur[0]) * 500).toFixed(1)
    const my = ((prev[1] + cur[1]) * 500).toFixed(1)
    d += ` Q ${(prev[0] * 1000).toFixed(1)} ${(prev[1] * 1000).toFixed(1)}, ${mx} ${my}`
  }
  const last = points[points.length - 1]
  d += ` L ${(last[0] * 1000).toFixed(1)} ${(last[1] * 1000).toFixed(1)}`
  return d
}

export type InkPersistenceContext = {
  targetDocId: string
  workspace?: string
  getCurrentDocId: () => string
  callDocMutation: <T>(targetDocId: string, method: string, params: Record<string, unknown>) => Promise<T>
  enqueueAnnotationOp: (op: () => Promise<void>) => void
  setPenStrokes: (next: Record<number, InkStroke[]>) => void
}

export function persistInkStrokeAdd(
  ctx: InkPersistenceContext,
  pageNumber: number,
  stroke: InkStroke,
): void {
  if (!ctx.targetDocId) return
  ctx.enqueueAnnotationOp(async () => {
    try {
      const res = await ctx.callDocMutation(ctx.targetDocId, 'document.ink.add', {
        page: pageNumber,
        strokeId: stroke.id,
        color: stroke.color,
        width: stroke.width,
        points: stroke.points,
      })
      if (ctx.getCurrentDocId() === ctx.targetDocId) {
        ctx.setPenStrokes(normalizeCoreInk(res))
      }
    } catch {
      const fresh = await api
        .call('reader.call', {
          workspace: ctx.workspace,
          method: 'document.ink.list',
          params: { id: ctx.targetDocId },
        })
        .catch(() => null)
      if (fresh && ctx.getCurrentDocId() === ctx.targetDocId) {
        ctx.setPenStrokes(normalizeCoreInk(fresh))
      }
    }
  })
}

export function persistInkStrokeRemove(
  ctx: InkPersistenceContext,
  params: { strokeId?: string; page?: number },
): void {
  if (!ctx.targetDocId) return
  ctx.enqueueAnnotationOp(async () => {
    try {
      const res = await ctx.callDocMutation(ctx.targetDocId, 'document.ink.remove', params)
      if (ctx.getCurrentDocId() === ctx.targetDocId) {
        ctx.setPenStrokes(normalizeCoreInk(res))
      }
    } catch {
      const fresh = await api
        .call('reader.call', {
          workspace: ctx.workspace,
          method: 'document.ink.list',
          params: { id: ctx.targetDocId },
        })
        .catch(() => null)
      if (fresh && ctx.getCurrentDocId() === ctx.targetDocId) {
        ctx.setPenStrokes(normalizeCoreInk(fresh))
      }
    }
  })
}
