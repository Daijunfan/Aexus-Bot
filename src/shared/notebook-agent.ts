import { booleanSchema, nonemptySchema, objectSchema, textSchema } from './api-schema.ts'
import type { CliSpec } from './cli-contract'
import type { PrincipalRef } from './management'

export const NOTEBOOK_AGENT_SOURCE_KINDS = [
  'page',
  'selection',
  'block',
  'todo',
  'database',
  'database-rows',
  'home-capture',
] as const

export type NotebookAgentSourceKind = (typeof NOTEBOOK_AGENT_SOURCE_KINDS)[number]

export const NOTEBOOK_AGENT_ACTIONS = [
  'page.summarize',
  'page.action-items',
  'page.expand',
  'page.review',
  'page.subpage-draft',
  'page.ask',
  'block.rewrite',
  'block.expand',
  'block.explain',
  'block.translate',
  'block.to-checklist',
  'block.comment',
  'todo.execute',
  'db.plan-rows',
  'db.enrich-rows',
  'db.synthesize',
  'quick.dispatch',
  'custom',
] as const

export type NotebookAgentAction = (typeof NOTEBOOK_AGENT_ACTIONS)[number]

export const NOTEBOOK_AGENT_WRITEBACK_TARGETS = [
  'page-append',
  'block-insert-after',
  'block-replace',
  'page-comment',
  'subpage-create',
  'database-rows',
  'database-update',
  'checklist-sync',
  'chat-only',
] as const

export type NotebookAgentWriteBackTarget = (typeof NOTEBOOK_AGENT_WRITEBACK_TARGETS)[number]

export const NOTEBOOK_AGENT_WRITEBACK_MODES = ['auto', 'manual', 'none'] as const
export type NotebookAgentWriteBackMode = (typeof NOTEBOOK_AGENT_WRITEBACK_MODES)[number]

export type NotebookAgentStatus =
  | 'queued'
  | 'running'
  | 'awaiting_apply'
  | 'completed'
  | 'failed'
  | 'cancelled'

export type NotebookAgentSource = {
  kind: NotebookAgentSourceKind
  pageId?: string
  pageTitle?: string
  databaseId?: string
  databaseTitle?: string
  blockId?: string
  blockIds?: string[]
  rowIds?: string[]
  selectedText?: string
  todoText?: string
  captureText?: string
}

export type NotebookAgentWriteBackSpec = {
  mode: NotebookAgentWriteBackMode
  target: NotebookAgentWriteBackTarget
  pageId?: string
  databaseId?: string
  blockId?: string
  blockIds?: string[]
  rowIds?: string[]
  parentPageId?: string
  sectionTitle?: string
  subpageTitle?: string
}

export type NotebookAgentRowSpec = {
  title: string
  icon?: string
  values?: Record<string, unknown>
  markdown?: string
}

export type NotebookAgentRowUpdateSpec = {
  pageId: string
  title?: string
  values?: Record<string, unknown>
  note?: string
}

export type NotebookAgentSubpageSpec = {
  title: string
  icon?: string
  markdown: string
}

export type NotebookAgentApplyPayload = {
  summary?: string
  markdown?: string
  comment?: string
  subpage?: NotebookAgentSubpageSpec
  rows?: NotebookAgentRowSpec[]
  rowUpdates?: NotebookAgentRowUpdateSpec[]
  checkTodo?: boolean
  todoNote?: string
}

export type NotebookAgentArtifacts = {
  pageId?: string
  databaseId?: string
  blockIds?: string[]
  updatedBlockIds?: string[]
  commentThreadId?: string
  createdPageId?: string
  createdPageTitle?: string
  createdRowIds?: string[]
  updatedRowIds?: string[]
  checkedBlockIds?: string[]
  addedBlockCount?: number
}

export type NotebookAgentTask = {
  id: string
  action: NotebookAgentAction
  label: string
  status: NotebookAgentStatus
  employeeId?: string
  employeeTitle?: string
  employeeAvatar?: string
  employeeColor?: string
  employeeEngine?: string
  chatId?: string
  chatName?: string
  createdBy: PrincipalRef
  source: NotebookAgentSource
  prompt: string
  writeBack: NotebookAgentWriteBackSpec
  grantedResources: string[]
  directMessageId?: string
  directConversation?: string
  sessionTaskId?: string
  groupMessageId?: string
  replyText?: string
  parsedPayload?: NotebookAgentApplyPayload
  appliedArtifacts?: NotebookAgentArtifacts
  appliedBy?: PrincipalRef
  error?: string
  dismissed?: boolean
  createdAt: number
  updatedAt: number
  startedAt?: number
  completedAt?: number
  appliedAt?: number
  revision: number
}

