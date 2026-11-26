import crypto from 'node:crypto'
import { CHANNEL_PLATFORM_NAMES } from '../shared/channels'
import type { MessageVisualCard, VisualCardBlock, VisualCardJumpTarget, VisualCardMetric } from '../shared/visual-cards'
import { authorize } from './authorization'
import { getChannelPost } from './channels'
import { readerCall } from './library-reader'
import { notebookCall } from './mission-notebook'
import { notionFetchPage } from './notion-connector'
import { captureChannelPost, deliverVisualToConversation, renderRichCardHtml, renderVisualPng } from './visual-capture'

function extractInlineText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part: any) => {
      if (typeof part === 'string') return part
      if (typeof part?.text === 'string') return part.text
      if (part?.type === 'link' && Array.isArray(part?.content)) return extractInlineText(part.content)
      return ''
    })
    .join('')
}

function mapNotebookBlocks(blocks: any[], maxBlocks: number): VisualCardBlock[] {
  const out: VisualCardBlock[] = []
  let pendingChecklist: Array<{ text: string; checked: boolean }> = []
  const flushChecklist = () => {
    if (pendingChecklist.length) {
      out.push({ kind: 'checklist', items: pendingChecklist })
      pendingChecklist = []
    }
  }
  const visit = (list: any[]) => {
    for (const block of list) {
      if (out.length >= maxBlocks) return
      const type = String(block?.type ?? 'paragraph')
      const text = extractInlineText(block?.content).trim()
      if (type === 'checkListItem') {
        if (text) pendingChecklist.push({ text, checked: Boolean(block?.props?.checked) })
        continue
      }
      flushChecklist()
      if (type === 'heading') {
        const level = Math.min(3, Math.max(1, Number(block?.props?.level ?? 2))) as 1 | 2 | 3
        if (text) out.push({ kind: 'heading', level, text })
      } else if (type === 'callout') {
        if (text) out.push({ kind: 'callout', icon: block?.props?.emoji || block?.props?.icon || '💡', tone: 'accent', text })
      } else if (type === 'codeBlock') {
        if (text) out.push({ kind: 'code', language: block?.props?.language || 'text', code: text.slice(0, 1200) })
      } else if (type === 'mermaid' && block?.props?.code) {
        out.push({ kind: 'code', language: 'mermaid', code: String(block.props.code).slice(0, 1200) })
      } else if (type === 'equation' && block?.props?.expression) {
        out.push({ kind: 'code', language: 'latex', code: String(block.props.expression).slice(0, 600) })
      } else if (type === 'bookmark' && (block?.props?.title || block?.props?.url)) {
        out.push({ kind: 'callout', icon: '🔖', tone: 'info', text: [block.props.title, block.props.url].filter(Boolean).join(' · ') })
      } else if (type === 'quote') {
        if (text) out.push({ kind: 'quote', text })
      } else if (type === 'table' && Array.isArray(block?.content?.rows)) {
        const rawRows = block.content.rows as any[]
        if (rawRows.length) {
          const toCells = (row: any) => (Array.isArray(row?.cells) ? row.cells : []).map((cell: any) => extractInlineText(cell?.content ?? cell).trim())
          const columns = toCells(rawRows[0]).map((c: string, i: number) => c || `Col ${i + 1}`)
          const rows = rawRows.slice(1, 10).map(toCells)
          out.push({ kind: 'table', columns, rows })
        }
      } else if (type === 'bulletListItem' || type === 'numberedListItem' || type === 'toggleListItem') {
        if (text) out.push({ kind: 'paragraph', text: `• ${text}` })
      } else if (text) {
        out.push({ kind: 'paragraph', text })
      }
      if (Array.isArray(block?.children) && block.children.length) visit(block.children)
    }
  }
  visit(Array.isArray(blocks) ? blocks : [])
  flushChecklist()
  return out
}

