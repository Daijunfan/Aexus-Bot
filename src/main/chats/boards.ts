import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  CHAT_PROVIDER_IDS,
  isRetiredChatProvider,
  type ChatAccess,
  type ChatAccessLevel,
  type ChatBoardAccentId,
  type ChatBoardDefinition,
  type ChatBoardGridCols,
  type ChatBoardIconId,
  type ChatBoardQuickSlot,
  type ChatBoardQuotedRef,
  type ChatBoardSynthesisMode,
  type ChatBoardTargetResult,
  type ChatBoardTargetSummary,
  type ChatBoardTurn,
  type ChatBoardTurnKind,
  type ChatBoardView,
  type ChatCharacter,
  type ChatComposerChoice,
  type ChatProviderId,
  type ChatSkillRef,
} from '../../shared/chats'
import {
  detectCharacterModeId,
  getProviderModes,
  getProviderProfile,
  resolveProviderMode,
} from '../../shared/chats-capabilities'
import { canonicalSendVendor, getVendorSendMetrics } from './provider-send'
import type { PrincipalRef } from '../../shared/management'
import { atomicJson, invalidateCachedJsonFile, readJson } from '../atomic-file'
import { isAppAdministrator } from '../application-authority'
import { authorize, requestContext } from '../authorization'
import { botGroup, botRequest, readBotReplyAfter, sendBotMessage } from '../bot-workers'
import { readStoreReadOnly } from '../store'
import type { ChatsRuntime } from './index'

const EMPTY_ACCESS: ChatAccess = { revision: 0, grants: [] }
const SAFE_BOARD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$/
const VALID_ICONS = new Set<ChatBoardIconId>([
  'broadcast', 'lightbulb', 'sparkle', 'layers', 'graph', 'code', 'book', 'zap', 'target', 'globe', 'robot',
])
const VALID_ACCENTS = new Set<ChatBoardAccentId>([
  'indigo', 'blue', 'emerald', 'amber', 'rose', 'violet', 'teal', 'slate',
])
const VALID_COLS = new Set<ChatBoardGridCols>(['auto', '1', '2', '3'])
const VALID_PROVIDERS = new Set<string>(CHAT_PROVIDER_IDS)
const MAX_TURNS_PER_BOARD = 200

function normalizeDefaultSlots(raw: unknown): ChatBoardQuickSlot[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: ChatBoardQuickSlot[] = []
  let total = 0
  for (const item of raw.slice(0, 16)) {
    if (!item || typeof item !== 'object') continue
    const s = item as Partial<ChatBoardQuickSlot>
    if (typeof s.providerId !== 'string' || !VALID_PROVIDERS.has(s.providerId) || isRetiredChatProvider(s.providerId)) continue
    const count = Number(s.count)
    if (!Number.isInteger(count) || count < 1 || count > 12) continue
    if (total + count > 24) continue
    const pid = s.providerId as ChatProviderId
    const resolvedMode = resolveProviderMode(pid, s.mode) ?? resolveProviderMode(pid, 'chat')
    const modeId = pid === 'chatgpt' && (s.mode === 'work' || s.mode === 'task') ? 'chat' : (resolvedMode?.id ?? 'chat')
    const tools = Array.isArray(s.tools)
      ? Array.from(new Set(s.tools.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim())))
      : undefined
    out.push({
      providerId: pid,
      mode: modeId,
      count,
      ...(typeof s.model === 'string' && s.model.trim() ? { model: s.model.trim() } : {}),
      ...(typeof s.effort === 'string' && s.effort.trim() ? { effort: s.effort.trim() } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(typeof s.namePrefix === 'string' && s.namePrefix.trim() ? { namePrefix: s.namePrefix.trim().slice(0, 40) } : {}),
    })
    total += count
  }
  return out
}

type BoardHistoryFile = {
  turns: ChatBoardTurn[]
  retiredRequestKeys?: string[]
  deletedTurnIds?: string[]
  clearedAt?: number
}

type Context = ReturnType<typeof requestContext>

function boardRequestKey(request: { principal: PrincipalRef; clientRequestId: string }): string {
  const actor = request.principal.kind === 'agent' ? 'agent:' + request.principal.employeeId : 'operator'
  return createHash('sha256').update(actor + '\0' + request.clientRequestId).digest('hex')
}

function normalizeBoardRecord(raw: unknown): ChatBoardDefinition | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Partial<ChatBoardDefinition>
  if (typeof item.id !== 'string' || !SAFE_BOARD_ID_RE.test(item.id) || typeof item.name !== 'string') return null
  const now = Date.now()
  const createdAt = typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now
  const targetKeys = Array.isArray(item.targetKeys)
    ? Array.from(new Set(item.targetKeys.filter((k): k is string => typeof k === 'string' && /^(web|bot):\S+$/.test(k))))
    : []
  const targetSet = new Set(targetKeys)
  const mutedKeys = Array.isArray(item.mutedKeys)
    ? Array.from(new Set(item.mutedKeys.filter((k): k is string => typeof k === 'string' && targetSet.has(k))))
    : []
  const access: ChatAccess | undefined =
    item.access && typeof item.access === 'object' && Number.isSafeInteger(item.access.revision) && Array.isArray(item.access.grants)
      ? {
          revision: Math.max(0, item.access.revision),
          grants: item.access.grants.filter(
            (g): g is { employeeId: string; level: ChatAccessLevel } =>
              Boolean(g && typeof g.employeeId === 'string' && g.employeeId && (g.level === 'read' || g.level === 'send')),
          ),
        }
      : undefined
  const defaultSlots = normalizeDefaultSlots(item.defaultSlots)
  return {
    id: item.id,
    name: item.name.trim() || 'Untitled Board',
    description: typeof item.description === 'string' ? item.description.trim() : '',
    icon: typeof item.icon === 'string' && VALID_ICONS.has(item.icon as ChatBoardIconId) ? (item.icon as ChatBoardIconId) : 'broadcast',
    accent: typeof item.accent === 'string' && VALID_ACCENTS.has(item.accent as ChatBoardAccentId) ? (item.accent as ChatBoardAccentId) : 'indigo',
    targetKeys,
    mutedKeys,
    ...(defaultSlots !== undefined ? { defaultSlots } : {}),
    ...(item.freshPerSend !== undefined ? { freshPerSend: Boolean(item.freshPerSend) } : {}),
    columns: typeof item.columns === 'string' && VALID_COLS.has(item.columns as ChatBoardGridCols) ? (item.columns as ChatBoardGridCols) : 'auto',
    systemPrefix: typeof item.systemPrefix === 'string' ? item.systemPrefix.trim() : '',
    pinned: Boolean(item.pinned),
    revision: typeof item.revision === 'number' && Number.isSafeInteger(item.revision) && item.revision >= 1 ? item.revision : 1,
    ...(access ? { access } : {}),
    createdAt,
    updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : createdAt,
  }
}

export class ChatBoardStore {
  private readonly boardsPath: string
  private readonly boardsDir: string

  constructor(rootDir: string) {
    this.boardsPath = path.join(rootDir, 'boards.json')
    this.boardsDir = path.join(rootDir, 'boards')
    fs.mkdirSync(this.boardsDir, { recursive: true })
  }

  private historyPath(boardId: string): string {
    if (!SAFE_BOARD_ID_RE.test(boardId)) {
      throw Object.assign(Error(`Invalid board id: ${boardId}`), { code: 'INVALID_ID', status: 400 })
    }
    return path.join(this.boardsDir, `${boardId}.json`)
  }

  private readBoardsRaw(): ChatBoardDefinition[] {
    const raw = readJson<unknown[]>(this.boardsPath, () => [], Array.isArray)
    return raw.map(normalizeBoardRecord).filter((b): b is ChatBoardDefinition => Boolean(b))
  }

  private writeBoards(boards: ChatBoardDefinition[]): void {
    atomicJson(this.boardsPath, boards, true, 'background')
  }

  private readHistoryFile(boardId: string): BoardHistoryFile {
    const file = this.historyPath(boardId)
    const parsed = readJson<Partial<BoardHistoryFile>>(file, () => ({ turns: [] }), (v) => Boolean(v && typeof v === 'object'))
    const turns = Array.isArray(parsed.turns) ? parsed.turns : []
    const retiredRequestKeys = Array.isArray(parsed.retiredRequestKeys)
      ? parsed.retiredRequestKeys.filter((k): k is string => typeof k === 'string')
      : undefined
    const deletedTurnIds = Array.isArray(parsed.deletedTurnIds)
      ? parsed.deletedTurnIds.filter((k): k is string => typeof k === 'string' && k.length > 0)
      : undefined
    const clearedAt = typeof parsed.clearedAt === 'number' && Number.isFinite(parsed.clearedAt) ? parsed.clearedAt : undefined
    return {
      turns,
      ...(retiredRequestKeys?.length ? { retiredRequestKeys } : {}),
      ...(deletedTurnIds?.length ? { deletedTurnIds } : {}),
      ...(clearedAt !== undefined ? { clearedAt } : {}),
    }
  }