export type NotebookAgentPreset = {
  id: NotebookAgentAction
  contexts: NotebookAgentSourceKind[]
  labelEn: string
  labelZh: string
  descriptionEn: string
  descriptionZh: string
  defaultTarget: NotebookAgentWriteBackTarget
  defaultPromptEn: string
  defaultPromptZh: string
  icon: string
}

export const NOTEBOOK_AGENT_PRESETS: NotebookAgentPreset[] = [
  {
    id: 'page.summarize',
    contexts: ['page'],
    labelEn: 'AI Executive Summary',
    labelZh: '总结核心结论',
    descriptionEn: 'Distill key conclusions, open risks, and highlights into a structured section appended to this page.',
    descriptionZh: '提炼本页核心结论、关键风险与高亮要点，直接以结构化小节追加到当前页面。',
    defaultTarget: 'page-append',
    defaultPromptEn: 'Summarize this Mission page into a crisp executive brief with key takeaways and open risks.',
    defaultPromptZh: '请提炼当前 Mission 页面的核心结论、关键要点与待解决风险，生成结构化摘要。',
    icon: 'sparkles',
  },
  {
    id: 'page.action-items',
    contexts: ['page'],
    labelEn: 'Extract Action Checklist',
    labelZh: '提炼行动待办',
    descriptionEn: 'Convert notes and decisions on this page into concrete checkboxes synced with Mission Action Inbox.',
    descriptionZh: '将本页讨论与笔记转化为可执行待办清单（自动汇聚到首页全空间待办）。',
    defaultTarget: 'page-append',
    defaultPromptEn: 'Extract concrete, prioritized action items as a Markdown checklist from this page.',
    defaultPromptZh: '请从当前页面提炼具体、可执行的行动待办清单（使用 Markdown 复选框列表）。',
    icon: 'check-square',
  },
  {
    id: 'page.expand',
    contexts: ['page'],
    labelEn: 'Co-Write & Expand Page',
    labelZh: '深度扩写补全',
    descriptionEn: 'Continue drafting missing sections, technical details, or execution steps directly inside this page.',
    descriptionZh: '围绕当前页面上下文继续撰写缺失章节、技术方案细节或落地步骤。',
    defaultTarget: 'page-append',
    defaultPromptEn: 'Continue co-authoring this page by expanding thin sections with clear structure and concrete details.',
    defaultPromptZh: '请基于当前页面已有内容深度扩写补全缺失章节与落地细节。',
    icon: 'pen-line',
  },
  {
    id: 'page.review',
    contexts: ['page'],
    labelEn: 'AI Review Comment',
    labelZh: 'AI 审阅批注',
    descriptionEn: 'Critique logic, blind spots, and feasibility and attach an attributed comment thread to this page.',
    descriptionZh: '从可行性、逻辑漏洞与遗漏点审阅本页，并作为署名评论挂到页面评论区。',
    defaultTarget: 'page-comment',
    defaultPromptEn: 'Critically review this page for gaps, assumptions, and concrete improvement suggestions.',
    defaultPromptZh: '请专业审阅当前页面的逻辑、风险与改进建议，并输出精炼的审阅批注。',
    icon: 'message-square',
  },
  {
    id: 'page.subpage-draft',
    contexts: ['page'],
    labelEn: 'Spawn Deliverable Subpage',
    labelZh: '生成专题子页面',
    descriptionEn: 'Turn this page into a structured child deliverable (PRD, execution plan, or report) automatically linked underneath.',
    descriptionZh: '基于当前页面自动创建并撰写一篇结构化子页面（方案稿、执行计划或汇报文档）。',
    defaultTarget: 'subpage-create',
    defaultPromptEn: 'Draft a comprehensive child deliverable subpage based on this page.',
    defaultPromptZh: '请基于当前页面内容，生成一篇结构完整的专题子页面（包含清晰标题与章节正文）。',
    icon: 'file-plus',
  },
  {
    id: 'page.ask',
    contexts: ['page'],
    labelEn: 'Ask Bot in Chat',
    labelZh: '就本页私聊提问',
    descriptionEn: 'Discuss this page with a Bot in Bots chat without altering the page content.',
    descriptionZh: '带着当前页面完整上下文与员工在 Bots 对话讨论，不改动页面正文。',
    defaultTarget: 'chat-only',
    defaultPromptEn: 'Let us discuss this Mission page — share your assessment and recommended next step.',
    defaultPromptZh: '请结合当前页面上下文给出你的分析与下一步建议。',
    icon: 'bot',
  },
  {
    id: 'block.rewrite',
    contexts: ['selection', 'block'],
    labelEn: 'Polish & Rewrite',
    labelZh: '润色改写',
    descriptionEn: 'Sharpen clarity, flow, and tone and replace the selected block in place.',
    descriptionZh: '优化表达清晰度与专业度，可直接替换原块或插在下方对照。',
    defaultTarget: 'block-replace',
    defaultPromptEn: 'Rewrite the selected block/text to be clearer, tighter, and more executive-ready while keeping all facts.',
    defaultPromptZh: '请在保留全部事实的前提下，润色改写选中内容，使其更清晰、精炼、专业。',
    icon: 'wand',
  },
  {
    id: 'block.expand',
    contexts: ['selection', 'block'],
    labelEn: 'Expand Details',
    labelZh: '扩写细化',
    descriptionEn: 'Elaborate the selected block with examples, rationale, and sub-steps inserted right below.',
    descriptionZh: '针对选中段落展开论证、补充示例与实施细节，直接插在当前块下方。',
    defaultTarget: 'block-insert-after',
    defaultPromptEn: 'Expand this selected passage with concrete examples, rationale, and actionable details.',
    defaultPromptZh: '请对选中段落进行深度扩写，补充具体示例、原理说明与可执行细节。',
    icon: 'layers',
  },
  {
    id: 'block.explain',
    contexts: ['selection', 'block'],
    labelEn: 'Deep Explain',
    labelZh: '深度解释',
    descriptionEn: 'Break down complex logic, terminology, or trade-offs right below the block.',
    descriptionZh: '用通俗清晰的语言拆解选中段落的核心逻辑、术语与权衡要点。',
    defaultTarget: 'block-insert-after',
    defaultPromptEn: 'Explain the selected content clearly, including key concepts, intuition, and implications.',
    defaultPromptZh: '请深度解释选中内容的核心概念、底层逻辑及实际影响。',
    icon: 'book-open',
  },
  {
    id: 'block.translate',
    contexts: ['selection', 'block'],
    labelEn: 'Bilingual Translate',
    labelZh: '中英对照翻译',
    descriptionEn: 'Translate accurately between Chinese and English and insert the bilingual version underneath.',
    descriptionZh: '精准进行中英互译并保留专业术语，插在原块下方方便对照。',
    defaultTarget: 'block-insert-after',
    defaultPromptEn: 'Translate the selected text accurately (Chinese <-> English) with natural phrasing and technical precision.',
    defaultPromptZh: '请将选中内容进行精准流畅的中英互译，并保留关键专业术语。',
    icon: 'languages',
  },
  {
    id: 'block.to-checklist',
    contexts: ['selection', 'block'],
    labelEn: 'Turn Into Checklist',
    labelZh: '拆解为待办清单',
    descriptionEn: 'Convert this paragraph or requirement into concrete checklist items inserted right below.',
    descriptionZh: '把这段文字或需求直接拆解为可勾选的待办清单项插在下方。',
    defaultTarget: 'block-insert-after',
    defaultPromptEn: 'Break down the selected text into concrete, verifiable Markdown checklist items (- [ ] ...).',
    defaultPromptZh: '请将选中内容拆解为具体、可验证的 Markdown 待办清单项（- [ ] ...）。',
    icon: 'list-checks',
  },
  {
    id: 'block.comment',
    contexts: ['selection', 'block'],
    labelEn: 'Comment on Block',
    labelZh: '写入块级批注',
    descriptionEn: 'Attach a focused Bot critique or verification note as a comment thread on this block.',
    descriptionZh: '将 AI 员工的审阅意见或核查批注直接挂载为该块的评论线程。',
    defaultTarget: 'page-comment',
    defaultPromptEn: 'Provide a concise, high-signal review comment for this specific block.',
    defaultPromptZh: '请针对此块内容写一条直击要点的审阅批注或核查建议。',
    icon: 'message-square',
  },
  {
    id: 'todo.execute',
    contexts: ['todo'],
    labelEn: 'Delegate To-Do to Bot',
    labelZh: '交给 Bot 执行并勾选',
    descriptionEn: 'Have an AI employee complete this to-do, mark the checkbox done, and append the execution result.',
    descriptionZh: '派发给 AI 员工处理此待办，完成后自动在原页面勾选复选框并回写结果说明。',
    defaultTarget: 'checklist-sync',
    defaultPromptEn: 'Execute this delegated to-do item thoroughly, provide the concrete outcome, and confirm completion.',
    defaultPromptZh: '请直接推进并完成这项待办任务，输出清晰的结果结论以便自动勾选并回写原页面。',
    icon: 'check-circle',
  },
  {
    id: 'db.plan-rows',
    contexts: ['database', 'database-rows'],
    labelEn: 'AI Generate Records',
    labelZh: 'AI 拆解生成记录',
    descriptionEn: 'Break a goal or backlog into multiple structured rows matching this database schema.',
    descriptionZh: '根据当前数据库字段结构，由 AI 拆解并批量写入多条结构化记录。',
    defaultTarget: 'database-rows',
    defaultPromptEn: 'Generate 4–6 concrete, well-scoped records matching this database schema.',
    defaultPromptZh: '请结合当前数据库结构，拆解生成 4–6 条清晰可执行的记录（包含对应字段属性）。',
    icon: 'table-properties',
  },
  {
    id: 'db.enrich-rows',
    contexts: ['database-rows', 'database'],
    labelEn: 'AI Triage & Update Rows',
    labelZh: 'AI 批量推进与回填',
    descriptionEn: 'Analyze selected database records and update their properties (status, priority, notes) automatically.',
    descriptionZh: '分析所选数据库记录，自动补全/更新状态、优先级或执行备注等字段。',
    defaultTarget: 'database-update',
    defaultPromptEn: 'Review the selected database records and suggest updated property values (status, priority, concise notes) for each.',
    defaultPromptZh: '请逐条审阅所选数据库记录，推进分析并批量回填更新后的字段值与简短说明。',
    icon: 'sparkles',
  },
  {
    id: 'db.synthesize',
    contexts: ['database', 'database-rows'],
    labelEn: 'AI Synthesize Report Page',
    labelZh: 'AI 汇总生成汇报页',
    descriptionEn: 'Aggregate rows, blockers, and progress from this database into a polished summary subpage.',
    descriptionZh: '汇总当前数据库（或所选记录）的进度、阻塞与重点结论，生成结构化汇报子页面。',
    defaultTarget: 'subpage-create',
    defaultPromptEn: 'Synthesize these database records into an executive status report with highlights, blockers, and next actions.',
    defaultPromptZh: '请将当前数据库记录汇总为一篇结构化进度汇报子页面（含核心进展、阻塞风险与下一步计划）。',
    icon: 'file-bar-chart',
  },
  {
    id: 'quick.dispatch',
    contexts: ['home-capture'],
    labelEn: '1-Second Bot Dispatch',
    labelZh: '首页直派并回写',
    descriptionEn: 'Dispatch your quick capture straight to a Bot and write the deliverable into Today’s Brief.',
    descriptionZh: '将首页速记指令直接派给 AI 员工执行，并把结果自动沉淀到今日手记。',
    defaultTarget: 'page-append',
    defaultPromptEn: 'Execute this quick request and return a clean Markdown result ready to save in Mission.',
    defaultPromptZh: '请直接完成这条速记任务，返回适合沉淀到 Mission 今日手记的结构化结果。',
    icon: 'zap',
  },
  {
    id: 'custom',
    contexts: ['page', 'selection', 'block', 'todo', 'database', 'database-rows', 'home-capture'],
    labelEn: 'Custom Bot Instruction',
    labelZh: '自定义指令派发',
    descriptionEn: 'Send your own instructions with exact Mission context and choose how to write back.',
    descriptionZh: '携带当前页面/选区/数据库上下文发送自定义要求，并自由指定回写方式。',
    defaultTarget: 'page-append',
    defaultPromptEn: '',
    defaultPromptZh: '',
    icon: 'send',
  },
]