export async function buildNotebookVisualCard(args: {
  pageId: string
  source?: 'mission-notebook' | 'external-notion'
  blockId?: string
  includeSnapshot?: boolean
  maxBlocks?: number
  theme?: 'light' | 'dark'
  sendTo?: { conversation: string; text?: string; clientMessageId?: string; includeCard?: boolean }
}) {
  authorize('visual.notebook-card', args)
  const source = args.source ?? 'mission-notebook'
  const theme = args.theme === 'dark' ? 'dark' : 'light'
  const maxBlocks = Math.min(60, Math.max(1, Number(args.maxBlocks ?? 18)))

  let card: MessageVisualCard
  if (source === 'external-notion') {
    const ext = await notionFetchPage({ pageId: args.pageId, maxBlocks })
    const jump: VisualCardJumpTarget = { kind: 'external-notion', url: ext.url, pageId: ext.pageId, label: '在 Notion 中打开' }
    card = {
      id: 'vc_' + crypto.randomUUID(),
      kind: 'notebook-page',
      title: ext.title,
      subtitle: `${ext.workspaceName} · 外部 Notion 页面`,
      icon: ext.icon,
      badge: 'Notion',
      badgeTone: 'accent',
      coverGradient: 'linear-gradient(135deg, #4f46e5 0%, #7c3aed 55%, #ec4899 100%)',
      summary: ext.blocks.find((b) => b.kind === 'paragraph')?.kind === 'paragraph'
        ? (ext.blocks.find((b) => b.kind === 'paragraph') as { text: string }).text.slice(0, 180)
        : undefined,
      metrics: ext.metrics,
      blocks: ext.blocks,
      jump,
      source: { provider: 'external-notion', refId: ext.pageId, capturedAt: Date.now() },
      expandable: ext.blocks.length > 3,
      createdAt: Date.now(),
    }
  } else {
    // Enforces per-page Mission Notebook read ACL automatically!
    const raw = (await notebookCall('page.get', { pageId: args.pageId })) as any
    const page = raw?.page ?? raw
    if (!page || typeof page !== 'object') throw Error('Mission Notebook page not found: ' + args.pageId)
    const blocks = mapNotebookBlocks(page.blocks ?? page.content ?? [], maxBlocks)
    const metrics: VisualCardMetric[] = []
    const propBag = page.properties && typeof page.properties === 'object' ? page.properties : page.values && typeof page.values === 'object' ? page.values : null
    if (propBag) {
      for (const [k, v] of Object.entries(propBag)) {
        if (metrics.length >= 4 || v === null || v === undefined || v === '') continue
        const formatted = Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v)
        metrics.push({ label: k, value: formatted.slice(0, 40) })
      }
    }
    if (!metrics.length) {
      metrics.push({ label: '内容块', value: String(blocks.length), tone: 'accent' })
      if (page.kind) metrics.push({ label: '类型', value: String(page.kind) })
      else if (page.database) metrics.push({ label: '类型', value: 'Database' })
    }
    // Include compact preview table if this page hosts or embeds a database
    const dbCols = page.database?.columns ?? page.database?.properties
    if (Array.isArray(dbCols) && Array.isArray(page.database?.rows) && blocks.length < maxBlocks) {
      const cols = dbCols.slice(0, 4)
      const colNames = cols.map((c: any) => String(c.name || c.id))
      const rows = page.database.rows.slice(0, 6).map((row: any) =>
        cols.map((c: any) => {
          const val = row?.cells?.[c.id] ?? row?.values?.[c.id] ?? ''
          return Array.isArray(val) ? val.join(', ') : String(val ?? '')
        }),
      )
      blocks.push({ kind: 'table', columns: colNames, rows })
    }
    const jump: VisualCardJumpTarget = {
      kind: 'notebook-page',
      pageId: String(page.id ?? args.pageId),
      ...(args.blockId ? { blockId: args.blockId } : {}),
      label: '打开 Mission 页面',
    }
    const firstPara = blocks.find((b) => b.kind === 'paragraph') as { kind: 'paragraph'; text: string } | undefined
    card = {
      id: 'vc_' + crypto.randomUUID(),
      kind: 'notebook-page',
      title: String(page.title || 'Untitled Page'),
      subtitle: 'Mission Notebook · 内置超级笔记本',
      icon: typeof page.icon === 'string' && page.icon ? page.icon : '📘',
      badge: 'Mission 页面',
      badgeTone: 'accent',
      coverGradient: page.cover || 'linear-gradient(135deg, #4338ca 0%, #6366f1 55%, #0ea5e9 100%)',
      summary: firstPara?.text?.slice(0, 180),
      metrics,
      blocks,
      tags: Array.isArray(page.tags) ? page.tags.slice(0, 6).map(String) : undefined,
      jump,
      source: { provider: 'mission-notebook', refId: String(page.id ?? args.pageId), capturedAt: Date.now() },
      expandable: blocks.length > 3,
      createdAt: Date.now(),
    }
  }

  let pngBuffer: Buffer | undefined
  if (args.includeSnapshot) {
    const html = renderRichCardHtml(card, theme)
    const rendered = await renderVisualPng(
      html,
      {
        title: card.title,
        subtitle: card.subtitle,
        badge: card.badge,
        theme,
        width: 780,
        lines: (card.blocks ?? []).map((b) => ('text' in b ? b.text : b.kind === 'code' ? b.code : b.kind)),
      },
      { width: 780, maxHeight: 2400, theme },
    )
    pngBuffer = rendered.png
    card.images = [{ width: rendered.width, height: rendered.height, caption: card.title, jump: card.jump }]
  }

  let delivered: { conversation: string; messageId: string; cardId?: string } | undefined
  if (args.sendTo) {
    delivered = await deliverVisualToConversation(args.sendTo.conversation, {
      text: args.sendTo.text ?? '',
      pngBuffers: pngBuffer ? [{ name: `notebook-${args.pageId.slice(0, 10)}.png`, buffer: pngBuffer }] : undefined,
      visualCards: [card],
      clientMessageId: args.sendTo.clientMessageId,
    })
  }

  return { card, ...(delivered ? { delivered } : {}), hasSnapshot: Boolean(pngBuffer) }
}

