import { booleanSchema, nonemptySchema, objectSchema, textSchema } from './api-schema.ts'
import type { CliSpec } from './cli-contract'
import type { PrincipalRef } from './management'

export type LibraryAgentAction =
  | 'pdf.explain'
  | 'pdf.reproduce'
  | 'pdf.translate'
  | 'pdf.verify'
  | 'pdf.ask'
  | 'pdf.book-outline'
  | 'pdf.chapter-guide'
  | 'channel.mindmap'
  | 'mindmap.expand'
  | 'mindmap.cluster'
  | 'mindmap.cloze'
  | 'mindmap.critique'
  | 'mindmap.synthesize'
  | 'file.summarize'
  | 'file.review'
  | 'file.ask'
  | 'host.diagnose'
  | 'custom'

export type LibraryAgentSourceKind =
  | 'reader-selection'
  | 'reader-document'
  | 'channel-feed'
  | 'mindmap-node'
  | 'mindmap-selection'
  | 'study-set'
  | 'library-file'
  | 'cloud-host'

export type LibraryAgentWriteBackMode = 'auto' | 'manual' | 'none'

export type LibraryAgentWriteBackTarget =
  | 'card-comment'
  | 'excerpt-child'
  | 'mindmap-children'
  | 'mindmap-cluster'
  | 'cloze-cards'
  | 'outline-skeleton'
  | 'chat-only'

export type LibraryAgentStatus =
  | 'queued'
  | 'running'
  | 'awaiting_apply'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type LibraryAgentSource = {
  kind: LibraryAgentSourceKind
  workspace?: string
  documentId?: string
  documentTitle?: string
  studySetId?: string
  studySetTitle?: string
  page?: number
  pageRange?: { from: number; to: number }
  chapterTitle?: string
  excerpt?: string
  locator?: { page?: number; section?: number }
  selection?: {
    rects?: Array<{ page: number; x: number; y: number; width: number; height: number }>
    start?: number
    end?: number
  }
  cardId?: string
  cardIds?: string[]
  assetRoot?: string
  assetPath?: string
  fileName?: string
  hostId?: string
  hostName?: string
  channelId?: string
  channelName?: string
  channelPostIds?: string[]
  channelLimit?: number
  channelQuery?: string
  reproduceGoal?: string
}

export type LibraryAgentWriteBackSpec = {
  mode: LibraryAgentWriteBackMode
  target: LibraryAgentWriteBackTarget
  parentCardId?: string
  cardId?: string
  color?: string
  createExcerptCard?: boolean
  autoArrange?: boolean
  pinToMargin?: boolean
}

export type LibraryAgentOutlineNode = {
  title: string
  note?: string
  text?: string
  quote?: string
  color?: string
  tags?: string[]
  page?: number
  channelId?: string
  channelPostId?: string
  author?: string
  url?: string
  children?: LibraryAgentOutlineNode[]
}

export type LibraryAgentClozeItem = {
  cardId?: string
  title?: string
  cloze: string
  front?: string
  back?: string
  hint?: string
  note?: string
  color?: string
  tags?: string[]
}

export type LibraryAgentApplyPayload = {
  comment?: string
  note?: string
  title?: string
  summary?: string
  color?: string
  tags?: string[]
  children?: LibraryAgentOutlineNode[]
  cluster?: {
    title: string
    summary?: string
    color?: string
    tags?: string[]
    boundaryTitle?: string
    links?: Array<{ from: string; to: string; label?: string }>
  }
  clozes?: LibraryAgentClozeItem[]
  outlineMarkdown?: string
  outlineTree?: LibraryAgentOutlineNode[]
}

export type LibraryAgentArtifacts = {
  studySetId?: string
  sourceCardId?: string
  createdCardIds: string[]
  updatedCardIds: string[]
  commentCardIds: string[]
  clozeCardIds: string[]
  clusterCardId?: string
  boundaryId?: string
  outlineRootId?: string
  summary: string
}

export type LibraryAgentTask = {
  id: string
  revision: number
  action: LibraryAgentAction
  status: LibraryAgentStatus
  employeeId?: string
  employeeTitle?: string
  employeeAvatar?: string
  employeeColor?: string
  employeeEngine?: string
  chatId?: string
  chatName?: string
  prompt?: string
  source: LibraryAgentSource
  writeBack: LibraryAgentWriteBackSpec
  createdBy: PrincipalRef
  createdAt: number
  updatedAt: number
  startedAt?: number
  completedAt?: number
  sessionTaskId?: string
  directMessageId?: string
  chatMessageId?: string
  grantedResources?: string[]
  replyText?: string
  parsedPayload?: LibraryAgentApplyPayload
  appliedAt?: number
  appliedBy?: PrincipalRef
  appliedArtifacts?: LibraryAgentArtifacts
  error?: string
  dismissedAt?: number
}