  private writeHistoryFile(boardId: string, data: BoardHistoryFile): void {
    const trimmed: BoardHistoryFile = {
      turns: data.turns.slice(-MAX_TURNS_PER_BOARD),
      ...(data.retiredRequestKeys?.length ? { retiredRequestKeys: data.retiredRequestKeys.slice(-500) } : {}),
      ...(data.deletedTurnIds?.length ? { deletedTurnIds: data.deletedTurnIds.slice(-500) } : {}),
      ...(typeof data.clearedAt === 'number' && Number.isFinite(data.clearedAt) ? { clearedAt: data.clearedAt } : {}),
    }
    atomicJson(this.historyPath(boardId), trimmed, true, 'background')
  }

  list(): ChatBoardDefinition[] {
    return this.readBoardsRaw()
  }

  getOptional(id: string): ChatBoardDefinition | undefined {
    if (!SAFE_BOARD_ID_RE.test(id)) return undefined
    return this.readBoardsRaw().find((b) => b.id === id)
  }

  get(id: string, expectedRevision?: number): ChatBoardDefinition {
    const board = this.getOptional(id)
    if (!board) {
      throw Object.assign(Error(`Unknown Multi-AI Board: ${id}`), { code: 'NOT_FOUND', status: 404 })
    }
    if (expectedRevision !== undefined && expectedRevision !== board.revision) {
      throw Object.assign(Error('Board definition changed. Reload the Board before editing or sending.'), {
        code: 'REVISION_CONFLICT',
        status: 409,
      })
    }
    return board
  }

  getAccess(id: string): ChatAccess | undefined | null {
    const board = this.getOptional(id)
    if (!board) return null
    return board.access ?? EMPTY_ACCESS
  }

  setAccess(id: string, grants: ChatAccess['grants'], expectedRevision: number): ChatAccess {
    const boards = this.readBoardsRaw()
    const idx = boards.findIndex((b) => b.id === id)
    if (idx < 0) {
      throw Object.assign(Error(`Unknown Multi-AI Board: ${id}`), { code: 'NOT_FOUND', status: 404 })
    }
    const existing = boards[idx]
    const current = existing.access ?? EMPTY_ACCESS
    if (current.revision !== expectedRevision) {
      throw Object.assign(Error('Board access changed. Reload grants before saving.'), {
        code: 'REVISION_CONFLICT',
        status: 409,
      })
    }
    const nextAccess: ChatAccess = { revision: current.revision + 1, grants }
    boards[idx] = { ...existing, access: nextAccess }
    this.writeBoards(boards)
    return nextAccess
  }

  save(input: {
    id?: string
    name: string
    description?: string
    icon?: ChatBoardIconId
    accent?: ChatBoardAccentId
    targetKeys?: string[]
    mutedKeys?: string[]
    defaultSlots?: ChatBoardQuickSlot[]
    freshPerSend?: boolean
    columns?: ChatBoardGridCols
    systemPrefix?: string
    pinned?: boolean
    expectedRevision?: number
  }): ChatBoardDefinition {
    const name = input.name.trim()
    if (!name) throw Object.assign(Error('Enter a Board name.'), { code: 'INVALID_ARGS', status: 400 })
    const boards = this.readBoardsRaw()
    const now = Date.now()
    const cleanSlots = input.defaultSlots !== undefined ? normalizeDefaultSlots(input.defaultSlots) ?? [] : undefined

    if (input.id) {
      if (!SAFE_BOARD_ID_RE.test(input.id)) {
        throw Object.assign(Error(`Invalid Board id: ${input.id}`), { code: 'INVALID_ID', status: 400 })
      }
      const existingIdx = boards.findIndex((b) => b.id === input.id)
      if (existingIdx >= 0) {
        const prev = boards[existingIdx]
        if (input.expectedRevision !== undefined && input.expectedRevision !== prev.revision) {
          throw Object.assign(Error('Board changed. Reload before saving.'), {
            code: 'REVISION_CONFLICT',
            status: 409,
          })
        }
        const nextTargets = input.targetKeys !== undefined
          ? Array.from(new Set(input.targetKeys))
          : prev.targetKeys
        const targetSet = new Set(nextTargets)
        const nextMuted = input.mutedKeys !== undefined
          ? Array.from(new Set(input.mutedKeys.filter((k) => targetSet.has(k))))
          : (prev.mutedKeys ?? []).filter((k) => targetSet.has(k))
        const nextSlots = cleanSlots !== undefined ? cleanSlots : prev.defaultSlots
        const nextFresh = input.freshPerSend !== undefined ? Boolean(input.freshPerSend) : prev.freshPerSend
        const updated: ChatBoardDefinition = {
          ...prev,
          name,
          description: input.description !== undefined ? input.description.trim() : prev.description ?? '',
          icon: input.icon && VALID_ICONS.has(input.icon) ? input.icon : prev.icon,
          accent: input.accent && VALID_ACCENTS.has(input.accent) ? input.accent : prev.accent,
          targetKeys: nextTargets,
          mutedKeys: nextMuted,
          ...(nextSlots !== undefined ? { defaultSlots: nextSlots } : {}),
          ...(nextFresh !== undefined ? { freshPerSend: nextFresh } : {}),
          columns: input.columns && VALID_COLS.has(input.columns) ? input.columns : prev.columns,
          systemPrefix: input.systemPrefix !== undefined ? input.systemPrefix.trim() : prev.systemPrefix ?? '',
          pinned: input.pinned !== undefined ? Boolean(input.pinned) : Boolean(prev.pinned),
          revision: prev.revision + 1,
          updatedAt: now,
        }
        boards[existingIdx] = updated
        this.writeBoards(boards)
        return updated
      }
      // Creating a board with an explicit valid ID (e.g., first-time migration from client localStorage)
      if (input.expectedRevision !== undefined && input.expectedRevision > 0) {
        throw Object.assign(Error(`Unknown Multi-AI Board: ${input.id}`), { code: 'NOT_FOUND', status: 404 })
      }
    }

    const id = input.id && SAFE_BOARD_ID_RE.test(input.id) ? input.id : `brd_${randomUUID()}`
    const targetKeys = Array.from(new Set(input.targetKeys ?? []))
    const targetSet = new Set(targetKeys)
    const mutedKeys = Array.from(new Set((input.mutedKeys ?? []).filter((k) => targetSet.has(k))))
    const created: ChatBoardDefinition = {
      id,
      name,
      description: (input.description ?? '').trim(),
      icon: input.icon && VALID_ICONS.has(input.icon) ? input.icon : 'broadcast',
      accent: input.accent && VALID_ACCENTS.has(input.accent) ? input.accent : 'indigo',
      targetKeys,
      mutedKeys,
      ...(cleanSlots !== undefined ? { defaultSlots: cleanSlots } : {}),
      ...(input.freshPerSend !== undefined ? { freshPerSend: Boolean(input.freshPerSend) } : {}),
      columns: input.columns && VALID_COLS.has(input.columns) ? input.columns : 'auto',
      systemPrefix: (input.systemPrefix ?? '').trim(),
      pinned: Boolean(input.pinned),
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }
    boards.push(created)
    this.writeBoards(boards)
    return created
  }

  addMembers(id: string, targetKeys: string[], expectedRevision?: number): ChatBoardDefinition {
    const existing = this.get(id, expectedRevision)
    const nextTargets = Array.from(new Set([...existing.targetKeys, ...targetKeys]))
    return this.save({
      id: existing.id,
      name: existing.name,
      targetKeys: nextTargets,
      expectedRevision: existing.revision,
    })
  }

  removeMembers(id: string, targetKeys: string[], expectedRevision?: number): ChatBoardDefinition {
    const existing = this.get(id, expectedRevision)
    const drop = new Set(targetKeys)
    const nextTargets = existing.targetKeys.filter((k) => !drop.has(k))
    const nextMuted = (existing.mutedKeys ?? []).filter((k) => !drop.has(k))
    return this.save({
      id: existing.id,
      name: existing.name,
      targetKeys: nextTargets,
      mutedKeys: nextMuted,
      expectedRevision: existing.revision,
    })
  }

  delete(id: string): { deleted: true; id: string } {
    const boards = this.readBoardsRaw()
    const idx = boards.findIndex((b) => b.id === id)
    if (idx < 0) {
      throw Object.assign(Error(`Unknown Multi-AI Board: ${id}`), { code: 'NOT_FOUND', status: 404 })
    }
    boards.splice(idx, 1)
    this.writeBoards(boards)
    const file = this.historyPath(id)
    invalidateCachedJsonFile(file)
    try {
      fs.unlinkSync(file)
    } catch { /* ignore if never written */ }
    return { deleted: true, id }
  }

  pruneTargetKey(targetKey: string): string[] {
    const boards = this.readBoardsRaw()
    const changedIds: string[] = []
    const now = Date.now()
    const next = boards.map((b) => {
      if (!b.targetKeys.includes(targetKey) && !(b.mutedKeys ?? []).includes(targetKey)) return b
      changedIds.push(b.id)
      return {
        ...b,
        targetKeys: b.targetKeys.filter((k) => k !== targetKey),
        mutedKeys: (b.mutedKeys ?? []).filter((k) => k !== targetKey),
        revision: b.revision + 1,
        updatedAt: now,
      }
    })
    if (changedIds.length > 0) this.writeBoards(next)
    return changedIds
  }