export async function buildReaderVisualCard(args: {
  documentId: string
  studySetId?: string
  page?: number
  includeMindmap?: boolean
  includeFsrs?: boolean
  includeSnapshot?: boolean
  theme?: 'light' | 'dark'
  sendTo?: { conversation: string; text?: string; clientMessageId?: string; includeCard?: boolean }
}) {
  authorize('visual.reader-card', args)
  const theme = args.theme === 'dark' ? 'dark' : 'light'

  // Enforces reader.access ACL automatically via readerCall!
  const docRes = (await readerCall('document.get', { id: args.documentId })) as any
  const doc = docRes?.document ?? docRes
  if (!doc || typeof doc !== 'object') throw Error('Study Reader document not found: ' + args.documentId)

  let pageText = ''
  try {
    const cRes = (await readerCall('document.content', {
      id: args.documentId,
      ...(args.page ? { page: args.page } : { section: 0 }),
    })) as any
    pageText = String(cRes?.plainText ?? cRes?.text ?? cRes?.content ?? '').trim()
  } catch {}

  let resolvedStudySetId = args.studySetId
  if (!resolvedStudySetId) {
    try {
      const listRes = (await readerCall('study.list', {})) as any
      const sets = Array.isArray(listRes?.sets) ? listRes.sets : Array.isArray(listRes?.studySets) ? listRes.studySets : []
      const match = sets.find((s: any) => Array.isArray(s.documentIds) && s.documentIds.includes(args.documentId))
      if (match?.id) resolvedStudySetId = String(match.id)
    } catch {}
  }

  let notes: any[] = []
  if (resolvedStudySetId) {
    try {
      const nRes = (await readerCall('study.cards.query', { setId: resolvedStudySetId, documentId: args.documentId })) as any
      notes = Array.isArray(nRes?.cards) ? nRes.cards : Array.isArray(nRes?.items) ? nRes.items : Array.isArray(nRes) ? nRes : []
    } catch {}
  }

  let mindmapNodes: string[] = []
  if (args.includeMindmap !== false && resolvedStudySetId) {
    try {
      const mRes = (await readerCall('study.mindmap.query', { setId: resolvedStudySetId, limit: 10 })) as any
      const nodes = Array.isArray(mRes?.topics) ? mRes.topics : Array.isArray(mRes?.nodes) ? mRes.nodes : Array.isArray(mRes?.items) ? mRes.items : []
      mindmapNodes = nodes.slice(0, 8).map((n: any) => String(n.title || n.text || n.label || '')).filter(Boolean)
    } catch {}
  }

  let dueCards = 0
  let totalCards = 0
  if (args.includeFsrs !== false && resolvedStudySetId) {
    try {
      const qRes = (await readerCall('study.review.queue', { setId: resolvedStudySetId })) as any
      dueCards = Array.isArray(qRes?.dueCardIds) ? qRes.dueCardIds.length : Number(qRes?.dueCount ?? 0)
      totalCards = Number(qRes?.totalEnrolled ?? qRes?.totalCards ?? dueCards)
    } catch {}
  }

  const blocks: VisualCardBlock[] = []
  for (const note of notes.slice(0, 6)) {
    const excerpt = String(note.excerpt || note.quote || note.text || '').trim()
    const comment = String(note.note || note.comment || '').trim()
    if (excerpt || comment) {
      blocks.push({
        kind: 'quote',
        text: (excerpt || comment).slice(0, 320),
        note: excerpt && comment ? comment.slice(0, 200) : undefined,
        meta: note.page ? `P.${note.page}` : undefined,
      })
    }
  }
  if (!blocks.length && pageText) {
    blocks.push({ kind: 'paragraph', text: pageText.slice(0, 480) })
  }
  if (mindmapNodes.length) {
    blocks.push({
      kind: 'callout',
      icon: '🧠',
      tone: 'accent',
      text: `脑图核心分支：${mindmapNodes.join(' · ')}`,
    })
  }

  const metrics: VisualCardMetric[] = [
    ...(args.page ? [{ label: '定位页码', value: `第 ${args.page} 页`, tone: 'accent' as const }] : []),
    { label: '划线批注', value: `${notes.length} 条`, tone: notes.length ? 'good' : 'neutral' },
    ...(totalCards ? [{ label: 'FSRS 闪卡', value: `${dueCards}/${totalCards} 待复习`, tone: dueCards ? 'warn' as const : 'good' as const }] : []),
  ]

  const jump: VisualCardJumpTarget = {
    kind: 'reader-document',
    documentId: String(doc.id ?? args.documentId),
    ...(args.page ? { page: args.page } : {}),
    ...(resolvedStudySetId ? { studySetId: resolvedStudySetId } : {}),
    label: args.page ? `跳转第 ${args.page} 页精读` : '在 Study Reader 中打开',
  }

  const card: MessageVisualCard = {
    id: 'vc_' + crypto.randomUUID(),
    kind: 'reader-excerpt',
    title: String(doc.title || doc.name || 'Study Document'),
    subtitle: `Study Reader · 文献精读摘录${args.page ? ` · P.${args.page}` : ''}`,
    icon: '📖',
    badge: String(doc.format || doc.kind || 'DOC').toUpperCase(),
    badgeTone: 'accent',
    coverGradient: 'linear-gradient(135deg, #0f766e 0%, #0284c7 60%, #6366f1 100%)',
    summary: pageText ? pageText.slice(0, 180) : notes.length ? `包含 ${notes.length} 条高亮划线与页边批注` : undefined,
    metrics,
    blocks,
    jump,
    source: { provider: 'study-reader', refId: String(doc.id ?? args.documentId), capturedAt: Date.now() },
    expandable: blocks.length > 2,
    createdAt: Date.now(),
  }

  let pngBuffer: Buffer | undefined
  if (args.includeSnapshot !== false) {
    const html = renderRichCardHtml(card, theme)
    const rendered = await renderVisualPng(
      html,
      {
        title: card.title,
        subtitle: card.subtitle,
        badge: card.badge,
        theme,
        width: 780,
        lines: [
          ...metrics.map((m) => `${m.label}: ${m.value}`),
          '',
          ...blocks.map((b) => ('text' in b ? b.text : '')),
        ],
      },
      { width: 780, maxHeight: 2200, theme },
    )
    pngBuffer = rendered.png
    card.images = [{ width: rendered.width, height: rendered.height, caption: card.title, jump }]
  }

  let delivered: { conversation: string; messageId: string; cardId?: string } | undefined
  if (args.sendTo) {
    delivered = await deliverVisualToConversation(args.sendTo.conversation, {
      text: args.sendTo.text ?? '',
      pngBuffers: pngBuffer ? [{ name: `reader-${args.documentId.slice(0, 10)}.png`, buffer: pngBuffer }] : undefined,
      visualCards: [card],
      clientMessageId: args.sendTo.clientMessageId,
    })
  }

  return { card, ...(delivered ? { delivered } : {}), hasSnapshot: Boolean(pngBuffer) }
}