export function findNotebookAgentPreset(action: NotebookAgentAction): NotebookAgentPreset | undefined {
  return NOTEBOOK_AGENT_PRESETS.find((p) => p.id === action)
}

export function defaultNotebookWriteBackForAction(
  action: NotebookAgentAction,
  sourceKind: NotebookAgentSourceKind,
): NotebookAgentWriteBackTarget {
  const preset = findNotebookAgentPreset(action)
  if (preset && action !== 'custom') return preset.defaultTarget
  if (sourceKind === 'todo') return 'checklist-sync'
  if (sourceKind === 'database') return 'database-rows'
  if (sourceKind === 'database-rows') return 'database-update'
  if (sourceKind === 'selection' || sourceKind === 'block') return 'block-insert-after'
  return 'page-append'
}

function extractFirstJsonBlock(raw: string): Record<string, unknown> | null {
  const text = String(raw || '').trim()
  if (!text) return null
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)]
  for (let i = fenced.length - 1; i >= 0; i--) {
    const body = fenced[i]?.[1]?.trim()
    if (!body) continue
    try {
      const parsed = JSON.parse(body)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* continue */
    }
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      /* fallback */
    }
  }
  return null
}

function stripOuterCodeFence(raw: string): string {
  const text = String(raw || '').trim()
  const match = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i)
  return match ? match[1].trim() : text
}