export type LibraryAgentPreset = {
  id: LibraryAgentAction
  labelEn: string
  labelZh: string
  shortEn: string
  shortZh: string
  descriptionEn: string
  descriptionZh: string
  contexts: LibraryAgentSourceKind[]
  defaultTarget: LibraryAgentWriteBackTarget
  defaultWriteBackMode: LibraryAgentWriteBackMode
  accentColor: string
}

export const LIBRARY_AGENT_ACTIONS: readonly LibraryAgentAction[] = [
  'pdf.explain',
  'pdf.reproduce',
  'pdf.translate',
  'pdf.verify',
  'pdf.ask',
  'pdf.book-outline',
  'pdf.chapter-guide',
  'channel.mindmap',
  'mindmap.expand',
  'mindmap.cluster',
  'mindmap.cloze',
  'mindmap.critique',
  'mindmap.synthesize',
  'file.summarize',
  'file.review',
  'file.ask',
  'host.diagnose',
  'custom',
] as const

export const LIBRARY_AGENT_SOURCE_KINDS: readonly LibraryAgentSourceKind[] = [
  'reader-selection',
  'reader-document',
  'channel-feed',
  'mindmap-node',
  'mindmap-selection',
  'study-set',
  'library-file',
  'cloud-host',
] as const

export const LIBRARY_AGENT_WRITEBACK_TARGETS: readonly LibraryAgentWriteBackTarget[] = [
  'card-comment',
  'excerpt-child',
  'mindmap-children',
  'mindmap-cluster',
  'cloze-cards',
  'outline-skeleton',
  'chat-only',
] as const