  turnStats(boardId: string): { turnCount: number; latestTurnId: string | null } {
    const { turns } = this.readHistoryFile(boardId)
    return {
      turnCount: turns.length,
      latestTurnId: turns.length > 0 ? turns[turns.length - 1].id : null,
    }
  }

  getHistory(boardId: string, limit = 50, beforeTurnId?: string): {
    turns: ChatBoardTurn[]
    nextBeforeTurnId: string | null
    totalTurns: number
    clearedAt: number | null
    deletedTurnIds: string[]
  } {
    this.get(boardId)
    const data = this.readHistoryFile(boardId)
    const { turns } = data
    const end = beforeTurnId ? turns.findIndex((t) => t.id === beforeTurnId) : turns.length
    if (end < 0) {
      throw Object.assign(Error('Unknown turn cursor'), { code: 'TURN_NOT_FOUND', status: 404 })
    }
    const start = Math.max(0, end - Math.max(1, Math.min(limit, 200)))
    return {
      turns: turns.slice(start, end),
      nextBeforeTurnId: start > 0 ? turns[start].id : null,
      totalTurns: turns.length,
      clearedAt: data.clearedAt ?? null,
      deletedTurnIds: data.deletedTurnIds ?? [],
    }
  }

  getTurn(boardId: string, turnId: string): ChatBoardTurn {
    this.get(boardId)
    const { turns } = this.readHistoryFile(boardId)
    const found = turns.find((t) => t.id === turnId)
    if (!found) {
      throw Object.assign(Error(`Turn not found in this Board: ${turnId}`), { code: 'TURN_NOT_FOUND', status: 404 })
    }
    return found
  }

  findTurnByRequest(boardId: string, principal: PrincipalRef, clientRequestId: string): {
    turn?: ChatBoardTurn
    retired: boolean
  } {
    const data = this.readHistoryFile(boardId)
    const key = boardRequestKey({ principal, clientRequestId })
    if (data.retiredRequestKeys?.includes(key)) {
      return { retired: true }
    }
    const turn = data.turns.find(
      (t) =>
        t.request?.clientRequestId === clientRequestId &&
        t.request.principal.kind === principal.kind &&
        (t.request.principal.kind === 'operator' ||
          (principal.kind === 'agent' && t.request.principal.employeeId === principal.employeeId)),
    )
    return { turn, retired: false }
  }

  appendTurn(boardId: string, turn: ChatBoardTurn): ChatBoardTurn {
    const data = this.readHistoryFile(boardId)
    data.turns.push(turn)
    this.writeHistoryFile(boardId, data)
    return turn
  }

  updateTurn(boardId: string, turnId: string, updater: (turn: ChatBoardTurn) => ChatBoardTurn): ChatBoardTurn | null {
    const data = this.readHistoryFile(boardId)
    const idx = data.turns.findIndex((t) => t.id === turnId)
    if (idx < 0) return null
    const updated = updater(data.turns[idx])
    data.turns[idx] = updated
    this.writeHistoryFile(boardId, data)
    return updated
  }

  upsertTurn(
    boardId: string,
    input: {
      turnId: string
      prompt?: string
      wirePrompt?: string
      turnKind?: ChatBoardTurnKind
      quotedRef?: ChatBoardQuotedRef | null
      winnerKey?: string | null
      appliedPrefix?: string
      skills?: ChatSkillRef[]
      targetKeys?: string[]
      results?: Record<string, ChatBoardTargetResult>
      createdAt?: number
    },
  ): ChatBoardTurn {
    this.get(boardId)
    const turnId = input.turnId.trim()
    if (!turnId) {
      throw Object.assign(Error('Invalid Board turn id.'), { code: 'INVALID_ARGS', status: 400 })
    }
    const now = Date.now()
    const data = this.readHistoryFile(boardId)
    const idx = data.turns.findIndex((t) => t.id === turnId)
    const existing = idx >= 0 ? data.turns[idx] : undefined
    if (idx < 0) {
      const tombstonedById = data.deletedTurnIds?.includes(turnId) ?? false
      const tombstonedByClear =
        data.clearedAt !== undefined &&
        typeof input.createdAt === 'number' &&
        Number.isFinite(input.createdAt) &&
        input.createdAt <= data.clearedAt
      if (tombstonedById || tombstonedByClear) {
        throw Object.assign(Error(`Board turn was deleted: ${turnId}`), { code: 'TURN_DELETED', status: 409 })
      }
    }

    const sanitizeQuotedRef = (raw: unknown): ChatBoardQuotedRef | undefined => {
      if (!raw || typeof raw !== 'object') return undefined
      const q = raw as Partial<ChatBoardQuotedRef>
      if (typeof q.sourceKey !== 'string' || !q.sourceKey || typeof q.sourceName !== 'string' || typeof q.turnId !== 'string') {
        return undefined
      }
      return {
        sourceKey: q.sourceKey,
        sourceName: q.sourceName,
        ...(typeof q.sourceVendor === 'string' && q.sourceVendor ? { sourceVendor: q.sourceVendor } : {}),
        turnId: q.turnId,
        turnNum: typeof q.turnNum === 'number' && Number.isFinite(q.turnNum) ? q.turnNum : 1,
        excerpt: typeof q.excerpt === 'string' ? q.excerpt.slice(0, 400) : '',
        fullText: typeof q.fullText === 'string' ? q.fullText.slice(0, 40000) : '',
        ...(q.intent === 'build' || q.intent === 'critique' || q.intent === 'verify' ? { intent: q.intent } : {}),
      }
    }

    const sanitizeSkills = (raw: unknown): ChatSkillRef[] | undefined => {
      if (!Array.isArray(raw)) return undefined
      const clean: ChatSkillRef[] = []
      for (const item of raw.slice(0, 20)) {
        if (!item || typeof item !== 'object') continue
        const s = item as Partial<ChatSkillRef>
        const slug = typeof s.slug === 'string' ? s.slug.trim().slice(0, 120) : ''
        const name = typeof s.name === 'string' ? s.name.trim().slice(0, 120) : ''
        const id = typeof s.id === 'string' && s.id.trim() ? s.id.trim().slice(0, 120) : slug
        if (!id || !slug || !name) continue
        clean.push({
          id,
          slug,
          name,
          ...(typeof s.icon === 'string' && s.icon ? { icon: s.icon as ChatSkillRef['icon'] } : {}),
          ...(typeof s.accent === 'string' && s.accent ? { accent: s.accent as ChatSkillRef['accent'] } : {}),
          ...(typeof s.description === 'string' && s.description ? { description: s.description.slice(0, 500) } : {}),
          ...(typeof s.instructions === 'string' && s.instructions ? { instructions: s.instructions.slice(0, 20000) } : {}),
        })
      }
      return clean.length > 0 ? clean : undefined
    }

    const validStatus = (s: unknown): ChatBoardTargetResult['status'] =>
      s === 'idle' || s === 'sending' || s === 'streaming' || s === 'done' || s === 'error' || s === 'stopped' ? s : 'idle'

    const mergedResults: Record<string, ChatBoardTargetResult> = { ...(existing?.results ?? {}) }
    if (input.results && typeof input.results === 'object') {
      for (const [key, rawRes] of Object.entries(input.results)) {
        if (!/^(web|bot):\S+$/.test(key) || !rawRes || typeof rawRes !== 'object') continue
        const r = rawRes as Partial<ChatBoardTargetResult>
        const incoming: ChatBoardTargetResult = {
          status: validStatus(r.status),
          text: typeof r.text === 'string' ? r.text : '',
          ...(typeof r.thinkingText === 'string' && r.thinkingText ? { thinkingText: r.thinkingText } : {}),
          ...(Array.isArray(r.toolCalls) && r.toolCalls.length ? { toolCalls: r.toolCalls } : {}),
          ...(Array.isArray(r.citations) && r.citations.length ? { citations: r.citations } : {}),
          ...(Array.isArray(r.interactiveActions) && r.interactiveActions.length ? { interactiveActions: r.interactiveActions } : {}),
          ...(Array.isArray(r.nativeSelections) && r.nativeSelections.length ? { nativeSelections: r.nativeSelections } : {}),
          ...(typeof r.statusText === 'string' && r.statusText ? { statusText: r.statusText } : {}),
          ...(typeof r.error === 'string' && r.error ? { error: r.error } : {}),
          ...(typeof r.roundId === 'string' && r.roundId ? { roundId: r.roundId } : {}),
          ...(typeof r.runId === 'string' && r.runId ? { runId: r.runId } : {}),
          ...(typeof r.latencyMs === 'number' && Number.isFinite(r.latencyMs) ? { latencyMs: r.latencyMs } : {}),
          ...(typeof r.sentAfterSequence === 'number' && Number.isFinite(r.sentAfterSequence) ? { sentAfterSequence: r.sentAfterSequence } : {}),
          ...(typeof r.sentMessageId === 'string' && r.sentMessageId ? { sentMessageId: r.sentMessageId } : {}),
          ...(typeof r.replyMessageId === 'string' && r.replyMessageId ? { replyMessageId: r.replyMessageId } : {}),
          ...(Array.isArray(r.replyDocuments) && r.replyDocuments.length ? { replyDocuments: r.replyDocuments } : {}),
          ...(r.researchState && typeof r.researchState === 'object' ? { researchState: r.researchState } : {}),
          ...(r.imageGen && typeof r.imageGen === 'object' ? { imageGen: r.imageGen } : {}),
          ...(typeof r.targetName === 'string' && r.targetName ? { targetName: r.targetName } : {}),
          ...(typeof r.vendorId === 'string' && r.vendorId ? { vendorId: r.vendorId } : {}),
          updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : now,
        }
        const prev = mergedResults[key]
        const prevBusy = prev ? isBusy(prev.status) : false
        const incBusy = isBusy(incoming.status)
        const shouldAdopt =
          !prev ||
          (!incBusy && prevBusy) ||
          incoming.updatedAt > prev.updatedAt ||
          (incoming.updatedAt === prev.updatedAt && incoming.text.length >= prev.text.length)
        if (shouldAdopt) {
          if (prev && !(incBusy && !prevBusy)) {
            // Preserve rich metadata fields omitted by partial updates; clear stale error/statusText when settling done.
            const merged: ChatBoardTargetResult = { ...prev, ...incoming }
            if (incoming.status === 'done') {
              if (!incoming.error) delete merged.error
              if (!incoming.statusText) delete merged.statusText
            }
            mergedResults[key] = merged
          } else {
            mergedResults[key] = {
              ...(prev?.targetName && !incoming.targetName ? { targetName: prev.targetName } : {}),
              ...(prev?.vendorId && !incoming.vendorId ? { vendorId: prev.vendorId } : {}),
              ...incoming,
            }
          }
        }
      }
    }

    const nextTargetKeys = Array.isArray(input.targetKeys) && input.targetKeys.length > 0
      ? Array.from(new Set(input.targetKeys.filter((k): k is string => typeof k === 'string' && /^(web|bot):\S+$/.test(k))))
      : existing?.targetKeys ?? Object.keys(mergedResults)

    const nextWinnerKey =
      input.winnerKey === null
        ? undefined
        : typeof input.winnerKey === 'string' && /^(web|bot):\S+$/.test(input.winnerKey)
          ? input.winnerKey
          : existing?.winnerKey

    const nextQuotedRef =
      input.quotedRef === null
        ? undefined
        : input.quotedRef !== undefined
          ? sanitizeQuotedRef(input.quotedRef)
          : existing?.quotedRef

    const nextTurnKind =
      input.turnKind === 'broadcast' || input.turnKind === 'critique' || input.turnKind === 'peer-review'
        ? input.turnKind
        : existing?.turnKind

    const nextWirePrompt =
      typeof input.wirePrompt === 'string' && input.wirePrompt.length > 0
        ? input.wirePrompt
        : existing?.wirePrompt

    const nextAppliedPrefix =
      typeof input.appliedPrefix === 'string' && input.appliedPrefix.length > 0
        ? input.appliedPrefix
        : existing?.appliedPrefix

    const nextSkills =
      input.skills !== undefined
        ? (sanitizeSkills(input.skills) ?? existing?.skills)
        : existing?.skills

    const saved: ChatBoardTurn = {
      id: turnId,
      boardId,
      prompt: typeof input.prompt === 'string' ? input.prompt : (existing?.prompt ?? ''),
      ...(nextWirePrompt ? { wirePrompt: nextWirePrompt } : {}),
      ...(nextTurnKind ? { turnKind: nextTurnKind } : {}),
      ...(nextQuotedRef ? { quotedRef: nextQuotedRef } : {}),
      ...(nextWinnerKey ? { winnerKey: nextWinnerKey } : {}),
      ...(nextAppliedPrefix ? { appliedPrefix: nextAppliedPrefix } : {}),
      ...(nextSkills?.length ? { skills: nextSkills } : {}),
      targetKeys: nextTargetKeys,
      results: mergedResults,
      ...(existing?.request ? { request: existing.request } : {}),
      createdAt:
        existing?.createdAt ??
        (typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? input.createdAt : now),
      updatedAt: now,
    }

    if (idx >= 0) {
      data.turns[idx] = saved
    } else {
      data.turns.push(saved)
      data.turns.sort((a, b) => a.createdAt - b.createdAt)
    }
    this.writeHistoryFile(boardId, data)
    return saved
  }

