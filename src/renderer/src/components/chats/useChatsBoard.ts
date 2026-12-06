import type { ChatsDraftFile } from './composer-attachments'
import {
  chatModelLabel,
  detectCharacterModeId,
  formatProviderModeLabel,
  getProviderProfile,
  getProviderShortLabel,
  resolveBoardCategoryMode,
} from '../../../../shared/chats-capabilities'
import { isRetiredChatProvider, mayHaveLateReply, replyDocumentsForRound } from '../../../../shared/chats'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatGroupView, ChatHistory, ChatMessage } from '../../../../shared/chat-groups'
import type {
  ChatBoardQuickSlot,
  ChatBoardTurn,
  ChatBoardView,
  ChatCharacter,
  ChatCharacterSummary,
  ChatCitation,
  ChatComposerChoice,
  ChatImageGenState,
  ChatInteractiveAction,
  ChatProviderId,
  ChatProviderModelOption,
  ChatReplyDocument,
  ChatRound,
  ChatSkillRef,
  ChatStatusSnapshot,
  ChatsResearchState,
  ChatsStreamEvent,
  ChatToolCall,
  ChatTransportMode,
} from '../../../../shared/chats'
import { api } from '../../api'
import { translate as uiText, useI18n } from '../../i18n'
import { useBoardHistory } from './useBoardHistory'
import type { NativeBotProfile } from '../../../../shared/bot-management'
import type { MessageAttachment } from '../../../../shared/message-attachments'

const STORAGE_KEY = 'aexus.chats-boards'

export type BoardGridCols = 'auto' | '1' | '2' | '3'

export type BoardIconId =
  | 'broadcast'
  | 'lightbulb'
  | 'sparkle'
  | 'layers'
  | 'graph'
  | 'code'
  | 'book'
  | 'zap'
  | 'target'
  | 'globe'
  | 'robot'

export type BoardAccentId =
  | 'indigo'
  | 'blue'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'violet'
  | 'teal'
  | 'slate'

export const BOARD_ICON_OPTIONS: readonly { id: BoardIconId; labelEn: string; labelZh: string }[] = [
  { id: 'broadcast', labelEn: 'Broadcast', labelZh: '广播' },
  { id: 'lightbulb', labelEn: 'Ideas', labelZh: '灵感' },
  { id: 'layers', labelEn: 'Compare', labelZh: '对比' },
  { id: 'graph', labelEn: 'Analysis', labelZh: '分析' },
  { id: 'code', labelEn: 'Code', labelZh: '代码' },
  { id: 'book', labelEn: 'Research', labelZh: '研究' },
  { id: 'zap', labelEn: 'Fast', labelZh: '快讯' },
  { id: 'target', labelEn: 'Focus', labelZh: '聚焦' },
  { id: 'globe', labelEn: 'World', labelZh: '全球' },
  { id: 'robot', labelEn: 'Agents', labelZh: '智能体' },
]

export const BOARD_ACCENT_OPTIONS: readonly { id: BoardAccentId; hex: string; labelEn: string; labelZh: string }[] = [
  { id: 'indigo', hex: '#4f6ef7', labelEn: 'Indigo', labelZh: '靛蓝' },
  { id: 'blue', hex: '#2563eb', labelEn: 'Blue', labelZh: '海蓝' },
  { id: 'emerald', hex: '#10b981', labelEn: 'Emerald', labelZh: '翡翠' },
  { id: 'teal', hex: '#0d9488', labelEn: 'Teal', labelZh: '青碧' },
  { id: 'amber', hex: '#d97706', labelEn: 'Amber', labelZh: '琥珀' },
  { id: 'rose', hex: '#e11d48', labelEn: 'Rose', labelZh: '玫瑰' },
  { id: 'violet', hex: '#7c3aed', labelEn: 'Violet', labelZh: '紫罗兰' },
  { id: 'slate', hex: '#475569', labelEn: 'Slate', labelZh: '石墨' },
]

const VALID_ICONS = new Set<string>(BOARD_ICON_OPTIONS.map((o) => o.id))
const VALID_ACCENTS = new Set<string>(BOARD_ACCENT_OPTIONS.map((o) => o.id))
const VALID_COLS = new Set<string>(['auto', '1', '2', '3'])

export function boardAccentHex(accent?: BoardAccentId): string {
  return BOARD_ACCENT_OPTIONS.find((item) => item.id === accent)?.hex ?? '#4f6ef7'
}

export type BoardDefinition = {
  id: string
  name: string
  description?: string
  icon: BoardIconId
  accent: BoardAccentId
  targetKeys: string[]
  mutedKeys?: string[]
  defaultSlots?: ChatBoardQuickSlot[]
  freshPerSend?: boolean
  columns: BoardGridCols
  systemPrefix?: string
  pinned?: boolean
  revision?: number
  accessCount?: number
  coreTurnCount?: number
  createdAt: number
  updatedAt: number
}

export type BoardPatch = {
  name?: string
  description?: string
  icon?: BoardIconId
  accent?: BoardAccentId
  targetKeys?: string[]
  mutedKeys?: string[]
  defaultSlots?: ChatBoardQuickSlot[]
  freshPerSend?: boolean
  columns?: BoardGridCols
  systemPrefix?: string
  pinned?: boolean
}

type StoredBoardsState = {
  boards: BoardDefinition[]
  activeBoardId: string
}

export type BoardTargetKind = 'web' | 'bot'

export type BoardTarget = {
  key: string
  kind: BoardTargetKind
  id: string
  name: string
  vendorId: string
  vendorLabel: string
  accentColor: string
  model?: string
  rawModel?: string
  providerMode?: string
  modeLabel?: string
  availableModels?: ChatProviderModelOption[]
  supportsModelSwitch?: boolean
  transport?: ChatTransportMode
  character?: ChatCharacterSummary
  group?: ChatGroupView
}

export type BoardTargetStatus = 'idle' | 'sending' | 'streaming' | 'done' | 'error' | 'stopped'

export type BoardTargetResult = {
  status: BoardTargetStatus
  text: string
  thinkingText?: string
  toolCalls?: ChatToolCall[]
  citations?: ChatCitation[]
  interactiveActions?: ChatInteractiveAction[]
  nativeSelections?: string[]
  statusText?: string
  error?: string
  roundId?: string
  runId?: string
  latencyMs?: number
  sentAfterSequence?: number
  uploadedImages?: Record<string, string>
  sentMessageId?: string
  replyMessageId?: string
  attachments?: MessageAttachment[]
  replyDocuments?: ChatReplyDocument[]
  researchState?: ChatsResearchState
  imageGen?: ChatImageGenState
  updatedAt: number
}

export type BoardSynthesisMode = 'compare' | 'best' | 'code_review' | 'custom'

export type BoardSynthesisState = {
  id: string
  boardId: string
  turnId: string
  synthesizerKey: string
  synthesizerId: string
  synthesizerName: string
  mode: BoardSynthesisMode
  status: BoardTargetStatus
  text: string
  thinkingText?: string
  latencyMs?: number
  error?: string
  runId?: string
  roundId?: string
  createdAt: number
}

type WebRun = { boardId: string; turnId: string; roundIds: Record<string, string> }
type SynthRun = { boardId: string; synthId: string; characterId: string; roundId: string }
type Follow = { active: boolean; events: ChatsStreamEvent[] }
const busyResult = (result: BoardTargetResult) => result.status === 'sending' || result.status === 'streaming'

export type BoardTurnKind = 'broadcast' | 'critique' | 'peer-review'

export type BoardQuotedRef = {
  sourceKey: string
  sourceName: string
  sourceVendor?: string
  turnId: string
  turnNum: number
  excerpt: string
  fullText: string
  intent?: 'build' | 'critique' | 'verify'
}

export type BoardTurn = {
  id: string
  prompt: string
  wirePrompt?: string
  turnKind?: BoardTurnKind
  quotedRef?: BoardQuotedRef
  winnerKey?: string
  images?: ChatsDraftFile[]
  appliedPrefix?: string
  skills?: ChatSkillRef[]
  composerSelections?: ChatComposerChoice[]
  createdAt: number
  targetKeys: string[]
  results: Record<string, BoardTargetResult>
}

const VENDOR_META: Record<string, { label: string; color: string }> = {
  chatgpt: { label: 'ChatGPT', color: '#10a37f' },
  claude: { label: 'Claude', color: '#d97757' },
  claude_code: { label: 'Claude', color: '#d97757' },
  gemini: { label: 'Gemini', color: '#4285f4' },
  grok: { label: 'Grok', color: '#64748b' },
  deepseek: { label: 'DeepSeek', color: '#4d6bfe' },
  doubao: { label: 'Doubao', color: '#3b82f6' },
  qwen: { label: 'Qwen', color: '#6366f1' },
  kimi: { label: 'Kimi', color: '#0ea5e9' },
  perplexity: { label: 'Perplexity', color: '#20b2aa' },
  aistudio: { label: 'AI Studio', color: '#1a73e8' },
  dots: { label: 'Dot', color: '#8b5cf6' },
}

const CANONICAL_VENDOR_GROUP: Record<string, string> = {
  chatgpt: 'openai',
  dots: 'openai',
  gemini: 'google',
  aistudio: 'google',
  grok: 'xai',
  grokbot: 'xai',
  claude: 'anthropic',
  claude_code: 'anthropic',
  deepseek: 'deepseek',
  doubao: 'doubao',
  qwen: 'qwen',
  kimi: 'kimi',
  perplexity: 'perplexity',
}

export function canonicalBoardVendor(vendorId: string): string {
  const key = String(vendorId || '').trim().toLowerCase()
  return CANONICAL_VENDOR_GROUP[key] ?? (key || 'other')
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function defaultBoard(): BoardDefinition {
  const now = Date.now()
  return {
    id: 'default-board',
    name: 'Default Board',
    description: '',
    icon: 'broadcast',
    accent: 'indigo',
    targetKeys: [],
    mutedKeys: [],
    columns: 'auto',
    systemPrefix: '',
    pinned: false,
    createdAt: now,
    updatedAt: now,
  }
}

function normalizeBoard(item: Partial<BoardDefinition>): BoardDefinition | null {
  if (!item || typeof item.id !== 'string' || item.id.length === 0 || typeof item.name !== 'string') {
    return null
  }
  const now = Date.now()
  const createdAt = typeof item.createdAt === 'number' ? item.createdAt : now
  const targetKeys = Array.isArray(item.targetKeys)
    ? Array.from(new Set(item.targetKeys.filter((k): k is string => typeof k === 'string')))
    : []
  const targetSet = new Set(targetKeys)
  const mutedKeys = Array.isArray(item.mutedKeys)
    ? Array.from(new Set(item.mutedKeys.filter((k): k is string => typeof k === 'string' && targetSet.has(k))))
    : []
  const defaultSlots = Array.isArray(item.defaultSlots)
    ? item.defaultSlots
        .filter((s): s is ChatBoardQuickSlot => Boolean(s && typeof s.providerId === 'string' && Number(s.count) >= 1))
        .map((s) => ({
          providerId: s.providerId,
          mode: s.mode || 'chat',
          count: Math.max(1, Math.min(12, Math.floor(Number(s.count) || 1))),
          ...(s.model ? { model: s.model } : {}),
          ...(s.effort ? { effort: s.effort } : {}),
          ...(Array.isArray(s.tools) && s.tools.length ? { tools: [...s.tools] } : {}),
          ...(s.namePrefix ? { namePrefix: s.namePrefix } : {}),
        }))
    : undefined
  return {
    id: item.id,
    name: item.name.trim() || 'Untitled Board',
    description: typeof item.description === 'string' ? item.description.trim() : '',
    icon: typeof item.icon === 'string' && VALID_ICONS.has(item.icon) ? (item.icon as BoardIconId) : 'broadcast',
    accent: typeof item.accent === 'string' && VALID_ACCENTS.has(item.accent) ? (item.accent as BoardAccentId) : 'indigo',
    targetKeys,
    mutedKeys,
    ...(defaultSlots !== undefined ? { defaultSlots } : {}),
    ...(item.freshPerSend !== undefined ? { freshPerSend: Boolean(item.freshPerSend) } : {}),
    columns: typeof item.columns === 'string' && VALID_COLS.has(item.columns) ? (item.columns as BoardGridCols) : 'auto',
    systemPrefix: typeof item.systemPrefix === 'string' ? item.systemPrefix.trim() : '',
    pinned: Boolean(item.pinned),
    createdAt,
    updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : createdAt,
  }
}

function loadStoredState(): StoredBoardsState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      const board = defaultBoard()
      return { boards: [board], activeBoardId: board.id }
    }
    const parsed = JSON.parse(raw) as Partial<StoredBoardsState> | null
    const boards = Array.isArray(parsed?.boards)
      ? parsed.boards
          .map((item) => normalizeBoard(item))
          .filter((item): item is BoardDefinition => Boolean(item))
      : []
    if (boards.length === 0) {
      const board = defaultBoard()
      return { boards: [board], activeBoardId: board.id }
    }
    const activeBoardId =
      typeof parsed?.activeBoardId === 'string' && boards.some((b) => b.id === parsed.activeBoardId)
        ? parsed.activeBoardId
        : boards[0].id
    return { boards, activeBoardId }
  } catch {
    const board = defaultBoard()
    return { boards: [board], activeBoardId: board.id }
  }
}

function saveStoredState(state: StoredBoardsState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore quota / storage errors
  }
}

function cleanupDeletedBoardStorage(boardId: string): void {
  try {
    const draftSuffix = `:${boardId}`
    for (let i = localStorage.length - 1; i >= 0; i -= 1) {
      const key = localStorage.key(i)
      if (!key) continue
      if (key.startsWith('aexus.board-draft:') && key.endsWith(draftSuffix)) {
        localStorage.removeItem(key)
      } else if (key.startsWith('aexus.board-images:')) {
        try {
          const parsed = JSON.parse(localStorage.getItem(key) || '{}')
          if (parsed && typeof parsed === 'object' && boardId in parsed) {
            delete parsed[boardId]
            localStorage.setItem(key, JSON.stringify(parsed))
          }
        } catch {
          // ignore malformed entry
        }
      }
    }
  } catch {
    // ignore storage errors
  }
}

function isBotReplyMessage(msg: ChatMessage, groupId: string): boolean {
  if (msg.bot?.delivery) return false
  if (msg.bot?.remoteId) return true
  return msg.author.kind === 'agent' && msg.author.employeeId === groupId
}