export const LIBRARY_AGENT_PRESETS: readonly LibraryAgentPreset[] = [
  {
    id: 'pdf.explain',
    labelEn: 'Deep Explain',
    labelZh: '深度解释',
    shortEn: 'Explain',
    shortZh: '深度解释',
    descriptionEn: 'Break down formulas, theorems, or dense paragraphs intuitively with step-by-step reasoning.',
    descriptionZh: '深度拆解公式、定理或复杂段落的直觉含义、推导步骤与核心要点。',
    contexts: ['reader-selection', 'mindmap-node'],
    defaultTarget: 'card-comment',
    defaultWriteBackMode: 'auto',
    accentColor: 'purple',
  },
  {
    id: 'pdf.reproduce',
    labelEn: 'GPU Code Reproduce',
    labelZh: 'GPU 云主机代码复现',
    shortEn: 'GPU Repro',
    shortZh: 'GPU 复现',
    descriptionEn: 'Derive the selected formula/architecture and launch a minimal reproduction script on an associated GPU Cloud Host.',
    descriptionZh: '推导选中公式/架构并在关联的 GPU 云主机中拉起代码复现实验，结论可一键钉为页边批注。',
    contexts: ['reader-selection', 'mindmap-node'],
    defaultTarget: 'card-comment',
    defaultWriteBackMode: 'manual',
    accentColor: 'orange',
  },
  {
    id: 'pdf.translate',
    labelEn: 'Bilingual Translate',
    labelZh: '翻译对照',
    shortEn: 'Translate',
    shortZh: '翻译对照',
    descriptionEn: 'Provide faithful bilingual translation plus key domain terminology notes.',
    descriptionZh: '提供精准忠实的中英对照翻译，并标注关键专业术语与语境含义。',
    contexts: ['reader-selection', 'mindmap-node'],
    defaultTarget: 'card-comment',
    defaultWriteBackMode: 'auto',
    accentColor: 'blue',
  },
  {
    id: 'pdf.verify',
    labelEn: 'Verify & Fact-Check',
    labelZh: '查证引用',
    shortEn: 'Verify',
    shortZh: '查证引用',
    descriptionEn: 'Check claims, trace citations, verify derivations, and flag caveats or assumptions.',
    descriptionZh: '核验论断前提、查证引用出处与实验结论边界，指出潜在局限或反例。',
    contexts: ['reader-selection', 'mindmap-node'],
    defaultTarget: 'card-comment',
    defaultWriteBackMode: 'auto',
    accentColor: 'green',
  },
  {
    id: 'pdf.ask',
    labelEn: 'Ask about Selection',
    labelZh: '提问此选段',
    shortEn: 'Ask',
    shortZh: '自由提问',
    descriptionEn: 'Ask a custom question grounded in the exact excerpt and attach the answer back.',
    descriptionZh: '围绕当前划词或摘录向员工自由提问，并将回复挂回批注或子节点。',
    contexts: ['reader-selection', 'mindmap-node'],
    defaultTarget: 'excerpt-child',
    defaultWriteBackMode: 'auto',
    accentColor: 'blue',
  },
  {
    id: 'pdf.book-outline',
    labelEn: 'Whole-Book AI Guide',
    labelZh: '整本 AI 导读建图',
    shortEn: 'Book Guide',
    shortZh: '整本 AI 导读',
    descriptionEn: 'Decompose the PDF TOC and core theses into an interactive multi-level MindMap skeleton.',
    descriptionZh: '一键结合 PDF 目录结构与核心论点，由员工拆解成整张可交互思维导图骨架。',
    contexts: ['reader-document', 'study-set', 'library-file'],
    defaultTarget: 'outline-skeleton',
    defaultWriteBackMode: 'auto',
    accentColor: 'purple',
  },
  {
    id: 'pdf.chapter-guide',
    labelEn: 'Chapter / Page AI Guide',
    labelZh: '分章 AI 深度导读',
    shortEn: 'Chapter Guide',
    shortZh: '分章导读',
    descriptionEn: 'Break down the current chapter or page range into structured argument nodes on the MindMap.',
    descriptionZh: '拆解当前章节或页码区间的核心论点、方法与证据，直接生成脑图分支。',
    contexts: ['reader-document'],
    defaultTarget: 'outline-skeleton',
    defaultWriteBackMode: 'auto',
    accentColor: 'blue',
  },
  {
    id: 'channel.mindmap',
    labelEn: 'AI Channel Intel MindMap',
    labelZh: '频道情报一键建图',
    shortEn: 'Channel Map',
    shortZh: '情报建图',
    descriptionEn: 'Synthesize dozens of Telegram/X/Zhihu/Reddit channel posts into a traceable structured MindMap.',
    descriptionZh: '将数十条频道情报自动聚类提炼为可溯源的结构化思维导图。',
    contexts: ['channel-feed', 'study-set'],
    defaultTarget: 'outline-skeleton',
    defaultWriteBackMode: 'auto',
    accentColor: 'green',
  },
  {
    id: 'mindmap.expand',
    labelEn: 'AI Expand Sub-branches',
    labelZh: 'AI 扩展子分支',
    shortEn: 'Expand',
    shortZh: '扩展子分支',
    descriptionEn: 'Generate 3–6 structured child nodes exploring sub-concepts, implications, and concrete examples.',
    descriptionZh: '围绕当前节点衍生 3–6 个结构化子节点，补充子概念、推论与实例。',
    contexts: ['mindmap-node'],
    defaultTarget: 'mindmap-children',
    defaultWriteBackMode: 'auto',
    accentColor: 'purple',
  },
  {
    id: 'mindmap.cluster',
    labelEn: 'AI Cluster & Merge Cards',
    labelZh: 'AI 聚类合并卡片',
    shortEn: 'Cluster',
    shortZh: 'AI 聚类合并',
    descriptionEn: 'Synthesize an overarching concept card, reparent selected cards under it, and add a boundary.',
    descriptionZh: '提炼选中多张卡片的上位核心主题，自动建立母节点归拢并添加视觉分组外框。',
    contexts: ['mindmap-selection'],
    defaultTarget: 'mindmap-cluster',
    defaultWriteBackMode: 'auto',
    accentColor: 'orange',
  },
  {
    id: 'mindmap.cloze',
    labelEn: 'AI Cloze Flashcards',
    labelZh: 'AI 生成挖空闪卡',
    shortEn: 'AI Cloze',
    shortZh: 'AI 挖空闪卡',
    descriptionEn: 'Craft high-recall FSRS Cloze deletions ({{c1::...}}) with hints directly on selected card(s).',
    descriptionZh: '提炼高价值记忆考点，自动生成带提示的 {{c1::...}} 挖空并加入 FSRS 复习队列。',
    contexts: ['reader-selection', 'mindmap-node', 'mindmap-selection', 'study-set'],
    defaultTarget: 'cloze-cards',
    defaultWriteBackMode: 'auto',
    accentColor: 'pink',
  },
  {
    id: 'mindmap.critique',
    labelEn: 'AI Critical Review',
    labelZh: 'AI 批判审视',
    shortEn: 'Critique',
    shortZh: '批判审视',
    descriptionEn: 'Challenge assumptions, surface counter-examples, and propose deeper research questions.',
    descriptionZh: '从批判视角审视论点前提、提出反例与待验证研究问题，挂回节点批注。',
    contexts: ['mindmap-node'],
    defaultTarget: 'card-comment',
    defaultWriteBackMode: 'auto',
    accentColor: 'red',
  },
  {
    id: 'mindmap.synthesize',
    labelEn: 'AI Synthesize Study Set',
    labelZh: 'AI 总结学习集',
    shortEn: 'Synthesize',
    shortZh: '提炼总览',
    descriptionEn: 'Synthesize key themes, gaps, and next reading steps across all cards in this Study Set.',
    descriptionZh: '综合整张学习集脑图的核心脉络、知识缺口与下一步精读建议，生成总览节点。',
    contexts: ['study-set'],
    defaultTarget: 'mindmap-children',
    defaultWriteBackMode: 'auto',
    accentColor: 'green',
  },
  {
    id: 'file.summarize',
    labelEn: 'AI Summarize File',
    labelZh: 'AI 提炼文件摘要',
    shortEn: 'Summarize',
    shortZh: '提炼摘要',
    descriptionEn: 'Have an employee read this file and deliver a concise executive summary in Bots chat.',
    descriptionZh: '派员工阅读当前文件并输出精炼摘要与核心要点。',
    contexts: ['library-file'],
    defaultTarget: 'chat-only',
    defaultWriteBackMode: 'none',
    accentColor: 'blue',
  },
  {
    id: 'file.review',
    labelEn: 'AI Review Code / Doc',
    labelZh: 'AI 审查代码 / 文档',
    shortEn: 'Review',
    shortZh: '深度审查',
    descriptionEn: 'Review code quality, bugs, clarity, or structure and report actionable fixes.',
    descriptionZh: '派员工审查当前代码或文档的逻辑、缺陷与改进建议。',
    contexts: ['library-file'],
    defaultTarget: 'chat-only',
    defaultWriteBackMode: 'none',
    accentColor: 'purple',
  },
  {
    id: 'file.ask',
    labelEn: 'Ask Bot about File',
    labelZh: '就文件向员工提问',
    shortEn: 'Ask Bot',
    shortZh: '提问员工',
    descriptionEn: 'Send this file or folder reference to an employee with your question.',
    descriptionZh: '将当前文件或目录上下文发给指定员工并展开对话。',
    contexts: ['library-file'],
    defaultTarget: 'chat-only',
    defaultWriteBackMode: 'none',
    accentColor: 'green',
  },
  {
    id: 'host.diagnose',
    labelEn: 'AI Diagnose Cloud Host',
    labelZh: 'AI 巡检诊断云主机',
    shortEn: 'Diagnose',
    shortZh: '巡检诊断',
    descriptionEn: 'Dispatch an employee to inspect this Cloud Host status, workspace directories, and health.',
    descriptionZh: '派员工巡检该云主机的连接状态、目录空间与运行健康情况。',
    contexts: ['cloud-host'],
    defaultTarget: 'chat-only',
    defaultWriteBackMode: 'none',
    accentColor: 'orange',
  },
] as const