  clearHistory(boardId: string, turnId?: string): { cleared: number; boardId: string } {
    this.get(boardId)
    const data = this.readHistoryFile(boardId)
    const retired = new Set(data.retiredRequestKeys ?? [])
    if (turnId) {
      const cleanTurnId = turnId.trim()
      const deleted = new Set(data.deletedTurnIds ?? [])
      if (cleanTurnId) deleted.add(cleanTurnId)
      const idx = data.turns.findIndex((t) => t.id === cleanTurnId)
      if (idx < 0) {
        if (cleanTurnId && !(data.deletedTurnIds ?? []).includes(cleanTurnId)) {
          this.writeHistoryFile(boardId, {
            turns: data.turns,
            retiredRequestKeys: Array.from(retired),
            deletedTurnIds: Array.from(deleted),
            ...(data.clearedAt !== undefined ? { clearedAt: data.clearedAt } : {}),
          })
        }
        return { cleared: 0, boardId }
      }
      const [removed] = data.turns.splice(idx, 1)
      if (removed.request) retired.add(boardRequestKey(removed.request))
      this.writeHistoryFile(boardId, {
        turns: data.turns,
        retiredRequestKeys: Array.from(retired),
        deletedTurnIds: Array.from(deleted),
        ...(data.clearedAt !== undefined ? { clearedAt: data.clearedAt } : {}),
      })
      return { cleared: 1, boardId }
    }
    const count = data.turns.length
    let clearedAt = Math.max(Date.now(), data.clearedAt ?? 0)
    for (const turn of data.turns) {
      if (turn.request) retired.add(boardRequestKey(turn.request))
      if (typeof turn.createdAt === 'number' && Number.isFinite(turn.createdAt)) {
        clearedAt = Math.max(clearedAt, turn.createdAt)
      }
    }
    this.writeHistoryFile(boardId, {
      turns: [],
      retiredRequestKeys: Array.from(retired),
      clearedAt,
    })
    return { cleared: count, boardId }
  }
}

// ---------------------------------------------------------------------------
// Strict Independent Board Authorization (ISOLATED from 1:1 chats & employees)
// ---------------------------------------------------------------------------

export function canUseBoard(access: ChatAccess | undefined, principal: PrincipalRef, level: ChatAccessLevel): boolean {
  if (isAppAdministrator(principal)) return true
  return (
    principal.kind === 'agent' &&
    access?.grants.some(
      (grant) => grant.employeeId === principal.employeeId && (level === 'read' || grant.level === 'send'),
    ) === true
  )
}

function denyBoard(level: ChatAccessLevel): never {
  throw Object.assign(
    Error(level === 'send' ? 'Board send authorization required' : 'Board read authorization required'),
    { code: 'CHATS_BOARD_ACCESS_REQUIRED', status: 403 },
  )
}

export function assertGrantedBoard(rt: ChatsRuntime, id: string, level: ChatAccessLevel = 'read'): void {
  const { principal } = requestContext()
  if (isAppAdministrator(principal)) return
  const access = rt.boards.getAccess(id)
  if (access === null || !canUseBoard(access, principal, level)) denyBoard(level)
}

export function readGrantedBoard(rt: ChatsRuntime, id: string, level: ChatAccessLevel = 'read'): ChatBoardDefinition {
  assertGrantedBoard(rt, id, level)
  return rt.boards.get(id)
}

export function boardAccess(
  rt: ChatsRuntime,
  id: string,
  grants?: ChatAccess['grants'],
  expectedRevision?: number,
) {
  const board = rt.boards.get(id)
  const current = board.access ?? EMPTY_ACCESS
  const employees = new Set(readStoreReadOnly().sessions.filter((card) => !card.deleting).map((card) => card.id))
  if (grants === undefined) {
    return { id, revision: current.revision, grants: current.grants.filter((g) => employees.has(g.employeeId)) }
  }
  if (!Number.isSafeInteger(expectedRevision)) {
    throw Error('expectedRevision is required when replacing Board grants')
  }
  const selected = new Set<string>()
  for (const grant of grants) {
    if (!employees.has(grant.employeeId)) throw Error('Unknown employee: ' + grant.employeeId)
    if (selected.has(grant.employeeId)) throw Error('Choose one grant per employee')
    selected.add(grant.employeeId)
  }
  return { id, ...rt.boards.setAccess(id, grants, expectedRevision!) }
}

