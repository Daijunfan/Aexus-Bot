import { booleanSchema, nonemptySchema, objectSchema, textSchema } from './api-schema.ts'
import type { CliSpec } from './cli-contract.ts'
import type { PrincipalRef } from './management.ts'
import type { AvatarKind } from './office.ts'

export const CHAT_PROVIDER_IDS = [
  'gemini',
  'chatgpt',
  'claude_code',
  'grok',
  'deepseek',
  'doubao',
  'qwen',
  'claude',
  'kimi',
  'perplexity',
  'aistudio',
  'fixture',
] as const

export type ChatProviderId = (typeof CHAT_PROVIDER_IDS)[number]

export function isRetiredChatProvider(id: string): boolean {
  return id === 'perplexity' || id === 'aistudio'
}

export type ChatTransportMode = 'native_webview' | 'chrome_extension' | 'mac_ax'
export type ChatTransportTrace = {
  mode: ChatTransportMode
  providerId: ChatProviderId
  continuing: boolean
  recordedAt: string
  updates: number
  steps: { phase: 'target-ready' | 'submitted' | 'first-reply' | 'complete'; ms: number }[]
}
export type ChatAxStatus = { available: boolean; trusted: boolean; chromeRunning: boolean; samples: ChatTransportTrace[] }

export type ChatConnectorItem = {
  id: string
  name: string
  label?: string
  description?: string
  providerId?: ChatProviderId
  kind?: 'mcp' | 'app' | 'plugin' | 'connector' | 'extension'
  enabled: boolean
  available?: boolean
  aliases?: string[]
  trigger?: ChatComposerTrigger
}

export type ChatToolCall = {
  id: string
  name: string
  connectorId?: string
  status: 'running' | 'done' | 'error'
  input?: string
  output?: string
  startedAt?: string
  finishedAt?: string
  durationMs?: number
}

export type ChatCitation = {
  id?: string
  title: string
  url: string
  snippet?: string
  domain?: string
}

export type ChatProtocolMetrics = {
  transport: ChatTransportMode
  protocol?: string
  ttftMs?: number
  totalMs?: number
  statusCode?: number
  chunks?: number
  endpoint?: string
  fallbackUsed?: boolean
  errorCode?: string
}

export type ChatProviderStatusKind =
  | 'unchecked'
  | 'checking'
  | 'waiting_extension'
  | 'ready'
  | 'unauthenticated'
  | 'challenge_blocked'
  | 'error'

export type ChatToolState = {
  id: string
  name: string
  icon: string
  active: boolean
  inMenu?: boolean
}

export type ChatComposerTrigger = '@' | '/'
export type ChatComposerChoice = { trigger: ChatComposerTrigger; query: string; label: string; description?: string; kind: 'app' | 'skill' | 'tool'; origin?: 'apps-menu' }

export const CHAT_COMPOSER_QUERY_FIELDS = {
  trigger: { enum: ['@', '/'] }, query: { type: 'string', maxLength: 80, pattern: '^[^\\r\\n]*$' },
}
export const CHAT_COMPOSER_OPTIONS_FIELDS = { ...CHAT_COMPOSER_QUERY_FIELDS, refresh: booleanSchema }
export const CHAT_COMPOSER_SELECTIONS_SCHEMA = {
  type: 'array', maxItems: 6, uniqueItems: true,
  items: objectSchema({ ...CHAT_COMPOSER_QUERY_FIELDS, label: { ...nonemptySchema, maxLength: 100 }, description: { type: 'string', maxLength: 180 }, kind: { enum: ['app', 'skill', 'tool'] }, origin: { enum: ['apps-menu'] } }, ['trigger', 'query', 'label', 'kind']),
}

export type ChatProviderModelOption = {
  id: string
  name: string
  description?: string
  selected?: boolean
  disabled?: boolean
}

export type ChatProviderEffortOption = {
  id: string
  name: string
  description?: string
  selected?: boolean
  disabled?: boolean
}

export type ChatChromeConversation = {
  id: string
  title: string
  url: string
  active?: boolean
}

export type ChatProviderView = {
  id: ChatProviderId
  name: string
  url: string
  icon: string
  accentHex: string
  authenticated: boolean
  status: ChatProviderStatusKind
  statusDetail: string
  enabledByDefault: boolean
  currentModel: string
  models?: ChatProviderModelOption[]
  currentEffort?: string
  efforts?: ChatProviderEffortOption[]
  tools: ChatToolState[]
  toolsVerified?: boolean
  supportsUpload: boolean
  supportsTempChat: boolean
}

export type ChatAttachmentDescriptor = {
  id: string
  name: string
  storedName: string
  path: string
  mimeType: string
  size: number
  url: string
  isImage: boolean
}

export type ChatReplyDocument = {
  id: string
  name: string
  attachment?: ChatAttachmentDescriptor
}