export function findLibraryAgentPreset(action: LibraryAgentAction): LibraryAgentPreset | undefined {
  return LIBRARY_AGENT_PRESETS.find((preset) => preset.id === action)
}

export function defaultWriteBackForAction(action: LibraryAgentAction): {
  mode: LibraryAgentWriteBackMode
  target: LibraryAgentWriteBackTarget
} {
  const preset = findLibraryAgentPreset(action)
  if (preset) {
    return { mode: preset.defaultWriteBackMode, target: preset.defaultTarget }
  }
  return { mode: 'none', target: 'chat-only' }
}

const VALID_COLORS = new Set(['yellow', 'blue', 'green', 'pink', 'purple', 'orange', 'red', 'gray'])

function normalizeColor(value: unknown, fallback?: string): string | undefined {
  if (typeof value === 'string' && VALID_COLORS.has(value.trim().toLowerCase())) {
    return value.trim().toLowerCase()
  }
  return fallback
}

function normalizeOutlineNodes(raw: unknown, depth = 0): LibraryAgentOutlineNode[] {
  if (!Array.isArray(raw) || depth > 5) return []
  const out: LibraryAgentOutlineNode[] = []
  for (const item of raw) {
    if (out.length >= 60) break
    if (typeof item === 'string') {
      const title = item.trim().slice(0, 200)
      if (title) out.push({ title })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const rawTitle = typeof obj.title === 'string' ? obj.title : typeof obj.name === 'string' ? obj.name : ''
    const title = rawTitle.trim().slice(0, 200)
    if (!title) continue
    const note = typeof obj.note === 'string' ? obj.note.trim().slice(0, 4000) : undefined
    const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 8000) : undefined
    const quote = typeof obj.quote === 'string' ? obj.quote.trim().slice(0, 1200) : undefined
    const color = normalizeColor(obj.color)
    const tags = Array.isArray(obj.tags)
      ? obj.tags
          .filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
          .map((t) => t.trim().slice(0, 60))
          .slice(0, 12)
      : undefined
    const page = typeof obj.page === 'number' && Number.isFinite(obj.page) && obj.page >= 1 ? Math.round(obj.page) : undefined
    const channelId = typeof obj.channelId === 'string' && obj.channelId.trim() ? obj.channelId.trim().slice(0, 160) : undefined
    const channelPostId = typeof obj.channelPostId === 'string' && obj.channelPostId.trim() ? obj.channelPostId.trim().slice(0, 160) : undefined
    const author = typeof obj.author === 'string' && obj.author.trim() ? obj.author.trim().slice(0, 200) : undefined
    const url = typeof obj.url === 'string' && obj.url.trim() ? obj.url.trim().slice(0, 2048) : undefined
    const children = normalizeOutlineNodes(obj.children, depth + 1)
    out.push({
      title,
      ...(note ? { note } : {}),
      ...(text ? { text } : {}),
      ...(quote ? { quote } : {}),
      ...(color ? { color } : {}),
      ...(tags?.length ? { tags } : {}),
      ...(page ? { page } : {}),
      ...(channelId ? { channelId } : {}),
      ...(channelPostId ? { channelPostId } : {}),
      ...(author ? { author } : {}),
      ...(url ? { url } : {}),
      ...(children.length ? { children } : {}),
    })
  }
  return out
}

