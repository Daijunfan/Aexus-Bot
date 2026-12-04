import type {
  ChatCharacter,
  ChatChromeConversation,
  ChatProviderEffortOption,
  ChatProviderId,
  ChatProviderModelOption,
  ChatProviderView,
  ChatsResearchState,
  ChatToolState,
  ChatsStreamEvent,
} from '../../shared/chats'
import type { RelayCapability, RelayCookie, RelayNotice, RelayTabOperation } from './relay-protocol'

export type ProviderToolConfig = {
  id: string
  name: string
  icon?: string
  inMenu?: boolean
  menuLabel?: string
  menuLabels?: string[]
  textMatch?: string
  selectors: string[]
  activeSelectors?: string[]
  inlineComposerSelector?: string
}

export type ProviderAdapter = {
  id: ChatProviderId
  name: string
  url: string
  newChatUrl?: string
  allowedDomains?: string[]
  icon: string
  accentHex: string
  submitMode?: 'button_or_enter' | 'enter_or_button' | 'cmd_enter_or_button'
  firstTokenTimeoutMs?: number
  totalTimeoutMs?: number
  settleDelayMs?: number
  allowGuestComposer?: boolean
  requireLoggedInMarker?: boolean
  localStorageAuthKey?: string
  inputSelectors: string[]
  sendSelectors: string[]
  stopSelectors?: string[]
  streamingSelectors?: string[]
  assistantHeadingPatterns?: string[]
  responseSelectors: string[]
  loginUrlPatterns?: string[]
  loginSelectors?: string[]
  loggedInSelectors?: string[]
  modelTriggerSelectors?: string[]
  modelTriggerTextRegex?: string
  modelOptionSelectors?: string[]
  conversationSelectors?: string[]
  conversationHrefRegex?: string
  userMessageSelectors?: string[]
  uploadTriggerSelectors?: string[]
  uploadMenuItemNames?: string[]
  tempChatSelectors?: string[]
  toolMenuTriggerSelectors?: string[]
  toolButtons?: ProviderToolConfig[]
}

export type WarmTab = {
  tabId?: number
  windowId?: number
  targetId?: string
  sessionId?: string
  hydratedUrl?: string
  hydratedAt?: number
}

export type ChatsConfig = {
  host: string
  port: number
  accountEmail: string
  chromeProfile: string | null
  chromeExecutable: string
  chromeUserDataDir: string
  chatsRootDir: string
  attachmentsDir: string
  relayProfileDir: string
  pidFilePath: string
  extensionDir: string
  disableLiveDevtools: boolean
  fixtureMode: boolean
  version: string
}

export type ChatsLogger = {
  log: (...args: unknown[]) => void
  error?: (...args: unknown[]) => void
}

export type ChatsEmitFn = (channel: string, payload: unknown) => void

export type PageInspectResult = {
  url: string
  title: string
  bodyText: string
  hasTurnstile: boolean
  hasInput: boolean
  matchedInput: string | null
  hasLoginPrompt: boolean
  matchedLogin: string | null
  hasLoggedInMarker: boolean
  hasLocalStorageAuth?: boolean
  currentModel?: string
  readyState: string
}

export type ResponseSnapshotResult = {
  count: number
  matchedSelector: string | null
  lastText: string
  thinkingText?: string
  researchState?: ChatsResearchState
  imageUrls?: string[]
  providerError?: string
  isGenerating: boolean
  awaitingResearchInput?: boolean
  researchActive?: boolean
  researchPlanReady?: boolean
  livePhase: string
  url?: string
}

export type ProviderMetaSnapshot = {
  ok: boolean
  providerId: ChatProviderId
  currentModel: string
  models: ChatProviderModelOption[]
  currentEffort?: string
  efforts?: ChatProviderEffortOption[]
  tools: ChatToolState[]
  toolsVerified?: boolean
  conversations: ChatChromeConversation[]
  supportsUpload: boolean
  supportsTempChat: boolean
  currentUrl: string
  cached: boolean
}

export type ChatsSendRunResult = {
  characterId: string
  roundId: string
  providerId: ChatProviderId
  ok: boolean
  fullText?: string
  sessionUrl?: string | null
  latencyMs?: number
  error?: string
  aborted?: boolean
}

export type ChatsSendResponse = {
  runId: string
  roundIds: Record<string, string>
  results: ChatsSendRunResult[]
}

export type ChatsFollowSnapshot = {
  following: { runId?: string; characterId?: string }
  active: boolean
  status: 'running' | 'completed' | 'aborted' | 'idle'
  events: ChatsStreamEvent[]
  character?: ChatCharacter
}

export type ExtensionBridgeLike = {
  readonly connected: boolean
  readonly listenError?: string | null
  readonly extension?: RelayNotice | null
  supports?(capability: RelayCapability): boolean
  on(event: string, listener: (...args: any[]) => void): unknown
  once(event: string, listener: (...args: any[]) => void): unknown
  off(event: string, listener: (...args: any[]) => void): unknown
  createTab(url?: string): Promise<{ tabId: number; windowId?: number }>
  navigateTab(tabId: number, url: string, opts?: Record<string, unknown>): Promise<{ ok: boolean; url?: string }>
  closeTab(tabId: number): Promise<unknown>
  cleanupTabs(): Promise<unknown>
  reloadExtension(): Promise<unknown>
  tabOp<T = any>(tabId: number, op: RelayTabOperation, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>
  fetchImageDataUrl?(url: string, tabId?: number): Promise<{ ok: boolean; dataUrl?: string; mimeType?: string; error?: string }>
  confirmResearch?(tabId: number, providerId?: string): Promise<{ ok: boolean; confirmed: boolean; label?: string; error?: string }>
  getCookies?(domains: string[]): Promise<{ cookies: RelayCookie[]; count: number; localStorage?: Record<string, string> }>
  close(): void
}

export type CDPClientLike = {
  readonly connected: boolean
  on(event: string, listener: (...args: any[]) => void): unknown
  off(event: string, listener: (...args: any[]) => void): unknown
  connect(timeoutMs?: number): Promise<void>
  send(method: string, params?: Record<string, unknown>, sessionId?: string | null, timeoutMs?: number): Promise<any>
  ensureHiddenActive(sessionId: string, viewport?: { width: number; height: number; deviceScaleFactor: number; mobile: boolean } | null): Promise<void>
  createPageSession(url?: string, opts?: { hidden?: boolean; viewport?: { width: number; height: number; deviceScaleFactor: number; mobile: boolean } | null }): Promise<{ targetId: string; sessionId: string }>
  pressEscape(sessionId: string): Promise<void>
  clickAt(sessionId: string, x: number, y: number): Promise<void>
  evaluate<T = any>(sessionId: string, expression: string, opts?: { awaitPromise?: boolean; timeoutMs?: number }): Promise<T>
  navigate(sessionId: string, url: string, opts?: { waitMs?: number; maxLoadWaitMs?: number }): Promise<void>
  insertText(sessionId: string, text: string): Promise<void>
  pressEnter(sessionId: string, opts?: { modifiers?: number }): Promise<void>
  closeTarget(targetId: string): Promise<void>
  close(): Promise<void>
}

export type ProviderViewMap = Map<ChatProviderId, ChatProviderView>
