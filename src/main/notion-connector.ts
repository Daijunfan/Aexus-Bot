import fs from 'node:fs'
import path from 'node:path'
import { APP_HOME } from '../shared/protocol'
import type { VisualCardBlock, VisualCardMetric } from '../shared/visual-cards'
import { atomicJson, readJson } from './atomic-file'
import { requireAppAdministrator } from './authorization'
import { clearCredentialCache } from './bot-bridge/credentials'
import { decryptSecret, encryptSecret } from './secret-box'

type NotionConfigRecord = {
  version: 1
  workspaceName?: string
  apiBase: string
  secret?: string
  updatedAt: number
}

const DEFAULT_API_BASE = 'https://api.notion.com/v1'
const configPath = () => path.join(APP_HOME, 'integrations', 'notion.json')

function readConfig(): NotionConfigRecord {
  return readJson<NotionConfigRecord>(
    configPath(),
    () => ({ version: 1, apiBase: DEFAULT_API_BASE, updatedAt: 0 }),
    (v) => (v as NotionConfigRecord)?.version === 1,
  )
}

function saveConfig(record: NotionConfigRecord): void {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true, mode: 0o700 })
  atomicJson(configPath(), record, true)
  try {
    fs.chmodSync(configPath(), 0o600)
  } catch {}
  clearCredentialCache()
}

export function notionConfig(args: {
  token?: string
  workspaceName?: string
  apiBase?: string
  clear?: boolean
} = {}) {
  requireAppAdministrator()
  const current = readConfig()
  const mutating = args.token !== undefined || args.workspaceName !== undefined || args.apiBase !== undefined || !!args.clear
  if (!mutating) {
    return {
      configured: Boolean(current.secret),
      workspaceName: current.workspaceName ?? null,
      apiBase: current.apiBase || DEFAULT_API_BASE,
      updatedAt: current.updatedAt || null,
    }
  }
  if (args.clear) {
    const cleared: NotionConfigRecord = {
      version: 1,
      apiBase: DEFAULT_API_BASE,
      updatedAt: Date.now(),
    }
    saveConfig(cleared)
    return { configured: false, workspaceName: null, apiBase: cleared.apiBase, updatedAt: cleared.updatedAt }
  }
  let apiBase = current.apiBase || DEFAULT_API_BASE
  if (args.apiBase !== undefined) {
    const trimmed = args.apiBase.trim().replace(/\/+$/, '')
    if (!/^https?:\/\/.+/.test(trimmed)) throw Error('Notion apiBase must be a valid http(s) URL')
    apiBase = trimmed
  }
  const next: NotionConfigRecord = {
    version: 1,
    workspaceName: args.workspaceName !== undefined ? args.workspaceName.trim() || undefined : current.workspaceName,
    apiBase,
    secret: args.token !== undefined ? encryptSecret(args.token.trim()) : current.secret,
    updatedAt: Date.now(),
  }
  saveConfig(next)
  return {
    configured: Boolean(next.secret),
    workspaceName: next.workspaceName ?? null,
    apiBase: next.apiBase,
    updatedAt: next.updatedAt,
  }
}

function richTextToPlain(items: unknown): string {
  if (!Array.isArray(items)) return ''
  return items
    .map((entry: any) => (typeof entry?.plain_text === 'string' ? entry.plain_text : entry?.text?.content ?? ''))
    .join('')
}

function extractNotionTitle(page: any): string {
  const props = page?.properties ?? {}
  for (const prop of Object.values<any>(props)) {
    if (prop?.type === 'title') {
      const text = richTextToPlain(prop.title)
      if (text.trim()) return text.trim()
    }
  }
  if (Array.isArray(page?.title)) {
    const text = richTextToPlain(page.title)
    if (text.trim()) return text.trim()
  }
  return typeof page?.id === 'string' ? `Notion Page ${page.id.slice(0, 8)}` : 'External Notion Page'
}

function extractNotionMetrics(page: any): VisualCardMetric[] {
  const metrics: VisualCardMetric[] = []
  const props = page?.properties ?? {}
  for (const [name, prop] of Object.entries<any>(props)) {
    if (metrics.length >= 4 || !prop || prop.type === 'title') continue
    if (prop.type === 'select' && prop.select?.name) metrics.push({ label: name, value: String(prop.select.name), tone: 'accent' })
    else if (prop.type === 'status' && prop.status?.name) metrics.push({ label: name, value: String(prop.status.name), tone: 'good' })
    else if (prop.type === 'number' && typeof prop.number === 'number') metrics.push({ label: name, value: String(prop.number) })
    else if (prop.type === 'date' && prop.date?.start) metrics.push({ label: name, value: String(prop.date.start) })
    else if (prop.type === 'multi_select' && Array.isArray(prop.multi_select) && prop.multi_select.length) {
      metrics.push({ label: name, value: prop.multi_select.slice(0, 3).map((x: any) => x.name).join(' · ') })
    }
  }
  return metrics
}