function cleanBulletPrefix(line: string): string {
  return line
    .replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|#{1,6}\s+)/, '')
    .trim()
}

function parseRowsFromMarkdown(raw: string): NotebookAgentRowSpec[] {
  const lines = raw.split(/\r?\n/)
  const rows: NotebookAgentRowSpec[] = []
  // First try markdown table rows
  const tableLines = lines.filter((l) => /^\s*\|.+\|\s*$/.test(l))
  if (tableLines.length >= 3) {
    const headers = tableLines[0]
      .split('|')
      .map((s) => s.trim())
      .filter(Boolean)
    for (const rowLine of tableLines.slice(2)) {
      if (/^\s*\|[\s:-]+\|\s*$/.test(rowLine)) continue
      const cells = rowLine
        .split('|')
        .map((s) => s.trim())
        .filter((_, idx, arr) => idx > 0 && idx < arr.length - 1)
      const title = (cells[0] || '').trim()
      if (!title) continue
      const values: Record<string, unknown> = {}
      for (let i = 1; i < Math.min(headers.length, cells.length); i++) {
        if (headers[i] && cells[i]) values[headers[i]] = cells[i]
      }
      rows.push({ title: title.slice(0, 140), ...(Object.keys(values).length ? { values } : {}) })
      if (rows.length >= 24) break
    }
    if (rows.length) return rows
  }
  // Fallback to bullets / numbered list
  for (const line of lines) {
    if (!/^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(line)) continue
    const cleaned = cleanBulletPrefix(line)
    if (!cleaned || cleaned.length < 2) continue
    const boldSplit = cleaned.match(/^\*\*(.+?)\*\*\s*[:：\-—]?\s*(.*)$/)
    if (boldSplit) {
      rows.push({
        title: boldSplit[1].trim().slice(0, 140),
        ...(boldSplit[2].trim() ? { markdown: boldSplit[2].trim() } : {}),
      })
    } else {
      rows.push({ title: cleaned.slice(0, 140) })
    }
    if (rows.length >= 24) break
  }
  return rows
}