function buildSynthesisPrompt(
  turn: BoardTurn,
  targetsByKey: Map<string, BoardTarget>,
  mode: BoardSynthesisMode,
  isZh: boolean,
  customPrompt?: string,
): string {
  const answers = turn.targetKeys
    .map((key) => {
      const res = turn.results[key]
      const target = targetsByKey.get(key)
      if (!res?.text?.trim()) return null
      const name = target ? `${target.name} (${target.vendorLabel}${target.model ? ` · ${target.model}` : ''})` : key
      return `### ${name}\n${res.text.trim()}`
    })
    .filter((item): item is string => Boolean(item))

  const instruction =
    mode === 'custom' && customPrompt?.trim()
      ? customPrompt.trim()
      : mode === 'best'
        ? isZh
          ? '请综合以下多位 AI 的回答，取长补短，直接输出一份最准确、完整、可直接采用的最终答案，并在末尾简述你采纳了哪些亮点、排除了哪些错误或遗漏。'
          : 'Synthesize the following AI responses into a single strongest, most accurate final answer, then briefly note which insights you kept and which errors or gaps you filtered out.'
        : mode === 'code_review'
          ? isZh
            ? '请作为首席工程师审阅以下多位 AI 的技术方案/代码回答：1) 指出共同认可的正确实现；2) 指出潜在 Bug、性能或边界缺陷；3) 给出推荐的最终工程方案。'
            : 'Act as a Staff Engineer reviewing the following AI answers: 1) highlight consensus best practices, 2) flag bugs, edge cases, or performance risks, and 3) recommend the strongest final engineering solution.'
          : isZh
            ? '请系统对比以下多位 AI 对同一问题的回答，结构化输出：1) 核心共识；2) 关键分歧与各自论据；3) 各自盲区或错误；4) 综合结论与行动建议。'
            : 'Systematically compare the following AI responses to the same prompt: 1) Core consensus, 2) Key disagreements & reasoning, 3) Blind spots or inaccuracies, and 4) Overall verdict & recommendation.'

  const header = isZh
    ? `${instruction}\n\n【原始问题】\n${turn.prompt || '（附件提问）'}\n\n【各 AI 回答】\n`
    : `${instruction}\n\n[Original Prompt]\n${turn.prompt || '(Attachment prompt)'}\n\n[AI Responses]\n`

  return `${header}${answers.join('\n\n---\n\n')}`
}

export function displayBoardName(board: Pick<BoardDefinition, 'name'>, isZh: boolean): string {
  return isZh && board.name === 'Default Board' ? '默认讨论板' : board.name
}

export function formatBoardLatency(latencyMs?: number): string {
  if (typeof latencyMs !== 'number' || latencyMs <= 0) return ''
  if (latencyMs < 100) return '<0.1s'
  return `${(latencyMs / 1000).toFixed(1)}s`
}

export function formatBoardLength(text: string | undefined, isZh: boolean): string {
  const clean = (text || '').trim()
  if (!clean) return ''
  const cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length
  if (cjk >= Math.max(8, clean.length * 0.2)) {
    const compactLen = clean.replace(/\s+/g, '').length
    return isZh ? `${compactLen}字` : `${compactLen}c`
  }
  const words = clean.split(/\s+/).filter(Boolean).length
  return isZh ? `${words}词` : `${words}w`
}

function buildQuotedWirePrompt(prompt: string, quotedRef: BoardQuotedRef, isZh: boolean): string {
  const sourceLabel = quotedRef.sourceVendor && quotedRef.sourceVendor.toLowerCase() !== quotedRef.sourceName.toLowerCase()
    ? `${quotedRef.sourceName} (${quotedRef.sourceVendor})`
    : quotedRef.sourceName
  const rawFull = quotedRef.fullText.trim()
  const snippet = rawFull.length > 8000 ? `${rawFull.slice(0, 8000)}\n${isZh ? '…（内容较长已截断）' : '…[truncated]'}` : rawFull
  const intentDirective =
    quotedRef.intent === 'critique'
      ? isZh
        ? '请重点审视并挑刺以下参考回答中的逻辑漏洞、隐含假设、遗漏的边界条件与事实风险：'
        : 'Critically review the referenced answer below for logical gaps, hidden assumptions, missing edge cases, and factual risks:'
      : quotedRef.intent === 'verify'
        ? isZh
          ? '请逐项事实核查以下参考回答，明确指出准确之处、存疑或错误之处及依据：'
          : 'Fact-check the referenced answer below item by item, clearly distinguishing verified points from inaccuracies:'
        : isZh
          ? '请参考以下已有回答，在此基础上继续深化并回答后续问题：'
          : 'Use the referenced answer below as context and build upon it to answer the follow-up:'
  const header = isZh
    ? `${intentDirective}\n\n【参考回答 · ${sourceLabel} · #${quotedRef.turnNum}】\n${snippet}\n\n【追问】\n${prompt}`
    : `${intentDirective}\n\n[Referenced Answer · ${sourceLabel} · #${quotedRef.turnNum}]\n${snippet}\n\n[Follow-up]\n${prompt}`
  return header
}

function buildPeerReviewWirePrompt(
  turn: BoardTurn,
  targetsByKey: Map<string, BoardTarget>,
  isZh: boolean,
): string {
  const answers = turn.targetKeys
    .map((key) => {
      const res = turn.results[key]
      const target = targetsByKey.get(key)
      if (!res?.text?.trim()) return null
      const name = target ? `${target.name} (${target.vendorLabel}${target.model ? ` · ${target.model}` : ''})` : key
      const raw = res.text.trim()
      const body = raw.length > 4500 ? `${raw.slice(0, 4500)}\n${isZh ? '…（内容较长已截断）' : '…[truncated]'}` : raw
      return `### ${name}\n${body}`
    })
    .filter((item): item is string => Boolean(item))

  return isZh
    ? `现在进入多模型互审环节。请审阅以下各位 AI 对同一问题的回答：\n1) 指出其他 AI 回答中的 factual 错误、逻辑漏洞或关键遗漏；\n2) 吸纳其他 AI 提出的、你此前未覆盖的有价值洞见；\n3) 给出你修订后的更强最终结论。\n\n【原始问题】\n${turn.prompt || '（附件提问）'}\n\n【各 AI 回答】\n${answers.join('\n\n---\n\n')}`
    : `Cross-AI peer review round. Examine all AI answers to the same prompt below:\n1) Expose factual inaccuracies, logical flaws, or critical blind spots in peer answers;\n2) Adopt strong insights from peers that strengthen the solution;\n3) Deliver your upgraded, sharper final answer.\n\n[Original Prompt]\n${turn.prompt || '(Attachment prompt)'}\n\n[Peer Answers]\n${answers.join('\n\n---\n\n')}`
}

export function formatBoardMarkdown(
  board: BoardDefinition,
  turns: BoardTurn[],
  targetsByKey: Map<string, BoardTarget>,
  isZh: boolean,
  synthesis?: BoardSynthesisState | null,
): string {
  const lines: string[] = [`# ${displayBoardName(board, isZh)}`]
  if (board.description) lines.push('', `> ${board.description}`)
  lines.push('')
  turns.forEach((turn, idx) => {
    const timeStr = new Date(turn.createdAt).toLocaleString()
    lines.push(`## ${isZh ? `第 ${idx + 1} 轮` : `Turn ${idx + 1}`} · ${timeStr}`)
    lines.push('', `**${isZh ? '提问' : 'Prompt'}:** ${turn.prompt || (isZh ? '（附件）' : '(Attachment)')}`, '')
    if (turn.targetKeys.length >= 2) {
      lines.push(
        isZh ? '| AI | 模型 | 耗时 | 长度 | 标记 |' : '| AI | Model | Latency | Length | Pick |',
        '| --- | --- | ---: | ---: | :---: |',
      )
      for (const key of turn.targetKeys) {
        const res = turn.results[key]
        if (!res) continue
        const target = targetsByKey.get(key)
        const name = target ? `${target.name} (${target.vendorLabel})` : key
        const model = target?.model || '-'
        const lat = formatBoardLatency(res.latencyMs) || '-'
        const len = formatBoardLength(res.text, isZh) || '-'
        const pick = turn.winnerKey === key ? '⭐' : ''
        lines.push(`| ${name} | ${model} | ${lat} | ${len} | ${pick} |`)
      }
      lines.push('')
    }
    for (const key of turn.targetKeys) {
      const res = turn.results[key]
      if (!res) continue
      const target = targetsByKey.get(key)
      const label = target ? `${target.name} (${target.vendorLabel}${target.model ? ` · ${target.model}` : ''})` : key
      const latencyStr = formatBoardLatency(res.latencyMs)
      const latency = latencyStr ? ` · ${latencyStr}` : ''
      const winnerTag = turn.winnerKey === key ? (isZh ? ' · ⭐ 最佳采纳' : ' · ⭐ Best Pick') : ''
      lines.push(`### ${label}${latency}${winnerTag}`)
      if (res.text?.trim()) {
        lines.push('', res.text.trim())
      } else if (res.error) {
        lines.push('', `> ${isZh ? '错误' : 'Error'}: ${res.error}`)
      }
      if (res.citations?.length) {
        lines.push('', `**${isZh ? '引用来源' : 'Sources'}:**`)
        for (const c of res.citations) {
          lines.push(`- [${c.title || c.url}](${c.url})`)
        }
      }
      lines.push('')
    }
    if (synthesis && synthesis.turnId === turn.id && synthesis.text.trim()) {
      lines.push(`### ${isZh ? 'AI 综合对比结论' : 'Cross-AI Synthesis'} (${synthesis.synthesizerName})`, '', synthesis.text.trim(), '')
    }
  })
  return lines.join('\n').trim() + '\n'
}