function mapNotionBlocks(rawBlocks: any[], maxBlocks: number): VisualCardBlock[] {
  const out: VisualCardBlock[] = []
  let pendingChecklist: Array<{ text: string; checked: boolean }> = []
  const flushChecklist = () => {
    if (pendingChecklist.length) {
      out.push({ kind: 'checklist', items: pendingChecklist })
      pendingChecklist = []
    }
  }
  for (const block of rawBlocks.slice(0, maxBlocks)) {
    const type = block?.type
    const body = type ? block[type] : undefined
    if (!body) continue
    if (type === 'to_do') {
      const text = richTextToPlain(body.rich_text).trim()
      if (text) pendingChecklist.push({ text, checked: Boolean(body.checked) })
      continue
    }
    flushChecklist()
    if (type === 'heading_1' || type === 'heading_2' || type === 'heading_3') {
      const text = richTextToPlain(body.rich_text).trim()
      if (text) out.push({ kind: 'heading', level: Number(type.slice(-1)) as 1 | 2 | 3, text })
    } else if (type === 'paragraph' || type === 'bulleted_list_item' || type === 'numbered_list_item') {
      const text = richTextToPlain(body.rich_text).trim()
      if (text) out.push({ kind: 'paragraph', text: type === 'paragraph' ? text : `• ${text}` })
    } else if (type === 'callout') {
      const text = richTextToPlain(body.rich_text).trim()
      if (text) out.push({ kind: 'callout', icon: body.icon?.emoji ?? '💡', tone: 'accent', text })
    } else if (type === 'quote') {
      const text = richTextToPlain(body.rich_text).trim()
      if (text) out.push({ kind: 'quote', text })
    } else if (type === 'code') {
      const code = richTextToPlain(body.rich_text)
      if (code.trim()) out.push({ kind: 'code', language: body.language || 'text', code: code.slice(0, 1200) })
    }
  }
  flushChecklist()
  return out
}

export async function notionFetchPage(args: { pageId: string; maxBlocks?: number }) {
  const config = readConfig()
  if (!config.secret) {
    throw Object.assign(
      Error('External Notion is not configured yet. Ask the user to set an integration token via notion.config.'),
      { code: 'NOTION_NOT_CONFIGURED' },
    )
  }
  const token = decryptSecret(config.secret)
  const pageId = args.pageId.trim()
  const maxBlocks = Math.min(60, Math.max(1, Number(args.maxBlocks ?? 25)))
  const base = (config.apiBase || DEFAULT_API_BASE).replace(/\/+$/, '')
  const headers = {
    Authorization: `Bearer ${token}`,
    'Notion-Version': '2022-06-28',
    'Content-Type': 'application/json',
  }
  const pageRes = await fetch(`${base}/pages/${encodeURIComponent(pageId)}`, { headers })
  if (!pageRes.ok) {
    const detail = await pageRes.text().catch(() => '')
    throw Error(`External Notion fetch failed (${pageRes.status}): ${detail.slice(0, 240)}`)
  }
  const page = await pageRes.json()
  const blocksRes = await fetch(`${base}/blocks/${encodeURIComponent(pageId)}/children?page_size=${maxBlocks}`, { headers })
  const blocksJson = blocksRes.ok ? await blocksRes.json().catch(() => ({ results: [] })) : { results: [] }
  const blocks = mapNotionBlocks(Array.isArray(blocksJson?.results) ? blocksJson.results : [], maxBlocks)
  const title = extractNotionTitle(page)
  const icon = page?.icon?.type === 'emoji' ? String(page.icon.emoji) : '📄'
  const url = typeof page?.url === 'string' && /^https?:\/\//.test(page.url) ? page.url : `https://www.notion.so/${pageId.replace(/-/g, '')}`
  const metrics = extractNotionMetrics(page)
  return {
    source: 'external-notion' as const,
    pageId: String(page?.id ?? pageId),
    title,
    icon,
    url,
    workspaceName: config.workspaceName ?? 'External Notion',
    lastEditedTime: page?.last_edited_time ?? null,
    metrics,
    blocks,
    blockCount: blocks.length,
  }
}