export function validateBoardTargetKeys(rt: ChatsRuntime, targetKeys: string[]): void {
  for (const key of targetKeys) {
    if (key.startsWith('web:')) {
      const charId = key.slice(4)
      const ch = rt.store.getOptional(charId)
      if (!ch || ch.groupId) {
        throw Object.assign(Error(`Unknown 1:1 Web AI session target: ${key}`), { code: 'INVALID_TARGET', status: 400 })
      }
    } else if (key.startsWith('bot:')) {
      const groupId = key.slice(4)
      if (!botGroup(groupId)) {
        throw Object.assign(Error(`Unknown Cloud Bot target: ${key}`), { code: 'INVALID_TARGET', status: 400 })
      }
    } else {
      throw Object.assign(Error(`Invalid Board target key (expected web:<id> or bot:<id>): ${key}`), {
        code: 'INVALID_TARGET',
        status: 400,
      })
    }
  }
}

export function resolveBoardTargets(rt: ChatsRuntime, board: ChatBoardDefinition): ChatBoardTargetSummary[] {
  const muted = new Set(board.mutedKeys ?? [])
  const targets: ChatBoardTargetSummary[] = []
  for (const key of board.targetKeys) {
    if (key.startsWith('web:')) {
      const charId = key.slice(4)
      const ch = rt.store.getOptional(charId)
      if (!ch || ch.groupId) continue
      const profile = getProviderProfile(ch.providerId)
      const resolvedModeId = detectCharacterModeId(ch.providerId, ch.providerMode, ch.tools, ch.effort)
      targets.push({
        key,
        kind: 'web',
        id: ch.id,
        name: ch.name,
        vendorId: ch.providerId,
        vendorLabel: profile.shortLabel,
        ...(ch.model ? { model: ch.model } : {}),
        ...(resolvedModeId && resolvedModeId !== 'chat' ? { providerMode: resolvedModeId } : {}),
        ...(muted.has(key) ? { muted: true } : {}),
      })
    } else if (key.startsWith('bot:')) {
      const groupId = key.slice(4)
      const bg = botGroup(groupId)
      if (!bg?.bot) continue
      const vendorId = bg.bot.provider === 'grok' ? 'grok' : 'dots'
      targets.push({
        key,
        kind: 'bot',
        id: bg.id,
        name: bg.name,
        vendorId,
        vendorLabel: bg.bot.provider === 'grok' ? 'Grok Bot' : 'Dot',
        ...(muted.has(key) ? { muted: true } : {}),
      })
    }
  }
  return targets
}

export function buildBoardView(rt: ChatsRuntime, board: ChatBoardDefinition): ChatBoardView {
  const stats = rt.boards.turnStats(board.id)
  return {
    ...board,
    targets: resolveBoardTargets(rt, board),
    ...stats,
  }
}

export function projectBoardForEmployee(rt: ChatsRuntime, board: ChatBoardDefinition, principal: PrincipalRef) {
  const stats = rt.boards.turnStats(board.id)
  const targets = resolveBoardTargets(rt, board).map(({ key, kind, name, vendorId, vendorLabel, model, providerMode, muted }) => ({
    key,
    kind,
    name,
    vendorId,
    ...(vendorLabel ? { vendorLabel } : {}),
    ...(model ? { model } : {}),
    ...(providerMode ? { providerMode } : {}),
    ...(muted ? { muted } : {}),
  }))
  return {
    id: board.id,
    name: board.name,
    description: board.description ?? '',
    icon: board.icon,
    accent: board.accent,
    columns: board.columns,
    targetKeys: targets.map((t) => t.key),
    targets,
    memberCount: targets.length,
    turnCount: stats.turnCount,
    latestTurnId: stats.latestTurnId,
    accessLevel: canUseBoard(board.access, principal, 'send') ? ('send' as const) : ('read' as const),
    updatedAt: board.updatedAt,
  }
}

export function projectBoardTurnForEmployee(turn: ChatBoardTurn) {
  const results: Record<
    string,
    {
      status: ChatBoardTargetResult['status']
      targetName?: string
      vendorId?: string
      text: string
      thinkingText?: string
      citations?: ChatBoardTargetResult['citations']
      latencyMs?: number
      error?: string
      updatedAt: number
    }
  > = {}
  for (const [key, res] of Object.entries(turn.results)) {
    results[key] = {
      status: res.status,
      ...(res.targetName ? { targetName: res.targetName } : {}),
      ...(res.vendorId ? { vendorId: res.vendorId } : {}),
      text: res.text,
      ...(res.thinkingText ? { thinkingText: res.thinkingText } : {}),
      ...(res.citations?.length ? { citations: res.citations } : {}),
      ...(typeof res.latencyMs === 'number' ? { latencyMs: res.latencyMs } : {}),
      ...(res.error ? { error: res.error } : {}),
      updatedAt: res.updatedAt,
    }
  }
  return {
    id: turn.id,
    boardId: turn.boardId,
    prompt: turn.prompt,
    ...(turn.turnKind ? { turnKind: turn.turnKind } : {}),
    ...(turn.winnerKey ? { winnerKey: turn.winnerKey } : {}),
    ...(turn.appliedPrefix ? { appliedPrefix: turn.appliedPrefix } : {}),
    ...(turn.skills?.length
      ? {
          skills: turn.skills.map(({ slug, name, icon, accent, description }) => ({
            id: slug,
            slug,
            name,
            ...(icon ? { icon } : {}),
            ...(accent ? { accent } : {}),
            ...(description ? { description } : {}),
          })),
        }
      : {}),
    targetKeys: turn.targetKeys,
    results,
    createdAt: turn.createdAt,
    updatedAt: turn.updatedAt,
  }
}

function isBusy(status: ChatBoardTargetResult['status']): boolean {
  return status === 'sending' || status === 'streaming'
}

/** Reconcile any in-flight targets on a persisted Board turn from Core's authoritative stores. */
export function syncBoardTurnLive(rt: ChatsRuntime, boardId: string, turn: ChatBoardTurn): ChatBoardTurn {
  let changed = false
  const nextResults: Record<string, ChatBoardTargetResult> = { ...turn.results }
  for (const [key, res] of Object.entries(turn.results)) {
    if (!isBusy(res.status)) continue
    if (key.startsWith('web:') && res.roundId) {
      const charId = key.slice(4)
      const ch = rt.store.getOptional(charId)
      const round = ch?.rounds.find((r) => r.id === res.roundId)
      if (round) {
        if (round.status === 'streaming') {
          let liveText = round.assistantText
          let liveThinking = round.thinkingText
          let liveStatusPhase: string | undefined
          if (res.runId) {
            const snap = rt.engine.getFollowSnapshot({ runId: res.runId })
            for (let i = snap.events.length - 1; i >= 0; i--) {
              const ev = snap.events[i]
              if (!liveStatusPhase && ev.event === 'status' && ev.roundId === round.id && ev.phase) {
                liveStatusPhase = ev.phase
              }
              if (ev.event === 'chunk' && ev.roundId === round.id) {
                liveText = ev.fullText
                if (ev.thinkingText) liveThinking = ev.thinkingText
                break
              }
            }
          }
          const nextStatusText = liveText
            ? undefined
            : liveStatusPhase === 'staggered_queue' || liveStatusPhase === 'delay_fallback_retry'
              ? liveStatusPhase
              : liveStatusPhase && res.statusText === 'staggered_queue'
                ? 'Waiting for reply…'
                : res.statusText
          if (liveText !== res.text || res.status !== 'streaming' || nextStatusText !== res.statusText) {
            changed = true
            nextResults[key] = {
              ...res,
              status: 'streaming',
              text: liveText,
              statusText: nextStatusText,
              ...(liveThinking ? { thinkingText: liveThinking } : {}),
              updatedAt: Date.now(),
            }
          }
        } else {
          changed = true
          nextResults[key] = {
            ...res,
            status: round.status === 'interrupted' ? 'stopped' : round.status,
            text: round.assistantText,
            ...(round.thinkingText ? { thinkingText: round.thinkingText } : {}),
            ...(round.toolCalls?.length ? { toolCalls: round.toolCalls } : {}),
            ...(round.citations?.length ? { citations: round.citations } : {}),
            ...(round.interactiveActions?.length ? { interactiveActions: round.interactiveActions } : {}),
            ...(round.nativeSelections?.length ? { nativeSelections: round.nativeSelections } : {}),
            ...(round.replyDocuments?.length ? { replyDocuments: round.replyDocuments } : {}),
            ...(round.researchState ? { researchState: round.researchState } : {}),
            ...(typeof round.latencyMs === 'number' ? { latencyMs: round.latencyMs } : {}),
            ...(round.error ? { error: round.error } : { error: undefined }),
            statusText: undefined,
            updatedAt: Date.now(),
          }
        }
      }
    } else if (key.startsWith('bot:') && res.sentMessageId) {
      const groupId = key.slice(4)
      const reply = readBotReplyAfter(groupId, res.sentMessageId)
      if (reply && (reply.status !== res.status || reply.text !== res.text || reply.error !== res.error)) {
        changed = true
        nextResults[key] = {
          ...res,
          status: reply.status,
          text: reply.text,
          ...(reply.replyMessageId ? { replyMessageId: reply.replyMessageId } : {}),
          ...(reply.error ? { error: reply.error } : { error: undefined }),
          statusText: undefined,
          updatedAt: Date.now(),
        }
      }
    }
  }
  if (!changed) return turn
  return (
    rt.boards.updateTurn(boardId, turn.id, (cur) => ({
      ...cur,
      results: { ...cur.results, ...nextResults },
      updatedAt: Date.now(),
    })) ?? { ...turn, results: nextResults, updatedAt: Date.now() }
  )
}