export function useChatsBoard(
  active: boolean,
  status: ChatStatusSnapshot | null,
  groups: ChatGroupView[],
) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const [stored, setStored] = useState<StoredBoardsState>(loadStoredState)
  const [characters, setCharacters] = useState<ChatCharacterSummary[]>([])
  const [catalogError, setCatalogError] = useState('')
  const [modelsByCharacterId, setModelsByCharacterId] = useState<Record<string, ChatProviderModelOption[]>>({})
  const [modelsByProviderId, setModelsByProviderId] = useState<Record<string, ChatProviderModelOption[]>>({})
  const [detectedModelByCharId, setDetectedModelByCharId] = useState<Record<string, string>>({})
  const [loadingModelsForId, setLoadingModelsForId] = useState<string | null>(null)
  const [synthesisByBoard, setSynthesisByBoard] = useState<Record<string, BoardSynthesisState | null>>({})
  const [triggeringActionKey, setTriggeringActionKey] = useState<string | null>(null)
  const [confirmingResearchKey, setConfirmingResearchKey] = useState<string | null>(null)
  const {
    history: turnsByBoard,
    setHistory: setTurnsByBoard,
    loaded: historyLoaded,
    error: historyError,
    clearBoardHistory,
    deleteBoardTurn,
  } = useBoardHistory()

  const catalogReqRef = useRef(0)
  const boardReqRef = useRef(0)
  const boardMigratedRef = useRef(false)
  const storedRef = useRef(stored)
  storedRef.current = stored
  const activeRunsRef = useRef(new Map<string, WebRun>())
  const synthRunsRef = useRef(new Map<string, SynthRun>())
  const macAxWaitersRef = useRef(new Map<string, () => void>())
  const dispatches = useRef(new Set<{ boardId: string; stopped: boolean }>())
  const streamClock = useRef(0)
  const receivedAt = useRef(new Map<string, number>())
  const turnsByBoardRef = useRef(turnsByBoard)
  turnsByBoardRef.current = turnsByBoard
  const boardSavePromisesRef = useRef(new Map<string, Promise<void>>())
  const dirtyCoreTurnsRef = useRef(new Map<string, { explicitWinner?: boolean }>())
  const lastCoreSyncSigRef = useRef(new Map<string, string>())
  const turnSaveQueueRef = useRef(new Map<string, Promise<void>>())
  const turnSaveInFlightRef = useRef(new Map<string, number>())

  const coreTurnSyncSig = useCallback((turn: BoardTurn) => {
    const resSig = turn.targetKeys
      .map((k) => {
        const r = turn.results[k]
        if (!r) return `${k}:none`
        const bodyPart = r.status === 'streaming' ? 'streaming' : `${r.status}:${r.text.length}:${r.error ?? ''}:${r.latencyMs ?? ''}`
        return `${k}:${bodyPart}:${r.roundId ?? ''}:${r.sentMessageId ?? ''}:${r.replyMessageId ?? ''}:${r.replyDocuments?.length ?? 0}`
      })
      .join('|')
    return `${turn.winnerKey ?? ''}\0${turn.turnKind ?? ''}\0${turn.quotedRef?.turnId ?? ''}\0${turn.wirePrompt?.length ?? 0}\0${resSig}`
  }, [])

  const markTurnDirtyForCore = useCallback((boardId: string, turnId: string, opts?: { explicitWinner?: boolean }) => {
    const key = `${boardId}\0${turnId}`
    const prev = dirtyCoreTurnsRef.current.get(key)
    dirtyCoreTurnsRef.current.set(key, {
      explicitWinner: Boolean(prev?.explicitWinner || opts?.explicitWinner),
    })
  }, [])

  useEffect(() => {
    saveStoredState(stored)
  }, [stored])

  const loadCharacters = useCallback(async () => {
    const req = ++catalogReqRef.current
    try {
      const res = await api.call<{ characters: ChatCharacterSummary[] }>('chats.list')
      if (req !== catalogReqRef.current) return
      setCharacters(res.characters ?? [])
      setCatalogError('')
    } catch (cause) {
      if (req === catalogReqRef.current) {
        setCatalogError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }, [])

  const loadCoreBoardHistory = useCallback(async (boardId: string) => {
    try {
      const res = await api.call<{
        turns?: ChatBoardTurn[]
        clearedAt?: number | null
        deletedTurnIds?: string[]
      }>('chats.board-history', { id: boardId, limit: 100 })
      const coreTurns = res?.turns ?? []
      const clearedAt = typeof res?.clearedAt === 'number' && Number.isFinite(res.clearedAt) ? res.clearedAt : null
      const deletedSet = new Set(Array.isArray(res?.deletedTurnIds) ? res.deletedTurnIds : [])
      if (!coreTurns.length && clearedAt === null && deletedSet.size === 0) return
      setTurnsByBoard((prev) => {
        const localTurns = prev[boardId] ?? []
        const byId = new Map<string, BoardTurn>()
        let changed = false
        for (const lt of localTurns) {
          if (deletedSet.has(lt.id) || (clearedAt !== null && lt.createdAt <= clearedAt)) {
            const syncKey = `${boardId}\0${lt.id}`
            dirtyCoreTurnsRef.current.delete(syncKey)
            lastCoreSyncSigRef.current.delete(syncKey)
            changed = true
            continue
          }
          byId.set(lt.id, lt)
        }
        for (const ct of coreTurns) {
          const syncKey = `${boardId}\0${ct.id}`
          const localWritePending = (turnSaveInFlightRef.current.get(syncKey) ?? 0) > 0 || dirtyCoreTurnsRef.current.has(syncKey)
          const existing = byId.get(ct.id)
          const mergedResults: Record<string, BoardTargetResult> = { ...(existing?.results ?? {}) }
          for (const [key, cr] of Object.entries(ct.results ?? {})) {
            const prevRes = mergedResults[key]
            const incomingTerminal = !busyResult(cr)
            const prevTerminal = prevRes ? !busyResult(prevRes) : false
            const shouldAdopt =
              !prevRes ||
              (incomingTerminal && !prevTerminal) ||
              cr.updatedAt > prevRes.updatedAt ||
              (cr.updatedAt === prevRes.updatedAt && (cr.text?.length ?? 0) > (prevRes.text?.length ?? 0))
            if (shouldAdopt) {
              mergedResults[key] = {
                ...(prevRes ?? {}),
                ...cr,
              }
            }
          }
          const resolvedWinnerKey = localWritePending ? existing?.winnerKey : ct.winnerKey
          const resolvedWirePrompt = ct.wirePrompt ?? existing?.wirePrompt
          const resolvedTurnKind = ct.turnKind ?? existing?.turnKind
          const resolvedQuotedRef = ct.quotedRef ?? existing?.quotedRef
          const nextTurn: BoardTurn = {
            id: ct.id,
            prompt: ct.prompt,
            ...(resolvedWirePrompt ? { wirePrompt: resolvedWirePrompt } : {}),
            ...(resolvedTurnKind ? { turnKind: resolvedTurnKind } : {}),
            ...(resolvedQuotedRef ? { quotedRef: resolvedQuotedRef } : {}),
            ...(resolvedWinnerKey ? { winnerKey: resolvedWinnerKey } : {}),
            ...(existing?.images ? { images: existing.images } : {}),
            ...(ct.appliedPrefix ? { appliedPrefix: ct.appliedPrefix } : existing?.appliedPrefix ? { appliedPrefix: existing.appliedPrefix } : {}),
            ...(ct.skills?.length ? { skills: ct.skills } : existing?.skills?.length ? { skills: existing.skills } : {}),
            createdAt: ct.createdAt,
            targetKeys: ct.targetKeys,
            results: mergedResults,
          }
          const metadataChanged =
            !existing ||
            existing.winnerKey !== nextTurn.winnerKey ||
            existing.wirePrompt !== nextTurn.wirePrompt ||
            existing.turnKind !== nextTurn.turnKind ||
            JSON.stringify(existing.quotedRef ?? null) !== JSON.stringify(nextTurn.quotedRef ?? null) ||
            JSON.stringify(existing.results) !== JSON.stringify(mergedResults)
          if (metadataChanged) {
            byId.set(ct.id, nextTurn)
            if (!localWritePending) {
              lastCoreSyncSigRef.current.set(syncKey, coreTurnSyncSig(nextTurn))
            }
            changed = true
          }
        }
        if (!changed) return prev
        const merged = Array.from(byId.values()).sort((a, b) => a.createdAt - b.createdAt)
        return { ...prev, [boardId]: merged }
      })
    } catch {
      // Board may not be persisted in Core yet
    }
  }, [coreTurnSyncSig, setTurnsByBoard])

  const persistBoardToCore = useCallback(async (board: BoardDefinition) => {
    const task = (async () => {
      try {
        const saved = await api.call<ChatBoardView>('chats.board-save', {
          id: board.id,
          name: board.name,
          description: board.description ?? '',
          icon: board.icon,
          accent: board.accent,
          targetKeys: board.targetKeys,
          mutedKeys: board.mutedKeys ?? [],
          ...(board.defaultSlots !== undefined ? { defaultSlots: board.defaultSlots } : {}),
          ...(board.freshPerSend !== undefined ? { freshPerSend: Boolean(board.freshPerSend) } : {}),
          columns: board.columns,
          systemPrefix: board.systemPrefix ?? '',
          pinned: Boolean(board.pinned),
        })
        setStored((prev) => ({
          ...prev,
          boards: prev.boards.map((b) =>
            b.id === saved.id
              ? {
                  ...b,
                  revision: saved.revision,
                  accessCount: saved.access?.grants?.length ?? b.accessCount ?? 0,
                  coreTurnCount: typeof saved.turnCount === 'number' ? saved.turnCount : b.coreTurnCount,
                }
              : b,
          ),
        }))
      } catch {
        // Keep local state resilient if targets are transient or unlinked
      }
    })()
    boardSavePromisesRef.current.set(board.id, task)
    try {
      await task
    } finally {
      if (boardSavePromisesRef.current.get(board.id) === task) {
        boardSavePromisesRef.current.delete(board.id)
      }
    }
  }, [])

  const flushTurnToCore = useCallback(
    (boardId: string, turn: BoardTurn, explicitWinner: boolean) => {
      const syncKey = `${boardId}\0${turn.id}`
      const prevQueue = turnSaveQueueRef.current.get(syncKey) ?? Promise.resolve()
      turnSaveInFlightRef.current.set(syncKey, (turnSaveInFlightRef.current.get(syncKey) ?? 0) + 1)
      const nextQueue = prevQueue
        .catch(() => {})
        .then(async () => {
          const pendingBoardSave = boardSavePromisesRef.current.get(boardId)
          if (pendingBoardSave) await pendingBoardSave
          const currentBoard = storedRef.current.boards.find((b) => b.id === boardId)
          if (currentBoard && !currentBoard.revision) {
            await persistBoardToCore(currentBoard)
          }
          const latestTurn = (turnsByBoardRef.current[boardId] ?? []).find((t) => t.id === turn.id) ?? turn
          const cleanResults: Record<string, BoardTargetResult> = {}
          for (const [k, r] of Object.entries(latestTurn.results)) {
            const { uploadedImages: _u, attachments: _a, ...rest } = r
            cleanResults[k] = rest
          }
          await api.call('chats.board-turn-save', {
            id: boardId,
            turnId: latestTurn.id,
            prompt: latestTurn.prompt,
            ...(latestTurn.wirePrompt ? { wirePrompt: latestTurn.wirePrompt } : {}),
            ...(latestTurn.turnKind ? { turnKind: latestTurn.turnKind } : {}),
            ...(latestTurn.quotedRef ? { quotedRef: latestTurn.quotedRef } : {}),
            ...(explicitWinner
              ? { winnerKey: latestTurn.winnerKey ?? null }
              : latestTurn.winnerKey
                ? { winnerKey: latestTurn.winnerKey }
                : {}),
            ...(latestTurn.appliedPrefix ? { appliedPrefix: latestTurn.appliedPrefix } : {}),
            ...(latestTurn.skills?.length ? { skills: latestTurn.skills } : {}),
            targetKeys: latestTurn.targetKeys,
            results: cleanResults,
            createdAt: latestTurn.createdAt,
          })
          lastCoreSyncSigRef.current.set(syncKey, coreTurnSyncSig(latestTurn))
        })
        .catch(() => {
          // Keep UI resilient if Core rejects transient unlinked board
        })
        .finally(() => {
          const rem = (turnSaveInFlightRef.current.get(syncKey) ?? 1) - 1
          if (rem <= 0) turnSaveInFlightRef.current.delete(syncKey)
          else turnSaveInFlightRef.current.set(syncKey, rem)
          if (turnSaveQueueRef.current.get(syncKey) === nextQueue) {
            turnSaveQueueRef.current.delete(syncKey)
          }
        })
      turnSaveQueueRef.current.set(syncKey, nextQueue)
    },
    [coreTurnSyncSig, persistBoardToCore],
  )

  useEffect(() => {
    if (dirtyCoreTurnsRef.current.size === 0) return
    const pending = Array.from(dirtyCoreTurnsRef.current.entries())
    dirtyCoreTurnsRef.current.clear()
    for (const [key, meta] of pending) {
      const sep = key.indexOf('\0')
      if (sep < 0) continue
      const boardId = key.slice(0, sep)
      const turnId = key.slice(sep + 1)
      const turn = (turnsByBoard[boardId] ?? []).find((t) => t.id === turnId)
      if (!turn) continue
      const sig = coreTurnSyncSig(turn)
      if (!meta.explicitWinner && lastCoreSyncSigRef.current.get(key) === sig) continue
      lastCoreSyncSigRef.current.set(key, sig)
      flushTurnToCore(boardId, turn, Boolean(meta.explicitWinner))
    }
  }, [coreTurnSyncSig, flushTurnToCore, turnsByBoard])

  const loadCoreBoards = useCallback(async () => {
    const req = ++boardReqRef.current
    try {
      const res = await api.call<{ boards?: ChatBoardView[] }>('chats.board-list')
      if (req !== boardReqRef.current) return
      const coreBoards = res?.boards ?? []
      if (coreBoards.length > 0) {
        const mapped: BoardDefinition[] = coreBoards.map((b) => ({
          id: b.id,
          name: b.name,
          description: b.description ?? '',
          icon: VALID_ICONS.has(b.icon) ? b.icon : 'broadcast',
          accent: VALID_ACCENTS.has(b.accent) ? b.accent : 'indigo',
          targetKeys: b.targetKeys ?? [],
          mutedKeys: b.mutedKeys ?? [],
          ...(b.defaultSlots !== undefined ? { defaultSlots: b.defaultSlots } : {}),
          ...(b.freshPerSend !== undefined ? { freshPerSend: Boolean(b.freshPerSend) } : {}),
          columns: VALID_COLS.has(b.columns) ? b.columns : 'auto',
          systemPrefix: b.systemPrefix ?? '',
          pinned: Boolean(b.pinned),
          revision: b.revision,
          accessCount: b.access?.grants?.length ?? 0,
          coreTurnCount: typeof b.turnCount === 'number' ? b.turnCount : 0,
          createdAt: b.createdAt,
          updatedAt: b.updatedAt,
        }))
        setStored((prev) => {
          const activeId = mapped.some((b) => b.id === prev.activeBoardId) ? prev.activeBoardId : mapped[0].id
          return { boards: mapped, activeBoardId: activeId }
        })
        const activeId = mapped.some((b) => b.id === storedRef.current.activeBoardId)
          ? storedRef.current.activeBoardId
          : mapped[0].id
        void loadCoreBoardHistory(activeId)
      } else if (!boardMigratedRef.current) {
        boardMigratedRef.current = true
        const current = storedRef.current.boards
        const [charRes] = await Promise.all([
          api.call<{ characters?: ChatCharacterSummary[] }>('chats.list').catch(() => ({ characters: [] })),
        ])
        const validWebIds = new Set((charRes.characters ?? []).map((c) => c.id))
        const validBotIds = new Set(groups.filter((g) => g.bot).map((g) => g.id))
        for (const localBoard of current) {
          const cleanTargets = localBoard.targetKeys.filter((k) =>
            k.startsWith('web:') ? validWebIds.has(k.slice(4)) : k.startsWith('bot:') ? validBotIds.has(k.slice(4)) : false,
          )
          await persistBoardToCore({ ...localBoard, targetKeys: cleanTargets })
        }
      }
    } catch {
      // Ignore if Core does not expose board-list yet
    }
  }, [groups, loadCoreBoardHistory, persistBoardToCore])

  useEffect(() => {
    if (active) {
      void loadCharacters()
      void loadCoreBoards()
    }
  }, [active, loadCharacters, loadCoreBoards])

  useEffect(() => {
    if (active && historyLoaded && stored.activeBoardId) {
      void loadCoreBoardHistory(stored.activeBoardId)
    }
  }, [active, historyLoaded, loadCoreBoardHistory, stored.activeBoardId])

  const providerLookup = useMemo(() => {
    const map = new Map<ChatProviderId, { name: string; accentHex: string; models?: ChatProviderModelOption[] }>()
    for (const p of status?.providers ?? []) {
      map.set(p.id, { name: p.name, accentHex: p.accentHex, models: p.models })
    }
    return map
  }, [status?.providers])

  const webTargets = useMemo<BoardTarget[]>(() => {
    return characters
      .filter((char) => !isRetiredChatProvider(char.providerId) && char.providerId !== 'fixture')
      .map((char) => {
        const pInfo = providerLookup.get(char.providerId)
        const cap = getProviderProfile(char.providerId)
        const fallback = VENDOR_META[char.providerId] ?? { label: char.providerId, color: '#6366f1' }
        const localizedVendor = getProviderShortLabel(cap, isZh) || fallback.label
        const detectedMode = detectCharacterModeId(char.providerId, char.providerMode, char.tools, char.effort)
        const modeLabel = detectedMode !== 'chat' ? formatProviderModeLabel(char.providerId, detectedMode, isZh, true) : undefined
        const resolvedModels =
          modelsByCharacterId[char.id]?.length
            ? modelsByCharacterId[char.id]
            : modelsByProviderId[char.providerId]?.length
              ? modelsByProviderId[char.providerId]
              : (pInfo?.models ?? [])
        const rawModelValue = char.model || detectedModelByCharId[char.id] || undefined
        return {
          key: `web:${char.id}`,
          kind: 'web',
          id: char.id,
          name: char.name,
          vendorId: char.providerId,
          vendorLabel: char.accountId ? `Copilot · ${char.accountId}` : localizedVendor,
          accentColor: char.color || pInfo?.accentHex || fallback.color,
          model: chatModelLabel(char.providerId, rawModelValue),
          rawModel: rawModelValue,
          ...(detectedMode !== 'chat' ? { providerMode: detectedMode, modeLabel } : {}),
          availableModels: resolvedModels,
          supportsModelSwitch: Boolean(cap.supportsModelSwitch && char.transport !== 'mac_ax'),
          transport: char.transport,
          character: char,
        }
      })
  }, [characters, detectedModelByCharId, isZh, modelsByCharacterId, modelsByProviderId, providerLookup])

  const botTargets = useMemo<BoardTarget[]>(() => {
    return groups
      .filter((g) => Boolean(g.bot))
      .map((group) => {
        const provider = group.bot!.provider
        const meta = VENDOR_META[provider] ?? { label: provider === 'dots' ? 'Dot' : 'Grok', color: '#64748b' }
        return {
          key: `bot:${group.id}`,
          kind: 'bot',
          id: group.id,
          name: group.name,
          vendorId: provider,
          vendorLabel: meta.label,
          accentColor: meta.color,
          group,
        }
      })
  }, [groups])

  const allTargets = useMemo<BoardTarget[]>(() => [...webTargets, ...botTargets], [webTargets, botTargets])

  const targetsByKey = useMemo(() => {
    const map = new Map<string, BoardTarget>()
    for (const t of allTargets) map.set(t.key, t)
    return map
  }, [allTargets])

  const activeBoard = useMemo(
    () => stored.boards.find((b) => b.id === stored.activeBoardId) ?? stored.boards[0],
    [stored],
  )

  const mutedKeySet = useMemo(() => new Set(activeBoard.mutedKeys ?? []), [activeBoard.mutedKeys])

  const selectedTargets = useMemo(
    () =>
      activeBoard.targetKeys
        .map((key) => targetsByKey.get(key))
        .filter((t): t is BoardTarget => Boolean(t)),
    [activeBoard.targetKeys, targetsByKey],
  )

  const enabledTargets = useMemo(
    () => selectedTargets.filter((t) => !mutedKeySet.has(t.key)),
    [mutedKeySet, selectedTargets],
  )

  const sameVendorGroups = useMemo(() => {
    const counts = new Map<string, number>()
    if (enabledTargets.length > 0 && !activeBoard.freshPerSend) {
      for (const t of enabledTargets) {
        const v = canonicalBoardVendor(t.vendorId)
        counts.set(v, (counts.get(v) ?? 0) + 1)
      }
    } else if (activeBoard.defaultSlots?.length) {
      for (const s of activeBoard.defaultSlots) {
        const v = canonicalBoardVendor(s.providerId)
        counts.set(v, (counts.get(v) ?? 0) + Math.max(0, Number(s.count) || 0))
      }
    }
    return [...counts.entries()].filter(([, count]) => count > 1)
  }, [activeBoard.defaultSlots, activeBoard.freshPerSend, enabledTargets])

  const activeTurns = useMemo(
    () => turnsByBoard[activeBoard.id] ?? [],
    [turnsByBoard, activeBoard.id],
  )

  const activeSynthesis = synthesisByBoard[activeBoard.id] ?? null

  const isStreaming = useMemo(
    () =>
      activeTurns.some((turn) =>
        Object.values(turn.results).some((r) => r.status === 'sending' || r.status === 'streaming'),
      ) || Boolean(activeSynthesis && (activeSynthesis.status === 'sending' || activeSynthesis.status === 'streaming')),
    [activeSynthesis, activeTurns],
  )

  const updateTurnResult = useCallback(
    (boardId: string, turnId: string, targetKey: string, updater: (prev: BoardTargetResult) => BoardTargetResult) => {
      markTurnDirtyForCore(boardId, turnId)
      setTurnsByBoard((prev) => {
        const boardTurns = prev[boardId]
        if (!boardTurns) return prev
        const idx = boardTurns.findIndex((t) => t.id === turnId)
        if (idx === -1) return prev
        const turn = boardTurns[idx]
        const old = turn.results[targetKey]
        if (!old) return prev
        const nextResult = updater(old)
        if (old === nextResult) return prev
        const nextTurns = boardTurns.slice()
        nextTurns[idx] = {
          ...turn,
          results: { ...turn.results, [targetKey]: nextResult },
        }
        return { ...prev, [boardId]: nextTurns }
      })
    },
    [markTurnDirtyForCore, setTurnsByBoard],
  )

  // Read ALL bot replies belonging to this user message (supports multi-bot Grok Groups without dropping Bot #2/#3).
  const refreshBotReply = useCallback(async (boardId: string, turnId: string, groupId: string, sentId: string) => {
    const history = await api.call<ChatHistory>('chat.history', { id: groupId, around: sentId, limit: 50 })
    const index = history.messages.findIndex((m) => m.id === sentId)
    if (index < 0) return
    const sent = history.messages[index]
    const sentCreatedAt = typeof sent.createdAt === 'number' ? sent.createdAt : 0
    const sentTextNorm = (sent.text || '').trim()
    const replies: ChatMessage[] = []
    let interruptedByDistinctUserMsg = false
    for (const msg of history.messages.slice(index + 1)) {
      if (msg.kind !== 'message') continue
      // Ignore historical backfilled entries whose timestamp is clearly older than our sent message
      // (e.g. Dot catchUp syncing older history after a broadcast send).
      if (sentCreatedAt > 0 && typeof msg.createdAt === 'number' && msg.createdAt < sentCreatedAt - 15_000) {
        continue
      }
      if (isBotReplyMessage(msg, groupId)) {
        if (!msg.deletedAt) replies.push(msg)
        continue
      }
      // Ignore duplicate identical echoes of this exact outgoing prompt within 60s instead of failing the turn.
      const isDuplicateEcho =
        msg.author.kind === 'operator' &&
        sentTextNorm.length > 0 &&
        (msg.text || '').trim() === sentTextNorm &&
        Math.abs((msg.createdAt || 0) - sentCreatedAt) < 60_000
      if (isDuplicateEcho) continue
      interruptedByDistinctUserMsg = true
      break
    }
    const targetGroup = targetsByKey.get(`bot:${groupId}`)?.group
    const isMultiBotGroup = targetGroup?.bot?.kind === 'group'

    updateTurnResult(boardId, turnId, 'bot:' + groupId, (current) => {
      if (current.sentMessageId !== sentId || current.status === 'stopped') return current
      if (sent.bot?.delivery === 'rejected' || sent.bot?.delivery === 'uncertain') {
        return { ...current, status: 'error', error: sent.bot.error || 'Check delivery in the provider conversation.' }
      }
      if (!replies.length) {
        if (busyResult(current) && interruptedByDistinctUserMsg) {
          return {
            ...current,
            status: 'error',
            error: 'Another message was sent before a reply could be matched.',
            statusText: undefined,
          }
        }
        return current
      }

      const combinedText =
        replies.length === 1 && !isMultiBotGroup
          ? replies[0].text
          : replies
              .map((m) => {
                const who = m.authorName || m.bot?.authorAgentId || ''
                return who && (replies.length > 1 || isMultiBotGroup) ? `**${who}**\n${m.text}` : m.text
              })
              .join('\n\n---\n\n')

      const combinedAttachments = replies.flatMap((m) => m.attachments ?? [])
      const anyGenerating = replies.some((m) => Boolean(m.bot?.generating))
      const status: BoardTargetStatus = anyGenerating ? 'streaming' : 'done'
      const primaryReply = replies[replies.length - 1]
      if (
        current.status === status &&
        current.text === combinedText &&
        current.replyMessageId === primaryReply.id &&
        JSON.stringify(current.attachments ?? []) === JSON.stringify(combinedAttachments)
      ) {
        return current
      }
      return {
        ...current,
        status,
        replyMessageId: primaryReply.id,
        attachments: combinedAttachments,
        text: combinedText,
        error: undefined,
        statusText: undefined,
        updatedAt: Date.now(),
      }
    })
  }, [targetsByKey, updateTurnResult])

  const refreshBotReplies = useCallback(
    (groupId: string) => {
      for (const [boardId, turns] of Object.entries(turnsByBoardRef.current)) {
        const latest = [...turns].reverse().find((turn) => turn.results['bot:' + groupId]?.sentMessageId)
        for (const turn of turns) {
          const r = turn.results['bot:' + groupId]
          if (!r?.sentMessageId || (!busyResult(r) && turn !== latest)) continue
          void refreshBotReply(boardId, turn.id, groupId, r.sentMessageId).catch(() => {})
        }
      }
    },
    [refreshBotReply],
  )

  const applyStream = useCallback(
    (info: WebRun, stream: Exclude<ChatsStreamEvent, { event: 'complete' }>) => {
      if (info.roundIds[stream.characterId] !== stream.roundId) return
      updateTurnResult(info.boardId, info.turnId, 'web:' + stream.characterId, (current) => {
        if (current.runId !== stream.runId || current.roundId !== stream.roundId || !busyResult(current)) return current
        const next: BoardTargetResult = {
          ...current,
          updatedAt: Date.now(),
          ...('thinkingText' in stream && stream.thinkingText ? { thinkingText: stream.thinkingText } : {}),
          ...('researchState' in stream && stream.researchState ? { researchState: stream.researchState } : {}),
          ...('toolCalls' in stream && stream.toolCalls?.length ? { toolCalls: stream.toolCalls } : {}),
          ...('citations' in stream && stream.citations?.length ? { citations: stream.citations } : {}),
          ...('interactiveActions' in stream && stream.interactiveActions?.length
            ? { interactiveActions: stream.interactiveActions }
            : {}),
          ...('nativeSelections' in stream && stream.nativeSelections?.length
            ? { nativeSelections: stream.nativeSelections }
            : {}),
          ...('imageGen' in stream && stream.imageGen
            ? { imageGen: stream.imageGen }
            : {}),
        }
        switch (stream.event) {
          case 'start':
            return {
              ...next,
              status: 'streaming',
              statusText: current.statusText === 'staggered_queue' ? 'staggered_queue' : 'Starting…',
            }
          case 'status':
            return { ...next, status: 'streaming', statusText: stream.phase }
          case 'chunk':
            return { ...next, status: 'streaming', text: stream.fullText, statusText: undefined }
          case 'done':
            return {
              ...next,
              status: 'done',
              text: stream.fullText,
              latencyMs: stream.latencyMs,
              statusText: undefined,
              error: undefined,
              imageGen: undefined,
              replyDocuments: replyDocumentsForRound({
                assistantText: stream.fullText,
                sessionUrl: stream.currentUrl,
                replyDocuments: stream.replyDocuments,
              }),
            }
          case 'error':
            return { ...next, status: 'error', error: stream.error, statusText: undefined, imageGen: undefined }
        }
      })
    },
    [updateTurnResult],
  )

  const applySynthStream = useCallback((info: SynthRun, stream: Exclude<ChatsStreamEvent, { event: 'complete' }>) => {
    if (info.characterId !== stream.characterId || info.roundId !== stream.roundId) return
    setSynthesisByBoard((prev) => {
      const cur = prev[info.boardId]
      if (!cur || cur.id !== info.synthId || (cur.status !== 'sending' && cur.status !== 'streaming')) return prev
      const base: BoardSynthesisState = {
        ...cur,
        ...('thinkingText' in stream && stream.thinkingText ? { thinkingText: stream.thinkingText } : {}),
      }
      switch (stream.event) {
        case 'start':
        case 'status':
          return { ...prev, [info.boardId]: { ...base, status: 'streaming' } }
        case 'chunk':
          return { ...prev, [info.boardId]: { ...base, status: 'streaming', text: stream.fullText } }
        case 'done':
          return {
            ...prev,
            [info.boardId]: { ...base, status: 'done', text: stream.fullText, latencyMs: stream.latencyMs, error: undefined },
          }
        case 'error':
          return { ...prev, [info.boardId]: { ...base, status: 'error', error: stream.error } }
      }
    })
  }, [])

  const finishRun = useCallback((runId: string) => {
    const info = activeRunsRef.current.get(runId)
    if (info) for (const round of Object.values(info.roundIds)) receivedAt.current.delete(round)
    activeRunsRef.current.delete(runId)
    synthRunsRef.current.delete(runId)
    macAxWaitersRef.current.get(runId)?.()
    macAxWaitersRef.current.delete(runId)
  }, [])

  const reconcileRun = useCallback(
    async (runId: string, info: WebRun) => {
      const sequence = streamClock.current
      let snapshot: Follow | null = null
      try {
        snapshot = await api.call<Follow>('chats.follow', { runId })
      } catch {
        snapshot = null
      }
      if (snapshot) {
        for (const event of snapshot.events) {
          if (event.event === 'complete' || (receivedAt.current.get(event.roundId) ?? 0) > sequence) continue
          applyStream(info, event)
        }
        if (snapshot.active) return
      }
      // Core restart, pruned event buffer, or missing run: the stored round is authoritative.
      await Promise.all(
        Object.entries(info.roundIds).map(async ([id, roundId]) => {
          try {
            const round = await api.call<ChatRound>('chats.round', { id, roundId })
            updateTurnResult(info.boardId, info.turnId, 'web:' + id, (current) => {
              if (current.runId !== runId || current.roundId !== roundId || current.status === 'stopped') return current
              return {
                ...current,
                text: round.assistantText,
                thinkingText: round.thinkingText || current.thinkingText,
                toolCalls: round.toolCalls?.length ? round.toolCalls : current.toolCalls,
                citations: round.citations?.length ? round.citations : current.citations,
                interactiveActions: round.interactiveActions?.length ? round.interactiveActions : current.interactiveActions,
                nativeSelections: round.nativeSelections?.length ? round.nativeSelections : current.nativeSelections,
                latencyMs: round.latencyMs,
                error: round.error,
                replyDocuments: replyDocumentsForRound(round),
                researchState: round.researchState,
                status: round.status === 'interrupted' ? 'stopped' : round.status,
                statusText: undefined,
                updatedAt: Date.now(),
              }
            })
          } catch {
            // Character deleted or round missing — prevent permanent stuck spinner!
            updateTurnResult(info.boardId, info.turnId, 'web:' + id, (current) => {
              if (current.runId !== runId || current.roundId !== roundId || !busyResult(current)) return current
              return {
                ...current,
                status: 'error',
                error: 'Session could not be resumed. Please retry.',
                statusText: undefined,
                updatedAt: Date.now(),
              }
            })
          }
        }),
      )
      finishRun(runId)
    },
    [applyStream, finishRun, updateTurnResult],
  )

  const resumeTurns = useCallback(() => {
    const runs = new Map<string, WebRun>()
    for (const [boardId, turns] of Object.entries(turnsByBoardRef.current)) {
      for (const turn of turns) {
        for (const [key, result] of Object.entries(turn.results)) {
          if (!busyResult(result)) continue
          if (result.runId && result.roundId && key.startsWith('web:')) {
            const info = runs.get(result.runId) ?? { boardId, turnId: turn.id, roundIds: {} }
            info.roundIds[key.slice(4)] = result.roundId
            runs.set(result.runId, info)
          } else if (result.sentMessageId && key.startsWith('bot:')) {
            void refreshBotReply(boardId, turn.id, key.slice(4), result.sentMessageId).catch(() => {
              updateTurnResult(boardId, turn.id, key, (r) =>
                busyResult(r) ? { ...r, status: 'error', error: 'Bot reply stream could not be resumed.', statusText: undefined } : r,
              )
            })
          } else if (![...dispatches.current].some((task) => task.boardId === boardId)) {
            updateTurnResult(boardId, turn.id, key, (r) => ({
              ...r,
              status: 'error',
              error: uiText('Delivery was not confirmed. Check the conversation before retrying.'),
            }))
          }
        }
      }
    }
    for (const [runId, info] of runs) {
      activeRunsRef.current.set(runId, info)
      void reconcileRun(runId, info).catch(() => {})
    }
  }, [refreshBotReply, reconcileRun, updateTurnResult])

  const restoreSavedReply = useCallback(
    async (id: string, roundId: string) => {
      const key = 'web:' + id
      const matches = Object.entries(turnsByBoardRef.current).flatMap(([boardId, turns]) =>
        turns.filter((turn) => turn.results[key]?.roundId === roundId).map((turn) => ({ boardId, turnId: turn.id })),
      )
      if (!matches.length) return
      const round = await api.call<ChatRound>('chats.round', { id, roundId })
      if (round.status !== 'done' || !round.assistantText || mayHaveLateReply(round.assistantText)) return
      const hasRecoveredImage = round.tools?.includes('image') && round.assistantText.includes('![')
      for (const { boardId, turnId } of matches) {
        updateTurnResult(boardId, turnId, key, (old) =>
          old.roundId === roundId &&
          old.status !== 'stopped' &&
          (mayHaveLateReply(old.text, old.error) || (hasRecoveredImage && !old.text.includes('![')))
            ? {
                ...old,
                status: 'done',
                text: round.assistantText,
                thinkingText: round.thinkingText || old.thinkingText,
                toolCalls: round.toolCalls?.length ? round.toolCalls : old.toolCalls,
                citations: round.citations?.length ? round.citations : old.citations,
                interactiveActions: round.interactiveActions?.length ? round.interactiveActions : old.interactiveActions,
                error: undefined,
                statusText: undefined,
                updatedAt: Date.now(),
                replyDocuments: replyDocumentsForRound(round),
                researchState: round.researchState,
              }
            : old,
        )
      }
    },
    [updateTurnResult],
  )

  useEffect(() => {
    if (!active || !historyLoaded) return
    const turns = turnsByBoardRef.current[stored.activeBoardId] ?? []
    for (const turn of turns) {
      for (const [key, row] of Object.entries(turn.results ?? {})) {
        if (key.startsWith('web:') && row.roundId && mayHaveLateReply(row.text, row.error)) {
          void restoreSavedReply(key.slice(4), row.roundId).catch(() => {})
        }
      }
    }
  }, [active, historyLoaded, stored.activeBoardId, restoreSavedReply])

  useEffect(() => {
    if (historyLoaded) resumeTurns()
  }, [historyLoaded, resumeTurns])

  useEffect(
    () =>
      api.onEvent((event) => {
        if (event.channel === 'chats:stream') {
          const stream = event.payload as ChatsStreamEvent
          const synthInfo = synthRunsRef.current.get(stream.runId)
          if (synthInfo) {
            if (stream.event === 'complete') finishRun(stream.runId)
            else applySynthStream(synthInfo, stream)
            return
          }
          const info = activeRunsRef.current.get(stream.runId)
          if (!info) return
          if (stream.event === 'complete') {
            finishRun(stream.runId)
            if (active) void loadCharacters()
          } else {
            receivedAt.current.set(stream.roundId, ++streamClock.current)
            applyStream(info, stream)
          }
        } else if (event.channel === 'chat:changed' && event.payload?.id) {
          refreshBotReplies(event.payload.id)
        } else if (event.channel === 'bot:stream' && event.payload?.botId) {
          const payload = event.payload as { botId: string; kind?: string; error?: string }
          const groupId = payload.botId
          if (payload.kind === 'message' || payload.kind === 'done') {
            refreshBotReplies(groupId)
          } else if (payload.kind === 'thinking') {
            for (const [boardId, turns] of Object.entries(turnsByBoardRef.current)) {
              const latest = [...turns].reverse().find((turn) => busyResult(turn.results['bot:' + groupId]))
              if (!latest) continue
              updateTurnResult(boardId, latest.id, 'bot:' + groupId, (cur) =>
                busyResult(cur) && !cur.text ? { ...cur, status: 'streaming', statusText: 'thinking' } : cur,
              )
            }
          } else if (payload.kind === 'error' && payload.error) {
            for (const [boardId, turns] of Object.entries(turnsByBoardRef.current)) {
              const latest = [...turns].reverse().find((turn) => busyResult(turn.results['bot:' + groupId]))
              if (!latest) continue
              updateTurnResult(boardId, latest.id, 'bot:' + groupId, (cur) =>
                busyResult(cur) && cur.sentMessageId
                  ? { ...cur, status: 'error', error: payload.error, statusText: undefined, updatedAt: Date.now() }
                  : cur,
              )
            }
          }
        } else if (event.channel === 'chats:changed') {
          if (active) void loadCharacters()
          const change = event.payload as {
            kind?: string
            boardId?: string
            turnId?: string
            cleared?: boolean
            recovered?: boolean
            characterId?: string
            roundId?: string
          }
          if (change?.kind === 'boards' || change?.kind === 'board-access') {
            void loadCoreBoards()
          } else if (change?.kind === 'board-turn' && change.boardId) {
            if (change.cleared) {
              if (change.turnId) {
                const syncKey = `${change.boardId}\0${change.turnId}`
                dirtyCoreTurnsRef.current.delete(syncKey)
                lastCoreSyncSigRef.current.delete(syncKey)
                void deleteBoardTurn(change.boardId, change.turnId)
              } else {
                const prefix = `${change.boardId}\0`
                for (const k of Array.from(dirtyCoreTurnsRef.current.keys())) if (k.startsWith(prefix)) dirtyCoreTurnsRef.current.delete(k)
                for (const k of Array.from(lastCoreSyncSigRef.current.keys())) if (k.startsWith(prefix)) lastCoreSyncSigRef.current.delete(k)
                void clearBoardHistory(change.boardId)
              }
            } else {
              void loadCoreBoardHistory(change.boardId)
            }
          }
          if (change?.recovered && change.characterId && change.roundId) {
            void restoreSavedReply(change.characterId, change.roundId).catch(() => {})
          }
        } else if (event.channel === 'client:connected') {
          if (active) {
            void loadCharacters()
            void loadCoreBoards()
          }
          resumeTurns()
        }
      }),
    [active, applyStream, applySynthStream, clearBoardHistory, deleteBoardTurn, finishRun, loadCharacters, loadCoreBoardHistory, loadCoreBoards, refreshBotReplies, resumeTurns, restoreSavedReply, updateTurnResult],
  )

  // Safety reconciler while any Board card is streaming/sending so dropped WS events never leave a card stuck.
  useEffect(() => {
    if (!isStreaming) return
    const timer = window.setInterval(() => {
      for (const [runId, info] of activeRunsRef.current.entries()) {
        void reconcileRun(runId, info).catch(() => {})
      }
      for (const [boardId, turns] of Object.entries(turnsByBoardRef.current)) {
        for (const turn of turns) {
          for (const [key, res] of Object.entries(turn.results)) {
            if (!busyResult(res)) continue
            if (key.startsWith('bot:') && res.sentMessageId) {
              void refreshBotReply(boardId, turn.id, key.slice(4), res.sentMessageId).catch(() => {})
            }
          }
        }
      }
    }, 2500)
    return () => window.clearInterval(timer)
  }, [isStreaming, reconcileRun, refreshBotReply])

  const dispatchTargets = useCallback(
    async (
      boardId: string,
      turnId: string,
      targets: BoardTarget[],
      prompt: string,
      files: ChatsDraftFile[],
      skills?: ChatSkillRef[],
      composerSelections?: ChatComposerChoice[],
    ) => {
      const skillIds = skills?.length ? skills.map((s) => s.id || s.slug) : undefined
      const webNormal = targets.filter((t) => t.kind === 'web' && t.transport !== 'mac_ax')
      const webMacAx = targets.filter((t) => t.kind === 'web' && t.transport === 'mac_ax')
      const bots = targets.filter((t) => t.kind === 'bot')

      const dispatch = { boardId, stopped: false }
      dispatches.current.add(dispatch)
      const sendWeb = async (members: BoardTarget[], waitForCompletion: boolean, allowAttachments: boolean) => {
        if (!members.length || dispatch.stopped) return
        const effectiveAttachments = allowAttachments ? files : []
        if (!prompt.trim() && !effectiveAttachments.length && !skillIds?.length) {
          for (const t of members) {
            updateTurnResult(boardId, turnId, t.key, (current) => ({
              ...current,
              status: 'error',
              error: 'Mac Accessibility mode supports text prompts only.',
              statusText: undefined,
              updatedAt: Date.now(),
            }))
          }
          return
        }
        try {
          const { runId, roundIds } = await api.call<{ runId: string; roundIds: Record<string, string> }>('chats.send', {
            characterIds: members.map((t) => t.id),
            prompt,
            async: true,
            ...(skillIds?.length ? { skillIds } : {}),
            ...(composerSelections?.length ? { composerSelections } : {}),
            ...(effectiveAttachments.length ? { attachments: effectiveAttachments.map((file) => file.id) } : {}),
          })
          if (dispatch.stopped) {
            await api.call('chats.stop', { runId }).catch(() => {})
            return
          }
          const info: WebRun = { boardId, turnId, roundIds }
          activeRunsRef.current.set(runId, info)
          for (const t of members) {
            updateTurnResult(boardId, turnId, t.key, (current) => ({
              ...current,
              status: 'streaming',
              runId,
              roundId: roundIds[t.id],
              statusText: current.statusText === 'staggered_queue' ? 'staggered_queue' : 'Waiting for reply…',
              updatedAt: Date.now(),
            }))
          }
          const complete = waitForCompletion
            ? new Promise<void>((resolve) => macAxWaitersRef.current.set(runId, resolve))
            : undefined
          await reconcileRun(runId, info).catch(() => {})
          if (dispatch.stopped) {
            await api.call('chats.stop', { runId }).catch(() => {})
            finishRun(runId)
            return
          }
          await complete
        } catch (cause) {
          for (const t of members) {
            updateTurnResult(boardId, turnId, t.key, (current) =>
              busyResult(current)
                ? { ...current, status: 'error', error: (cause as Error).message, statusText: undefined, updatedAt: Date.now() }
                : current,
            )
          }
        }
      }
      const normalPromise = sendWeb(webNormal, false, true)
      const macAxPromise = (async () => {
        for (const t of webMacAx) await sendWeb([t], true, false)
      })()

      // Cloud Bots (Dot & Grok Bots/Groups) concurrently via chat.send — split images vs generic files!
      const botsPromise = Promise.allSettled(
        bots.map(async (t) => {
          try {
            const previous = turnsByBoardRef.current[boardId]?.find((turn) => turn.id === turnId)?.results[t.key]
            const uploadedMap = { ...previous?.uploadedImages }
            for (const file of files) {
              if (dispatch.stopped) return
              if (uploadedMap[file.id]) continue
              const upload = await api.call<{ destination: string }>('chats.attachment-to-bot', {
                groupId: t.id,
                attachmentId: file.id,
              })
              uploadedMap[file.id] = upload.destination
              updateTurnResult(boardId, turnId, t.key, (current) => ({ ...current, uploadedImages: { ...uploadedMap } }))
            }
            if (dispatch.stopped) return
            const imageDestinations = files.filter((f) => f.isImage).map((f) => uploadedMap[f.id]).filter(Boolean)
            const fileDestinations = files.filter((f) => !f.isImage).map((f) => uploadedMap[f.id]).filter(Boolean)
            const sent = await api.call<ChatMessage>('chat.send', {
              id: t.id,
              text: prompt,
              ...(skillIds?.length ? { skillIds } : {}),
              ...(imageDestinations.length ? { images: imageDestinations } : {}),
              ...(fileDestinations.length ? { files: fileDestinations } : {}),
            })
            if (dispatch.stopped) return
            updateTurnResult(boardId, turnId, t.key, (current) => ({
              ...current,
              status: 'streaming',
              statusText: 'Waiting for reply…',
              sentAfterSequence: sent.sequence,
              sentMessageId: sent.id,
              updatedAt: Date.now(),
            }))
            await refreshBotReply(boardId, turnId, t.id, sent.id).catch(() => {})
          } catch (cause) {
            if (dispatch.stopped) return
            const message = cause instanceof Error ? cause.message : String(cause)
            updateTurnResult(boardId, turnId, t.key, (prev) => ({
              ...prev,
              status: 'error',
              text: prev?.text ?? '',
              error: message,
              statusText: undefined,
              updatedAt: Date.now(),
            }))
          }
        }),
      )

      await Promise.allSettled([normalPromise, macAxPromise, botsPromise])
      dispatches.current.delete(dispatch)
    },
    [finishRun, reconcileRun, refreshBotReply, updateTurnResult],
  )

  const sendPrompt = useCallback(
    async (
      rawPrompt: string,
      options?: {
        usePrefix?: boolean
        images?: ChatsDraftFile[]
        targetKeysOverride?: string[]
        skills?: ChatSkillRef[]
        composerSelections?: ChatComposerChoice[]
        quotedRef?: BoardQuotedRef
        turnKind?: BoardTurnKind
        wirePromptOverride?: string
      },
    ) => {
      const prompt = rawPrompt.trim()
      const files = options?.images ?? []
      const skills = options?.skills?.length ? options.skills : undefined
      const composerSelections = options?.composerSelections?.length ? options.composerSelections : undefined
      const targets =
        options?.targetKeysOverride && options.targetKeysOverride.length > 0
          ? options.targetKeysOverride
              .map((k) => targetsByKey.get(k))
              .filter((t): t is BoardTarget => Boolean(t))
          : enabledTargets
      if ((!prompt && !files.length && !skills?.length) || targets.length === 0) return
      const boardId = activeBoard.id
      const prefix = options?.usePrefix === false ? '' : (activeBoard.systemPrefix?.trim() ?? '')
      const baseWire = options?.wirePromptOverride
        ? options.wirePromptOverride
        : options?.quotedRef
          ? buildQuotedWirePrompt(prompt, options.quotedRef, isZh)
          : prompt
      const dispatchedPrompt = prefix && !options?.wirePromptOverride ? `${prefix}\n\n${baseWire}` : baseWire
      const turnId = makeId('turn')
      const now = Date.now()
      const initialResults: Record<string, BoardTargetResult> = {}
      const seenVendor = new Map<string, number>()
      for (const t of targets) {
        const v = canonicalBoardVendor(t.vendorId)
        const seq = seenVendor.get(v) ?? 0
        seenVendor.set(v, seq + 1)
        initialResults[t.key] = {
          status: 'sending',
          text: '',
          statusText: seq > 0 ? 'staggered_queue' : 'Sending…',
          updatedAt: now,
        }
      }
      const turn: BoardTurn = {
        id: turnId,
        prompt,
        ...(dispatchedPrompt !== prompt ? { wirePrompt: dispatchedPrompt } : {}),
        ...(options?.turnKind ? { turnKind: options.turnKind } : {}),
        ...(options?.quotedRef ? { quotedRef: options.quotedRef } : {}),
        ...(files.length ? { images: files } : {}),
        ...(skills ? { skills } : {}),
        ...(composerSelections?.length ? { composerSelections } : {}),
        appliedPrefix: prefix && !options?.wirePromptOverride ? prefix : undefined,
        createdAt: now,
        targetKeys: targets.map((t) => t.key),
        results: initialResults,
      }
      markTurnDirtyForCore(boardId, turnId)
      setTurnsByBoard((prev) => ({
        ...prev,
        [boardId]: [...(prev[boardId] ?? []), turn],
      }))
      await dispatchTargets(boardId, turnId, targets, dispatchedPrompt, files, skills, composerSelections)
    },
    [activeBoard.id, activeBoard.systemPrefix, dispatchTargets, enabledTargets, isZh, markTurnDirtyForCore, setTurnsByBoard, targetsByKey],
  )

  const toggleTurnWinner = useCallback(
    (turnId: string, targetKey: string) => {
      const boardId = activeBoard.id
      markTurnDirtyForCore(boardId, turnId, { explicitWinner: true })
      setTurnsByBoard((prev) => {
        const list = prev[boardId]
        if (!list) return prev
        const idx = list.findIndex((t) => t.id === turnId)
        if (idx === -1) return prev
        const turn = list[idx]
        const nextWinner = turn.winnerKey === targetKey ? undefined : targetKey
        const nextList = list.slice()
        nextList[idx] = { ...turn, winnerKey: nextWinner }
        return { ...prev, [boardId]: nextList }
      })
    },
    [activeBoard.id, markTurnDirtyForCore, setTurnsByBoard],
  )

  const critiqueTarget = useCallback(
    async (turnId: string, sourceKey: string, zh: boolean): Promise<{ ok: true } | { ok: false; reason: 'no_source' | 'peers_muted' | 'no_peers' }> => {
      const boardId = activeBoard.id
      const turns = turnsByBoardRef.current[boardId] ?? []
      const turnIdx = turns.findIndex((t) => t.id === turnId)
      const turn = turnIdx >= 0 ? turns[turnIdx] : undefined
      const sourceResult = turn?.results[sourceKey]
      const sourceTarget = targetsByKey.get(sourceKey)
      if (!turn || !sourceResult?.text?.trim() || !sourceTarget) return { ok: false, reason: 'no_source' }
      const otherSelected = selectedTargets.filter((t) => t.key !== sourceKey)
      if (!otherSelected.length) return { ok: false, reason: 'no_peers' }
      const peerTargets = enabledTargets.filter((t) => t.key !== sourceKey)
      if (!peerTargets.length) return { ok: false, reason: 'peers_muted' }

      const rawAnswer = sourceResult.text.trim()
      const answerExcerpt = rawAnswer.length > 8000 ? `${rawAnswer.slice(0, 8000)}\n${zh ? '…（内容较长已截断）' : '…[truncated]'}` : rawAnswer
      const excerpt = rawAnswer.replace(/\s+/g, ' ').slice(0, 120)
      const quotedRef: BoardQuotedRef = {
        sourceKey,
        sourceName: sourceTarget.name,
        sourceVendor: sourceTarget.vendorLabel,
        turnId: turn.id,
        turnNum: turnIdx + 1,
        excerpt,
        fullText: rawAnswer,
        intent: 'critique',
      }
      const displayPrompt = zh
        ? `评审并挑刺「${sourceTarget.name}」的 #${turnIdx + 1} 回答：找出盲区、逻辑漏洞或事实风险，并给出改进建议`
        : `Critique & fact-check ${sourceTarget.name}'s #${turnIdx + 1} answer: expose blind spots, flaws, and better alternatives`
      const wirePrompt = zh
        ? `请作为严格同行审稿人，针对以下原始问题审视「${sourceTarget.name} (${sourceTarget.vendorLabel})」的回答：\n1) 哪些结论准确且有价值？\n2) 存在哪些事实偏差、逻辑漏洞或关键边界遗漏？\n3) 如果由你改进，你会如何给出更优解？\n\n【原始问题】\n${turn.prompt || '（附件提问）'}\n\n【${sourceTarget.name} 的回答】\n${answerExcerpt}`
        : `Act as a rigorous peer reviewer auditing ${sourceTarget.name} (${sourceTarget.vendorLabel})'s answer to the original question:\n1) What is solid and accurate?\n2) Where are the factual errors, logical gaps, or missing edge cases?\n3) How would you improve or replace it?\n\n[Original Prompt]\n${turn.prompt || '(Attachment prompt)'}\n\n[${sourceTarget.name}'s Answer]\n${answerExcerpt}`

      await sendPrompt(displayPrompt, {
        usePrefix: false,
        targetKeysOverride: peerTargets.map((t) => t.key),
        quotedRef,
        turnKind: 'critique',
        wirePromptOverride: wirePrompt,
      })
      return { ok: true }
    },
    [activeBoard.id, enabledTargets, selectedTargets, sendPrompt, targetsByKey],
  )

  const peerReviewTurn = useCallback(
    async (turnId: string, zh: boolean): Promise<{ ok: true } | { ok: false; reason: 'need_two_answers' | 'all_muted' }> => {
      const boardId = activeBoard.id
      const turns = turnsByBoardRef.current[boardId] ?? []
      const turnIdx = turns.findIndex((t) => t.id === turnId)
      const turn = turnIdx >= 0 ? turns[turnIdx] : undefined
      if (!turn) return { ok: false, reason: 'need_two_answers' }
      const completedCount = turn.targetKeys.filter((k) => Boolean(turn.results[k]?.text?.trim())).length
      if (completedCount < 2) return { ok: false, reason: 'need_two_answers' }
      if (!enabledTargets.length) return { ok: false, reason: 'all_muted' }

      const wirePrompt = buildPeerReviewWirePrompt(turn, targetsByKey, zh)
      const displayPrompt = zh
        ? `基于 #${turnIdx + 1} 的多模型互审：对比全部 ${completedCount} 份 AI 回答，互相挑刺、吸纳亮点并输出升级版结论`
        : `Cross-AI Peer Review of #${turnIdx + 1}: challenge all ${completedCount} answers, adopt missed insights & deliver an upgraded verdict`

      await sendPrompt(displayPrompt, {
        usePrefix: false,
        targetKeysOverride: enabledTargets.map((t) => t.key),
        turnKind: 'peer-review',
        wirePromptOverride: wirePrompt,
      })
      return { ok: true }
    },
    [activeBoard.id, enabledTargets, sendPrompt, targetsByKey],
  )

  const quickLaunchSend = useCallback(
    async (opts: {
      slots: ChatBoardQuickSlot[]
      prompt: string
      images?: ChatsDraftFile[]
      skills?: ChatSkillRef[]
      composerSelections?: ChatComposerChoice[]
      quotedRef?: BoardQuotedRef
      replaceTargets?: boolean
      includeExisting?: boolean
      usePrefix?: boolean
    }) => {
      const prompt = opts.prompt.trim()
      const files = opts.images ?? []
      if ((!prompt && !files.length && !opts.skills?.length) || !opts.slots.length) return
      const effectivePrompt = opts.quotedRef ? buildQuotedWirePrompt(prompt, opts.quotedRef, isZh) : prompt
      await persistBoardToCore(activeBoard)
      const res = await api.call<{
        ok: true
        board: ChatBoardView
        createdCharacters: ChatCharacter[]
        spawnedTargetKeys: string[]
        boardId: string
        turnId: string
        runIds: string[]
        turn: ChatBoardTurn
      }>('chats.board-quick-send', {
        boardId: activeBoard.id,
        slots: opts.slots,
        prompt: effectivePrompt,
        ...(files.length ? { attachments: files.map((f) => f.id) } : {}),
        ...(opts.skills?.length ? { skillIds: opts.skills.map((s) => s.id || s.slug) } : {}),
        ...(opts.composerSelections?.length ? { composerSelections: opts.composerSelections } : {}),
        ...(opts.replaceTargets !== undefined ? { replaceTargets: Boolean(opts.replaceTargets) } : {}),
        includeExisting: Boolean(opts.includeExisting),
        usePrefix: opts.usePrefix !== false,
        async: true,
      })

      // Immediately hydrate newly spawned characters & updated board targets in local state
      if (Array.isArray(res.createdCharacters) && res.createdCharacters.length > 0) {
        const summaries: ChatCharacterSummary[] = res.createdCharacters.map((c) => ({
          id: c.id,
          ...(c.boardId ? { boardId: c.boardId } : {}),
          name: c.name,
          avatar: c.avatar,
          ...(c.color ? { color: c.color } : {}),
          providerId: c.providerId,
          sessionUrl: c.sessionUrl,
          ...(c.model ? { model: c.model } : {}),
          ...(c.effort ? { effort: c.effort } : {}),
          ...(c.providerMode ? { providerMode: c.providerMode } : {}),
          tools: c.tools ?? [],
          ...(c.connectors ? { connectors: c.connectors } : {}),
          roundCount: c.rounds?.length ?? 0,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        }))
        setCharacters((prev) => {
          const byId = new Map(prev.map((c) => [c.id, c]))
          for (const s of summaries) byId.set(s.id, s)
          return [...byId.values()]
        })
      }
      if (res.board) {
        setStored((prev) => ({
          ...prev,
          boards: prev.boards.map((b) =>
            b.id === res.board.id
              ? {
                  ...b,
                  targetKeys: res.board.targetKeys,
                  mutedKeys: res.board.mutedKeys ?? [],
                  ...(res.board.defaultSlots !== undefined ? { defaultSlots: res.board.defaultSlots } : {}),
                  ...(res.board.freshPerSend !== undefined ? { freshPerSend: Boolean(res.board.freshPerSend) } : {}),
                  revision: res.board.revision,
                  updatedAt: res.board.updatedAt,
                }
              : b,
          ),
        }))
      }
      if (res.turn) {
        const boardTurn: BoardTurn = {
          id: res.turn.id,
          prompt: prompt || res.turn.prompt,
          ...(opts.quotedRef ? { quotedRef: opts.quotedRef, wirePrompt: effectivePrompt } : {}),
          ...(files.length ? { images: files } : {}),
          ...(res.turn.appliedPrefix ? { appliedPrefix: res.turn.appliedPrefix } : {}),
          ...(res.turn.skills?.length ? { skills: res.turn.skills } : opts.skills?.length ? { skills: opts.skills } : {}),
          createdAt: res.turn.createdAt,
          targetKeys: res.turn.targetKeys,
          results: res.turn.results as Record<string, BoardTargetResult>,
        }
        setTurnsByBoard((prev) => ({
          ...prev,
          [res.boardId]: [...(prev[res.boardId] ?? []).filter((t) => t.id !== boardTurn.id), boardTurn],
        }))
        // Attach live stream reconcilers for every spawned web run
        const roundIdsByRun = new Map<string, Record<string, string>>()
        for (const [key, r] of Object.entries(res.turn.results)) {
          if (key.startsWith('web:') && r.runId && r.roundId) {
            const map = roundIdsByRun.get(r.runId) ?? {}
            map[key.slice(4)] = r.roundId
            roundIdsByRun.set(r.runId, map)
          }
        }
        for (const [runId, roundIds] of roundIdsByRun.entries()) {
          const info: WebRun = { boardId: res.boardId, turnId: res.turnId, roundIds }
          activeRunsRef.current.set(runId, info)
          void reconcileRun(runId, info).catch(() => {})
        }
      }
      void loadCharacters()
      void loadCoreBoards()
      return res
    },
    [activeBoard, isZh, loadCharacters, loadCoreBoards, persistBoardToCore, reconcileRun, setTurnsByBoard],
  )

  const retryTarget = useCallback(
    async (targetKey: string, prompt: string, turnId?: string) => {
      const target = targetsByKey.get(targetKey)
      const trimmed = prompt.trim()
      if (!target) return
      const boardId = activeBoard.id
      const now = Date.now()
      const resolvedTurnId = turnId ?? makeId('turn')
      const existingTurn = turnId ? (turnsByBoardRef.current[boardId] ?? []).find((t) => t.id === turnId) : undefined
      const files = existingTurn?.images ?? []
      if (!trimmed && !files.length) return
      const prefix = existingTurn ? (existingTurn.appliedPrefix ?? '') : (activeBoard.systemPrefix?.trim() ?? '')
      const dispatchedPrompt = existingTurn?.wirePrompt
        ? existingTurn.wirePrompt
        : prefix
          ? `${prefix}\n\n${trimmed}`
          : trimmed

      if (turnId) {
        updateTurnResult(boardId, turnId, targetKey, (old) => ({
          uploadedImages: old.uploadedImages,
          status: 'sending',
          text: '',
          statusText: 'Retrying…',
          error: undefined,
          updatedAt: now,
        }))
      } else {
        const turn: BoardTurn = {
          id: resolvedTurnId,
          prompt: trimmed,
          appliedPrefix: prefix || undefined,
          createdAt: now,
          targetKeys: [targetKey],
          results: {
            [targetKey]: {
              status: 'sending',
              text: '',
              statusText: 'Retrying…',
              updatedAt: now,
            },
          },
        }
        markTurnDirtyForCore(boardId, resolvedTurnId)
        setTurnsByBoard((prev) => ({
          ...prev,
          [boardId]: [...(prev[boardId] ?? []), turn],
        }))
      }

      await dispatchTargets(
        boardId,
        resolvedTurnId,
        [target],
        dispatchedPrompt,
        files,
        existingTurn?.skills,
        existingTurn?.composerSelections,
      )
    },
    [activeBoard.id, activeBoard.systemPrefix, dispatchTargets, markTurnDirtyForCore, setTurnsByBoard, targetsByKey, updateTurnResult],
  )

  const retryFailed = useCallback(
    async (turnId?: string) => {
      const boardId = activeBoard.id
      const turns = turnsByBoardRef.current[boardId] ?? []
      const turn = turnId ? turns.find((t) => t.id === turnId) : turns[turns.length - 1]
      if (!turn) return
      const failedTargets = turn.targetKeys
        .filter((k) => {
          const st = turn.results[k]?.status
          return st === 'error' || st === 'stopped'
        })
        .map((k) => targetsByKey.get(k))
        .filter((t): t is BoardTarget => Boolean(t))
      if (!failedTargets.length) return
      const now = Date.now()
      for (const t of failedTargets) {
        updateTurnResult(boardId, turn.id, t.key, (old) => ({
          uploadedImages: old.uploadedImages,
          status: 'sending',
          text: '',
          statusText: 'Retrying…',
          error: undefined,
          updatedAt: now,
        }))
      }
      const dispatchedPrompt = turn.wirePrompt
        ? turn.wirePrompt
        : turn.appliedPrefix
          ? `${turn.appliedPrefix}\n\n${turn.prompt}`
          : turn.prompt
      await dispatchTargets(
        boardId,
        turn.id,
        failedTargets,
        dispatchedPrompt,
        turn.images ?? [],
        turn.skills,
        turn.composerSelections,
      )
    },
    [activeBoard.id, dispatchTargets, targetsByKey, updateTurnResult],
  )

  const stopTarget = useCallback(
    async (targetKey: string, turnId?: string) => {
      const boardId = activeBoard.id
      const turns = turnsByBoardRef.current[boardId] ?? []
      const matchingTurns = turnId ? turns.filter((t) => t.id === turnId) : turns
      const busyMatches = matchingTurns
        .map((turn) => ({ turnId: turn.id, result: turn.results[targetKey] }))
        .filter((m): m is { turnId: string; result: BoardTargetResult } => Boolean(m.result && busyResult(m.result)))
      if (!busyMatches.length) return

      for (const { turnId: tid } of busyMatches) {
        updateTurnResult(boardId, tid, targetKey, (r) => ({
          ...r,
          status: 'stopped',
          statusText: undefined,
          updatedAt: Date.now(),
        }))
      }

      if (targetKey.startsWith('web:')) {
        const characterId = targetKey.slice(4)
        const runIds = Array.from(new Set(busyMatches.map((m) => m.result.runId).filter((r): r is string => Boolean(r))))
        await Promise.allSettled(
          runIds.map(async (runId) => {
            await api.call('chats.stop', { runId, characterId }).catch(() => {})
            const info = activeRunsRef.current.get(runId)
            if (info) {
              delete info.roundIds[characterId]
              if (Object.keys(info.roundIds).length === 0) finishRun(runId)
            }
          }),
        )
      } else if (targetKey.startsWith('bot:')) {
        const groupId = targetKey.slice(4)
        await api.call('bot.stop', { id: groupId }).catch(() => {})
      }
    },
    [activeBoard.id, finishRun, updateTurnResult],
  )

  const stopSynthesis = useCallback(async () => {
    const boardId = activeBoard.id
    const current = synthesisByBoard[boardId]
    if (!current || (current.status !== 'sending' && current.status !== 'streaming')) return
    setSynthesisByBoard((prev) => {
      const cur = prev[boardId]
      if (!cur) return prev
      return { ...prev, [boardId]: { ...cur, status: 'stopped' } }
    })
    if (current.runId) {
      await api.call('chats.stop', { runId: current.runId }).catch(() => {})
      finishRun(current.runId)
    }
  }, [activeBoard.id, finishRun, synthesisByBoard])

  const clearSynthesis = useCallback(() => {
    setSynthesisByBoard((prev) => ({ ...prev, [activeBoard.id]: null }))
  }, [activeBoard.id])

  const stopAll = useCallback(async () => {
    const boardId = activeBoard.id
    for (const task of dispatches.current) if (task.boardId === boardId) task.stopped = true
    const runsToStop: string[] = []
    for (const [runId, info] of activeRunsRef.current.entries()) {
      if (info.boardId === boardId) {
        runsToStop.push(runId)
        const waiter = macAxWaitersRef.current.get(runId)
        if (waiter) {
          macAxWaitersRef.current.delete(runId)
          waiter()
        }
      }
    }
    void stopSynthesis()

    const affected = (turnsByBoardRef.current[boardId] ?? []).flatMap((turn) =>
      Object.entries(turn.results)
        .filter(([, r]) => busyResult(r))
        .map(([key, result]) => ({ turnId: turn.id, key, result })),
    )
    for (const { turnId, key } of affected) {
      updateTurnResult(boardId, turnId, key, (r) => ({
        ...r,
        status: 'stopped',
        statusText: undefined,
        error: key.startsWith('bot:') ? 'Stopped following this reply in Board.' : undefined,
        updatedAt: Date.now(),
      }))
    }

    await Promise.allSettled(
      runsToStop.map(async (runId) => {
        try {
          await api.call('chats.stop', { runId })
        } catch (cause) {
          for (const { turnId, key, result } of affected.filter((x) => x.result.runId === runId)) {
            updateTurnResult(boardId, turnId, key, (r) =>
              r.runId === result.runId ? { ...r, status: 'error', error: (cause as Error).message } : r,
            )
          }
        } finally {
          finishRun(runId)
        }
      }),
    )
    await Promise.allSettled(
      affected.map(async ({ turnId, key, result }) => {
        const target = targetsByKey.get(key)
        const bot = target?.group?.bot
        if (!target || !bot || !result.sentMessageId) return
        try {
          await api.call('bot.stop', { id: target.id })
          updateTurnResult(boardId, turnId, key, (r) =>
            r.status === 'stopped' && r.sentMessageId === result.sentMessageId ? { ...r, error: undefined } : r,
          )
          return
        } catch {
          // Fallback to legacy bot.control interrupt
        }
        if (!bot.nativeId) return
        const history = await api.call<ChatHistory>('chat.history', { id: target.id, limit: 15 })
        if ([...history.messages].reverse().find((m) => !isBotReplyMessage(m, target.id))?.id !== result.sentMessageId) return
        const profile = await api.call<NativeBotProfile>('bot.profile', { provider: bot.provider, nativeId: bot.nativeId })
        if (!profile.actions.includes('interrupt')) return
        await api.call('bot.control', {
          provider: bot.provider,
          nativeId: bot.nativeId,
          action: 'interrupt',
          expectedVersion: profile.version,
          clientRequestId: crypto.randomUUID(),
        })
        updateTurnResult(boardId, turnId, key, (r) =>
          r.status === 'stopped' && r.sentMessageId === result.sentMessageId ? { ...r, error: undefined } : r,
        )
      }),
    )
  }, [activeBoard.id, finishRun, stopSynthesis, targetsByKey, updateTurnResult])

  const newChatAll = useCallback(async () => {
    const webIds = enabledTargets.filter((t) => t.kind === 'web').map((t) => t.id)
    if (!webIds.length) return 0
    const results = await Promise.allSettled(
      webIds.map((id) => api.call('chats.new-chat', { id, keepHistory: true })),
    )
    await loadCharacters()
    return results.filter((r) => r.status === 'fulfilled').length
  }, [enabledTargets, loadCharacters])

  const fetchTargetModels = useCallback(
    async (characterId: string, providerId: string, refresh = false) => {
      setLoadingModelsForId(characterId)
      try {
        const res = await api.call<{
          models?: ChatProviderModelOption[]
          currentModel?: string
        }>('chats.models', { characterId, refresh })
        const list = Array.isArray(res?.models) ? res.models : []
        if (list.length > 0) {
          setModelsByCharacterId((prev) => ({ ...prev, [characterId]: list }))
          setModelsByProviderId((prev) => ({ ...prev, [providerId]: list }))
        }
        if (res?.currentModel) {
          setDetectedModelByCharId((prev) => ({ ...prev, [characterId]: res.currentModel! }))
        }
        return list
      } finally {
        setLoadingModelsForId((cur) => (cur === characterId ? null : cur))
      }
    },
    [],
  )

  const setTargetModel = useCallback(
    async (characterId: string, model: string) => {
      const res = await api.call<{ currentModel?: string; model?: string }>('chats.model-set', { characterId, model })
      const applied = res?.currentModel || res?.model || model
      setDetectedModelByCharId((prev) => ({ ...prev, [characterId]: applied }))
      setCharacters((prev) =>
        prev.map((c) => (c.id === characterId ? { ...c, model: applied } : c)),
      )
      setModelsByCharacterId((prev) => {
        const list = prev[characterId]
        if (!list?.length) return prev
        return {
          ...prev,
          [characterId]: list.map((opt) => ({
            ...opt,
            selected: opt.id === applied || opt.name === applied || opt.id === model || opt.name === model,
          })),
        }
      })
      await loadCharacters()
      return applied
    },
    [loadCharacters],
  )

  const confirmTargetResearch = useCallback(
    async (targetKey: string, turnId: string) => {
      if (!targetKey.startsWith('web:')) return
      const characterId = targetKey.slice(4)
      const boardId = activeBoard.id
      const busyKey = `${turnId}:${targetKey}`
      setConfirmingResearchKey(busyKey)
      try {
        const res = await api.call<{ ok?: boolean; confirmed?: boolean; runId?: string; roundId?: string; error?: string }>(
          'chats.confirm-research',
          { characterId },
        )
        if (res?.runId && res?.roundId) {
          const info: WebRun = { boardId, turnId, roundIds: { [characterId]: res.roundId } }
          activeRunsRef.current.set(res.runId, info)
          updateTurnResult(boardId, turnId, targetKey, (cur) => ({
            ...cur,
            status: 'streaming',
            runId: res.runId,
            roundId: res.roundId,
            statusText: 'Starting…',
            error: undefined,
            updatedAt: Date.now(),
          }))
          void reconcileRun(res.runId, info).catch(() => {})
        }
      } catch (cause) {
        updateTurnResult(boardId, turnId, targetKey, (cur) => ({
          ...cur,
          error: cause instanceof Error ? cause.message : String(cause),
          updatedAt: Date.now(),
        }))
      } finally {
        setConfirmingResearchKey((cur) => (cur === busyKey ? null : cur))
      }
    },
    [activeBoard.id, reconcileRun, updateTurnResult],
  )

  const triggerTargetAction = useCallback(
    async (targetKey: string, turnId: string, roundId: string, action: ChatInteractiveAction) => {
      if (!targetKey.startsWith('web:')) return
      const characterId = targetKey.slice(4)
      const boardId = activeBoard.id
      const key = `${roundId}:${action.id}`
      setTriggeringActionKey(key)
      try {
        updateTurnResult(boardId, turnId, targetKey, (cur) => ({
          ...cur,
          interactiveActions: cur.interactiveActions?.map((a) => (a.id === action.id ? { ...a, selected: true } : a)),
          updatedAt: Date.now(),
        }))
        const res = await api.call<{
          ok?: boolean
          triggered?: boolean
          runId?: string
          roundId?: string
          error?: string
        }>('chats.round-action', {
          characterId,
          roundId,
          actionId: action.id,
          label: action.label,
        })
        if (res?.runId && res?.roundId) {
          const info: WebRun = { boardId, turnId, roundIds: { [characterId]: res.roundId } }
          activeRunsRef.current.set(res.runId, info)
          updateTurnResult(boardId, turnId, targetKey, (cur) => ({
            ...cur,
            status: 'streaming',
            runId: res.runId,
            roundId: res.roundId,
            statusText: 'Waiting for reply…',
            error: undefined,
            updatedAt: Date.now(),
          }))
          void reconcileRun(res.runId, info).catch(() => {})
        }
      } catch (cause) {
        updateTurnResult(boardId, turnId, targetKey, (cur) => ({
          ...cur,
          error: cause instanceof Error ? cause.message : String(cause),
          updatedAt: Date.now(),
        }))
      } finally {
        setTriggeringActionKey((cur) => (cur === key ? null : cur))
      }
    },
    [activeBoard.id, reconcileRun, updateTurnResult],
  )

  const synthesizeTurn = useCallback(
    async (opts: {
      turnId?: string
      synthesizerKey: string
      mode: BoardSynthesisMode
      isZh: boolean
      customPrompt?: string
    }) => {
      const boardId = activeBoard.id
      const turns = turnsByBoardRef.current[boardId] ?? []
      const turn = opts.turnId ? turns.find((t) => t.id === opts.turnId) : turns[turns.length - 1]
      const synthTarget = targetsByKey.get(opts.synthesizerKey)
      if (!turn || !synthTarget || synthTarget.kind !== 'web') return

      const digestPrompt = buildSynthesisPrompt(turn, targetsByKey, opts.mode, opts.isZh, opts.customPrompt)
      const synthId = makeId('synth')
      const now = Date.now()
      setSynthesisByBoard((prev) => ({
        ...prev,
        [boardId]: {
          id: synthId,
          boardId,
          turnId: turn.id,
          synthesizerKey: synthTarget.key,
          synthesizerId: synthTarget.id,
          synthesizerName: synthTarget.name,
          mode: opts.mode,
          status: 'sending',
          text: '',
          createdAt: now,
        },
      }))

      try {
        const { runId, roundIds } = await api.call<{ runId: string; roundIds: Record<string, string> }>('chats.send', {
          characterIds: [synthTarget.id],
          prompt: digestPrompt,
          async: true,
        })
        const roundId = roundIds[synthTarget.id]
        const synthInfo: SynthRun = { boardId, synthId, characterId: synthTarget.id, roundId }
        synthRunsRef.current.set(runId, synthInfo)
        setSynthesisByBoard((prev) => {
          const cur = prev[boardId]
          if (!cur || cur.id !== synthId) return prev
          return { ...prev, [boardId]: { ...cur, status: 'streaming', runId, roundId } }
        })
        // Reconcile any events that raced ahead of IPC receipt
        const snap = await api.call<Follow>('chats.follow', { runId }).catch(() => null)
        if (snap) {
          for (const ev of snap.events) {
            if (ev.event !== 'complete') applySynthStream(synthInfo, ev)
          }
          if (!snap.active) {
            const round = await api.call<ChatRound>('chats.round', { id: synthTarget.id, roundId }).catch(() => null)
            if (round) {
              setSynthesisByBoard((prev) => {
                const cur = prev[boardId]
                if (!cur || cur.id !== synthId) return prev
                return {
                  ...prev,
                  [boardId]: {
                    ...cur,
                    status: round.status === 'interrupted' ? 'stopped' : round.status,
                    text: round.assistantText || cur.text,
                    thinkingText: round.thinkingText || cur.thinkingText,
                    latencyMs: round.latencyMs,
                    error: round.error,
                  },
                }
              })
            }
            finishRun(runId)
          }
        }
      } catch (cause) {
        setSynthesisByBoard((prev) => {
          const cur = prev[boardId]
          if (!cur || cur.id !== synthId) return prev
          return {
            ...prev,
            [boardId]: { ...cur, status: 'error', error: cause instanceof Error ? cause.message : String(cause) },
          }
        })
      }
    },
    [activeBoard.id, applySynthStream, finishRun, targetsByKey],
  )

  const createBoard = useCallback((input?: string | BoardPatch) => {
    const id = makeId('board')
    const patch: BoardPatch = typeof input === 'string' ? { name: input } : (input ?? {})
    const now = Date.now()
    const prev = storedRef.current
    const usedNames = new Set(prev.boards.map((b) => b.name.trim().toLowerCase()))
    let seq = prev.boards.length + 1
    let fallbackName = isZh ? `讨论板 ${seq}` : `Board ${seq}`
    while (usedNames.has(fallbackName.toLowerCase())) {
      seq += 1
      fallbackName = isZh ? `讨论板 ${seq}` : `Board ${seq}`
    }
    const boardName = patch.name?.trim() || fallbackName
    const nextBoard: BoardDefinition = {
      id,
      name: boardName,
      description: patch.description?.trim() ?? '',
      icon: patch.icon && VALID_ICONS.has(patch.icon) ? patch.icon : 'broadcast',
      accent: patch.accent && VALID_ACCENTS.has(patch.accent) ? patch.accent : 'indigo',
      targetKeys: Array.isArray(patch.targetKeys)
        ? Array.from(new Set(patch.targetKeys.filter((k): k is string => typeof k === 'string')))
        : [],
      mutedKeys: [],
      ...(patch.defaultSlots !== undefined ? { defaultSlots: patch.defaultSlots.map((s) => ({ ...s })) } : {}),
      ...(patch.freshPerSend !== undefined ? { freshPerSend: Boolean(patch.freshPerSend) } : {}),
      columns: patch.columns && VALID_COLS.has(patch.columns) ? patch.columns : 'auto',
      systemPrefix: patch.systemPrefix?.trim() ?? '',
      pinned: Boolean(patch.pinned),
      createdAt: now,
      updatedAt: now,
    }
    const nextState: StoredBoardsState = {
      boards: [...prev.boards, nextBoard],
      activeBoardId: id,
    }
    storedRef.current = nextState
    setStored(nextState)
    void persistBoardToCore(nextBoard)
    return id
  }, [isZh, persistBoardToCore])

  const updateBoard = useCallback((id: string, patch: BoardPatch) => {
    const now = Date.now()
    const prev = storedRef.current
    let updatedBoard: BoardDefinition | null = null
    const nextBoards = prev.boards.map((b) => {
      if (b.id !== id) return b
      const nextTargets =
        patch.targetKeys !== undefined
          ? Array.from(new Set(patch.targetKeys.filter((k): k is string => typeof k === 'string')))
          : b.targetKeys
      const targetSet = new Set(nextTargets)
      const nextMuted =
        patch.mutedKeys !== undefined
          ? Array.from(new Set(patch.mutedKeys.filter((k): k is string => typeof k === 'string' && targetSet.has(k))))
          : (b.mutedKeys ?? []).filter((k) => targetSet.has(k))
      const next: BoardDefinition = {
        ...b,
        ...(patch.name !== undefined ? { name: patch.name.trim() || b.name } : {}),
        ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
        ...(patch.icon !== undefined && VALID_ICONS.has(patch.icon) ? { icon: patch.icon } : {}),
        ...(patch.accent !== undefined && VALID_ACCENTS.has(patch.accent) ? { accent: patch.accent } : {}),
        targetKeys: nextTargets,
        mutedKeys: nextMuted,
        ...(patch.defaultSlots !== undefined ? { defaultSlots: patch.defaultSlots.map((s) => ({ ...s })) } : {}),
        ...(patch.freshPerSend !== undefined ? { freshPerSend: Boolean(patch.freshPerSend) } : {}),
        ...(patch.columns !== undefined && VALID_COLS.has(patch.columns) ? { columns: patch.columns } : {}),
        ...(patch.systemPrefix !== undefined ? { systemPrefix: patch.systemPrefix.trim() } : {}),
        ...(patch.pinned !== undefined ? { pinned: Boolean(patch.pinned) } : {}),
        updatedAt: now,
      }
      updatedBoard = next
      return next
    })
    const nextState: StoredBoardsState = { ...prev, boards: nextBoards }
    storedRef.current = nextState
    setStored(nextState)
    if (updatedBoard) void persistBoardToCore(updatedBoard)
  }, [persistBoardToCore])

  const toggleMuteTarget = useCallback((targetKey: string) => {
    const prev = storedRef.current
    let updatedBoard: BoardDefinition | null = null
    const nextBoards = prev.boards.map((b) => {
      if (b.id !== prev.activeBoardId) return b
      const current = b.mutedKeys ?? []
      const isMuted = current.includes(targetKey)
      const next: BoardDefinition = {
        ...b,
        mutedKeys: isMuted ? current.filter((k) => k !== targetKey) : [...current, targetKey],
        updatedAt: Date.now(),
      }
      updatedBoard = next
      return next
    })
    const nextState: StoredBoardsState = { ...prev, boards: nextBoards }
    storedRef.current = nextState
    setStored(nextState)
    if (updatedBoard) void persistBoardToCore(updatedBoard)
  }, [persistBoardToCore])

  const duplicateBoard = useCallback((id: string, copySuffix = 'Copy') => {
    const nextId = makeId('board')
    const now = Date.now()
    const prev = storedRef.current
    const source = prev.boards.find((b) => b.id === id)
    if (!source) return nextId
    const clone: BoardDefinition = {
      ...source,
      id: nextId,
      name: `${source.name} (${copySuffix})`,
      targetKeys: [],
      mutedKeys: [],
      ...(source.defaultSlots ? { defaultSlots: source.defaultSlots.map((s) => ({ ...s })) } : {}),
      ...(source.freshPerSend !== undefined ? { freshPerSend: Boolean(source.freshPerSend) } : {}),
      pinned: false,
      revision: undefined,
      accessCount: 0,
      createdAt: now,
      updatedAt: now,
    }
    const idx = prev.boards.findIndex((b) => b.id === id)
    const nextBoards = prev.boards.slice()
    nextBoards.splice(idx + 1, 0, clone)
    const nextState: StoredBoardsState = {
      boards: nextBoards,
      activeBoardId: nextId,
    }
    storedRef.current = nextState
    setStored(nextState)
    void persistBoardToCore(clone)
    return nextId
  }, [persistBoardToCore])

  const togglePinBoard = useCallback((id: string) => {
    const prev = storedRef.current
    let updatedBoard: BoardDefinition | null = null
    const nextBoards = prev.boards.map((b) => {
      if (b.id !== id) return b
      const next: BoardDefinition = { ...b, pinned: !b.pinned, updatedAt: Date.now() }
      updatedBoard = next
      return next
    })
    const nextState: StoredBoardsState = { ...prev, boards: nextBoards }
    storedRef.current = nextState
    setStored(nextState)
    if (updatedBoard) void persistBoardToCore(updatedBoard)
  }, [persistBoardToCore])

  const deleteBoard = useCallback(
    (id: string) => {
      cleanupDeletedBoardStorage(id)
      void clearBoardHistory(id)
      void api.call('chats.board-delete', { id }).catch(() => {})
      const prev = storedRef.current
      const remaining = prev.boards.filter((b) => b.id !== id)
      let createdFallback: BoardDefinition | null = null
      let nextState: StoredBoardsState
      if (remaining.length === 0) {
        const fresh = defaultBoard()
        createdFallback = fresh
        nextState = { boards: [fresh], activeBoardId: fresh.id }
      } else {
        const activeBoardId = prev.activeBoardId === id ? remaining[0].id : prev.activeBoardId
        nextState = { boards: remaining, activeBoardId }
      }
      storedRef.current = nextState
      setStored(nextState)
      if (createdFallback) void persistBoardToCore(createdFallback)
      setSynthesisByBoard((prevSynth) => {
        if (!(id in prevSynth)) return prevSynth
        const { [id]: _removed, ...rest } = prevSynth
        return rest
      })
    },
    [clearBoardHistory, persistBoardToCore],
  )

  const selectBoard = useCallback((id: string) => {
    const prev = storedRef.current
    if (!prev.boards.some((b) => b.id === id)) return
    const nextState: StoredBoardsState = { ...prev, activeBoardId: id }
    storedRef.current = nextState
    setStored(nextState)
  }, [])

  const selectAllTargets = useCallback(
    (kind?: BoardTargetKind) => {
      const keysToAdd = (kind ? allTargets.filter((t) => t.kind === kind) : allTargets).map((t) => t.key)
      const prev = storedRef.current
      let updatedBoard: BoardDefinition | null = null
      const nextBoards = prev.boards.map((b) => {
        if (b.id !== prev.activeBoardId) return b
        const next: BoardDefinition = { ...b, targetKeys: Array.from(new Set([...b.targetKeys, ...keysToAdd])) }
        updatedBoard = next
        return next
      })
      const nextState: StoredBoardsState = { ...prev, boards: nextBoards }
      storedRef.current = nextState
      setStored(nextState)
      if (updatedBoard) void persistBoardToCore(updatedBoard)
    },
    [allTargets, persistBoardToCore],
  )

  const clearTurns = useCallback(() => {
    const boardId = activeBoard.id
    const prefix = `${boardId}\0`
    for (const k of Array.from(dirtyCoreTurnsRef.current.keys())) if (k.startsWith(prefix)) dirtyCoreTurnsRef.current.delete(k)
    for (const k of Array.from(lastCoreSyncSigRef.current.keys())) if (k.startsWith(prefix)) lastCoreSyncSigRef.current.delete(k)
    clearSynthesis()
    void clearBoardHistory(boardId)
    void api.call('chats.board-clear-history', { id: boardId }).catch(() => {})
  }, [activeBoard.id, clearBoardHistory, clearSynthesis])

  const deleteTurn = useCallback(
    (turnId: string) => {
      const boardId = activeBoard.id
      const syncKey = `${boardId}\0${turnId}`
      dirtyCoreTurnsRef.current.delete(syncKey)
      lastCoreSyncSigRef.current.delete(syncKey)
      void deleteBoardTurn(boardId, turnId)
      void api.call('chats.board-clear-history', { id: boardId, turnId }).catch(() => {})
      setSynthesisByBoard((prev) =>
        prev[boardId]?.turnId === turnId ? { ...prev, [boardId]: null } : prev,
      )
    },
    [activeBoard.id, deleteBoardTurn],
  )

  const streamingBoardIds = useMemo(() => {
    const set = new Set<string>()
    for (const [boardId, turns] of Object.entries(turnsByBoard)) {
      if (turns.some((turn) => Object.values(turn.results).some((r) => r.status === 'sending' || r.status === 'streaming'))) {
        set.add(boardId)
      }
    }
    for (const [boardId, synth] of Object.entries(synthesisByBoard)) {
      if (synth && (synth.status === 'sending' || synth.status === 'streaming')) set.add(boardId)
    }
    return set
  }, [synthesisByBoard, turnsByBoard])

  const turnCountsByBoard = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const board of stored.boards) {
      if (board.id in turnsByBoard) {
        counts[board.id] = turnsByBoard[board.id].length
      } else if (typeof board.coreTurnCount === 'number' && board.coreTurnCount > 0) {
        counts[board.id] = board.coreTurnCount
      } else {
        counts[board.id] = 0
      }
    }
    for (const [boardId, turns] of Object.entries(turnsByBoard)) {
      counts[boardId] = turns.length
    }
    return counts
  }, [stored.boards, turnsByBoard])

  const applyBoardModeKind = useCallback(
    async (kind: 'chat' | 'task') => {
      const board = activeBoard
      const baseSlots = board.defaultSlots ?? []
      if (baseSlots.length > 0) {
        const nextSlots = baseSlots.map((slot) => ({
          ...slot,
          mode: resolveBoardCategoryMode(slot.providerId, kind),
        }))
        updateBoard(board.id, { defaultSlots: nextSlots })
      }
      // Also update already-spawned Web AI targets on this Board for providers that support Task/Builder mode (never ChatGPT!)
      const webMembers = selectedTargets.filter(
        (t) => t.kind === 'web' && (t.vendorId === 'gemini' || t.vendorId === 'grok' || t.vendorId === 'fixture'),
      )
      if (webMembers.length > 0) {
        await Promise.allSettled(
          webMembers.map((t) =>
            api.call('chats.mode-set', {
              characterId: t.id,
              mode: resolveBoardCategoryMode(t.vendorId as ChatProviderId, kind),
            }),
          ),
        )
        void loadCharacters()
      }
    },
    [activeBoard, loadCharacters, selectedTargets, updateBoard],
  )

  const toggleBoardTool = useCallback(
    async (toolId: string) => {
      const board = activeBoard
      const baseSlots = board.defaultSlots ?? []
      let nextEnabled = true
      if (baseSlots.length > 0) {
        const allHave = baseSlots.every((s) => (s.tools ?? []).includes(toolId))
        nextEnabled = !allHave
        const nextSlots = baseSlots.map((slot) => {
          const cur = new Set(slot.tools ?? [])
          if (nextEnabled) cur.add(toolId)
          else cur.delete(toolId)
          return { ...slot, tools: [...cur] }
        })
        updateBoard(board.id, { defaultSlots: nextSlots })
      }
      const webMembers = selectedTargets.filter((t) => t.kind === 'web')
      if (webMembers.length > 0) {
        const allOn = webMembers.every((t) => t.character?.tools?.includes(toolId))
        const desired = baseSlots.length > 0 ? nextEnabled : !allOn
        await Promise.allSettled(
          webMembers.map((t) => api.call('chats.tool-toggle', { characterId: t.id, tool: toolId, enabled: desired })),
        )
        void loadCharacters()
        return desired
      }
      return nextEnabled
    },
    [activeBoard, loadCharacters, selectedTargets, updateBoard],
  )

  return {
    boards: stored.boards,
    activeBoard,
    webTargets,
    botTargets,
    allTargets,
    selectedTargets,
    enabledTargets,
    mutedKeySet,
    sameVendorGroups,
    targetsByKey,
    activeTurns,
    activeSynthesis,
    isStreaming,
    streamingBoardIds,
    turnCountsByBoard,
    catalogError: catalogError || historyError,
    historyLoaded,
    triggeringActionKey,
    confirmingResearchKey,
    loadCharacters,
    refreshBoards: loadCoreBoards,
    ensureBoardPersisted: persistBoardToCore,
    createBoard,
    updateBoard,
    duplicateBoard,
    togglePinBoard,
    toggleMuteTarget,
    deleteBoard,
    selectBoard,
    selectAllTargets,
    sendPrompt,
    quickLaunchSend,
    applyBoardModeKind,
    toggleBoardTool,
    toggleTurnWinner,
    critiqueTarget,
    peerReviewTurn,
    retryTarget,
    retryFailed,
    stopTarget,
    stopAll,
    clearTurns,
    deleteTurn,
    newChatAll,
    loadingModelsForId,
    fetchTargetModels,
    setTargetModel,
    confirmTargetResearch,
    triggerTargetAction,
    synthesizeTurn,
    stopSynthesis,
    clearSynthesis,
  }
}