function extractFencedJson(text: string): Record<string, unknown> | null {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)]
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const candidate = blocks[i][1]?.trim()
    if (!candidate || (!candidate.startsWith('{') && !candidate.startsWith('['))) continue
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
      if (Array.isArray(parsed)) {
        return { items: parsed }
      }
    } catch {
      /* keep searching */
    }
  }
  const trimmed = text.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* fall through to markdown parsing */
    }
  }
  return null
}

function parseMarkdownOutlineTree(text: string): LibraryAgentOutlineNode[] {
  const lines = text.split(/\r?\n/)
  const roots: LibraryAgentOutlineNode[] = []
  const stack: Array<{ level: number; node: LibraryAgentOutlineNode }> = []

  for (const rawLine of lines) {
    if (rawLine.trim().startsWith('```')) continue
    const headingMatch = /^(#{1,5})\s+(.+)$/.exec(rawLine.trim())
    const bulletMatch = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(rawLine)
    let level = -1
    let body = ''
    if (headingMatch) {
      level = headingMatch[1].length
      body = headingMatch[2].trim()
    } else if (bulletMatch) {
      const indent = bulletMatch[1].replace(/\t/g, '  ').length
      level = 10 + Math.floor(indent / 2)
      body = bulletMatch[2].trim()
    } else {
      continue
    }
    if (!body) continue
    const boldSplit = /^\*\*(.+?)\*\*\s*[:：—–-]\s*(.+)$/.exec(body)
    const colonSplit = !boldSplit ? /^([^:：]{2,64})\s*[:：]\s+(.+)$/.exec(body) : null
    const pageMatch = /[\[(（]\s*P\.?\s*(\d{1,5})\s*[\])）]/i.exec(body)
    const extractedPage = pageMatch ? Number(pageMatch[1]) : undefined
    const rawTitle = (boldSplit ? boldSplit[1] : colonSplit ? colonSplit[1] : body)
      .replace(/[\[(（]\s*P\.?\s*\d{1,5}\s*[\])）]/gi, '')
      .replace(/^\*\*|\*\*$/g, '')
      .replace(/^`|`$/g, '')
      .trim()
      .slice(0, 180)
    const detail = (boldSplit ? boldSplit[2] : colonSplit ? colonSplit[2] : '')?.trim().slice(0, 2000)
    if (!rawTitle) continue
    const node: LibraryAgentOutlineNode = {
      title: rawTitle,
      ...(detail ? { text: detail } : {}),
      ...(extractedPage && extractedPage >= 1 ? { page: extractedPage } : {}),
    }
    while (stack.length && stack[stack.length - 1].level >= level) {
      stack.pop()
    }
    if (stack.length) {
      const parent = stack[stack.length - 1].node
      parent.children = [...(parent.children ?? []), node]
    } else {
      roots.push(node)
    }
    stack.push({ level, node })
    if (roots.length >= 30) break
  }
  return roots
}

function autoConvertBoldToCloze(text: string): string {
  let idx = 0
  const replaced = text.replace(/\*\*([^*\n]{2,80})\*\*/g, (_m, inner: string) => {
    idx += 1
    return `{{c${Math.min(idx, 6)}::${inner.trim()}}}`
  })
  if (idx > 0) return replaced
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (!trimmed) return ''
  const words = trimmed.split(' ')
  if (words.length >= 6) {
    const start = Math.max(1, Math.floor(words.length * 0.3))
    const span = Math.min(3, Math.max(2, Math.floor(words.length * 0.28)))
    return `${words.slice(0, start).join(' ')} {{c1::${words.slice(start, start + span).join(' ')}}} ${words.slice(start + span).join(' ')}`.trim()
  }
  if (trimmed.length >= 10) {
    const cutStart = Math.floor(trimmed.length * 0.3)
    const cutEnd = Math.min(trimmed.length, cutStart + Math.max(4, Math.floor(trimmed.length * 0.36)))
    return `${trimmed.slice(0, cutStart)}{{c1::${trimmed.slice(cutStart, cutEnd)}}}${trimmed.slice(cutEnd)}`
  }
  return `{{c1::${trimmed}}}`
}

/**
 * Deterministically converts a Bot's natural reply (either fenced JSON or clean Markdown)
 * into a structured LibraryAgentApplyPayload suitable for atomic Study Reader write-back.
 */
export function parseLibraryAgentReply(
  action: LibraryAgentAction,
  target: LibraryAgentWriteBackTarget,
  rawReply: string,
  context?: {
    fallbackTitle?: string
    cardId?: string
    cardIds?: string[]
    excerpt?: string
    employeeTitle?: string
  },
): LibraryAgentApplyPayload {
  const cleaned = rawReply.trim()
  const json = extractFencedJson(cleaned)

  if (json) {
    const payload: LibraryAgentApplyPayload = {}
    if (typeof json.comment === 'string' && json.comment.trim()) payload.comment = json.comment.trim().slice(0, 18000)
    if (typeof json.note === 'string' && json.note.trim()) payload.note = json.note.trim().slice(0, 18000)
    if (typeof json.title === 'string' && json.title.trim()) payload.title = json.title.trim().slice(0, 180)
    if (typeof json.summary === 'string' && json.summary.trim()) payload.summary = json.summary.trim().slice(0, 18000)
    const color = normalizeColor(json.color)
    if (color) payload.color = color
    if (Array.isArray(json.tags)) {
      payload.tags = json.tags
        .filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
        .map((t) => t.trim().slice(0, 60))
        .slice(0, 12)
    }
    const children = normalizeOutlineNodes(json.children ?? json.branches ?? json.nodes ?? json.items)
    if (children.length) payload.children = children
    const outlineTree = normalizeOutlineNodes(json.outlineTree ?? json.outline ?? json.chapters)
    if (outlineTree.length) payload.outlineTree = outlineTree
    if (typeof json.outlineMarkdown === 'string' && json.outlineMarkdown.trim()) {
      payload.outlineMarkdown = json.outlineMarkdown.trim().slice(0, 200000)
    }
    if (json.cluster && typeof json.cluster === 'object' && !Array.isArray(json.cluster)) {
      const c = json.cluster as Record<string, unknown>
      const title = typeof c.title === 'string' ? c.title.trim().slice(0, 180) : ''
      if (title) {
        payload.cluster = {
          title,
          ...(typeof c.summary === 'string' && c.summary.trim() ? { summary: c.summary.trim().slice(0, 8000) } : {}),
          ...(normalizeColor(c.color) ? { color: normalizeColor(c.color) } : {}),
          ...(typeof c.boundaryTitle === 'string' && c.boundaryTitle.trim()
            ? { boundaryTitle: c.boundaryTitle.trim().slice(0, 80) }
            : {}),
          ...(Array.isArray(c.tags)
            ? {
                tags: c.tags
                  .filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
                  .map((t) => t.trim().slice(0, 60))
                  .slice(0, 12),
              }
            : {}),
        }
      }
    }
    if (Array.isArray(json.clozes)) {
      const clozes: LibraryAgentClozeItem[] = []
      for (const item of json.clozes) {
        if (!item || typeof item !== 'object') continue
        const obj = item as Record<string, unknown>
        const cloze = typeof obj.cloze === 'string' ? obj.cloze.trim() : ''
        if (!cloze) continue
        clozes.push({
          ...(typeof obj.cardId === 'string' && obj.cardId.trim() ? { cardId: obj.cardId.trim() } : {}),
          ...(typeof obj.title === 'string' && obj.title.trim() ? { title: obj.title.trim().slice(0, 180) } : {}),
          cloze: cloze.includes('{{') ? cloze.slice(0, 16000) : autoConvertBoldToCloze(cloze),
          ...(typeof obj.front === 'string' && obj.front.trim() ? { front: obj.front.trim().slice(0, 4000) } : {}),
          ...(typeof obj.back === 'string' && obj.back.trim() ? { back: obj.back.trim().slice(0, 8000) } : {}),
          ...(typeof obj.hint === 'string' && obj.hint.trim() ? { hint: obj.hint.trim().slice(0, 200) } : {}),
          ...(typeof obj.note === 'string' && obj.note.trim() ? { note: obj.note.trim().slice(0, 4000) } : {}),
          ...(normalizeColor(obj.color) ? { color: normalizeColor(obj.color) } : {}),
        })
      }
      if (clozes.length) payload.clozes = clozes
    } else if (typeof json.cloze === 'string' && json.cloze.trim()) {
      payload.clozes = [
        {
          ...(context?.cardId ? { cardId: context.cardId } : {}),
          ...(payload.title ? { title: payload.title } : {}),
          cloze: json.cloze.includes('{{') ? json.cloze.trim() : autoConvertBoldToCloze(json.cloze),
          ...(payload.note ? { note: payload.note } : {}),
        },
      ]
    }
    if (
      payload.comment ||
      payload.children?.length ||
      payload.cluster ||
      payload.clozes?.length ||
      payload.outlineTree?.length ||
      payload.outlineMarkdown ||
      ((target === 'card-comment' || target === 'chat-only') && (payload.summary || payload.note))
    ) {
      return payload
    }
  }

  // Markdown / natural prose fallback tailored to write-back target
  const preset = findLibraryAgentPreset(action)
  const headingLabel = preset ? preset.labelZh : 'AI 协作'
  const botTag = context?.employeeTitle ? ` · ${context.employeeTitle}` : ''

  if (target === 'card-comment') {
    return {
      comment: cleaned.slice(0, 18000),
    }
  }

  if (target === 'mindmap-cluster') {
    const firstLine = cleaned
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#>*\-\d.\s]+/, '').replace(/\*\*/g, '').trim())
      .find(Boolean)
    const title = (firstLine || context?.fallbackTitle || 'AI 聚类主题').slice(0, 140)
    return {
      cluster: {
        title,
        summary: cleaned.slice(0, 8000),
        boundaryTitle: title.slice(0, 48),
      },
    }
  }

  if (target === 'cloze-cards') {
    const clozeLines = cleaned
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*+\d.)\s]+/, '').trim())
      .filter((l) => /\{\{(?:c\d+::)?[^}]+\}\}/.test(l))
    if (clozeLines.length > 0) {
      return {
        clozes: clozeLines.slice(0, 20).map((line, i) => ({
          ...(i === 0 && context?.cardId && clozeLines.length === 1 ? { cardId: context.cardId } : {}),
          ...(context?.cardIds?.[i] && clozeLines.length === context.cardIds.length
            ? { cardId: context.cardIds[i] }
            : {}),
          cloze: line.slice(0, 12000),
        })),
      }
    }
    const generated = autoConvertBoldToCloze(cleaned || context?.excerpt || context?.fallbackTitle || '')
    return {
      clozes: generated
        ? [
            {
              ...(context?.cardId ? { cardId: context.cardId } : {}),
              cloze: generated.slice(0, 12000),
            },
          ]
        : [],
    }
  }

  if (target === 'outline-skeleton') {
    const tree = parseMarkdownOutlineTree(cleaned)
    if (tree.length > 0) {
      return { outlineTree: tree }
    }
    return {
      outlineTree: [
        {
          title: (context?.fallbackTitle || 'AI 导读骨架').slice(0, 160),
          text: cleaned.slice(0, 8000),
        },
      ],
    }
  }

  if (target === 'mindmap-children' || target === 'excerpt-child') {
    if (action === 'mindmap.expand' || action === 'mindmap.synthesize') {
      const parsedTree = parseMarkdownOutlineTree(cleaned)
      if (parsedTree.length >= 2) {
        return { children: parsedTree.slice(0, 12) }
      }
    }
    const firstHeading = cleaned
      .split(/\r?\n/)
      .map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/\*\*/g, '').trim())
      .find((l) => l.length >= 2 && l.length <= 72)
    return {
      children: [
        {
          title: `${headingLabel}${botTag}${firstHeading ? `：${firstHeading.slice(0, 60)}` : ''}`.slice(0, 180),
          text: cleaned.slice(0, 12000),
          color: preset?.accentColor ?? 'purple',
        },
      ],
    }
  }

  return { summary: cleaned.slice(0, 18000) }
}