// ---------------------------------------------------------------------------
// Board Broadcast Execution (User/Secretary & Authorized Employee Delegation)
// ---------------------------------------------------------------------------

const inFlightBoardRequests = new Map<string, { prompt: string; result: Promise<ReturnType<typeof boardRequestReceipt>> }>()

function summarizeBoardTurnStatus(turn: ChatBoardTurn): 'sending' | 'streaming' | 'done' | 'error' | 'stopped' {
  const vals = Object.values(turn.results)
  if (!vals.length) return 'done'
  if (vals.some((r) => r.status === 'streaming')) return 'streaming'
  if (vals.some((r) => r.status === 'sending')) return 'sending'
  if (vals.some((r) => r.status === 'done')) return 'done'
  if (vals.some((r) => r.status === 'stopped')) return 'stopped'
  return 'error'
}

function boardRequestReceipt(boardId: string, turn: ChatBoardTurn) {
  const projected = projectBoardTurnForEmployee(turn)
  return {
    id: boardId,
    turnId: turn.id,
    clientRequestId: turn.request!.clientRequestId,
    status: summarizeBoardTurnStatus(turn),
    targetKeys: projected.targetKeys,
    results: projected.results,
    createdAt: turn.createdAt,
    updatedAt: turn.updatedAt,
  }
}

async function waitForWebRunsToSettle(
  rt: ChatsRuntime,
  boardId: string,
  turnId: string,
  runIds: string[],
  publishEvent?: (channel: string, payload: unknown) => void,
): Promise<ChatBoardTurn> {
  const deadline = Date.now() + 180_000
  for (;;) {
    const current = rt.boards.getTurn(boardId, turnId)
    const synced = syncBoardTurnLive(rt, boardId, current)
    const stillWebBusy = synced.targetKeys.some((k) => k.startsWith('web:') && isBusy(synced.results[k]?.status ?? 'done'))
    const anyRunActive = runIds.some((runId) => rt.engine.getFollowSnapshot({ runId }).active)
    if (!stillWebBusy && !anyRunActive) {
      publishEvent?.('chats:changed', { kind: 'board-turn', boardId, turnId })
      return synced
    }
    if (Date.now() >= deadline) {
      publishEvent?.('chats:changed', { kind: 'board-turn', boardId, turnId })
      return synced
    }
    await sleep(150)
  }
}

export async function sendBoardTurn(
  rt: ChatsRuntime,
  opts: {
    boardId: string
    prompt?: string
    attachments?: string[]
    skills?: ChatSkillRef[]
    composerSelections?: ChatComposerChoice[]
    targetKeys?: string[]
    spawnFresh?: boolean
    usePrefix?: boolean
    async?: boolean
    request?: { principal: PrincipalRef; clientRequestId: string }
    assertBoardAccess?: () => void
    publishEvent?: (channel: string, payload: unknown) => void
  },
): Promise<{ boardId: string; turnId: string; runIds: string[]; turn: ChatBoardTurn }> {
  const board = rt.boards.get(opts.boardId)
  const resolvedTargets = resolveBoardTargets(rt, board)
  if (
    !opts.targetKeys?.length &&
    !opts.request &&
    board.defaultSlots?.length &&
    (opts.spawnFresh || board.freshPerSend || resolvedTargets.length === 0)
  ) {
    const spawned = await quickSendBoardTurn(rt, {
      boardId: board.id,
      slots: board.defaultSlots,
      prompt: opts.prompt,
      attachments: opts.attachments,
      skills: opts.skills,
      composerSelections: opts.composerSelections,
      replaceTargets: true,
      includeExisting: false,
      usePrefix: opts.usePrefix,
      async: opts.async,
      publishEvent: opts.publishEvent,
    })
    return { boardId: spawned.boardId, turnId: spawned.turnId, runIds: spawned.runIds, turn: spawned.turn }
  }
  const muted = new Set(board.mutedKeys ?? [])
  const requestedSet = opts.targetKeys?.length ? new Set(opts.targetKeys) : null
  const targets = requestedSet
    ? resolvedTargets.filter((t) => requestedSet.has(t.key))
    : resolvedTargets.filter((t) => !muted.has(t.key))

  if (requestedSet) {
    const validKeySet = new Set(resolvedTargets.map((t) => t.key))
    for (const reqKey of requestedSet) {
      if (!validKeySet.has(reqKey)) {
        throw Object.assign(Error(`Target ${reqKey} is not a member of Board ${board.id}`), {
          code: 'INVALID_TARGET',
          status: 400,
        })
      }
    }
  }
  if (!targets.length) {
    throw Object.assign(Error('This Board has no enabled AI targets to send to.'), {
      code: 'BOARD_NO_TARGETS',
      status: 400,
    })
  }

  const promptText = (opts.prompt ?? '').trim()
  const attachments = opts.attachments?.length ? opts.attachments : undefined
  const attachedSkills = opts.skills?.length ? opts.skills : undefined
  if (!promptText && !attachments?.length && !attachedSkills?.length) {
    throw Object.assign(Error('Provide a prompt, attachment, or skill.'), { code: 'INVALID_ARGS', status: 400 })
  }

  const appliedPrefix = opts.usePrefix !== false && board.systemPrefix?.trim() ? board.systemPrefix.trim() : undefined
  const dispatchedPrompt = appliedPrefix && promptText ? `${appliedPrefix}\n\n${promptText}` : promptText
  const now = Date.now()
  const turnId = `bt_${randomUUID()}`

  const initialResults: Record<string, ChatBoardTargetResult> = {}
  const vendorSeen = new Map<string, number>()
  for (const target of targets) {
    const vendor = canonicalSendVendor(target.vendorId)
    const seqIdx = vendorSeen.get(vendor) ?? 0
    vendorSeen.set(vendor, seqIdx + 1)
    initialResults[target.key] = {
      status: 'sending',
      text: '',
      statusText: seqIdx > 0 ? 'staggered_queue' : 'Sending…',
      targetName: target.name,
      vendorId: target.vendorId,
      updatedAt: now,
    }
  }

  const turn: ChatBoardTurn = {
    id: turnId,
    boardId: board.id,
    prompt: promptText,
    ...(appliedPrefix ? { appliedPrefix } : {}),
    ...(attachedSkills ? { skills: attachedSkills } : {}),
    targetKeys: targets.map((t) => t.key),
    results: initialResults,
    ...(opts.request ? { request: opts.request } : {}),
    createdAt: now,
    updatedAt: now,
  }
  rt.boards.appendTurn(board.id, turn)
  opts.publishEvent?.('chats:changed', { kind: 'board-turn', boardId: board.id, turnId })

  const webTargets = targets.filter((t) => t.kind === 'web')
  const botTargets = targets.filter((t) => t.kind === 'bot')
  const runIds: string[] = []

  // 1. Dispatch Web AI targets concurrently via RelayEngine (with >=500ms per-vendor lock & transient delay fallback)
  if (webTargets.length > 0) {
    const characterIds = webTargets.map((t) => t.id)
    try {
      const res = await rt.engine.sendToCharacters({
        characterIds,
        prompt: dispatchedPrompt,
        attachments,
        ...(attachedSkills ? { skills: attachedSkills } : {}),
        ...(opts.composerSelections?.length ? { composerSelections: opts.composerSelections } : {}),
        async: true,
        ...(opts.assertBoardAccess ? { assertRequestAccess: opts.assertBoardAccess } : {}),
      })
      if (res.runId) runIds.push(res.runId)
      rt.boards.updateTurn(board.id, turnId, (cur) => {
        const nextResults = { ...cur.results }
        for (const t of webTargets) {
          const roundId = res.roundIds?.[t.id]
          const prevStatusText = nextResults[t.key]?.statusText
          nextResults[t.key] = {
            ...nextResults[t.key],
            runId: res.runId,
            ...(roundId ? { roundId } : {}),
            status: 'streaming',
            statusText: prevStatusText === 'staggered_queue' ? 'staggered_queue' : 'Waiting for reply…',
            updatedAt: Date.now(),
          }
        }
        return { ...cur, results: nextResults, updatedAt: Date.now() }
      })
    } catch (cause) {
      const errMsg = (cause as Error).message || String(cause)
      rt.boards.updateTurn(board.id, turnId, (cur) => {
        const nextResults = { ...cur.results }
        for (const t of webTargets) {
          nextResults[t.key] = {
            ...nextResults[t.key],
            status: 'error',
            error: errMsg,
            statusText: undefined,
            updatedAt: Date.now(),
          }
        }
        return { ...cur, results: nextResults, updatedAt: Date.now() }
      })
    }
  }

  // 2. Dispatch Cloud Bot targets concurrently (using Board's own authorization boundary!)
  if (botTargets.length > 0) {
    await Promise.allSettled(
      botTargets.map(async (t) => {
        try {
          const sent = await sendBotMessage(
            {
              id: t.id,
              text: dispatchedPrompt,
              ...(attachedSkills ? { skills: attachedSkills } : {}),
              clientMessageId: `${turnId}:${t.id}`,
            },
            opts.assertBoardAccess ? { assertAccess: opts.assertBoardAccess } : undefined,
          )
          const sentMessageId = sent?.message?.id ?? sent?.directMessageId
          rt.boards.updateTurn(board.id, turnId, (cur) => ({
            ...cur,
            results: {
              ...cur.results,
              [t.key]: {
                ...cur.results[t.key],
                status: 'streaming',
                ...(sentMessageId ? { sentMessageId } : {}),
                statusText: 'Waiting for bot reply…',
                updatedAt: Date.now(),
              },
            },
            updatedAt: Date.now(),
          }))
        } catch (cause) {
          const errMsg = (cause as Error).message || String(cause)
          rt.boards.updateTurn(board.id, turnId, (cur) => ({
            ...cur,
            results: {
              ...cur.results,
              [t.key]: {
                ...cur.results[t.key],
                status: 'error',
                error: errMsg,
                statusText: undefined,
                updatedAt: Date.now(),
              },
            },
            updatedAt: Date.now(),
          }))
        }
      }),
    )
  }

  opts.publishEvent?.('chats:changed', { kind: 'board-turn', boardId: board.id, turnId })

  if (opts.async) {
    if (runIds.length > 0) {
      void waitForWebRunsToSettle(rt, board.id, turnId, runIds, opts.publishEvent).catch(() => {})
    }
    const latest = syncBoardTurnLive(rt, board.id, rt.boards.getTurn(board.id, turnId))
    return { boardId: board.id, turnId, runIds, turn: latest }
  }

  const settled = runIds.length > 0
    ? await waitForWebRunsToSettle(rt, board.id, turnId, runIds, opts.publishEvent)
    : syncBoardTurnLive(rt, board.id, rt.boards.getTurn(board.id, turnId))
  return { boardId: board.id, turnId, runIds, turn: settled }
}

