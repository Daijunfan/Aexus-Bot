import { randomUUID } from 'node:crypto'
import path from 'node:path'
import {
  CHATS_CATEGORY_SCOPES,
  type ChatCategoryDefinition,
  type ChatsCategoryListResult,
  type ChatsCategoryScope,
} from '../../shared/chats'
import { atomicJson, readJson } from '../atomic-file'

const SAFE_CATEGORY_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$/
const MAX_CATEGORY_NAME_LEN = 48
const MAX_CATEGORY_MEMBERS = 2000

type CategoryStoreFile = {
  version: 1
  revision: number
  scopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]>
}

function isCategoryScope(value: unknown): value is ChatsCategoryScope {
  return typeof value === 'string' && (CHATS_CATEGORY_SCOPES as readonly string[]).includes(value)
}

function emptyScopes(): Record<ChatsCategoryScope, ChatCategoryDefinition[]> {
  return { web: [], 'dot-grok': [], board: [] }
}

function normalizeMembers(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
    if (out.length >= MAX_CATEGORY_MEMBERS) break
  }
  return out
}

function normalizeCategoryRecord(raw: unknown, fallbackScope: ChatsCategoryScope): ChatCategoryDefinition | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Partial<ChatCategoryDefinition>
  if (typeof item.id !== 'string' || !SAFE_CATEGORY_ID_RE.test(item.id)) return null
  const scope = isCategoryScope(item.scope) ? item.scope : fallbackScope
  const name = typeof item.name === 'string' ? item.name.trim().slice(0, MAX_CATEGORY_NAME_LEN) : ''
  if (!name) return null
  const now = Date.now()
  const createdAt = typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now
  return {
    id: item.id,
    scope,
    name,
    members: normalizeMembers(item.members),
    revision:
      typeof item.revision === 'number' && Number.isSafeInteger(item.revision) && item.revision >= 1
        ? item.revision
        : 1,
    createdAt,
    updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : createdAt,
  }
}

function normalizeStoreFile(raw: unknown): CategoryStoreFile {
  const scopes = emptyScopes()
  if (!raw || typeof raw !== 'object') {
    return { version: 1, revision: 0, scopes }
  }
  const parsed = raw as Partial<CategoryStoreFile>
  const rawScopes = parsed.scopes && typeof parsed.scopes === 'object' ? parsed.scopes : {}
  for (const scope of CHATS_CATEGORY_SCOPES) {
    const list = Array.isArray((rawScopes as Record<string, unknown>)[scope])
      ? ((rawScopes as Record<string, unknown>)[scope] as unknown[])
      : []
    const seenIds = new Set<string>()
    const seenNames = new Set<string>()
    const normalized: ChatCategoryDefinition[] = []
    for (const item of list) {
      const record = normalizeCategoryRecord(item, scope)
      if (!record) continue
      const lower = record.name.toLocaleLowerCase()
      if (seenIds.has(record.id) || seenNames.has(lower)) continue
      seenIds.add(record.id)
      seenNames.add(lower)
      normalized.push(record)
    }
    scopes[scope] = normalized
  }
  const revision =
    typeof parsed.revision === 'number' && Number.isSafeInteger(parsed.revision) && parsed.revision >= 0
      ? parsed.revision
      : 0
  return { version: 1, revision, scopes }
}

export class ChatCategoryStore {
  private readonly filePath: string

  constructor(rootDir: string) {
    this.filePath = path.join(rootDir, 'categories.json')
  }

  private readState(): CategoryStoreFile {
    const raw = readJson<unknown>(this.filePath, () => null, (v) => Boolean(v && typeof v === 'object'))
    return normalizeStoreFile(raw)
  }

  private writeState(state: CategoryStoreFile): CategoryStoreFile {
    const next: CategoryStoreFile = {
      version: 1,
      revision: state.revision + 1,
      scopes: state.scopes,
    }
    atomicJson(this.filePath, next, true, 'background')
    return next
  }

  private assertScope(scope: unknown): ChatsCategoryScope {
    if (!isCategoryScope(scope)) {
      throw Object.assign(Error(`Invalid Chats category scope: ${String(scope ?? '')}`), {
        code: 'INVALID_ARGS',
        status: 400,
      })
    }
    return scope
  }

  list(scope?: ChatsCategoryScope): ChatsCategoryListResult {
    const state = this.readState()
    if (scope !== undefined) {
      const validScope = this.assertScope(scope)
      return {
        revision: state.revision,
        categories: state.scopes[validScope],
        scopes: state.scopes,
      }
    }
    return {
      revision: state.revision,
      categories: [
        ...state.scopes.web,
        ...state.scopes['dot-grok'],
        ...state.scopes.board,
      ],
      scopes: state.scopes,
    }
  }