const sourceSchema = objectSchema(
  {
    kind: { enum: [...LIBRARY_AGENT_SOURCE_KINDS] },
    workspace: textSchema,
    documentId: nonemptySchema,
    documentTitle: textSchema,
    studySetId: nonemptySchema,
    studySetTitle: textSchema,
    page: { type: 'integer', minimum: 1, maximum: 50000 },
    pageRange: objectSchema(
      {
        from: { type: 'integer', minimum: 1, maximum: 50000 },
        to: { type: 'integer', minimum: 1, maximum: 50000 },
      },
      ['from', 'to'],
    ),
    chapterTitle: textSchema,
    excerpt: { type: 'string', maxLength: 24000 },
    locator: objectSchema({
      page: { type: 'integer', minimum: 1 },
      section: { type: 'integer', minimum: 0 },
    }),
    selection: { type: 'object', additionalProperties: true },
    cardId: nonemptySchema,
    cardIds: { type: 'array', items: nonemptySchema, minItems: 1, maxItems: 200, uniqueItems: true },
    assetRoot: nonemptySchema,
    assetPath: textSchema,
    fileName: textSchema,
    hostId: nonemptySchema,
    hostName: textSchema,
    channelId: nonemptySchema,
    channelName: textSchema,
    channelPostIds: { type: 'array', items: nonemptySchema, minItems: 1, maxItems: 60, uniqueItems: true },
    channelLimit: { type: 'integer', minimum: 1, maximum: 60 },
    channelQuery: { type: 'string', maxLength: 500 },
    reproduceGoal: { type: 'string', maxLength: 4000 },
  },
  ['kind'],
)