export function replyDocumentsForRound(round: Pick<ChatRound, 'replyDocuments' | 'sessionUrl' | 'assistantText'>): ChatReplyDocument[] {
  const documents = new Map((round.replyDocuments ?? []).map(file => [file.id, file]))
  if (round.sessionUrl) {
    const source = /^https:\/\/(?:www\.)?grok\.com(\/c\/[\w-]+)\/?(?:[?#].*)?$/.exec(round.sessionUrl)?.[1]
    if (source) {
      // Older Grok rounds recorded the verified file card as a link in the reply.
      for (const line of round.assistantText.split('\n')) {
        const match = /^- ([^\/\\<>]{1,160}\.(?:docx|xlsx|pptx|pdf)) · \[(?:Open in Grok|在 Grok 中打开)\]\(<https:\/\/(?:www\.)?grok\.com(\/c\/[\w-]+)\/?>\)\s*$/i.exec(line)
        if (match && match[2] === source && !documents.has(match[1])) {
          documents.set(match[1], { id: match[1], name: match[1] })
        }
      }
    }
  }
  return [...documents.values()]
}

export function mayHaveLateReply(text: string | undefined, error?: string) {
  if (
    error &&
    (/已收到消息，但尚未返回完整回复|尚未返回回复或独立会话链接|响应超时|response timed out|did not detect message submission|did not start generating/i.test(
      error,
    ))
  ) {
    return true
  }
  const value = (text ?? '').trim()
  if (isChatGptResearchPlaceholder(value)) return true
  if (/^(?:I've completed your research|I[’']ve finished your research|您的研究已完成|研究已完成)[.。！!]?$/i.test(value)) return true
  if (value.startsWith('这是该主题的研究方案') && /分析结果\s+生成报告\s+只需要几分钟就可以准备好$/.test(value)) return true
  return /^(?:(?:正在)?(?:生成|制定)研究计划|(?:正在)(?:创建|生成)(?:您|你)?(?:的)?(?:图片|图像)|(?:generating|creating|preparing)(?: an?| your| the)? (?:research plan|image|picture))[.。…\s]*$/i.test(value)
}

export function isChatGptResearchPlaceholder(text: string) {
  return /^\*{0,2}(?:已启动\s*\*{0,2}\s*(?:深度研究|Deep Research)|(?:I(?:['’]ve| have)\s+)?started deep research|starting deep research)\*{0,2}(?:[\s,.，。:：]|$)/i.test(text.trim())
}

export type ChatRoundStatus = 'streaming' | 'done' | 'error' | 'interrupted'

export type ChatsResearchStage = 'clarifying' | 'plan_ready' | 'researching' | 'completed'

export type ChatsResearchState = {
  stage: ChatsResearchStage
  title?: string
  questions?: string[]
  planSummary?: string
  canConfirm?: boolean
  sourcesCount?: number
  steps?: string[]
}

export type ChatImageGenState = {
  status: 'generating' | 'partial' | 'done'
  progress?: number
  previewUrl?: string
  prompt?: string
  aspectRatio?: string
}

export type ChatInteractiveActionKind =
  | 'confirm_research'
  | 'approve'
  | 'reject'
  | 'choice'
  | 'followup'
  | 'open_webview'

export type ChatInteractiveAction = {
  id: string
  label: string
  kind: ChatInteractiveActionKind
  /** Text sent as follow-up reply when clicking a choice/followup button. */
  replyText?: string
  /** Native button text/aria-label hint when clicking directly inside the warm WebView. */
  nativeLabel?: string
  description?: string
  primary?: boolean
  disabled?: boolean
  /** Marked true once the user clicks this interactive button. */
  selected?: boolean
}

export type ChatAccessLevel = 'read' | 'send'
export type ChatAccess = { revision: number; grants: { employeeId: string; level: ChatAccessLevel }[] }
export type ChatRequestOrigin = { principal: PrincipalRef; clientRequestId: string; runId: string }

export type ChatRound = {
  id: string
  prompt: string
  attachments: ChatAttachmentDescriptor[]
  replyDocuments?: ChatReplyDocument[]
  assistantText: string
  thinkingText?: string
  researchState?: ChatsResearchState
  imageGen?: ChatImageGenState
  /** Clickable interactive buttons / choices / approvals returned by the AI provider. */
  interactiveActions?: ChatInteractiveAction[]
  status: ChatRoundStatus
  statusPhase?: string
  requestedEffort?: string
  error?: string
  accountId?: string
  model?: string
  effort?: string
  providerMode?: string
  tools?: string[]
  connectors?: string[]
  composerSelections?: ChatComposerChoice[]
  /** Selection labels confirmed in the provider's composer immediately before sending. */
  nativeSelections?: string[]
  toolCalls?: ChatToolCall[]
  citations?: ChatCitation[]
  editedFromRoundId?: string
  regeneratedFromRoundId?: string
  protocolMetrics?: ChatProtocolMetrics
  groupTurnId?: string
  sessionUrl?: string | null
  latencyMs?: number
  providerHistoryVerified?: true
  request?: ChatRequestOrigin
  createdAt: string
  updatedAt: string
}

export type ClaudeAccount = {
  id: string
  label: string
  imageStatus?: 'ready' | 'verify-login' | 'recover-on-send' | 'unavailable'
}

export type ChatCharacter = {
  id: string
  groupId?: string
  transport?: ChatTransportMode
  name: string
  avatar: AvatarKind
  customAvatar?: true
  color?: string
  providerId: ChatProviderId
  accountId?: string
  sessionUrl: string | null
  remoteConversationId?: string
  model?: string
  effort?: string
  providerMode?: string
  tools: string[]
  connectors?: string[]
  pinned?: boolean
  forkedFromId?: string
  forkedAtRoundId?: string
  createdAt: string
  updatedAt: string
  rounds: ChatRound[]
  retiredRequestKeys?: string[]
  access?: ChatAccess
}

export type ChatCharacterSummary = {
  id: string
  groupId?: string
  transport?: ChatTransportMode
  name: string
  avatar: AvatarKind
  customAvatar?: true
  color?: string
  providerId: ChatProviderId
  accountId?: string
  sessionUrl: string | null
  remoteConversationId?: string
  model?: string
  effort?: string
  providerMode?: string
  tools: string[]
  connectors?: string[]
  pinned?: boolean
  forkedFromId?: string
  forkedAtRoundId?: string
  roundCount: number
  access?: ChatAccess
  lastRoundStatus?: ChatRoundStatus
  lastPrompt?: string
  lastAssistantPreview?: string
  createdAt: string
  updatedAt: string
}

export type WebAiChatGroup = {
  id: string
  name: string
  revision: number
  memberIds: string[]
  sessions: { characterId: string; sessionId: string }[]
}

export type WebAiChatGroupView = WebAiChatGroup & { conversations: ChatCharacterSummary[] }

export type ChatsStreamEvent =
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'start'
      timestamp: number
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'status'
      phase: string
      thinkingText?: string
      researchState?: ChatsResearchState
      imageGen?: ChatImageGenState
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'chunk'
      delta: string
      fullText: string
      thinkingText?: string
      researchState?: ChatsResearchState
      imageGen?: ChatImageGenState
      interactiveActions?: ChatInteractiveAction[]
      toolCalls?: ChatToolCall[]
      citations?: ChatCitation[]
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'done'
      fullText: string
      currentUrl: string
      latencyMs: number
      thinkingText?: string
      researchState?: ChatsResearchState
      interactiveActions?: ChatInteractiveAction[]
      nativeSelections?: string[]
      replyDocuments?: ChatReplyDocument[]
      toolCalls?: ChatToolCall[]
      citations?: ChatCitation[]
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'error'
      error: string
    }
  | {
      runId: string
      characterId?: string
      roundId?: string
      event: 'complete'
      completedCount: number
      failedCount: number
      aborted?: boolean
    }

export type ChatStatusSnapshot = {
  mode: string
  relayMode: string
  macAxAvailable?: boolean
  nativeWebViewAvailable?: boolean
  activeWebView?: {
    target: 'web' | 'bot'
    id: string
    providerId?: string
    visible: boolean
    url?: string
  } | null
  nativeAuth?: Record<
    string,
    {
      authenticated: boolean
      state: string
      accountLabel?: string
      url?: string
      checkedAt?: string
    }
  >
  extensionConnected: boolean
  transportConnected?: boolean
  extensionListenError?: string
  extensionProtocol?: { version: number; extensionVersion: string; capabilities: string[] }
  extensionNeedsUpdate?: boolean
  extensionActivity?: { managedTabs: number; relayWindows: number }
  extensionDir: string
  extensionPort: number
  extensionHost: string
  accountEmail: string
  profileDir: string
  providers: ChatProviderView[]
}

export const CHAT_AUTH_PROVIDER_IDS = [...CHAT_PROVIDER_IDS, 'dots', 'grokbot'] as const
export type ChatAuthProviderId = (typeof CHAT_AUTH_PROVIDER_IDS)[number]

const providerIdSchema = { enum: [...CHAT_PROVIDER_IDS] }
const authProviderIdSchema = { enum: [...CHAT_AUTH_PROVIDER_IDS] }
const colorHexSchema = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }
export const EMPLOYEE_CHATS_COMMANDS = [
  'chats.list', 'chats.get', 'chats.history', 'chats.round', 'chats.search', 'chats.attachment-read',
  'chats.request', 'chats.request-status', 'chats.request-cancel',
] as const

const requestIdSchema = { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' }
const pageSize = { type: 'integer', minimum: 1, maximum: 100 }
const stringListSchema = { type: 'array', items: nonemptySchema, maxItems: 30 }

export const CHATS_COMMANDS: {
  name: string
  args: string
  summary: string
  gui: string
  cli: CliSpec
  inputSchema: Record<string, unknown>
}[] = [
  {
    name: 'chats.status',
    args: '[--probe]',
    summary: 'User or Secretary: read Web AI relay mode, Chrome extension connection, port and provider status',
    gui: 'Chats 中继状态',
    cli: {},
    inputSchema: objectSchema({ probe: booleanSchema }, []),
  },
  {
    name: 'chats.connect',
    args: '',
    summary: 'User or Secretary: reconnect the installed Chrome relay in its existing profile',
    gui: '连接 Chrome 中继',
    cli: {},
    inputSchema: objectSchema({}, []),
  },
  {
    name: 'chats.sync',
    args: '[--provider-id ID]',
    summary: 'User or Secretary: refresh Chrome login readiness and sidebar conversation metadata across providers',
    gui: '同步 Chrome 登录态',
    cli: {},
    inputSchema: objectSchema({ providerId: providerIdSchema }, []),
  },
  {
    name: 'chats.connect-devtools',
    args: '[--port N]',
    summary: 'User or Secretary: explicitly opt in to Chrome DevToolsActivePort hidden-target attachment',
    gui: '连接 Chrome DevTools',
    cli: {},
    inputSchema: objectSchema({ port: { type: 'integer', minimum: 1, maximum: 65535 } }, []),
  },
  {
    name: 'chats.providers',
    args: '[--refresh]',
    summary: 'User or Secretary: list Web AI providers and readiness status',
    gui: 'Web AI 服务列表',
    cli: {},
    inputSchema: objectSchema({ refresh: booleanSchema }, []),
  },
  {
    name: 'chats.list',
    args: '[--provider-id ID]',
    summary: 'List Web AI conversations and linked Dot/Grok rooms visible to the caller. Employees see only authorized conversations.',
    gui: 'Chats 角色列表',
    cli: {},
    inputSchema: objectSchema({ providerId: providerIdSchema }, []),
  },
  {
    name: 'chats.get',
    args: 'ID',
    summary: 'Read a Web AI conversation. Employees receive metadata for a conversation with a read or send grant.',
    gui: 'Chats 角色详情',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'chats.ax-status',
    args: '[--request-access]',
    summary: 'User or Secretary: inspect Mac Accessibility and recent transport timings; request macOS access explicitly',
    gui: 'Mac Accessibility mode',
    cli: {},
    inputSchema: objectSchema({ requestAccess: booleanSchema }, []),
  },
  {
    name: 'chats.claude-accounts',
    args: '',
    summary: 'User or Secretary: list account IDs and labels offered by the local Claude portal',
    gui: 'Claude 账号选择',
    cli: {},
    inputSchema: objectSchema({}, []),
  },
  {
    name: 'chats.create',
    args: '--name NAME --provider-id PROVIDER [--account-id ID] [--avatar ID | --character NAME --avatar-style STYLE] [--color #RRGGBB] [--model M] [--effort E] [--mode MODE] [--tools JSON] [--connectors JSON] [--pinned true|false] [--transport native_webview|chrome_extension|mac_ax] [--session-url URL]',
    summary: 'User or Secretary: create a 1:1 Web AI character bound to one provider session',
    gui: '创建 Chats 角色',
    cli: { required: ['name', 'providerId'], aliases: { providerMode: 'mode' }, booleanValues: ['pinned'] },
    inputSchema: objectSchema(
      {
        name: { ...nonemptySchema, maxLength: 80 },
        providerId: providerIdSchema,
        accountId: { type: 'string', minLength: 1, maxLength: 128 },
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
        color: colorHexSchema,
        model: textSchema,
        effort: textSchema,
        providerMode: textSchema,
        tools: stringListSchema,
        connectors: stringListSchema,
        pinned: booleanSchema,
        transport: { enum: ['native_webview', 'chrome_extension', 'mac_ax'] },
        sessionUrl: { type: ['string', 'null'] },
      },
      ['name', 'providerId'],
    ),
  },
  {
    name: 'chats.update',
    args: 'ID [--name NAME] [--avatar ID | --character NAME --avatar-style STYLE] [--color #RRGGBB] [--model M] [--effort E] [--mode MODE] [--tools JSON] [--connectors JSON] [--pinned true|false] [--transport native_webview|chrome_extension|mac_ax]',
    summary: 'User or Secretary: update a Web AI character profile, preferred transport, model, effort, mode, tools or connectors',
    gui: '编辑 Chats 角色',
    cli: { positionals: ['id'], required: ['id'], aliases: { providerMode: 'mode' }, booleanValues: ['pinned'] },
    inputSchema: objectSchema(
      {
        id: nonemptySchema,
        name: { ...nonemptySchema, maxLength: 80 },
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
        color: colorHexSchema,
        model: textSchema,
        effort: textSchema,
        providerMode: textSchema,
        tools: stringListSchema,
        connectors: stringListSchema,
        pinned: booleanSchema,
        transport: { enum: ['native_webview', 'chrome_extension', 'mac_ax'] },
      },
      ['id'],
    ),
  },
  {
    name: 'chats.delete',
    args: 'ID',
    summary: 'User or Secretary: delete a Web AI character and close its isolated relay tab',
    gui: '删除 Chats 角色',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'chats.new-chat',
    args: 'ID [--keep-history]',
    summary: 'User or Secretary: start a fresh remote Web AI thread for this character',
    gui: '新建 Chats 对话',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema, keepHistory: booleanSchema }, ['id']),
  },
  {
    name: 'chats.fork',
    args: 'ID [--round-id ID] [--name NAME] [--avatar ID | --character NAME --avatar-style STYLE] [--color #RRGGBB]',
    summary: 'User or Secretary: fork a Web AI character up to a round into a brand-new independent cloned character',
    gui: 'Fork 克隆角色',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema(
      {
        id: nonemptySchema,
        roundId: nonemptySchema,
        name: { ...nonemptySchema, maxLength: 80 },
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
        color: colorHexSchema,
      },
      ['id'],
    ),
  },
  {
    name: 'chats.browser-inspect',
    args: 'ID [--match TEXT]',
    summary: 'User or Secretary: inspect a managed Web AI tab’s composer and reply state without returning message bodies',
    gui: 'Web AI relay diagnostics',
    cli: { positionals: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema, match: { ...nonemptySchema, maxLength: 160 } }, ['id']),
  },
  {
    name: 'chats.composer-options',
    args: 'ID --trigger @|/ [--query TEXT] [--refresh]',
    summary: 'User or Secretary: read cached native @ or slash choices, or refresh from the linked Web AI composer',
    gui: 'Native apps and skills',
    cli: { positionals: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema, ...CHAT_COMPOSER_OPTIONS_FIELDS }, ['id', 'trigger']),
  },
  {
    name: 'chats.group-save',
    args: '--name NAME --members JSON [--id ID --expected-revision N]',
    summary: 'User or Secretary: create or edit a Web AI group with separate conversations for its members',
    gui: 'Chats groups',
    cli: { aliases: { memberIds: 'members' } },
    inputSchema: objectSchema({
      id: nonemptySchema, name: { ...nonemptySchema, maxLength: 80 },
      memberIds: { type: 'array', items: nonemptySchema, minItems: 2, maxItems: 50, uniqueItems: true },
      expectedRevision: { type: 'integer', minimum: 1 },
    }, ['name', 'memberIds']),
  },
  {
    name: 'chats.group-delete',
    args: 'ID',
    summary: 'User or Secretary: delete a Web AI group and remove its hidden member sessions',
    gui: '删除 Chats 群组',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema }, ['id']),
  },
  {
    name: 'chats.group-send',
    args: 'ID [--prompt TEXT] [--attachments JSON] [--revision N] [--async]',
    summary: 'User or Secretary: send a user message to a Web AI group and stream its individual replies',
    gui: 'Chats group composer',
    cli: { positionals: ['id'], aliases: { expectedRevision: 'revision' } },
    inputSchema: {
      ...objectSchema({
        id: nonemptySchema, prompt: { type: 'string', maxLength: 100000 },
        attachments: { type: 'array', items: nonemptySchema, maxItems: 20 },
        expectedRevision: { type: 'integer', minimum: 1 }, async: booleanSchema,
      }, ['id']),
      anyOf: [
        { required: ['prompt'], properties: { prompt: { type: 'string', pattern: '\\S' } } },
        { required: ['attachments'], properties: { attachments: { type: 'array', minItems: 1 } } },
      ],
    },
  },
  {
    name: 'chats.send',
    args: '--characters JSON [--prompt TEXT] [--attachments JSON] [--composer-selections JSON] [--new-chat] [--model M] [--effort E] [--mode MODE] [--tools JSON] [--connectors JSON] [--async]',
    summary: 'User or Secretary: send a prompt or attachments concurrently to one or more 1:1 Web AI characters and stream outputs',
    gui: '多角色并发发送',
    cli: { aliases: { characterIds: 'characters', providerMode: 'mode' }, required: ['characterIds'] },
    inputSchema: {
      ...objectSchema(
        {
          characterIds: { type: 'array', items: nonemptySchema, minItems: 1, maxItems: 50, uniqueItems: true },
          prompt: { type: 'string', maxLength: 100000 },
          attachments: { type: 'array', items: nonemptySchema, maxItems: 20 },
          newChat: booleanSchema,
          model: textSchema,
          effort: textSchema,
          providerMode: textSchema,
          tools: stringListSchema,
          connectors: stringListSchema,
          composerSelections: CHAT_COMPOSER_SELECTIONS_SCHEMA,
          async: booleanSchema,
        },
        ['characterIds'],
      ),
      anyOf: [
        { required: ['prompt'], properties: { prompt: { type: 'string', pattern: '\\S' } } },
        { required: ['attachments'], properties: { attachments: { type: 'array', minItems: 1 } } },
      ],
    },
  },
  {
    name: 'chats.follow',
    args: '[RUN_ID] [--character ID]',
    summary: 'User or Secretary: stream live chats:stream events for an active run or character until completion',
    gui: '跟踪 Chats 流式输出',
    cli: { positionals: ['runId'], aliases: { characterId: 'character' } },
    inputSchema: {
      ...objectSchema({ runId: nonemptySchema, characterId: nonemptySchema }, []),
      anyOf: [{ required: ['runId'] }, { required: ['characterId'] }],
    },
  },
  {
    name: 'chats.stop',
    args: '[--run-id ID] [--character-id ID]',
    summary: 'User or Secretary: abort active Web AI generation and click remote Stop button when connected',
    gui: '停止 Chats 生成',
    cli: {},
    inputSchema: objectSchema({ runId: nonemptySchema, characterId: nonemptySchema }, []),
  },
  {
    name: 'chats.access',
    args: 'ID [--grants JSON|@file --expected-revision N]',
    summary: 'User or Secretary: list or replace the explicit read/send grants for one Web AI conversation',
    gui: 'Chats authorization',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({
      id: nonemptySchema,
      grants: { type: 'array', maxItems: 200, items: objectSchema({ employeeId: nonemptySchema, level: { enum: ['read', 'send'] } }, ['employeeId', 'level']) },
      expectedRevision: { type: 'integer', minimum: 0 },
    }, ['id']),
  },
  {
    name: 'chats.history',
    args: 'ID [--limit N] [--before-round-id ROUND_ID]',
    summary: 'Read saved Web AI transcript rounds with cursor pagination. Employees require conversation access.',
    gui: '读取 Chats 历史',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({
      id: nonemptySchema,
      limit: { type: 'integer', minimum: 1, maximum: 1000 },
      beforeRoundId: nonemptySchema,
    }, ['id']),
  },
  {
    name: 'chats.round',
    args: 'ID --round-id ROUND_ID',
    summary: 'Read one saved round in an authorized Web AI conversation',
    gui: 'Chats transcript round',
    cli: { positionals: ['id'], required: ['id', 'roundId'] },
    inputSchema: objectSchema({ id: nonemptySchema, roundId: nonemptySchema }, ['id', 'roundId']),
  },
  {
    name: 'chats.search',
    args: 'ID --query TEXT [--limit N --before-round-id ROUND_ID]',
    summary: 'Search saved prompts and replies in one authorized Web AI conversation; returns short excerpts and round IDs',
    gui: 'Chats transcript search',
    cli: { positionals: ['id'], required: ['id', 'query'] },
    inputSchema: objectSchema({
      id: nonemptySchema, query: { type: 'string', minLength: 1, maxLength: 300, pattern: '\\S' },
      limit: pageSize, beforeRoundId: nonemptySchema,
    }, ['id', 'query']),
  },
  {
    name: 'chats.attachment-read',
    args: 'ID --round-id ROUND_ID --attachment-id ID [--offset N --limit N]',
    summary: 'Read a bounded base64 chunk from an attachment in an authorized Web AI round',
    gui: 'Chats attachment',
    cli: { positionals: ['id'], required: ['id', 'roundId', 'attachmentId'] },
    inputSchema: objectSchema({
      id: nonemptySchema, roundId: nonemptySchema, attachmentId: nonemptySchema,
      offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 262144 },
    }, ['id', 'roundId', 'attachmentId']),
  },
  {
    name: 'chats.reply-document',
    args: 'ID --round-id ROUND_ID --file-id FILE_ID',
    summary: 'User or Secretary: save a document from its verified Grok or Claude reply as a local round attachment',
    gui: '保存 Chats 回复文档',
    cli: { positionals: ['id'], required: ['id', 'roundId', 'fileId'] },
    inputSchema: objectSchema({
      id: nonemptySchema, roundId: nonemptySchema, fileId: { ...nonemptySchema, maxLength: 170 },
    }, ['id', 'roundId', 'fileId']),
  },
  {
    name: 'chats.request',
    args: 'ID --prompt TEXT --client-request-id KEY',
    summary: 'Submit one text prompt in a Web AI conversation with a send grant. Poll request-status; reuse the same key on retries.',
    gui: 'Delegated Chats request',
    cli: { positionals: ['id'], required: ['id', 'prompt', 'clientRequestId'] },
    inputSchema: objectSchema({
      id: nonemptySchema, prompt: { type: 'string', minLength: 1, maxLength: 100000, pattern: '\\S' },
      clientRequestId: requestIdSchema,
    }, ['id', 'prompt', 'clientRequestId']),
  },
  {
    name: 'chats.request-status',
    args: 'ID --client-request-id KEY [--wait-seconds N]',
    summary: 'Read the current state and saved reply of the caller’s own delegated Web AI request',
    gui: 'Delegated Chats receipt',
    cli: { positionals: ['id'], required: ['id', 'clientRequestId'] },
    inputSchema: objectSchema({ id: nonemptySchema, clientRequestId: requestIdSchema, waitSeconds: { type: 'integer', minimum: 0, maximum: 45 } }, ['id', 'clientRequestId']),
  },
  {
    name: 'chats.request-cancel',
    args: 'ID --client-request-id KEY',
    summary: 'Cancel the caller’s own active delegated Web AI request with a send grant',
    gui: 'Cancel delegated Chats request',
    cli: { positionals: ['id'], required: ['id', 'clientRequestId'] },
    inputSchema: objectSchema({ id: nonemptySchema, clientRequestId: requestIdSchema }, ['id', 'clientRequestId']),
  },
  {
    name: 'chats.models',
    args: '[--provider-id ID] [--character-id ID] [--refresh]',
    summary: 'User or Secretary: discover available models on a Web AI provider or character tab',
    gui: '读取 Web AI 模型列表',
    cli: {},
    inputSchema: objectSchema(
      {
        providerId: providerIdSchema,
        characterId: nonemptySchema,
        refresh: booleanSchema,
      },
      [],
    ),
  },
  {
    name: 'chats.model-set',
    args: 'CHARACTER_ID MODEL',
    summary: 'User or Secretary: switch active model on a Web AI character tab and persist selection',
    gui: '切换 Web AI 模型',
    cli: { positionals: ['characterId', 'model'], required: ['characterId', 'model'] },
    inputSchema: objectSchema({ characterId: nonemptySchema, model: nonemptySchema }, ['characterId', 'model']),
  },
  {
    name: 'chats.effort-set',
    args: 'CHARACTER_ID EFFORT',
    summary: 'User or Secretary: switch active thinking/reasoning effort level on a Web AI character tab and persist selection',
    gui: '切换 Web AI 思考强度',
    cli: { positionals: ['characterId', 'effort'], required: ['characterId', 'effort'] },
    inputSchema: objectSchema({ characterId: nonemptySchema, effort: nonemptySchema }, ['characterId', 'effort']),
  },
  {
    name: 'chats.tool-toggle',
    args: 'CHARACTER_ID TOOL [--enabled true|false]',
    summary: 'User or Secretary: toggle a web-native AI tool/mode (think, web_search, deep_research, image, canvas, temp_chat)',
    gui: '切换 Web AI 工具开关',
    cli: { positionals: ['characterId', 'tool'], required: ['characterId', 'tool'], booleanValues: ['enabled'] },
    inputSchema: objectSchema(
      {
        characterId: nonemptySchema,
        tool: nonemptySchema,
        enabled: booleanSchema,
      },
      ['characterId', 'tool'],
    ),
  },
  {
    name: 'chats.chrome-sessions',
    args: 'PROVIDER_ID [--refresh] [--query TEXT] [--limit N --offset N]',
    summary: 'User or Secretary: list searchable conversation entries visible in a signed-in provider sidebar',
    gui: 'Chrome 历史会话列表',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: objectSchema({ providerId: providerIdSchema, refresh: booleanSchema, query: textSchema,
      limit: pageSize, offset: { type: 'integer', minimum: 0 } }, ['providerId']),
  },
  {
    name: 'chats.chrome-history',
    args: 'PROVIDER_ID [--url URL | --title TEXT | --character-id ID] [--limit N --before N]',
    summary: 'User or Secretary: read messages visible in one Chrome conversation without importing or sending',
    gui: '读取 Chrome 会话',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: {
      ...objectSchema({ providerId: providerIdSchema, url: nonemptySchema, title: nonemptySchema,
        characterId: nonemptySchema, limit: pageSize, before: { type: 'integer', minimum: 1 } }, ['providerId']),
      anyOf: [{ required: ['url'] }, { required: ['title'] }, { required: ['characterId'] }],
    },
  },
  {
    name: 'chats.chrome-open',
    args: 'PROVIDER_ID [--url URL] [--title TITLE] [--character-id ID] [--name NAME] [--avatar ID | --character NAME --avatar-style STYLE]',
    summary: 'User or Secretary: open and import a Chrome sidebar conversation into a 1:1 Web AI character',
    gui: '导入 Chrome 会话',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: objectSchema(
      {
        providerId: providerIdSchema,
        url: textSchema,
        title: textSchema,
        characterId: nonemptySchema,
        name: textSchema,
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
      },
      ['providerId'],
    ),
  },
  {
    name: 'chats.attachment-upload',
    args: '[--name NAME] [--data-base64 B64 | --path PATH] [--mime-type MIME]',
    summary: 'User or Secretary: stage an attachment in APP_HOME/chats-web/attachments for Web AI prompt upload',
    gui: '上传 Chats 附件',
    cli: {},
    inputSchema: {
      ...objectSchema(
        {
          name: textSchema,
          mimeType: textSchema,
          dataBase64: nonemptySchema,
          path: nonemptySchema,
        },
        [],
      ),
      anyOf: [{ required: ['dataBase64'] }, { required: ['path'] }],
    },
  },
  {
    name: 'chats.attachment-read-stored',
    args: 'STORED_NAME',
    summary: 'User or Secretary: read a locally staged Chats attachment by storedName for Desktop rendering',
    gui: '读取本地暂存附件',
    cli: { positionals: ['storedName'], required: ['storedName'] },
    inputSchema: objectSchema({ storedName: nonemptySchema }, ['storedName']),
  },
  {
    name: 'chats.clipboard-image',
    args: '',
    summary: 'User or Secretary: read an image or copied image file from the native OS clipboard',
    gui: '读取剪贴板图片',
    cli: {},
    inputSchema: objectSchema({}, []),
  },
  {
    name: 'chats.confirm-research',
    args: 'CHARACTER_ID',
    summary: 'User or Secretary: confirm an awaiting Deep Research plan on a Web AI character tab and stream progress',
    gui: '确认并开始深度研究',
    cli: { positionals: ['characterId'], required: ['characterId'] },
    inputSchema: objectSchema({ characterId: nonemptySchema }, ['characterId']),
  },
  {
    name: 'chats.round-action',
    args: 'CHARACTER_ID --round-id ROUND_ID --action-id ACTION_ID [--label TEXT]',
    summary: 'User or Secretary: trigger an interactive choice, approval, or confirmation button returned in a Web AI reply',
    gui: '触发回复交互按钮',
    cli: { positionals: ['characterId'], required: ['characterId', 'roundId', 'actionId'] },
    inputSchema: objectSchema(
      {
        characterId: nonemptySchema,
        roundId: nonemptySchema,
        actionId: nonemptySchema,
        label: textSchema,
      },
      ['characterId', 'roundId', 'actionId'],
    ),
  },
  {
    name: 'chats.attachment-to-bot',
    args: 'ATTACHMENT_ID GROUP_ID',
    summary: 'User or Secretary: copy a staged Chats attachment to a linked Cloud Bot conversation for sending',
    gui: 'Board 发送附件',
    cli: {positionals:['attachmentId','groupId'],required:['attachmentId','groupId']},
    inputSchema: objectSchema({attachmentId:{type:'string',format:'uuid'},groupId:nonemptySchema},['attachmentId','groupId']),
  },
  {
    name: 'chats.auth-status',
    args: '[--provider-id ID] [--refresh]',
    summary: 'User or Secretary: inspect native in-app WebView authentication readiness across providers without sending',
    gui: '原生登录状态',
    cli: {},
    inputSchema: objectSchema({ providerId: authProviderIdSchema, refresh: booleanSchema }, []),
  },
  {
    name: 'chats.auth-open',
    args: 'PROVIDER_ID [--url URL]',
    summary: 'User or Secretary: open the native in-app sign-in window for a Web AI provider in its isolated Electron partition',
    gui: '原生登录窗口',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: objectSchema({ providerId: authProviderIdSchema, url: nonemptySchema }, ['providerId']),
  },
  {
    name: 'chats.sync-chrome-auth',
    args: '[--provider-id ID]',
    summary: 'User or Secretary: import signed-in provider cookies from Chrome into isolated native Electron partitions',
    gui: '同步 Chrome 凭据',
    cli: {},
    inputSchema: objectSchema({ providerId: authProviderIdSchema }, []),
  },
  {
    name: 'chats.webview-attach',
    args: '--target web|bot --id ID [--provider-id PROVIDER] [--url URL] [--bounds JSON]',
    summary: 'User or Secretary: attach the live embedded Electron WebView for a Chats conversation or Cloud Bot into the main window',
    gui: '嵌入官方网页端',
    cli: { required: ['target', 'id'] },
    inputSchema: objectSchema(
      {
        target: { enum: ['web', 'bot'] },
        id: nonemptySchema,
        providerId: authProviderIdSchema,
        url: nonemptySchema,
        bounds: objectSchema(
          {
            x: { type: 'number' },
            y: { type: 'number' },
            width: { type: 'number', minimum: 0 },
            height: { type: 'number', minimum: 0 },
          },
          ['x', 'y', 'width', 'height'],
        ),
      },
      ['target', 'id'],
    ),
  },
  {
    name: 'chats.webview-bounds',
    args: '--x N --y N --width N --height N',
    summary: 'User or Secretary: update the layout rectangle of the currently attached embedded WebView',
    gui: '同步网页视图尺寸',
    cli: { required: ['x', 'y', 'width', 'height'] },
    inputSchema: objectSchema(
      {
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number', minimum: 0 },
        height: { type: 'number', minimum: 0 },
      },
      ['x', 'y', 'width', 'height'],
    ),
  },
  {
    name: 'chats.webview-detach',
    args: '[--key KEY]',
    summary: 'User or Secretary: detach the embedded WebView from the main window while keeping its live session warm',
    gui: '切回原生界面',
    cli: {},
    inputSchema: objectSchema({ key: nonemptySchema }, []),
  },
  {
    name: 'chats.webview-navigate',
    args: '--url URL [--key KEY]',
    summary: 'User or Secretary: navigate an active or keyed embedded WebView to a verified provider URL',
    gui: '网页视图跳转',
    cli: { required: ['url'] },
    inputSchema: objectSchema({ url: nonemptySchema, key: nonemptySchema }, ['url']),
  },
  {
    name: 'chats.protocol-status',
    args: '[--provider-id ID] [--character-id ID]',
    summary: 'User or Secretary: inspect native protocol transport health, auth state, capabilities and recent sanitized request metrics',
    gui: '协议引擎诊断',
    cli: {},
    inputSchema: objectSchema({ providerId: providerIdSchema, characterId: nonemptySchema }, []),
  },
  {
    name: 'chats.mode-set',
    args: 'CHARACTER_ID MODE',
    summary: 'User or Secretary: switch and persist the provider-specific mode (e.g. task, deep_research, think, default) on a character',
    gui: '切换对话模式',
    cli: { positionals: ['characterId', 'mode'], required: ['characterId', 'mode'] },
    inputSchema: objectSchema({ characterId: nonemptySchema, mode: textSchema }, ['characterId', 'mode']),
  },
  {
    name: 'chats.connectors',
    args: '[--provider-id ID] [--character-id ID] [--refresh]',
    summary: 'User or Secretary: list available MCP connectors and plugins (including djf-mac and djf-GPU) for a provider or character',
    gui: '连接器与插件列表',
    cli: {},
    inputSchema: objectSchema({ providerId: providerIdSchema, characterId: nonemptySchema, refresh: booleanSchema }, []),
  },
  {
    name: 'chats.connector-toggle',
    args: 'CHARACTER_ID CONNECTOR [--enabled true|false]',
    summary: 'User or Secretary: toggle and persist a connector or plugin (e.g. djf-mac, djf-GPU) on a Chats character',
    gui: '切换连接器开关',
    cli: { positionals: ['characterId', 'connector'], required: ['characterId', 'connector'], booleanValues: ['enabled'] },
    inputSchema: objectSchema({ characterId: nonemptySchema, connector: nonemptySchema, enabled: booleanSchema }, ['characterId', 'connector']),
  },
  {
    name: 'chats.remote-sessions',
    args: 'PROVIDER_ID [--refresh] [--query TEXT] [--limit N --offset N]',
    summary: 'User or Secretary: list remote conversation entries via the native protocol engine or active relay',
    gui: '远端历史会话列表',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: objectSchema(
      {
        providerId: providerIdSchema,
        refresh: booleanSchema,
        query: textSchema,
        limit: pageSize,
        offset: { type: 'integer', minimum: 0 },
      },
      ['providerId'],
    ),
  },
  {
    name: 'chats.remote-history',
    args: 'PROVIDER_ID [--url URL | --title TEXT | --remote-id ID | --character-id ID] [--limit N --before N]',
    summary: 'User or Secretary: read messages from a remote provider conversation via the native protocol engine or active relay',
    gui: '读取远端会话历史',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: {
      ...objectSchema(
        {
          providerId: providerIdSchema,
          url: nonemptySchema,
          title: nonemptySchema,
          remoteId: nonemptySchema,
          characterId: nonemptySchema,
          limit: pageSize,
          before: { type: 'integer', minimum: 1 },
        },
        ['providerId'],
      ),
      anyOf: [{ required: ['url'] }, { required: ['title'] }, { required: ['remoteId'] }, { required: ['characterId'] }],
    },
  },
  {
    name: 'chats.remote-open',
    args: 'PROVIDER_ID [--url URL] [--title TITLE] [--remote-id ID] [--character-id ID] [--name NAME] [--avatar ID | --character NAME --avatar-style STYLE]',
    summary: 'User or Secretary: open and import a remote provider conversation into a 1:1 Web AI character',
    gui: '导入远端会话',
    cli: { positionals: ['providerId'], required: ['providerId'] },
    inputSchema: objectSchema(
      {
        providerId: providerIdSchema,
        url: textSchema,
        title: textSchema,
        remoteId: nonemptySchema,
        characterId: nonemptySchema,
        name: textSchema,
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
      },
      ['providerId'],
    ),
  },
  {
    name: 'chats.regenerate',
    args: 'ID [--round-id ROUND_ID] [--async]',
    summary: 'User or Secretary: regenerate the latest or specified round on a Web AI character',
    gui: '重新生成回复',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema({ id: nonemptySchema, roundId: nonemptySchema, async: booleanSchema }, ['id']),
  },
  {
    name: 'chats.round-edit',
    args: 'ID --round-id ROUND_ID --prompt TEXT [--async]',
    summary: 'User or Secretary: edit a previous user prompt on a Web AI character and re-run from that point',
    gui: '编辑并重发消息',
    cli: { positionals: ['id'], required: ['id', 'roundId', 'prompt'] },
    inputSchema: objectSchema(
      {
        id: nonemptySchema,
        roundId: nonemptySchema,
        prompt: { type: 'string', minLength: 1, maxLength: 100000, pattern: '\\S' },
        async: booleanSchema,
      },
      ['id', 'roundId', 'prompt'],
    ),
  },
  {
    name: 'chats.pin',
    args: 'ID [--pinned true|false]',
    summary: 'User or Secretary: pin or unpin a Web AI character in the Chats sidebar',
    gui: '置顶 Chats 会话',
    cli: { positionals: ['id'], required: ['id'], booleanValues: ['pinned'] },
    inputSchema: objectSchema({ id: nonemptySchema, pinned: booleanSchema }, ['id']),
  },
]
