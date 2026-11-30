import { booleanSchema, nonemptySchema, objectSchema, textSchema } from './api-schema.ts'
import type { CliSpec } from './cli-contract.ts'
import type { PrincipalRef } from './management.ts'
import type { AvatarKind } from './office.ts'

export const CHAT_PROVIDER_IDS = [
  'gemini',
  'chatgpt',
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

export type ChatTransportMode = 'chrome_extension' | 'mac_ax'
export type ChatTransportTrace = {
  mode: ChatTransportMode
  providerId: ChatProviderId
  continuing: boolean
  recordedAt: string
  updates: number
  steps: { phase: 'target-ready' | 'submitted' | 'first-reply' | 'complete'; ms: number }[]
}
export type ChatAxStatus = { available: boolean; trusted: boolean; chromeRunning: boolean; samples: ChatTransportTrace[] }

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
export type ChatComposerChoice = { trigger: ChatComposerTrigger; query: string; label: string; kind: 'app' | 'skill' | 'tool'; origin?: 'apps-menu' }

export const CHAT_COMPOSER_QUERY_FIELDS = {
  trigger: { enum: ['@', '/'] }, query: { type: 'string', maxLength: 80, pattern: '^[^\\r\\n]*$' },
}
export const CHAT_COMPOSER_OPTIONS_FIELDS = { ...CHAT_COMPOSER_QUERY_FIELDS, refresh: booleanSchema }
export const CHAT_COMPOSER_SELECTIONS_SCHEMA = {
  type: 'array', maxItems: 6, uniqueItems: true,
  items: objectSchema({ ...CHAT_COMPOSER_QUERY_FIELDS, label: { ...nonemptySchema, maxLength: 100 }, kind: { enum: ['app', 'skill', 'tool'] }, origin: { enum: ['apps-menu'] } }, ['trigger', 'query', 'label', 'kind']),
}

export type ChatProviderModelOption = {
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
  tools: ChatToolState[]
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

export type ChatRoundStatus = 'streaming' | 'done' | 'error' | 'interrupted'

export type ChatAccessLevel = 'read' | 'send'
export type ChatAccess = { revision: number; grants: { employeeId: string; level: ChatAccessLevel }[] }
export type ChatRequestOrigin = { principal: PrincipalRef; clientRequestId: string; runId: string }

export type ChatRound = {
  id: string
  prompt: string
  attachments: ChatAttachmentDescriptor[]
  assistantText: string
  status: ChatRoundStatus
  statusPhase?: string
  error?: string
  model?: string
  tools?: string[]
  composerSelections?: ChatComposerChoice[]
  /** Selection labels confirmed in the provider's composer immediately before sending. */
  nativeSelections?: string[]
  groupTurnId?: string
  sessionUrl?: string | null
  latencyMs?: number
  request?: ChatRequestOrigin
  createdAt: string
  updatedAt: string
}

export type ChatCharacter = {
  id: string
  groupId?: string
  transport?: ChatTransportMode
  name: string
  avatar: AvatarKind
  color?: string
  providerId: ChatProviderId
  sessionUrl: string | null
  model?: string
  tools: string[]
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
  color?: string
  providerId: ChatProviderId
  sessionUrl: string | null
  model?: string
  tools: string[]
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
    }
  | {
      runId: string
      characterId: string
      roundId: string
      providerId: ChatProviderId
      event: 'chunk'
      delta: string
      fullText: string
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

const providerIdSchema = { enum: [...CHAT_PROVIDER_IDS] }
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
    name: 'chats.create',
    args: '--name NAME --provider-id PROVIDER [--avatar ID | --character NAME --avatar-style STYLE] [--color #RRGGBB] [--model M] [--tools JSON] [--session-url URL]',
    summary: 'User or Secretary: create a 1:1 Web AI character bound to one provider session',
    gui: '创建 Chats 角色',
    cli: { required: ['name', 'providerId'] },
    inputSchema: objectSchema(
      {
        name: nonemptySchema,
        providerId: providerIdSchema,
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
        color: colorHexSchema,
        model: textSchema,
        tools: stringListSchema,
        sessionUrl: { type: ['string', 'null'] },
      },
      ['name', 'providerId'],
    ),
  },
  {
    name: 'chats.update',
    args: 'ID [--name NAME] [--avatar ID | --character NAME --avatar-style STYLE] [--color #RRGGBB] [--model M] [--tools JSON] [--transport chrome_extension|mac_ax]',
    summary: 'User or Secretary: update a Web AI character profile, preferred transport, model or tools',
    gui: '编辑 Chats 角色',
    cli: { positionals: ['id'], required: ['id'] },
    inputSchema: objectSchema(
      {
        id: nonemptySchema,
        name: nonemptySchema,
        avatar: textSchema,
        character: textSchema,
        avatarStyle: textSchema,
        color: colorHexSchema,
        model: textSchema,
        tools: stringListSchema,
        transport: { enum: ['chrome_extension', 'mac_ax'] },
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
        name: nonemptySchema,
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
    args: '--characters JSON [--prompt TEXT] [--attachments JSON] [--composer-selections JSON] [--new-chat] [--model M] [--tools JSON] [--async]',
    summary: 'User or Secretary: send a prompt or attachments concurrently to one or more 1:1 Web AI characters and stream outputs',
    gui: '多角色并发发送',
    cli: { aliases: { characterIds: 'characters' }, required: ['characterIds'] },
    inputSchema: {
      ...objectSchema(
        {
          characterIds: { type: 'array', items: nonemptySchema, minItems: 1, maxItems: 50, uniqueItems: true },
          prompt: { type: 'string', maxLength: 100000 },
          attachments: { type: 'array', items: nonemptySchema, maxItems: 20 },
          newChat: booleanSchema,
          model: textSchema,
          tools: stringListSchema,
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
    args: '[--name NAME --data-base64 B64 | --path PATH] [--mime-type MIME]',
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
      anyOf: [{ required: ['name', 'dataBase64'] }, { required: ['path'] }],
    },
  },
]