function checkBoardRequestAccess(rt: ChatsRuntime, boardId: string, revision: number, caller: Context): void {
  authorize('chats.board-request', {}, undefined, caller)
  const access = rt.boards.getAccess(boardId)
  if (access === null || (access?.revision ?? 0) !== revision || !canUseBoard(access, caller.principal, 'send')) {
    denyBoard('send')
  }
}

export async function submitBoardRequest(
  rt: ChatsRuntime,
  boardId: string,
  prompt: string,
  clientRequestId: string,
  targetKeys?: string[],
  publishEvent?: (channel: string, payload: unknown) => void,
  skillIds?: string[],
) {
  const caller = requestContext()
  const board = readGrantedBoard(rt, boardId, 'send')
  const value = prompt.trim()
  const resolvedSkills = skillIds?.length ? rt.skills.resolveRefs(skillIds) : undefined
  const request = { principal: caller.principal, clientRequestId }
  const reqKey = boardRequestKey(request)
  const existing = rt.boards.findTurnByRequest(boardId, caller.principal, clientRequestId)
  if (existing.retired) {
    throw Object.assign(Error('The history for this Board request was cleared. The request has not been repeated.'), {
      code: 'REQUEST_RETIRED',
      status: 409,
    })
  }
  if (existing.turn) {
    if (existing.turn.prompt !== value) {
      throw Error('clientRequestId already used with a different prompt')
    }
    return boardRequestReceipt(boardId, syncBoardTurnLive(rt, boardId, existing.turn))
  }
  const flightKey = boardId + ':' + reqKey
  const pending = inFlightBoardRequests.get(flightKey)
  if (pending) {
    if (pending.prompt !== value) throw Error('clientRequestId already used with a different prompt')
    return await pending.result
  }
  const revision = board.access?.revision ?? 0
  const assertBoardAccess = () => checkBoardRequestAccess(rt, boardId, revision, caller)
  const result = (async () => {
    const dispatched = await sendBoardTurn(rt, {
      boardId,
      prompt: value,
      ...(resolvedSkills?.length ? { skills: resolvedSkills } : {}),
      targetKeys,
      async: true,
      request,
      assertBoardAccess,
      publishEvent,
    })
    return boardRequestReceipt(boardId, dispatched.turn)
  })()
  inFlightBoardRequests.set(flightKey, { prompt: value, result })
  try {
    return await result
  } finally {
    inFlightBoardRequests.delete(flightKey)
  }
}

export function getBoardRequest(
  rt: ChatsRuntime,
  boardId: string,
  clientRequestId: string,
  cancel = false,
  publishEvent?: (channel: string, payload: unknown) => void,
) {
  readGrantedBoard(rt, boardId, cancel ? 'send' : 'read')
  const { turn } = rt.boards.findTurnByRequest(boardId, requestContext().principal, clientRequestId)
  if (!turn) {
    throw Object.assign(Error('No Board request with this key for the current caller'), { code: 'NOT_FOUND', status: 404 })
  }
  const synced = syncBoardTurnLive(rt, boardId, turn)
  if (!cancel) return boardRequestReceipt(boardId, synced)
  const stopped = stopBoardRuns(rt, boardId, { turnId: synced.id, publishEvent })
  const after = syncBoardTurnLive(rt, boardId, rt.boards.getTurn(boardId, synced.id))
  return { ...boardRequestReceipt(boardId, after), cancellationRequested: stopped.stoppedCount > 0 }
}

export async function waitForBoardRequest(
  rt: ChatsRuntime,
  boardId: string,
  clientRequestId: string,
  waitSeconds = 0,
) {
  const caller = requestContext()
  const deadline = Date.now() + waitSeconds * 1000
  for (;;) {
    authorize('chats.board-request-status', {}, undefined, caller)
    const receipt = getBoardRequest(rt, boardId, clientRequestId)
    const remaining = deadline - Date.now()
    if ((receipt.status !== 'sending' && receipt.status !== 'streaming') || remaining <= 0) return receipt
    await sleep(Math.min(300, remaining), undefined, { signal: caller.signal })
  }
}

export function stopBoardRuns(
  rt: ChatsRuntime,
  boardId: string,
  opts: { turnId?: string; targetKey?: string; publishEvent?: (channel: string, payload: unknown) => void } = {},
): { boardId: string; stoppedRunIds: string[]; stoppedCount: number } {
  rt.boards.get(boardId)
  const { turns } = rt.boards.getHistory(boardId, 200)
  const targetTurns = opts.turnId ? turns.filter((t) => t.id === opts.turnId) : turns
  const stoppedRunIds = new Set<string>()
  let stoppedCount = 0

  for (const turn of targetTurns) {
    const keys = opts.targetKey ? [opts.targetKey] : Object.keys(turn.results)
    let turnUpdated = false
    const nextResults = { ...turn.results }
    for (const key of keys) {
      const res = nextResults[key]
      if (!res || !isBusy(res.status)) continue
      if (key.startsWith('web:')) {
        const characterId = key.slice(4)
        const stopped = rt.engine.stopRun({ ...(res.runId ? { runId: res.runId } : {}), characterId })
        for (const rid of stopped.stoppedRunIds) stoppedRunIds.add(rid)
        if (stopped.stoppedRunIds.length > 0 || isBusy(res.status)) stoppedCount++
      } else if (key.startsWith('bot:')) {
        const groupId = key.slice(4)
        void botRequest('bot.stop', { id: groupId }).catch(() => {})
        stoppedCount++
      }
      nextResults[key] = { ...res, status: 'stopped', statusText: undefined, updatedAt: Date.now() }
      turnUpdated = true
    }
    if (turnUpdated) {
      rt.boards.updateTurn(boardId, turn.id, (cur) => ({
        ...cur,
        results: { ...cur.results, ...nextResults },
        updatedAt: Date.now(),
      }))
      opts.publishEvent?.('chats:changed', { kind: 'board-turn', boardId, turnId: turn.id })
    }
  }
  return { boardId, stoppedRunIds: Array.from(stoppedRunIds), stoppedCount }
}

