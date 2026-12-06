import type { MouseEvent } from 'react'
import type { NativeBotSummary } from '../../../../shared/bot-management'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import type {
  ChatCharacterSummary,
  ChatProviderId,
  WebAiChatGroupView,
} from '../../../../shared/chats'
import type { NativeBotManageOptions } from '../BotDirectory'
import type { Outbox } from './WebAiOutbox'
import type { SidebarDraftPreview } from './WebAiSidebar'
import type { BoardDefinition, BoardTarget } from './useChatsBoard'

export type WebAiSidebarSnapshot = {
  characters: ChatCharacterSummary[]
  groups: WebAiChatGroupView[]
  catalogReady: boolean
  runningCharacterIds: Set<string>
  drafts: Record<string, SidebarDraftPreview>
  outboxes: Record<string, Outbox>
  viewMode: 'grid' | 'focus' | 'group' | 'webview'
  focusId?: string
  currentGroupId?: string
  connected: boolean
  nativeEngine: boolean
  axSelected: boolean
  axReady: boolean
  syncing: boolean
  syncingChromeAuthFor: ChatProviderId | 'all' | null
  chromeAuthFeedback: { tone: 'success' | 'warn'; text: string } | null
  actionsMenuKind: 'character' | 'group' | 'header' | null
  actionsMenuId: string | null
  renamingId: string | null
  renameDraft: string
}

export type WebAiSidebarBridge = {
  openCharacter: (id: string) => void
  openGroup: (id: string) => void
  openCreate: () => void
  openNewGroup: () => void
  openImport: () => void
  startRename: (id: string, name: string) => void
  setRenameDraft: (value: string) => void
  submitRename: (id: string) => void
  cancelRename: () => void
  openCharacterMenu: (id: string, trigger: HTMLElement) => void
  contextCharacterMenu: (id: string, event: MouseEvent<HTMLDivElement>) => void
  openGroupMenu: (id: string, trigger: HTMLElement) => void
  contextGroupMenu: (id: string, event: MouseEvent<HTMLDivElement>) => void
  syncChrome: () => void
  syncChromeAuth: (providerId?: ChatProviderId) => void
  openSetup: () => void
  openAuth: (providerId: ChatProviderId, url?: string) => void
  openTransport: () => void
  refresh: () => void
}

export type DotGrokSidebarSnapshot = {
  botGroups: ChatGroupView[]
  nativeCandidates: NativeBotSummary[]
  nativeBotItems: NativeBotSummary[]
  liveStreams: Record<string, { state: 'working' | 'responding'; activeAgentId?: string }>
  isCatalogLoading: boolean
  selectedGroupId?: string
  nativeOpeningKey: string | null
}

export type DotGrokSidebarBridge = {
  selectGroup: (id: string) => void
  openNative: (item: NativeBotSummary) => void
  manageNative: (
    item?: Pick<NativeBotSummary, 'provider' | 'nativeId'>,
    initialCreateKind?: 'private' | 'group',
    options?: NativeBotManageOptions,
  ) => void
  openLinkDialog: () => void
  openRowMenu: (button: HTMLButtonElement, group: ChatGroupView) => void
  contextRowMenu: (event: MouseEvent<HTMLDivElement>, group: ChatGroupView) => void
  refresh: () => void
}

export type BoardSidebarSnapshot = {
  boards: BoardDefinition[]
  activeBoardId: string
  targetsByKey: Map<string, BoardTarget>
  streamingBoardIds: Set<string>
  turnCountsByBoard: Record<string, number>
  catalogReady: boolean
}

export type BoardSidebarBridge = {
  selectBoard: (id: string) => void
  createBoard: () => void
  openEditModal: (id: string) => void
  openQuickLaunch: () => void
  togglePin: (id: string) => void
  openContextMenu: (boardId: string, clientX: number, clientY: number) => void
  openSession: (target: BoardTarget) => void
  refresh: () => void
}