const writeBackSchema = objectSchema({
  mode: { enum: ['auto', 'manual', 'none'] },
  target: { enum: [...LIBRARY_AGENT_WRITEBACK_TARGETS] },
  parentCardId: nonemptySchema,
  cardId: nonemptySchema,
  color: { enum: ['yellow', 'blue', 'green', 'pink', 'purple', 'orange', 'red', 'gray'] },
  createExcerptCard: booleanSchema,
  autoArrange: booleanSchema,
  pinToMargin: booleanSchema,
})

type LibraryAgentCommandDef = {
  name: string
  args: string
  summary: string
  gui: string
  cli: CliSpec
  inputSchema: Record<string, unknown>
}

export const LIBRARY_AGENT_COMMANDS: LibraryAgentCommandDef[] = [
  {
    name: 'library.agent-presets',
    args: '[--context-kind KIND] [--workspace PATH] [--document-id ID] [--study-set-id ID] [--host-id ID]',
    summary:
      'Discover Library ↔ Bots linkage presets, eligible ready employees (with live busy state and current resource access), and available Bot group chats.',
    gui: '资料库 AI 联动能力目录',
    cli: {},
    inputSchema: objectSchema({
      contextKind: { enum: [...LIBRARY_AGENT_SOURCE_KINDS] },
      workspace: textSchema,
      documentId: nonemptySchema,
      studySetId: nonemptySchema,
      hostId: nonemptySchema,
    }),
  },
  {
    name: 'library.agent-sync-context',
    args: '--source JSON|@file [--max-chars N]',
    summary:
      'Read a token-budgeted structured context bundle for any authorized Library target (PDF TOC + page range text, Study Set mindmap graph/selected cards, text file preview, or Cloud Host metadata).',
    gui: '提取资料库上下文',
    cli: {},
    inputSchema: objectSchema(
      {
        source: sourceSchema,
        maxChars: { type: 'integer', minimum: 500, maximum: 64000 },
      },
      ['source'],
    ),
  },
  {
    name: 'library.agent-dispatch',
    args: '--action ACTION (--employee-id ID | --chat-id ID) --source JSON|@file [--prompt TEXT] [--write-back JSON] [--grant-access true|false] [--post-to-direct true|false] [--client-request-id KEY]',
    summary:
      'Dispatch a contextual Library / Study Reader / MindMap / Cloud Host task to a real Bot employee (or group chat), optionally granting scoped access, creating the PDF excerpt card immediately, and closing the loop back onto the MindMap / FSRS flashcards.',
    gui: '派发资料库 AI 联动任务',
    cli: {},
    inputSchema: objectSchema(
      {
        action: { enum: [...LIBRARY_AGENT_ACTIONS] },
        employeeId: nonemptySchema,
        chatId: nonemptySchema,
        prompt: { type: 'string', maxLength: 16000 },
        source: sourceSchema,
        writeBack: writeBackSchema,
        grantAccess: booleanSchema,
        postToDirect: booleanSchema,
        clientRequestId: { type: 'string', minLength: 1, maxLength: 160 },
      },
      ['action', 'source'],
    ),
  },
  {
    name: 'library.agent-tasks',
    args: '[--study-set-id ID] [--document-id ID] [--card-id ID] [--employee-id ID] [--status STATUS] [--include-dismissed] [--limit N]',
    summary:
      'List persisted Library ↔ Bots tasks with live status, assigned Bot identity, Bots conversation links, and applied MindMap/Cloze artifacts.',
    gui: '资料库 AI 任务列表',
    cli: {},
    inputSchema: objectSchema({
      studySetId: nonemptySchema,
      documentId: nonemptySchema,
      cardId: nonemptySchema,
      employeeId: nonemptySchema,
      status: { enum: ['queued', 'running', 'awaiting_apply', 'completed', 'failed', 'cancelled', 'active', 'all'] },
      includeDismissed: booleanSchema,
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    }),
  },
  {
    name: 'library.agent-get',
    args: 'ID',
    summary: 'Inspect one Library ↔ Bots task, including full Bot reply text, parsed write-back payload, and created MindMap/comment/Cloze IDs.',
    gui: '资料库 AI 任务详情',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'library.agent-apply',
    args: '[--task-id ID] [--study-set-id ID] [--workspace PATH] [--target TARGET] [--card-id ID] [--parent-card-id ID] [--card-ids JSON] [--payload JSON|@file] [--force]',
    summary:
      'Atomically write structured AI outputs back into Study Reader & MindMap (card comment, child branches, clustered parent + boundary, FSRS Cloze flashcards, or full multi-level book outline skeleton). Callable by User/Secretary or by the assigned Bot employee during its turn.',
    gui: '回写 AI 结果到脑图',
    cli: {},
    inputSchema: objectSchema({
      taskId: nonemptySchema,
      studySetId: nonemptySchema,
      workspace: textSchema,
      target: { enum: [...LIBRARY_AGENT_WRITEBACK_TARGETS] },
      cardId: nonemptySchema,
      parentCardId: nonemptySchema,
      cardIds: { type: 'array', items: nonemptySchema, minItems: 1, maxItems: 200, uniqueItems: true },
      payload: { type: 'object', additionalProperties: true },
      replyText: { type: 'string', maxLength: 64000 },
      force: booleanSchema,
    }),
  },
  {
    name: 'library.agent-cancel',
    args: 'ID',
    summary: 'Cancel a queued or running Library ↔ Bots task and interrupt/dequeue its linked Bot session task if still active.',
    gui: '取消资料库 AI 任务',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'library.agent-dismiss',
    args: 'ID [--remove]',
    summary: 'Dismiss a finished Library ↔ Bots task from the active dock (or remove it permanently with --remove).',
    gui: '隐藏或清理资料库 AI 任务',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema, remove: booleanSchema }, ['id']),
  },
]