export async function synthesizeBoardTurn(
  rt: ChatsRuntime,
  opts: {
    boardId: string
    turnId: string
    synthesizerId: string
    mode?: ChatBoardSynthesisMode
    customPrompt?: string
    async?: boolean
  },
) {
  rt.boards.get(opts.boardId)
  const turn = syncBoardTurnLive(rt, opts.boardId, rt.boards.getTurn(opts.boardId, opts.turnId))
  const synthChar = rt.store.get(opts.synthesizerId)
  if (synthChar.groupId) {
    throw Object.assign(Error('Synthesizer must be a 1:1 Web AI character.'), { code: 'INVALID_TARGET', status: 400 })
  }
  const answers = turn.targetKeys
    .map((key) => {
      const res = turn.results[key]
      if (!res?.text?.trim()) return null
      const label = res.targetName ? `${res.targetName} (${res.vendorId || key})` : key
      return `### ${label}\n${res.text.trim()}`
    })
    .filter((item): item is string => Boolean(item))
  if (answers.length < 1) {
    throw Object.assign(Error('This Board turn has no completed answers to synthesize.'), {
      code: 'BOARD_NO_ANSWERS',
      status: 400,
    })
  }
  const mode = opts.mode ?? 'compare'
  const instruction =
    mode === 'custom' && opts.customPrompt?.trim()
      ? opts.customPrompt.trim()
      : mode === 'best'
        ? 'Synthesize the following AI responses into a single strongest, most accurate final answer, then briefly note which insights you kept and which errors or gaps you filtered out.'
        : mode === 'code_review'
          ? 'Act as a Staff Engineer reviewing the following AI answers: 1) highlight consensus best practices, 2) flag bugs, edge cases, or performance risks, and 3) recommend the strongest final engineering solution.'
          : 'Systematically compare the following AI responses to the same prompt: 1) Core consensus, 2) Key disagreements & reasoning, 3) Blind spots or inaccuracies, and 4) Overall verdict & recommendation.'
  const prompt = `${instruction}\n\n[Original Prompt]\n${turn.prompt || '(Attachment prompt)'}\n\n[AI Responses]\n\n${answers.join('\n\n---\n\n')}`
  const res = await rt.engine.sendToCharacters({
    characterIds: [synthChar.id],
    prompt,
    async: Boolean(opts.async),
  })
  return {
    ok: true as const,
    boardId: opts.boardId,
    turnId: opts.turnId,
    synthesizerId: synthChar.id,
    mode,
    runId: res.runId,
    roundId: res.roundIds?.[synthChar.id],
    results: res.results,
  }
}

const MAX_QUICK_SPAWN_TOTAL = 24

function uniqueSessionName(baseName: string, existingNames: Set<string>, startIndex: number): string {
  let idx = Math.max(1, startIndex)
  for (;;) {
    const candidate = `${baseName} #${idx}`
    if (!existingNames.has(candidate.toLowerCase())) {
      existingNames.add(candidate.toLowerCase())
      return candidate
    }
    idx += 1
  }
}

/**
 * One-click Multi-AI Board Quick Dispatch:
 * Auto-spawns Web AI sessions across any combination of providers, cloud-native modes
 * (e.g. Gemini Chat / Work(Task), Grok Chat / Builder / Think / DeepSearch, ChatGPT Chat / Deep Research / Canvas),
 * and counts, attaches them to the target (or newly created) Board, and broadcasts in one step.
 * Every same-vendor dispatch strictly passes through provider-send.ts's >=500ms (±10ms) hard lock.
 */
export async function quickSendBoardTurn(
  rt: ChatsRuntime,
  opts: {
    boardId?: string
    boardName?: string
    slots: ChatBoardQuickSlot[]
    prompt?: string
    attachments?: string[]
    skills?: ChatSkillRef[]
    composerSelections?: ChatComposerChoice[]
    replaceTargets?: boolean
    includeExisting?: boolean
    usePrefix?: boolean
    async?: boolean
    publishEvent?: (channel: string, payload: unknown) => void
  },
): Promise<{
  ok: true
  board: ChatBoardView
  createdCharacters: ChatCharacter[]
  spawnedTargetKeys: string[]
  boardId: string
  turnId: string
  runIds: string[]
  turn: ChatBoardTurn
  vendorRateLimit: ReturnType<typeof getVendorSendMetrics>
}> {
  if (!Array.isArray(opts.slots) || opts.slots.length === 0) {
    throw Object.assign(Error('Specify at least one provider slot to spawn.'), { code: 'INVALID_ARGS', status: 400 })
  }

  let totalSpawnCount = 0
  const validatedSlots = opts.slots.map((slot) => {
    if (isRetiredChatProvider(String(slot.providerId))) {
      throw Object.assign(Error(`Provider ${slot.providerId} has been retired from Chats.`), {
        code: 'INVALID_PROVIDER',
        status: 400,
      })
    }
    const count = Number(slot.count)
    if (!Number.isInteger(count) || count < 1 || count > 12) {
      throw Object.assign(Error(`Slot count for ${slot.providerId} must be an integer between 1 and 12.`), {
        code: 'INVALID_ARGS',
        status: 400,
      })
    }
    totalSpawnCount += count
    const rawMode = slot.providerId === 'chatgpt' && (slot.mode === 'work' || slot.mode === 'task') ? 'chat' : slot.mode
    const modeOption = resolveProviderMode(slot.providerId, rawMode)
    if (!modeOption) {
      const supported = getProviderModes(slot.providerId).map((m) => m.id).join(', ')
      throw Object.assign(
        Error(`Unsupported mode "${slot.mode}" for ${slot.providerId}. Supported cloud-native modes: ${supported}`),
        { code: 'INVALID_MODE', status: 400 },
      )
    }
    return { slot: { ...slot, mode: modeOption.id }, count, modeOption }
  })

  if (totalSpawnCount > MAX_QUICK_SPAWN_TOTAL) {
    throw Object.assign(
      Error(`Quick Dispatch supports spawning at most ${MAX_QUICK_SPAWN_TOTAL} sessions per broadcast (requested ${totalSpawnCount}).`),
      { code: 'TOO_MANY_SLOTS', status: 400 },
    )
  }

  const promptText = (opts.prompt ?? '').trim()
  const attachments = opts.attachments?.length ? opts.attachments : undefined
  if (!promptText && !attachments?.length && !opts.skills?.length) {
    throw Object.assign(Error('Provide a prompt, attachment, or skill.'), { code: 'INVALID_ARGS', status: 400 })
  }

  // Validate target board before creating any characters so invalid boardId fails cleanly with zero orphaned sessions.
  const existingBoard = opts.boardId ? rt.boards.get(opts.boardId) : null
  const targetBoardId = existingBoard ? existingBoard.id : `brd_${randomUUID()}`
  const existingNames = new Set(rt.store.list().map((c) => c.name.trim().toLowerCase()))
  const createdCharacters: ChatCharacter[] = []
  const spawnedTargetKeys: string[] = []

  for (const { slot, count, modeOption } of validatedSlots) {
    const profile = getProviderProfile(slot.providerId)
    const baseName =
      slot.namePrefix?.trim() ||
      (modeOption.isDefault ? `${profile.shortLabel} · Chat` : `${profile.shortLabel} · ${modeOption.shortLabel}`)
    const tools = Array.from(new Set([...(modeOption.applyTools ?? []), ...(slot.tools ?? [])]))
    const effort = slot.effort?.trim() || modeOption.applyEffort
    const providerMode = modeOption.applyProviderMode ?? undefined

    for (let i = 1; i <= count; i++) {
      const name = uniqueSessionName(baseName, existingNames, i)
      const created = await rt.store.create({
        name,
        providerId: slot.providerId,
        boardId: targetBoardId,
        ...(slot.model?.trim() ? { model: slot.model.trim() } : {}),
        ...(effort ? { effort } : {}),
        ...(providerMode ? { providerMode } : {}),
        ...(tools.length ? { tools } : {}),
      })
      createdCharacters.push(created)
      spawnedTargetKeys.push(`web:${created.id}`)
      opts.publishEvent?.('chats:changed', { kind: 'character', characterId: created.id })
    }
  }

  const normalizedSlots = validatedSlots.map((v) => v.slot)
  let boardDef: ChatBoardDefinition
  if (existingBoard) {
    const latest = rt.boards.get(existingBoard.id)
    if (opts.replaceTargets) {
      boardDef = rt.boards.save({
        id: latest.id,
        name: latest.name,
        targetKeys: spawnedTargetKeys,
        mutedKeys: [],
        defaultSlots: latest.defaultSlots?.length ? latest.defaultSlots : normalizedSlots,
        expectedRevision: latest.revision,
      })
    } else {
      boardDef = rt.boards.addMembers(latest.id, spawnedTargetKeys, latest.revision)
    }
  } else {
    const summaryLabel = validatedSlots
      .slice(0, 3)
      .map(({ slot, count, modeOption }) => {
        const label = getProviderProfile(slot.providerId).shortLabel
        return modeOption.isDefault ? `${label}×${count}` : `${label} ${modeOption.shortLabel}×${count}`
      })
      .join(' · ')
    boardDef = rt.boards.save({
      id: targetBoardId,
      name: opts.boardName?.trim() || `Quick Board (${summaryLabel})`,
      targetKeys: spawnedTargetKeys,
      defaultSlots: normalizedSlots,
      icon: 'zap',
      accent: 'violet',
    })
  }
  opts.publishEvent?.('chats:changed', { kind: 'boards', boardId: boardDef.id })

  const targetKeysForTurn = opts.includeExisting && !opts.replaceTargets
    ? undefined
    : spawnedTargetKeys

  const sent = await sendBoardTurn(rt, {
    boardId: boardDef.id,
    prompt: promptText,
    attachments,
    skills: opts.skills,
    composerSelections: opts.composerSelections,
    targetKeys: targetKeysForTurn,
    usePrefix: opts.usePrefix,
    async: opts.async,
    publishEvent: opts.publishEvent,
  })

  return {
    ok: true,
    board: buildBoardView(rt, rt.boards.get(boardDef.id)),
    createdCharacters,
    spawnedTargetKeys,
    ...sent,
    vendorRateLimit: getVendorSendMetrics(),
  }
}
