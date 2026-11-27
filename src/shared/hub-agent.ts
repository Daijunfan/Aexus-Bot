/**
 * Shared agent-dispatch, post-synthesis, and cross-domain search contracts.
 * Type-only imports only (0 runtime imports) so architecture boundaries stay cycle-free.
 */
import type { HubEntityRef } from './hub-entity'

type HubContextSourceBase = {
  title?: string
  excerpt?: string
  text?: string
  entityRef?: HubEntityRef
}

export type HubContextSource =
  | (HubContextSourceBase & {
      kind: 'channel-post'
      channelId: string
      postId: string
      documentId?: string
      page?: number
      pageId?: string
      blockId?: string
    })
  | (HubContextSourceBase & {
      kind: 'text-selection'
      text: string
      channelId?: string
      postId?: string
      documentId?: string
      page?: number
      pageId?: string
      blockId?: string
    })
  | (HubContextSourceBase & {
      kind: 'study-card'
      cardId: string
      studySetId?: string
      documentId?: string
      page?: number
      channelId?: string
      postId?: string
      pageId?: string
      blockId?: string
    })
  | (HubContextSourceBase & {
      kind: 'pdf-page'
      documentId: string
      page: number
      studySetId?: string
      channelId?: string
      postId?: string
      pageId?: string
      blockId?: string
    })
  | (HubContextSourceBase & {
      kind: 'mission-page'
      pageId: string
      blockId?: string
      channelId?: string
      postId?: string
      documentId?: string
      page?: number
    })
  | (HubContextSourceBase & {
      kind: 'mission-block'
      pageId: string
      blockId: string
      channelId?: string
      postId?: string
      documentId?: string
      page?: number
    })

export type HubWriteBackTarget = 'inline-card' | 'study-mindmap' | 'mission-brief' | 'direct-chat'

export type HubAgentPresetId =
  | 'summarize-facts'
  | 'verify-sources'
  | 'translate-study'
  | 'multi-bot-debate'
  | 'custom'

export type HubAgentDispatchRequest = {
  source: HubContextSource
  writeBack: HubWriteBackTarget
  employeeId?: string
  employeeIds?: string[]
  preset?: HubAgentPresetId
  prompt?: string
  title?: string
}

export type HubAgentDispatchResult = {
  ok: boolean
  sessionId?: string
  employeeId?: string
  synthesisId?: string
  error?: string
}

export type HubPostSynthesis = {
  id: string
  postId: string
  channelId: string
  employeeId: string
  employeeName?: string
  sessionId?: string
  preset?: HubAgentPresetId
  summaryMd: string
  status: 'streaming' | 'done' | 'error'
  createdAt: number
  updatedAt: number
}

export type HubSearchScope = 'all' | 'messages' | 'channels' | 'library' | 'mission'

export type HubSearchItem = {
  id: string
  scope: Exclude<HubSearchScope, 'all'>
  title: string
  subtitle?: string
  snippet?: string
  updatedAt?: number
  entityRef: HubEntityRef
  score?: number
}

export type HubSearchQuery = {
  query: string
  scope?: HubSearchScope
  limit?: number
}

export type HubSearchResult = {
  query: string
  items: HubSearchItem[]
  tookMs: number
}