function normalizeChecklistMarkdown(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0)
  const out: string[] = []
  for (const line of lines) {
    if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) {
      out.push(line)
    } else if (/^\s*(?:[-*+]\s+|\d+[.)]\s+)/.test(line)) {
      out.push(`- [ ] ${cleanBulletPrefix(line)}`)
    } else if (/^#{1,6}\s+/.test(line)) {
      out.push(line)
    } else {
      out.push(`- [ ] ${line.trim()}`)
    }
  }
  return out.join('\n')
}

export function parseNotebookAgentReply(
  action: NotebookAgentAction,
  target: NotebookAgentWriteBackTarget,
  rawReply: string,
  context: {
    pageTitle?: string
    subpageTitle?: string
    rowIds?: string[]
  } = {},
): NotebookAgentApplyPayload {
  const trimmed = stripOuterCodeFence(rawReply)
  const parsedJson = extractFirstJsonBlock(rawReply)

  if (parsedJson) {
    const summary = typeof parsedJson.summary === 'string' ? parsedJson.summary.trim() : undefined
    const markdown =
      typeof parsedJson.markdown === 'string'
        ? parsedJson.markdown.trim()
        : typeof parsedJson.text === 'string'
          ? parsedJson.text.trim()
          : typeof parsedJson.content === 'string'
            ? parsedJson.content.trim()
            : undefined
    const comment =
      typeof parsedJson.comment === 'string'
        ? parsedJson.comment.trim()
        : typeof parsedJson.review === 'string'
          ? parsedJson.review.trim()
          : undefined

    let subpage: NotebookAgentSubpageSpec | undefined
    if (parsedJson.subpage && typeof parsedJson.subpage === 'object') {
      const sp = parsedJson.subpage as Record<string, unknown>
      const spTitle = typeof sp.title === 'string' && sp.title.trim() ? sp.title.trim() : undefined
      const spMd = typeof sp.markdown === 'string' && sp.markdown.trim() ? sp.markdown.trim() : markdown
      if (spTitle && spMd) {
        subpage = {
          title: spTitle.slice(0, 140),
          ...(typeof sp.icon === 'string' && sp.icon.trim() ? { icon: sp.icon.trim() } : {}),
          markdown: spMd,
        }
      }
    } else if (target === 'subpage-create' && (markdown || summary)) {
      subpage = {
        title:
          (typeof parsedJson.title === 'string' && parsedJson.title.trim()) ||
          context.subpageTitle ||
          `${context.pageTitle || 'Mission'} · AI Brief`,
        markdown: markdown || summary || '',
      }
    }

    let rows: NotebookAgentRowSpec[] | undefined
    if (Array.isArray(parsedJson.rows)) {
      const cleanRows = parsedJson.rows
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
        .map((item) => ({
          title: String(item.title ?? item.name ?? '').trim().slice(0, 140),
          ...(typeof item.icon === 'string' && item.icon.trim() ? { icon: item.icon.trim() } : {}),
          ...(item.values && typeof item.values === 'object' && !Array.isArray(item.values)
            ? { values: item.values as Record<string, unknown> }
            : {}),
          ...(typeof item.markdown === 'string' && item.markdown.trim()
            ? { markdown: item.markdown.trim() }
            : typeof item.notes === 'string' && item.notes.trim()
              ? { markdown: item.notes.trim() }
              : {}),
        }))
        .filter((r) => r.title.length > 0)
        .slice(0, 30)
      if (cleanRows.length) rows = cleanRows
    }

    let rowUpdates: NotebookAgentRowUpdateSpec[] | undefined
    if (Array.isArray(parsedJson.rowUpdates) || Array.isArray(parsedJson.updates)) {
      const srcList = (Array.isArray(parsedJson.rowUpdates) ? parsedJson.rowUpdates : parsedJson.updates) as unknown[]
      const cleanUpdates = srcList
        .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
        .map((item) => ({
          pageId: String(item.pageId ?? item.id ?? '').trim(),
          ...(typeof item.title === 'string' && item.title.trim() ? { title: item.title.trim().slice(0, 140) } : {}),
          ...(item.values && typeof item.values === 'object' && !Array.isArray(item.values)
            ? { values: item.values as Record<string, unknown> }
            : {}),
          ...(typeof item.note === 'string' && item.note.trim() ? { note: item.note.trim() } : {}),
        }))
        .filter((u) => u.pageId.length > 0 && (u.title || (u.values && Object.keys(u.values).length > 0) || u.note))
        .slice(0, 50)
      if (cleanUpdates.length) rowUpdates = cleanUpdates
    }

    const checkTodo =
      typeof parsedJson.checkTodo === 'boolean'
        ? parsedJson.checkTodo
        : typeof parsedJson.done === 'boolean'
          ? parsedJson.done
          : target === 'checklist-sync'
            ? true
            : undefined
    const todoNote =
      typeof parsedJson.todoNote === 'string'
        ? parsedJson.todoNote.trim()
        : typeof parsedJson.outcome === 'string'
          ? parsedJson.outcome.trim()
          : summary || markdown

    return {
      ...(summary ? { summary } : {}),
      ...(markdown ? { markdown } : {}),
      ...(comment ? { comment } : {}),
      ...(subpage ? { subpage } : {}),
      ...(rows ? { rows } : {}),
      ...(rowUpdates ? { rowUpdates } : {}),
      ...(checkTodo !== undefined ? { checkTodo } : {}),
      ...(todoNote ? { todoNote } : {}),
    }
  }

  // Natural Markdown fallback
  const firstLine = trimmed
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean)

  if (target === 'page-comment') {
    return {
      summary: (firstLine || trimmed).slice(0, 160),
      comment: trimmed,
    }
  }

  if (target === 'subpage-create') {
    const headingMatch = trimmed.match(/^#\s+(.+)$/m)
    const derivedTitle =
      context.subpageTitle ||
      headingMatch?.[1]?.trim().slice(0, 120) ||
      `${context.pageTitle || 'Mission'} · AI Brief`
    const body = headingMatch ? trimmed.replace(/^#\s+.+\r?\n?/, '').trim() || trimmed : trimmed
    return {
      summary: derivedTitle,
      subpage: { title: derivedTitle, markdown: body },
    }
  }

  if (target === 'database-rows') {
    const rows = parseRowsFromMarkdown(trimmed)
    return {
      summary: `${rows.length} row(s)`,
      rows: rows.length ? rows : [{ title: (firstLine || 'AI Generated Item').slice(0, 120), markdown: trimmed }],
    }
  }

  if (target === 'database-update') {
    const rowIds = context.rowIds ?? []
    const rowUpdates: NotebookAgentRowUpdateSpec[] = rowIds.map((id) => ({
      pageId: id,
      note: trimmed.slice(0, 2000),
    }))
    return {
      summary: (firstLine || trimmed).slice(0, 160),
      markdown: trimmed,
      ...(rowUpdates.length ? { rowUpdates } : {}),
    }
  }

  if (target === 'checklist-sync') {
    return {
      summary: (firstLine || trimmed).slice(0, 180),
      checkTodo: true,
      todoNote: trimmed,
      markdown: trimmed,
    }
  }

  const finalMarkdown =
    action === 'block.to-checklist' || action === 'page.action-items'
      ? normalizeChecklistMarkdown(trimmed)
      : trimmed

  return {
    summary: (firstLine || finalMarkdown).slice(0, 160),
    markdown: finalMarkdown,
  }
}

const sourceSchema = objectSchema(
  {
    kind: { enum: [...NOTEBOOK_AGENT_SOURCE_KINDS] },
    pageId: nonemptySchema,
    pageTitle: textSchema,
    databaseId: nonemptySchema,
    databaseTitle: textSchema,
    blockId: nonemptySchema,
    blockIds: { type: 'array', items: nonemptySchema, maxItems: 100, uniqueItems: true },
    rowIds: { type: 'array', items: nonemptySchema, maxItems: 100, uniqueItems: true },
    selectedText: { type: 'string', maxLength: 16000 },
    todoText: { type: 'string', maxLength: 4000 },
    captureText: { type: 'string', maxLength: 8000 },
  },
  ['kind'],
)

const writeBackSchema = objectSchema({
  mode: { enum: [...NOTEBOOK_AGENT_WRITEBACK_MODES] },
  target: { enum: [...NOTEBOOK_AGENT_WRITEBACK_TARGETS] },
  pageId: nonemptySchema,
  databaseId: nonemptySchema,
  blockId: nonemptySchema,
  blockIds: { type: 'array', items: nonemptySchema, maxItems: 100, uniqueItems: true },
  rowIds: { type: 'array', items: nonemptySchema, maxItems: 100, uniqueItems: true },
  parentPageId: nonemptySchema,
  sectionTitle: { type: 'string', maxLength: 200 },
  subpageTitle: { type: 'string', maxLength: 200 },
})

type NotebookAgentCommandDef = {
  name: string
  args: string
  summary: string
  gui: string
  cli: CliSpec
  inputSchema: Record<string, unknown>
}

export const NOTEBOOK_AGENT_COMMANDS: NotebookAgentCommandDef[] = [
  {
    name: 'notebook.agent-presets',
    args: '[--context-kind KIND] [--page-id ID] [--database-id ID]',
    summary:
      'Discover Mission Notebook ↔ Bots linkage presets, eligible ready employees (with live busy status and scoped page/database access), and available Bot group chats.',
    gui: 'Mission AI 联动能力目录',
    cli: {},
    inputSchema: objectSchema({
      contextKind: { enum: [...NOTEBOOK_AGENT_SOURCE_KINDS] },
      pageId: nonemptySchema,
      databaseId: nonemptySchema,
    }),
  },
  {
    name: 'notebook.agent-sync-context',
    args: '--source JSON|@file [--max-chars N]',
    summary:
      'Extract a bounded structured context bundle for any authorized Mission Notebook target (page markdown, selected text/blocks, cross-page to-do item, or database schema and selected records).',
    gui: '提取 Mission 上下文',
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
    name: 'notebook.agent-dispatch',
    args: '--action ACTION (--employee-id ID | --chat-id ID) --source JSON|@file [--prompt TEXT] [--write-back JSON] [--grant-access true|false] [--post-to-direct true|false] [--client-request-id KEY]',
    summary:
      'Dispatch a decoupled Mission Notebook task (page, selection, block, checklist to-do, database, or quick capture) to a real Bot employee or group chat, optionally granting minimal scoped notebook.access, posting a bidirectional Bots visual card, and closing the loop back into Mission.',
    gui: '派发 Mission AI 联动任务',
    cli: {},
    inputSchema: objectSchema(
      {
        action: { enum: [...NOTEBOOK_AGENT_ACTIONS] },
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
    name: 'notebook.agent-tasks',
    args: '[--page-id ID] [--database-id ID] [--employee-id ID] [--chat-id ID] [--status STATUS] [--include-dismissed] [--limit N]',
    summary:
      'List persisted Mission Notebook ↔ Bots tasks with live status, assigned Bot identity, Bots conversation links, and applied page/block/comment/subpage/database artifacts.',
    gui: 'Mission AI 任务列表',
    cli: {},
    inputSchema: objectSchema({
      pageId: nonemptySchema,
      databaseId: nonemptySchema,
      employeeId: nonemptySchema,
      chatId: nonemptySchema,
      status: { enum: ['queued', 'running', 'awaiting_apply', 'completed', 'failed', 'cancelled', 'active', 'all'] },
      includeDismissed: booleanSchema,
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    }),
  },
  {
    name: 'notebook.agent-get',
    args: 'ID',
    summary:
      'Inspect one Mission Notebook ↔ Bots task, including full Bot reply text, parsed write-back payload, granted resources, and created/updated Mission artifacts.',
    gui: 'Mission AI 任务详情',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'notebook.agent-apply',
    args: '[--task-id ID] [--page-id ID] [--database-id ID] [--block-id ID] [--row-ids JSON] [--target TARGET] [--payload JSON|@file] [--reply-text TEXT] [--force]',
    summary:
      'Atomically write structured AI outputs back into Mission Notebook (page append, block insert/replace, block/page comment, linked subpage, database rows/updates, or checklist completion sync). Callable by User/Secretary or by the assigned Bot employee during its turn.',
    gui: '回写 AI 结果到 Mission',
    cli: {},
    inputSchema: objectSchema({
      taskId: nonemptySchema,
      pageId: nonemptySchema,
      databaseId: nonemptySchema,
      blockId: nonemptySchema,
      blockIds: { type: 'array', items: nonemptySchema, maxItems: 100, uniqueItems: true },
      rowIds: { type: 'array', items: nonemptySchema, maxItems: 100, uniqueItems: true },
      parentPageId: nonemptySchema,
      target: { enum: [...NOTEBOOK_AGENT_WRITEBACK_TARGETS] },
      payload: { type: 'object', additionalProperties: true },
      replyText: { type: 'string', maxLength: 64000 },
      force: booleanSchema,
    }),
  },
  {
    name: 'notebook.agent-cancel',
    args: 'ID',
    summary: 'Cancel a queued or running Mission Notebook ↔ Bots task and interrupt/dequeue its linked Bot turn if active.',
    gui: '取消 Mission AI 任务',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'notebook.agent-dismiss',
    args: 'ID [--remove]',
    summary: 'Dismiss a settled Mission Notebook ↔ Bots task from the Mission Activity Dock (or delete permanently with --remove).',
    gui: '隐藏或清理 Mission AI 任务',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema, remove: booleanSchema }, ['id']),
  },
]