  save(input: {
    id?: string
    scope: ChatsCategoryScope
    name: string
    members?: string[]
    expectedRevision?: number
  }): {
    revision: number
    category: ChatCategoryDefinition
    categories: ChatCategoryDefinition[]
    scopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]>
  } {
    const scope = this.assertScope(input.scope)
    const name = String(input.name ?? '').trim()
    if (!name || name.length > MAX_CATEGORY_NAME_LEN) {
      throw Object.assign(Error('Enter a category name (1-48 characters).'), {
        code: 'INVALID_ARGS',
        status: 400,
      })
    }
    const state = this.readState()
    const list = state.scopes[scope]
    const now = Date.now()
    const lowerName = name.toLocaleLowerCase()

    if (input.id !== undefined) {
      const id = String(input.id).trim()
      if (!SAFE_CATEGORY_ID_RE.test(id)) {
        throw Object.assign(Error(`Invalid category id: ${id}`), {
          code: 'INVALID_ID',
          status: 400,
        })
      }
      const existingIdx = list.findIndex((item) => item.id === id)
      const dup = list.find((item) => item.id !== id && item.name.toLocaleLowerCase() === lowerName)
      if (dup) {
        throw Object.assign(Error(`Category name already exists in ${scope}: ${name}`), {
          code: 'CONFLICT',
          status: 409,
        })
      }
      if (existingIdx >= 0) {
        const prev = list[existingIdx]
        if (input.expectedRevision !== undefined && input.expectedRevision !== prev.revision) {
          throw Object.assign(Error('Category changed. Reload before saving.'), {
            code: 'REVISION_CONFLICT',
            status: 409,
          })
        }
        const updated: ChatCategoryDefinition = {
          ...prev,
          name,
          members: input.members !== undefined ? normalizeMembers(input.members) : prev.members,
          revision: prev.revision + 1,
          updatedAt: now,
        }
        const nextList = list.map((item, idx) => (idx === existingIdx ? updated : item))
        state.scopes[scope] = nextList
        const written = this.writeState(state)
        return {
          revision: written.revision,
          category: updated,
          categories: written.scopes[scope],
          scopes: written.scopes,
        }
      }
      const created: ChatCategoryDefinition = {
        id,
        scope,
        name,
        members: normalizeMembers(input.members),
        revision: 1,
        createdAt: now,
        updatedAt: now,
      }
      state.scopes[scope] = [...list, created]
      const written = this.writeState(state)
      return {
        revision: written.revision,
        category: created,
        categories: written.scopes[scope],
        scopes: written.scopes,
      }
    }

    const dup = list.find((item) => item.name.toLocaleLowerCase() === lowerName)
    if (dup) {
      throw Object.assign(Error(`Category name already exists in ${scope}: ${name}`), {
        code: 'CONFLICT',
        status: 409,
      })
    }
    const created: ChatCategoryDefinition = {
      id: `ccat_${randomUUID()}`,
      scope,
      name,
      members: normalizeMembers(input.members),
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }
    state.scopes[scope] = [...list, created]
    const written = this.writeState(state)
    return {
      revision: written.revision,
      category: created,
      categories: written.scopes[scope],
      scopes: written.scopes,
    }
  }

  delete(input: { id: string; scope?: ChatsCategoryScope }): {
    revision: number
    deleted: true
    id: string
    scope: ChatsCategoryScope
    categories: ChatCategoryDefinition[]
    scopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]>
  } {
    const id = String(input.id ?? '').trim()
    if (!SAFE_CATEGORY_ID_RE.test(id)) {
      throw Object.assign(Error(`Invalid category id: ${id}`), {
        code: 'INVALID_ID',
        status: 400,
      })
    }
    const state = this.readState()
    const targetScope: ChatsCategoryScope | undefined =
      input.scope !== undefined
        ? this.assertScope(input.scope)
        : CHATS_CATEGORY_SCOPES.find((sc) => state.scopes[sc].some((item) => item.id === id))
    if (!targetScope) {
      throw Object.assign(Error(`Unknown Chats category: ${id}`), {
        code: 'NOT_FOUND',
        status: 404,
      })
    }
    const list = state.scopes[targetScope]
    if (!list.some((item) => item.id === id)) {
      throw Object.assign(Error(`Unknown Chats category in ${targetScope}: ${id}`), {
        code: 'NOT_FOUND',
        status: 404,
      })
    }
    state.scopes[targetScope] = list.filter((item) => item.id !== id)
    const written = this.writeState(state)
    return {
      revision: written.revision,
      deleted: true,
      id,
      scope: targetScope,
      categories: written.scopes[targetScope],
      scopes: written.scopes,
    }
  }

  assign(input: {
    scope: ChatsCategoryScope
    memberId: string
    categoryIds: string[]
  }): {
    revision: number
    scope: ChatsCategoryScope
    memberId: string
    categoryIds: string[]
    categories: ChatCategoryDefinition[]
    scopes: Record<ChatsCategoryScope, ChatCategoryDefinition[]>
  } {
    const scope = this.assertScope(input.scope)
    const memberId = String(input.memberId ?? '').trim()
    if (!memberId) {
      throw Object.assign(Error('Enter a member id to assign.'), {
        code: 'INVALID_ARGS',
        status: 400,
      })
    }
    const selectedSet = new Set(
      (Array.isArray(input.categoryIds) ? input.categoryIds : [])
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter(Boolean),
    )
    const state = this.readState()
    const now = Date.now()
    let changed = false
    const nextList = state.scopes[scope].map((item) => {
      const has = item.members.includes(memberId)
      const want = selectedSet.has(item.id)
      if (has === want) return item
      changed = true
      const members = want
        ? [...item.members, memberId].slice(0, MAX_CATEGORY_MEMBERS)
        : item.members.filter((m) => m !== memberId)
      return {
        ...item,
        members,
        revision: item.revision + 1,
        updatedAt: now,
      }
    })
    if (!changed) {
      return {
        revision: state.revision,
        scope,
        memberId,
        categoryIds: state.scopes[scope].filter((item) => item.members.includes(memberId)).map((item) => item.id),
        categories: state.scopes[scope],
        scopes: state.scopes,
      }
    }
    state.scopes[scope] = nextList
    const written = this.writeState(state)
    return {
      revision: written.revision,
      scope,
      memberId,
      categoryIds: written.scopes[scope].filter((item) => item.members.includes(memberId)).map((item) => item.id),
      categories: written.scopes[scope],
      scopes: written.scopes,
    }
  }
}