export async function buildBoardVisualCard(args: {
  title: string
  kind?: 'data-board' | 'channel-snapshot' | 'team-radar'
  subtitle?: string
  summary?: string
  badge?: string
  badgeTone?: 'neutral' | 'accent' | 'good' | 'warn' | 'bad'
  postIds?: string[]
  metrics?: VisualCardMetric[]
  blocks?: VisualCardBlock[]
  tags?: string[]
  includeSnapshot?: boolean
  theme?: 'light' | 'dark'
  sendTo?: { conversation: string; text?: string; clientMessageId?: string; includeCard?: boolean }
}) {
  authorize('visual.board-card', args)
  const theme = args.theme === 'dark' ? 'dark' : 'light'
  const blocks: VisualCardBlock[] = Array.isArray(args.blocks) ? [...args.blocks] : []
  let jump: VisualCardJumpTarget | undefined
  const pngBuffers: Array<{ name: string; buffer: Buffer }> = []
  const imageRefs: NonNullable<MessageVisualCard['images']> = []

  // Multi-post side-by-side comparison mode (enforces channel.access on every post!)
  if (args.postIds?.length) {
    const posts = args.postIds.map((id) => getChannelPost(id))
    jump = { kind: 'channel-post', channelId: posts[0].channelId, postId: posts[0].id, label: '查看源频道动态' }
    blocks.unshift({
      kind: 'table',
      columns: ['平台', '作者', '要点摘要'],
      rows: posts.map((p) => [
        CHANNEL_PLATFORM_NAMES[p.plugin as keyof typeof CHANNEL_PLATFORM_NAMES] ?? p.plugin,
        p.authorName || p.sourceName,
        (p.title || p.body || '').replace(/\s+/g, ' ').slice(0, 80),
      ]),
    })
    if (args.includeSnapshot !== false) {
      const cap = await captureChannelPost({ postIds: args.postIds, view: 'board', theme })
      const fs = await import('node:fs')
      if (fs.existsSync(cap.filePath)) {
        pngBuffers.push({ name: `compare-${posts.length}-posts.png`, buffer: fs.readFileSync(cap.filePath) })
        imageRefs.push({ captureId: cap.captureId, width: cap.width, height: cap.height, caption: args.title, jump })
      }
    }
  }

  const card: MessageVisualCard = {
    id: 'vc_' + crypto.randomUUID(),
    kind: args.kind ?? (args.postIds?.length ? 'channel-snapshot' : 'data-board'),
    title: args.title.trim(),
    subtitle: args.subtitle?.trim(),
    badge: args.badge?.trim() || (args.postIds?.length ? `${args.postIds.length} 源对比` : '可视化卡片'),
    badgeTone: args.badgeTone ?? 'accent',
    summary: args.summary?.trim(),
    metrics: args.metrics,
    blocks,
    tags: args.tags,
    ...(imageRefs.length ? { images: imageRefs } : {}),
    ...(jump ? { jump } : {}),
    source: { provider: args.postIds?.length ? 'channel' : 'radar', capturedAt: Date.now() },
    expandable: blocks.length > 3,
    createdAt: Date.now(),
  }

  if (args.includeSnapshot && !pngBuffers.length) {
    const html = renderRichCardHtml(card, theme)
    const rendered = await renderVisualPng(
      html,
      {
        title: card.title,
        subtitle: card.subtitle,
        badge: card.badge,
        theme,
        width: 820,
        lines: [
          ...(card.summary ? [card.summary] : []),
          ...(card.metrics ?? []).map((m) => `${m.label}: ${m.value}`),
        ],
      },
      { width: 820, maxHeight: 2400, theme },
    )
    pngBuffers.push({ name: `board-${card.id.slice(0, 8)}.png`, buffer: rendered.png })
    card.images = [{ width: rendered.width, height: rendered.height, caption: card.title, jump }]
  }

  let delivered: { conversation: string; messageId: string; cardId?: string } | undefined
  if (args.sendTo) {
    delivered = await deliverVisualToConversation(args.sendTo.conversation, {
      text: args.sendTo.text ?? '',
      pngBuffers: pngBuffers.length ? pngBuffers : undefined,
      visualCards: [card],
      clientMessageId: args.sendTo.clientMessageId,
    })
  }

  return { card, ...(delivered ? { delivered } : {}), hasSnapshot: pngBuffers.length > 0 }
}
