import { memo, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type MouseEvent, type MutableRefObject, type ReactNode } from 'react'
import {
  isRetiredChatProvider,
  type ClaudeAccount,
  type ChatAxStatus,
  type ChatCharacter,
  type ChatCharacterSummary,
  type ChatChromeConversation,
  type ChatComposerChoice,
  type ChatConnectorItem,
  type ChatInteractiveAction,
  type ChatProviderEffortOption,
  type ChatProviderId,
  type ChatProviderModelOption,
  type ChatRound,
  type ChatSkill,
  type ChatSkillRef,
  type ChatStatusSnapshot,
  type ChatsStreamEvent,
  type ChatToolState,
  type ChatTransportMode,
  type WebAiChatGroupView,
} from '../../../../shared/chats'
import {
  buildProviderSlashCommands,
  getCapabilityDef,
  getProviderProfile,
  getProviderShortLabel,
  chatModelLabel,
  isNativeWebAiProvider,
  matchCanonicalCapabilityId,
  projectSelectedModels,
  resolveProviderCapabilities,
  resolveSelectedModelId,
} from '../../../../shared/chats-capabilities'
import { api } from '../../api'
import { emitAmbientFeedback } from '../../chat/ambientFeedback'
import { MessageBubbleTail } from '../../chat/MessageBubbleTail'
import { useComposerHeight } from '../../chat/useComposerHeight'
import { VoiceRecorder } from '../../chat/VoiceRecorder'
import { useI18n } from '../../i18n'
import { activeDialog, useDialogFocus } from '../../office/useDialogFocus'
import { isImeComposing } from '../../utils/clientPlatform'
import '../../styles/chats-web.css'
import { Icon } from '../Icon'
import { UserMessageAvatar } from '../MessageIdentity'
import { MessageMenu, messageContextAnchor } from '../MessageMenu'
import { useMessengerProfile } from '../useMessenger'
import type { CategoryCandidate, ChatsCategory } from './ChatsCategories'
import type { WebAiSidebarBridge, WebAiSidebarSnapshot } from './chatsUnifiedBridge'
import { ChatsAccessModal } from './ChatsAccessModal'
import { ChatSkillChips, skillToRef } from './ChatSkillBadges'
import { ChatsSkillModal, type ChatSkillModalDraft } from './ChatsSkillModal'
import { ChatsTransport } from './ChatsTransport'
import { useChatSkills } from './useChatSkills'
import { NativeComposerChips, NativeComposerOptions, useNativeComposerPicker } from './NativeComposerPicker'
import { useWebAiSessions } from './useWebAiSessions'
import {
  loadCachedProviderOptions,
  pruneCachedProviderTool,
  saveCachedProviderOptions,
  WebAiCapabilityBar,
  type CachedProviderOptions,
} from './WebAiCapabilityDock'
import { WebAiEmptyHero } from './WebAiEmptyHero'
import { WebAiEmbeddedView } from './WebAiEmbeddedView'
import { resolveGroupMembers, WebAiGroupAvatarCluster, WebAiGroupEditor, WebAiGroupTranscript } from './WebAiGroups'
import { WebAiMarkdown } from './WebAiMarkdown'
import {
  EMPTY_BATCH_DRAFT,
  useWebAiOutbox,
  WebAiBatchDialog,
  WebAiEditQueuedDialog,
  WebAiOutbox,
  type BatchDraft,
  type OutboxMessage,
} from './WebAiOutbox'
import { isImageFile, pastedFiles, readNativeClipboardImage, stageComposerFile } from './composer-attachments'
import { retainImageBlobUrl } from './imageBlobCache'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import { WebAiSidebar } from './WebAiSidebar'
import { WebAiTranscript, WebAiGridReply, type WebAiOutgoingMessage, type WebAiReaderMeta } from './WebAiTranscript'
import { formatLocalizedChatError, isErrorAutoRecovered } from './chatErrorUtils'

function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`
  const mb = kb / 1024
  return `${mb.toFixed(1)} MB`
}

function formatReaderTimestamp(iso?: string, isZh = false): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  try {
    return new Intl.DateTimeFormat(isZh ? 'zh-CN' : 'en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date)
  } catch {
    return ''
  }
}

function readImageDataUrlFallback(file: File): Promise<string | undefined> {
  if (file.size > 4 * 1024 * 1024) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined)
    reader.onerror = () => resolve(undefined)
    reader.readAsDataURL(file)
  })
}

function detectProviderFromConversationUrl(rawUrl: string): ChatProviderId | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    if (host === 'chatgpt.com' || host.endsWith('.chatgpt.com') || host === 'chat.openai.com') return 'chatgpt'
    if (host === 'gemini.google.com') return 'gemini'
    if (host === 'grok.com' || host.endsWith('.grok.com') || ((host === 'x.com' || host === 'www.x.com') && parsed.pathname.startsWith('/i/grok'))) return 'grok'
    if (host === 'chat.deepseek.com' || host.endsWith('.deepseek.com')) return 'deepseek'
    if (host === 'doubao.com' || host.endsWith('.doubao.com')) return 'doubao'
    if (host === 'qianwen.com' || host.endsWith('.qianwen.com') || host === 'tongyi.aliyun.com' || host === 'chat.qwen.ai') return 'qwen'
    if (host === 'kimi.com' || host.endsWith('.kimi.com') || host === 'kimi.moonshot.cn') return 'kimi'
    if (host === 'claude.ai' || host.endsWith('.claude.ai')) return 'claude'
    if (host === 'aistudio.google.com') return 'aistudio'
    if (host === 'perplexity.ai' || host.endsWith('.perplexity.ai')) return 'perplexity'
    if ((host === '127.0.0.1' || host === 'localhost') && parsed.port === '8766') return 'claude_code'
  } catch {
    // Ignore incomplete or invalid URL while typing.
  }
  return null
}

type Props = {
  active: boolean
  viewActive?: boolean
  hideSidebar?: boolean
  bridgeRef?: MutableRefObject<WebAiSidebarBridge | null>
  onSidebarSnapshot?: (snapshot: WebAiSidebarSnapshot) => void
  onEnsureVisible?: () => void
  status: ChatStatusSnapshot | null
  loading: boolean
  error: string
  requestedChatId?: string
  onRequestedChatOpened?: () => void
  onRefreshStatus: () => Promise<void>
  category?: ChatsCategory
  onShowAll: () => void
  onCatalog: (items: CategoryCandidate[]) => void
  onOrganize: (id: string) => void
  parentOverlayOpen?: boolean
  themeToggle?: ReactNode
}

function getLatestRound(char: ChatCharacter | undefined): ChatRound | undefined {
  if (!char || !char.rounds.length) return undefined
  return char.rounds[char.rounds.length - 1]
}

type Draft = WebAiOutgoingMessage

function claudeImageNotice(status: ClaudeAccount['imageStatus'], isZh: boolean) {
  switch (status) {
    case 'verify-login': return isZh ? '工作台提示核对此账号的微软登录。仍可尝试发送图片。' : 'The portal asks you to check this account’s Microsoft sign-in. You can still try sending the image.'
    case 'recover-on-send': return isZh ? '发送图片时，工作台会尝试恢复此账号的图片连接。' : 'The portal will try to restore this account’s image connection when you send.'
    case 'unavailable': return isZh ? '工作台尚未报告此账号的图片授权。' : 'Image access is unavailable for this portal account.'
    default: return ''
  }
}
type WebAiRun = {
  key: string
  targets: string[]
  id?: string
  completed: Map<string, boolean>
  stopRequested?: boolean
}
type PendingSubmission = {
  message: WebAiOutgoingMessage
  lastRoundIds: Record<string, string | undefined>
  roundIds?: Record<string, string>
}
type WebAiOptions = {
  models: ChatProviderModelOption[]
  currentModel: string
  efforts?: ChatProviderEffortOption[]
  currentEffort?: string
  tools: ChatToolState[]
  toolsVerified?: boolean
}
const EMPTY_DRAFT: Draft = { prompt: '', attachments: [] }
const NO_TARGETS: string[] = []
type ImportSelectionItem = {
  key: string
  providerId: ChatProviderId
  id?: string
  url: string
  title: string
}

function normalizeImportUrl(url?: string | null): string {
  return String(url || '').trim().split('#')[0].replace(/\/+$/, '')
}

function importSelectionKey(providerId: ChatProviderId, item: { url?: string; id?: string }): string {
  return `${providerId}::${normalizeImportUrl(item.url) || (item.id || '').trim()}`
}

function parseImportUrls(raw: string, fallbackProvider: ChatProviderId): ImportSelectionItem[] {
  const tokens = raw
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => /^https?:\/\//i.test(part))
  const seen = new Set<string>()
  const out: ImportSelectionItem[] = []
  for (const rawUrl of tokens) {
    const url = normalizeImportUrl(rawUrl)
    if (!url) continue
    const providerId = detectProviderFromConversationUrl(url) ?? fallbackProvider
    const key = importSelectionKey(providerId, { url })
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ key, providerId, url, title: '' })
  }
  return out
}

const WEB_AI_MODAL_PROVIDERS: readonly ChatProviderId[] = [
  'chatgpt',
  'gemini',
  'grok',
  'claude',
  'deepseek',
  'kimi',
  'doubao',
  'qwen',
]

function mergeDrafts(first: Draft, second: Draft): Draft {
  return {
    prompt: first.prompt === second.prompt ? first.prompt : [first.prompt, second.prompt].filter(Boolean).join('\n'),
    attachments: [...new Map([...first.attachments, ...second.attachments].map((file) => [file.id, file])).values()],
    composerSelections: [
      ...new Map(
        [...(first.composerSelections ?? []), ...(second.composerSelections ?? [])].map((choice) => [
          `${choice.kind}:${choice.label}`,
          choice,
        ]),
      ).values(),
    ].slice(0, 6),
    skills: [
      ...new Map(
        [...(first.skills ?? []), ...(second.skills ?? [])].map((skill) => [skill.slug.toLowerCase(), skill]),
      ).values(),
    ].slice(0, 10),
  }
}

export const WebAiSubpage = memo(function WebAiSubpage({
  active,
  viewActive,
  hideSidebar = false,
  bridgeRef,
  onSidebarSnapshot,
  onEnsureVisible,
  status,
  loading,
  error,
  requestedChatId,
  onRequestedChatOpened,
  onRefreshStatus,
  category,
  onShowAll,
  onCatalog,
  onOrganize,
  parentOverlayOpen = false,
  themeToggle,
}: Props) {
  const catalogActive = viewActive ?? active
  const { language, t: uiText } = useI18n()
  const isZh = language === 'zh-CN'
  const userProfile = useMessengerProfile()
  const { skills: localSkills, saveSkill, deleteSkill } = useChatSkills(active)
  const [skillModalState, setSkillModalState] = useState<{ mode: 'browse' | 'create'; skillId?: string | null; initialDraft?: ChatSkillModalDraft | null } | null>(null)
  const openSaveTextAsSkill = useCallback((rawText: string) => {
    const cleaned = String(rawText || '').replace(/(?:^|\s)@[^\s]*$/, '').trim()
    setSkillModalState({
      mode: 'create',
      initialDraft: cleaned ? { instructions: cleaned } : null,
    })
  }, [])
  const resolvedUiTheme: 'light' | 'dark' =
    typeof document !== 'undefined' &&
    document.querySelector('.chats-view')?.getAttribute('data-theme') === 'dark'
      ? 'dark'
      : 'light'

  const [sidebarTab, setSidebarTab] = useState<'characters' | 'web'>('characters')
  const [search, setSearch] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>(NO_TARGETS)
  const [focusedId, setFocusId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'grid' | 'focus' | 'group' | 'webview'>('focus')
  const [groupId, setGroupId] = useState<string>()
  const [connectorsById, setConnectorsById] = useState<Record<string, ChatConnectorItem[]>>({})
  const [pendingConnectorById, setPendingConnectorById] = useState<Record<string, string>>({})
  const [groupEditor, setGroupEditor] = useState<'new' | WebAiChatGroupView>()
  const [transportPanel, setTransportPanel] = useState(false)
  const [axStatus, setAxStatus] = useState<ChatAxStatus>()
  const [transportSaving, setTransportSaving] = useState(false)
  const [transportError, setTransportError] = useState('')
  const [mobileDirectoryOpen, setMobileDirectoryOpen] = useState(true)
  const [gridCols, setGridCols] = useState<1 | 2 | 3>(2)

  // Modals & inline actions
  const [createOpen, setCreateOpen] = useState(false)
  const [createTab, setCreateTab] = useState<'new' | 'import'>('new')
  const [newName, setNewName] = useState('')
  const [importLink, setImportLink] = useState('')
  const [importCustomName, setImportCustomName] = useState('')
  const [importSearch, setImportSearch] = useState('')
  const [importSelected, setImportSelected] = useState<ImportSelectionItem[]>([])
  const [importProgress, setImportProgress] = useState<{
    done: number
    total: number
    currentTitle?: string
    currentProviderId?: ChatProviderId
  } | null>(null)
  const [importBatchError, setImportBatchError] = useState('')
  const importSessionsCacheRef = useRef<Partial<Record<ChatProviderId, ChatChromeConversation[]>>>({})
  const lastImportIndexRef = useRef<number | null>(null)
  const [newProvider, setNewProvider] = useState<ChatProviderId>('chatgpt')
  const [claudeAccount, setClaudeAccount] = useState('')
  const [claudeAccounts, setClaudeAccounts] = useState<ClaudeAccount[]>([])
  const [accountsState, setAccountsState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [accountRefresh, setAccountRefresh] = useState(0)
  const createProvider = newProvider === 'claude' && claudeAccount ? 'claude_code' : newProvider
  const accountUnavailable = createProvider === 'claude_code' && (accountsState !== 'ready' || !claudeAccounts.some(a => a.id === claudeAccount))

  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [actionsMenu, setActionsMenu] = useState<{
    kind: 'header' | 'character' | 'group'
    id: string | null
    trigger: HTMLElement
    anchor: ReturnType<typeof messageContextAnchor>
  } | null>(null)
  const [findFor, setFindFor] = useState<string>()
  const searchRef = useRef<HTMLInputElement>(null)
  const [deleteTarget, setDeleteTarget] = useState<ChatCharacterSummary | null>(null)
  const [accessModalChat, setAccessModalChat] = useState<{ id: string; name: string } | null>(null)
  const [deleteGroupTarget, setDeleteGroupTarget] = useState<WebAiChatGroupView | null>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchDrafts, setBatchDrafts] = useState<Record<string, BatchDraft>>({})
  const [readerModal, setReaderModal] = useState<(WebAiReaderMeta & { title: string; text: string }) | null>(null)
  const [readerCopied, setReaderCopied] = useState(false)
  const readerCopyTimerRef = useRef<number | null>(null)
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)
  const [lightboxZoom, setLightboxZoom] = useState(false)
  const lightboxImgRef = useRef<HTMLImageElement | null>(null)
  useEffect(() => {
    if (!lightbox?.src) return
    return retainImageBlobUrl(lightbox.src)
  }, [lightbox?.src])
  useEffect(() => {
    return () => {
      if (readerCopyTimerRef.current !== null) window.clearTimeout(readerCopyTimerRef.current)
    }
  }, [])
  const [confirmingResearchFor, setConfirmingResearchFor] = useState<string | null>(null)
  const [triggeringActionKey, setTriggeringActionKey] = useState<string | null>(null)

  // Live Models, Verified Capabilities & Chrome History
  const [loadingOptionsFor, setLoadingOptionsFor] = useState<ReadonlySet<string>>(() => new Set())
  const [optionsError, setOptionsError] = useState<{ id: string; message: string }>()
  const [optionsFor, setOptionsFor] = useState<string | null>(null)
  const [options, setOptions] = useState<(CachedProviderOptions & { id: string }) | null>(null)
  const [optionsRefreshTick, setOptionsRefreshTick] = useState(0)
  const handledRefreshTick = useRef(0)
  const [cacheVersion, setCacheVersion] = useState(0)
  const [pendingToolById, setPendingToolById] = useState<Record<string, string>>({})
  const [switchingModelById, setSwitchingModelById] = useState<Record<string, boolean>>({})
  const [optimisticModels, setOptimisticModels] = useState<Record<string, string>>({})
  const modelSwitchSeqRef = useRef<Record<string, number>>({})
  const [switchingEffortById, setSwitchingEffortById] = useState<Record<string, boolean>>({})
  const [optimisticEfforts, setOptimisticEfforts] = useState<Record<string, string>>({})
  const effortSwitchSeqRef = useRef<Record<string, number>>({})
  const [providerStatusOpen, setProviderStatusOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const dragDepth = useRef(0)
  const [chromeProvider, setChromeProvider] = useState<ChatProviderId>('chatgpt')
  const [chromeSessions, setChromeSessions] = useState<ChatChromeConversation[]>([])
  const [chromeSessionsProvider, setChromeSessionsProvider] = useState<ChatProviderId>('chatgpt')
  const [chromeLoading, setChromeLoading] = useState(false)
  const [chromeError, setChromeError] = useState('')
  const [openingChrome, setOpeningChrome] = useState(false)
  const [creating, setCreating] = useState(false)
  const [changingById, setChangingById] = useState<Record<string, boolean>>({})
  const [freshContext, setFreshContext] = useState<string | null>(null)

  const [draftStorageKey] = useState(
    () => `aexus.web-ai-drafts:${api.mode === 'web' ? sessionStorage.getItem('aexus-bot-client') : 'desktop'}`,
  )
  const { outboxes, current: outboxesRef, update: updateOutbox } = useWebAiOutbox(`${draftStorageKey}:outbox`)
  const outboxDeadlines = useRef(new Map<string, number>())
  const autoFetchedMetaRef = useRef(new Set<string>())
  const readingOptionsRef = useRef(new Set<string>())
  const activeFocusIdRef = useRef<string | undefined>(undefined)
  const autoFetchedSlashRef = useRef(new Set<string>())
  const [queuedEdit, setQueuedEdit] = useState<{ key: string; message: OutboxMessage }>()
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => {
    try {
      return JSON.parse(localStorage.getItem(draftStorageKey) ?? '{}') ?? {}
    } catch {
      return {}
    }
  })
  const latestDrafts = useRef(drafts)
  latestDrafts.current = drafts
  const unconfirmedDrafts = useRef<Record<string, Draft>>({})
  const [uploads, setUploads] = useState<Record<string, number>>({})
  const [pendingSubmissions, setPendingSubmissions] = useState<Record<string, PendingSubmission>>({})
  const activeRuns = useRef<Record<string, WebAiRun>>({})
  const [runs, setRuns] = useState<Record<string, WebAiRun>>({})
  const [actionError, setActionError] = useState('')
  const [setupOpen, setSetupOpen] = useState(false)
  const [copiedPath, setCopiedPath] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncingChromeAuthFor, setSyncingChromeAuthFor] = useState<ChatProviderId | 'all' | null>(null)
  const [chromeAuthFeedback, setChromeAuthFeedback] = useState<{ tone: 'success' | 'warn'; text: string } | null>(null)
  const [slashDismissed, setSlashDismissed] = useState(false)
  const [slashForced, setSlashForced] = useState(false)
  const [slashIndex, setSlashIndex] = useState(0)
  const slashInsertedByButtonRef = useRef<string | null>(null)
  const [followRequest, followLatest] = useState(0)
  const uploadCounts = useRef<Record<string, number>>({})
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const composing = useRef(false)
  const characterChange = useRef(new Set<string>())
  const chromeRequest = useRef(0)

  const finishRun = useCallback(
    (id: string, succeeded: boolean) => {
      for (const run of Object.values(activeRuns.current)) {
        if (!run.id) run.completed.set(id, succeeded)
        else if (run.id === id) {
          if (!succeeded) updateOutbox(run.key, (box) => (box.messages.length ? { ...box, paused: true } : box))
          delete activeRuns.current[run.key]
          setRuns({ ...activeRuns.current })
        }
      }
    },
    [updateOutbox],
  )

  const { characters, groups, catalogReady, detailsById, replies, loadError, loadCharacters, loadCharacterDetail, watch } =
    useWebAiSessions(catalogActive, finishRun)

  const currentGroup = viewMode === 'group' ? groups.find((group) => group.id === groupId) : undefined
  const summaries = useMemo(
    () => new Map([...characters, ...groups.flatMap((group) => group.conversations)].map((summary) => [summary.id, summary])),
    [characters, groups],
  )
  const focusSummary = characters.find((c) => c.id === focusedId) ?? characters[0]
  const focusId = focusSummary?.id
  const optionsLoading = Boolean(focusId && loadingOptionsFor.has(focusId))
  const axSelected = viewMode === 'focus' && focusSummary?.transport === 'mac_ax'
  const axReady = Boolean(axStatus?.trusted && axStatus.chromeRunning)

  const refreshAx = useCallback(async (requestAccess = false) => {
    try {
      setAxStatus(await api.call<ChatAxStatus>('chats.ax-status', { requestAccess }))
      setTransportError('')
    } catch (cause) {
      setTransportError((cause as Error).message)
    }
  }, [])

  const watchAx = transportPanel || characters.some((character) => character.transport === 'mac_ax')
  useEffect(() => {
    if (!active || !watchAx) return
    const refresh = () => {
      void refreshAx()
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [active, refreshAx, watchAx, transportPanel])

  const chooseTransport = async (transport: ChatTransportMode) => {
    if (!focusId || transportSaving || focusSummary?.transport === transport) return
    setTransportSaving(true)
    setTransportError('')
    try {
      await api.call('chats.update', { id: focusId, transport })
      await loadCharacters()
    } catch (cause) {
      setTransportError((cause as Error).message)
    } finally {
      setTransportSaving(false)
    }
  }

  const activeFocusChar = focusId ? detailsById[focusId] : undefined
  const findOpen = Boolean(viewMode === 'focus' && focusId && findFor === focusId)
  const openFind = useCallback(() => {
    if (!focusId) return
    setFindFor(focusId)
    setMobileDirectoryOpen(false)
    requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true })
      searchRef.current?.select()
    })
  }, [focusId])
  const closeFind = useCallback(() => {
    setFindFor(undefined)
    composerRef.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (!active || viewMode !== 'focus' || !focusId) return
    const find = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'f' ||
        isImeComposing(event) ||
        activeDialog()
      ) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      openFind()
    }
    window.addEventListener('keydown', find, true)
    return () => window.removeEventListener('keydown', find, true)
  }, [active, focusId, openFind, viewMode])

  const optionsOpen = viewMode === 'focus' && !axSelected && Boolean(focusId && optionsFor === focusId)
  const nativeEngine = Boolean(status?.nativeWebViewAvailable)
  const isNativeCapableProvider = (providerId?: ChatProviderId) => isNativeWebAiProvider(providerId)
  const characterUsesNative = (char?: { providerId?: ChatProviderId; transport?: ChatTransportMode }) =>
    Boolean(
      nativeEngine &&
        isNativeCapableProvider(char?.providerId) &&
        char?.transport !== 'chrome_extension' &&
        char?.transport !== 'mac_ax',
    )
  const chromeConnected = Boolean(
    status?.extensionConnected || ['fixture', 'live_devtools', 'headless_snapshot'].includes(status?.relayMode ?? ''),
  )
  const focusUsesNative = characterUsesNative(focusSummary)
  const focusExplicitChrome = Boolean(nativeEngine && focusSummary?.transport === 'chrome_extension' && chromeConnected)
  const connected = focusUsesNative || chromeConnected
  const focusProvider = status?.providers.find((provider) => provider.id === focusSummary?.providerId)
  const focusNativeAuth = focusUsesNative && focusSummary ? status?.nativeAuth?.[focusSummary.providerId] : undefined
  const focusNativeUnauth = Boolean(
    focusNativeAuth &&
      (focusNativeAuth.authenticated === false ||
        focusNativeAuth.state === 'login_required' ||
        focusNativeAuth.state === 'unauthenticated' ||
        focusNativeAuth.state === 'challenge_required' ||
        focusNativeAuth.state === 'challenge_blocked'),
  )
  const requiresSignIn =
    !focusExplicitChrome &&
    (focusNativeUnauth ||
      focusProvider?.status === 'unauthenticated' ||
      focusProvider?.status === 'challenge_blocked')
  const focusProviderReady = Boolean(
    !requiresSignIn &&
      (focusUsesNative
        ? focusNativeAuth
          ? focusNativeAuth.authenticated === true
          : focusProvider?.status === 'ready'
        : chromeConnected && focusProvider?.status === 'ready'),
  )
  const focusCanConnect = focusUsesNative || chromeConnected || focusSummary?.providerId === 'fixture'
  const focusOptions = focusCanConnect && options?.id === focusId ? options : null

  const focusCachedOptions = useMemo(
    () => (focusSummary && focusCanConnect ? loadCachedProviderOptions(focusSummary.id) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focusSummary?.id, focusCanConnect, focusOptions?.updatedAt, cacheVersion],
  )
  const sharedProviderOptions = useMemo<CachedProviderOptions | null>(() => focusProvider?.toolsVerified ? {
    models: focusProvider.models ?? [],
    currentModel: focusProvider.currentModel ?? '',
    efforts: focusProvider.efforts ?? [],
    currentEffort: focusProvider.currentEffort || '',
    tools: focusProvider.tools,
    verified: true,
    updatedAt: 0,
  } : null, [focusProvider])
  const focusEffectiveOptions = focusOptions ?? focusCachedOptions ?? sharedProviderOptions
  const focusVerifiedTools = focusEffectiveOptions?.tools ?? (focusSummary?.providerId === 'fixture' ? focusProvider?.tools : undefined)
  const focusOptimisticModel = focusId ? optimisticModels[focusId] : undefined
  const focusDisplayModel = useMemo(() => {
    const effortNoiseRe =
      /^(?:instant|pro|extra\s+high|very\s+high|high|medium|low|light|standard|extended|minimal|max|fast\s+thinking|deep\s+thinking|standard\s+thinking|extended\s+thinking|thinking\s+time|reasoning\s+effort|thinking\s+effort|thinking\s+level|思考强度|思考时间|思考等级|推理强度|标准|轻度|极高|最高|高|中|低|即时|专业|切换到第\s*\d+\s*个|思考研究|千问Go!|AI生视频|PPT创作|AI生图|代码|翻译|AI写作|录音纪要|千问高考|音视频速读)$/i
    const clean = (v?: string) => (v && !effortNoiseRe.test(v.trim()) && !/^\d+$/.test(v.trim()) ? v.trim() : '')
    const raw =
      clean(focusOptimisticModel) ||
      clean(activeFocusChar?.model) ||
      clean(focusSummary?.model) ||
      clean(focusEffectiveOptions?.currentModel) ||
      ''
    const models = focusEffectiveOptions?.models ?? []
    const matchedId = resolveSelectedModelId(models, raw)
    return chatModelLabel(focusSummary?.providerId,(matchedId ? models.find((m) => m.id === matchedId)?.name : '') || raw)
  }, [
    focusOptimisticModel,
    focusSummary?.providerId,
    activeFocusChar?.model,
    focusSummary?.model,
    focusEffectiveOptions?.currentModel,
    focusEffectiveOptions?.models,
  ])

  const focusOptimisticEffort = focusId ? optimisticEfforts[focusId] : undefined
  const focusEfforts = useMemo(
    () =>
      (focusEffectiveOptions?.efforts ?? []).filter((e) => e?.name && !/^\d+$/.test(e.name.trim())),
    [focusEffectiveOptions?.efforts],
  )
  const focusDisplayEffort = useMemo(() => {
    const prof = focusSummary ? getProviderProfile(focusSummary.providerId) : undefined
    if (prof && !prof.supportsThinkingEffort && focusSummary?.providerId !== 'grok') {
      return ''
    }
    if (focusSummary?.providerId === 'gemini' && focusEffectiveOptions?.verified && !focusEfforts.length) {
      return focusEffectiveOptions.currentEffort || ''
    }
    const clean = (v?: string) => {
      const s = (v || '').trim()
      return s && !/^\d+$/.test(s) ? s : ''
    }
    return (
      clean(focusOptimisticEffort) ||
      clean(activeFocusChar?.effort) ||
      clean(focusSummary?.effort) ||
      clean(focusEffectiveOptions?.currentEffort) ||
      focusEfforts.find((e) => e.selected)?.name ||
      ''
    )
  }, [
    focusOptimisticEffort,
    focusSummary,
    focusEffectiveOptions?.verified,
    activeFocusChar?.effort,
    focusEffectiveOptions?.currentEffort,
    focusEfforts,
  ])

  const focusHasVerifiedScan = Boolean(
    focusOptions?.verified ||
      focusCachedOptions?.verified ||
      focusSummary?.providerId === 'fixture',
  )
  const focusPageError = focusProvider?.status === 'error'
  const focusIsReady =
    !focusPageError &&
    !requiresSignIn &&
    (focusUsesNative && focusNativeAuth
      ? focusNativeAuth.authenticated === true
      : focusHasVerifiedScan || focusProvider?.status === 'ready')

  const focusResolvedCapabilities = useMemo(
    () =>
      focusSummary
        ? resolveProviderCapabilities(
            focusSummary.providerId,
            activeFocusChar?.tools ?? focusSummary.tools,
            isZh,
            focusVerifiedTools,
          )
        : [],
    [focusSummary, activeFocusChar?.tools, isZh, focusVerifiedTools],
  )

  useEffect(() => {
    if (catalogReady) setFocusId((id) => (characters.some((character) => character.id === id) ? id : characters[0]?.id ?? null))
  }, [catalogReady, characters])

  const targetCharacterIds = useMemo(() => {
    if (currentGroup) {
      return currentGroup.sessions
        .filter((member) => currentGroup.memberIds.includes(member.characterId))
        .map((member) => member.sessionId)
    }
    if (viewMode === 'focus' || viewMode === 'webview') return focusId ? [focusId] : NO_TARGETS
    if (viewMode === 'group') return NO_TARGETS
    return selectedIds.filter((id) => characters.some((c) => c.id === id))
  }, [currentGroup, viewMode, focusId, selectedIds, characters])

  const watchedIds = useMemo(
    () => (currentGroup ? currentGroup.conversations.map((member) => member.id) : targetCharacterIds),
    [currentGroup, targetCharacterIds],
  )

  const runningCharacterIds = useMemo(
    () => new Set(Object.values(runs).flatMap((run) => run.targets)),
    [runs],
  )

  const pendingFor = (id: string) => {
    const pendingSubmission = Object.values(pendingSubmissions)
      .reverse()
      .find((pending) => id in pending.lastRoundIds)
    if (!pendingSubmission) return
    const character = detailsById[id]
    const roundId = pendingSubmission.roundIds?.[id]
    if (roundId) {
      return character?.rounds.some((round) => round.id === roundId) ? undefined : pendingSubmission.message
    }
    const latest = getLatestRound(character)
    const message = pendingSubmission.message
    if (
      latest &&
      latest.id !== pendingSubmission.lastRoundIds[id] &&
      latest.prompt === message.prompt &&
      latest.attachments.length === message.attachments.length &&
      latest.attachments.every((file, index) => file.id === message.attachments[index].id)
    ) {
      return
    }
    return message
  }

  useEffect(() => {
    setPendingSubmissions((prev) => {
      const remaining = Object.entries(prev).filter(
        ([, pending]) =>
          !pending.roundIds ||
          Object.entries(pending.roundIds).some(([id, roundId]) => !detailsById[id]?.rounds.some((round) => round.id === roundId)),
      )
      return remaining.length === Object.keys(prev).length ? prev : Object.fromEntries(remaining)
    })
  }, [detailsById, pendingSubmissions])

  useEffect(() => watch(active ? watchedIds : NO_TARGETS), [active, watchedIds, watch])

  // When Chrome reconnects while a character is already focused, trigger a passive follow
  // so Core pre-warms the minimized relay tab before the user hits Enter.
  const wasConnectedRef = useRef(connected)
  useEffect(() => {
    const prev = wasConnectedRef.current
    wasConnectedRef.current = connected
    if (!prev && connected && active && viewMode === 'focus' && focusId) {
      void loadCharacterDetail(focusId, true)
    }
  }, [active, connected, focusId, loadCharacterDetail, viewMode])

  useEffect(
    () =>
      api.onEvent((event) => {
        if (event.channel !== 'client:connected') return
        for (const { id } of Object.values(activeRuns.current)) {
          if (!id) continue
          void api
            .call<{ active: boolean; events: ChatsStreamEvent[] }>('chats.follow', { runId: id })
            .then((snapshot) => {
              if (!snapshot.active) {
                const last = snapshot.events.at(-1)
                finishRun(id, last?.event === 'complete' && last.failedCount === 0 && !last.aborted)
                void loadCharacters()
              }
            })
            .catch(() => {})
        }
      }),
    [finishRun, loadCharacters],
  )

  const clearButtonInsertedSlash = useCallback(() => {
    const key = slashInsertedByButtonRef.current
    if (!key) return
    slashInsertedByButtonRef.current = null
    setDrafts((prev) => {
      const curr = prev[key]
      if (!curr || curr.prompt !== '/') return prev
      return { ...prev, [key]: { ...curr, prompt: '' } }
    })
  }, [])

  const chooseMode = useCallback(
    (mode: 'grid' | 'focus' | 'webview') => {
      // Legacy Grid mode is superseded by the dedicated Board subpage on the left sidebar.
      const nextMode = mode === 'grid' ? 'focus' : mode
      setFindFor(undefined)
      setSlashForced(false)
      clearButtonInsertedSlash()
      setViewMode(nextMode)
    },
    [clearButtonInsertedSlash],
  )

  const openCharacter = useCallback((id: string) => {
    clearButtonInsertedSlash()
    setFocusId(id)
    setFindFor(undefined)
    setSlashForced(false)
    setViewMode('focus')
    setMobileDirectoryOpen(false)
    setActionError('')
    if (matchMedia('(pointer: fine)').matches) {
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
    }
  }, [clearButtonInsertedSlash])

  useEffect(() => {
    if (!active || !requestedChatId) return
    openCharacter(requestedChatId)
    onRequestedChatOpened?.()
  }, [active, openCharacter, onRequestedChatOpened, requestedChatId])

  const openGroup = useCallback((id: string) => {
    clearButtonInsertedSlash()
    setGroupId(id)
    setViewMode('group')
    setFindFor(undefined)
    setSlashForced(false)
    setMobileDirectoryOpen(false)
    setActionError('')
  }, [clearButtonInsertedSlash])

  const draftKey = currentGroup?.id ?? (viewMode === 'focus' ? focusId ?? 'empty' : 'grid')
  const currentOutbox = outboxes[draftKey]

  const scopedRun = runs[draftKey]
  const continuedRounds = targetCharacterIds.flatMap(characterId => {
    const round = getLatestRound(detailsById[characterId])
    return round?.status === 'streaming' ? [{ characterId, roundId: round.id }] : []
  })
  const sending = Boolean(scopedRun || continuedRounds.length)
  const stopping = Boolean(scopedRun?.stopRequested)
  const overlappingRun =
    !scopedRun && Object.values(runs).some((run) => run.targets.some((id) => targetCharacterIds.includes(id)))
  const { prompt, attachments, composerSelections = [], skills: draftSkills = [] } = drafts[draftKey] ?? EMPTY_DRAFT
  const hasImageDraft = attachments.some(file => file.isImage ?? Boolean(file.preview || /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name)))
  const imageAccountIds = hasImageDraft ? targetCharacterIds.flatMap(id => {
    const target = summaries.get(id)
    return target?.providerId === 'claude_code' && target.accountId ? [target.accountId] : []
  }) : []
  const needsAccounts = active && ((createOpen && newProvider === 'claude') || imageAccountIds.length > 0)
  const accountScope = JSON.stringify([...new Set(imageAccountIds)].sort())
  useEffect(() => {
    if (!needsAccounts) return
    let current = true
    setAccountsState('loading')
    void api.call<{ accounts: ClaudeAccount[] }>('chats.claude-accounts').then(({ accounts }) => {
      if (!current) return
      setClaudeAccounts(accounts)
      setAccountsState('ready')
    }).catch(() => { if (current) setAccountsState('error') })
    const refresh = () => setAccountRefresh(n => n + 1)
    window.addEventListener('focus', refresh)
    return () => { current = false; window.removeEventListener('focus',refresh) }
  }, [needsAccounts, accountScope, accountRefresh])
  const draftAccountNotices = accountsState === 'ready' ? claudeAccounts.filter(account =>
    imageAccountIds.includes(account.id) && claudeImageNotice(account.imageStatus,isZh)) : []
  const selectedAccountNotice = claudeImageNotice(claudeAccounts.find(account => account.id === claudeAccount)?.imageStatus,isZh)
  const needsRelay = targetCharacterIds.length
    ? targetCharacterIds.some((id) => {
        const recipient = summaries.get(id)
        if (recipient?.providerId === 'fixture') return false
        if (recipient?.transport === 'mac_ax') return !axReady
        if (characterUsesNative(recipient)) return false
        return !chromeConnected
      })
    : !connected

  const focusProviderProfile = focusSummary ? getProviderProfile(focusSummary.providerId) : undefined
  const focusShortLabel = focusProviderProfile ? getProviderShortLabel(focusProviderProfile, isZh) : 'AI'
  const gridSelectedProviders = useMemo(() => {
    if (viewMode !== 'grid') return []
    const ids = new Set<ChatProviderId>()
    for (const id of targetCharacterIds) {
      const prov = summaries.get(id)?.providerId
      if (prov) ids.add(prov)
    }
    return [...ids]
  }, [viewMode, targetCharacterIds, summaries])
  const focusDisplayName =
    focusSummary && focusProviderProfile && isZh && focusSummary.name === focusProviderProfile.shortLabel && focusProviderProfile.shortLabelZh
      ? focusProviderProfile.shortLabelZh
      : focusSummary?.name
  const slashCommands = useMemo(() => {
    const rawTools = activeFocusChar?.tools ?? focusSummary?.tools ?? []
    // For Grok, surface active Think / DeepSearch state in slash commands from effort as well as tools
    const effNorm = focusDisplayEffort.trim().toLowerCase().replace(/[\s-]+/g, '_')
    const effectiveTools =
      focusSummary?.providerId === 'grok'
        ? [
            ...rawTools.filter((t) => t !== 'think' && t !== 'deep_research'),
            ...(effNorm === 'think' || effNorm === 'high' ? ['think'] : []),
            ...(effNorm === 'deep_search' || effNorm === 'deepsearch' || effNorm === 'deeper_search' || effNorm === 'deepersearch'
              ? ['deep_research']
              : []),
          ]
        : rawTools
    return buildProviderSlashCommands(
      viewMode === 'focus' ? activeFocusChar?.providerId ?? focusSummary?.providerId : undefined,
      effectiveTools,
      isZh,
      focusVerifiedTools,
      Boolean(focusProviderProfile?.supportsThinkingEffort),
    )
  }, [
    viewMode,
    activeFocusChar?.providerId,
    activeFocusChar?.tools,
    focusSummary?.providerId,
    focusSummary?.tools,
    isZh,
    focusVerifiedTools,
    focusDisplayEffort,
    focusProviderProfile?.supportsThinkingEffort,
  ])
  const slashInput = viewMode !== 'group' && /^\/\S*$/.test(prompt) ? prompt.toLowerCase() : ''
  const slashQuery = slashInput.startsWith('/') ? slashInput.slice(1) : ''
  const slashMatches = useMemo(
    () => (slashInput ? slashCommands.filter((item) => item.cmd.startsWith(slashInput)) : slashForced ? slashCommands : []),
    [slashInput, slashForced, slashCommands],
  )

  const updateDraft = useCallback(
    (update: (draft: Draft) => Draft, key = draftKey) => {
      setDrafts((prev) => ({ ...prev, [key]: update(prev[key] ?? EMPTY_DRAFT) }))
    },
    [draftKey],
  )

  const nativeTarget =
    active && viewMode === 'focus' && !axSelected && focusSummary && focusProviderProfile?.supportsNativeMentions
      ? { id: focusSummary.id, binding: focusSummary.sessionUrl, command: 'chats.composer-options' as const }
      : undefined
  const composerName = currentGroup?.name ?? (viewMode === 'focus' ? focusDisplayName : undefined)
  const composerTitle = composerName
    ? (isZh ? `向 ${composerName} 提问…` : `Message ${composerName}…`)
    : (isZh ? '输入消息…' : 'Type a message…')
  const composerHint = viewMode === 'group'
    ? ''
    : isZh ? '（/ 指令 · @ 技能与应用）'
      : ' (/ commands · @ skills & apps)'
  const attachLocalSkillToDraft = useCallback(
    (skill: ChatSkill) => {
      const ref = skillToRef(skill)
      updateDraft((draft) => {
        const cur = draft.skills ?? []
        if (cur.some((s) => s.slug.toLowerCase() === ref.slug.toLowerCase())) return draft
        return { ...draft, skills: [...cur, ref].slice(0, 10) }
      })
    },
    [updateDraft],
  )
  const removeLocalSkillFromDraft = useCallback(
    (skill: ChatSkillRef) => {
      updateDraft((draft) => ({
        ...draft,
        skills: (draft.skills ?? []).filter((s) => s.slug.toLowerCase() !== skill.slug.toLowerCase()),
      }))
    },
    [updateDraft],
  )
  const nativePicker = useNativeComposerPicker({
    target: nativeTarget,
    input: composerRef,
    text: prompt,
    selections: composerSelections,
    update: (text, selections) => updateDraft((draft) => ({ ...draft, prompt: text, composerSelections: selections })),
    localSkills,
    selectedSkills: draftSkills,
    onPickSkill: attachLocalSkillToDraft,
    allowLocalAt: viewMode !== 'group' && !axSelected,
  })
  const nativeSlashChoices = useMemo<
    Array<{
      choice: ChatComposerChoice
      displayCmd: string
      displayDesc: string
      icon: string
    }>
  >(() => {
    if (!nativeTarget) return []
    const all = nativePicker.cachedFor('/')
    if (!all.length) return []
    const needle = slashQuery.toLowerCase()
    const builtInToolIds = new Set(slashCommands.map((c) => c.toolId).filter((id): id is string => Boolean(id)))
    const builtInCmds = new Set(slashCommands.map((c) => c.cmd.toLowerCase()))
    const seen = new Set<string>()
    const resolved: Array<{
      choice: ChatComposerChoice
      displayCmd: string
      displayDesc: string
      icon: string
    }> = []
    for (const item of all) {
      if (composerSelections.some((sel) => sel.label === item.label && sel.trigger === item.trigger)) continue
      const capId = matchCanonicalCapabilityId(item.label) ?? matchCanonicalCapabilityId(item.description || '')
      if (capId && builtInToolIds.has(capId)) continue
      const def = capId ? getCapabilityDef(capId) : undefined
      const displayCmd = def
        ? (def.slashCommand || `/${isZh ? def.labelZh : def.label}`)
        : item.label.startsWith('/')
          ? item.label
          : `/${item.label}`
      const displayDesc = def
        ? (isZh ? def.descriptionZh : def.description)
        : (item.description || '')
      const icon = def?.icon || (item.kind === 'app' ? 'plug' : item.kind === 'skill' ? 'layers' : 'tools')
      const dedupeKey = capId ? `cap:${capId}` : `raw:${displayCmd.toLowerCase()}`
      if (seen.has(dedupeKey) || builtInCmds.has(displayCmd.toLowerCase())) continue
      seen.add(dedupeKey)
      if (
        needle &&
        !displayCmd.toLowerCase().includes(needle) &&
        !displayDesc.toLowerCase().includes(needle) &&
        !item.label.toLowerCase().includes(needle) &&
        !(capId && capId.includes(needle))
      ) {
        continue
      }
      resolved.push({ choice: item, displayCmd, displayDesc, icon })
    }
    return resolved
  }, [nativeTarget, nativePicker, slashQuery, composerSelections, slashCommands, isZh])
  const showSlashPalette =
    !slashDismissed && (slashMatches.length > 0 || (Boolean(slashInput || slashForced) && nativeSlashChoices.length > 0))
  const showNativePicker =
    !showSlashPalette &&
    nativePicker.open &&
    nativePicker.trigger === '@'
  const unifiedSlashEntries = useMemo(
    () => [
      ...nativeSlashChoices.map((entry) => ({ kind: 'native' as const, entry })),
      ...slashMatches.map((item) => ({ kind: 'command' as const, item })),
    ],
    [nativeSlashChoices, slashMatches],
  )
  const activeUnifiedSlash = unifiedSlashEntries[slashIndex] ?? unifiedSlashEntries[0]
  const activeSlashId = activeUnifiedSlash
    ? activeUnifiedSlash.kind === 'native'
      ? `chats-command-native-${nativeSlashChoices.indexOf(activeUnifiedSlash.entry)}`
      : `chats-command-${activeUnifiedSlash.item.cmd.slice(1)}`
    : undefined
  useEffect(() => {
    if (showSlashPalette && activeSlashId) {
      document.getElementById(activeSlashId)?.scrollIntoView({ block: 'nearest' })
    }
  }, [activeSlashId, showSlashPalette])

  // Auto-load native Chrome `/` commands once when the user opens the `/` palette on a supported provider.
  useEffect(() => {
    if (!showSlashPalette || !nativeTarget || !connected) return
    const key = `${nativeTarget.id}:${nativeTarget.binding || ''}`
    if (nativePicker.cachedFor('/').length > 0 || autoFetchedSlashRef.current.has(key)) return
    autoFetchedSlashRef.current.add(key)
    void nativePicker.refreshTrigger('/')
  }, [showSlashPalette, nativeTarget, connected, nativePicker])

  useEffect(() => {
    if (!showSlashPalette && !slashForced) return
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as HTMLElement | null)?.closest('.chats-composer')) {
        setSlashForced(false)
        setSlashDismissed(true)
        clearButtonInsertedSlash()
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && showSlashPalette) {
        event.stopPropagation()
        setSlashForced(false)
        setSlashDismissed(true)
        slashInsertedByButtonRef.current = null
        if (prompt === '/') {
          updateDraft((draft) => (draft.prompt === '/' ? { ...draft, prompt: '' } : draft))
        }
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [showSlashPalette, slashForced, prompt, updateDraft, clearButtonInsertedSlash])

  const uploading = (uploads[draftKey] ?? 0) > 0
  const setPrompt = (value: string) => updateDraft((draft) => ({ ...draft, prompt: value }))
  useComposerHeight(composerRef, prompt, active, draftKey)

  const saveDrafts = useCallback(() => {
    const all = { ...latestDrafts.current }
    for (const [key, pending] of Object.entries(unconfirmedDrafts.current)) {
      all[key] = mergeDrafts(pending, all[key] ?? EMPTY_DRAFT)
    }
    const entries = Object.entries(all).filter(([, draft]) => draft.prompt || draft.attachments.length)
    try {
      if (entries.length) localStorage.setItem(draftStorageKey, JSON.stringify(Object.fromEntries(entries)))
      else localStorage.removeItem(draftStorageKey)
    } catch {
      // Keep in-memory drafts intact.
    }
  }, [draftStorageKey])

  useEffect(() => {
    const timer = window.setTimeout(saveDrafts, 200)
    return () => window.clearTimeout(timer)
  }, [drafts, runs, saveDrafts])

  useEffect(() => {
    window.addEventListener('pagehide', saveDrafts)
    return () => {
      window.removeEventListener('pagehide', saveDrafts)
      saveDrafts()
    }
  }, [saveDrafts])

  const focusProviderId = focusSummary?.providerId
  activeFocusIdRef.current = focusId
  const optionsMetaStateRef = useRef({
    focusHasVerifiedScan: false,
    needsEffortDiscovery: false,
    optionsOpen: false,
  })
  optionsMetaStateRef.current = {
    focusHasVerifiedScan,
    needsEffortDiscovery: Boolean(
      focusProviderProfile?.supportsThinkingEffort && focusEfforts.length === 0 && !focusDisplayEffort,
    ),
    optionsOpen,
  }

  const exploringNativeControls = optionsOpen || Boolean(viewMode === 'focus' && (slashInput || slashForced))
  // Native menu inspection can hold the current tab. Run it when a model or
  // tool control needs it, so opening a chat never queues the first message behind a scan.
  useEffect(() => {
    if (!active || !focusId || !focusCanConnect || axSelected || requiresSignIn ||
        !focusProviderId || isRetiredChatProvider(focusProviderId)) {
      setOptionsError(undefined)
      return
    }
    const forceRefresh = optionsRefreshTick > handledRefreshTick.current
    const { focusHasVerifiedScan: verifiedScan, needsEffortDiscovery } = optionsMetaStateRef.current
    if (
      !forceRefresh &&
      (!(exploringNativeControls || focusUsesNative) || autoFetchedMetaRef.current.has(focusId) || focusProviderId === 'fixture')
    ) {
      return
    }
    if (forceRefresh) handledRefreshTick.current = optionsRefreshTick
    const reads = readingOptionsRef.current
    if (reads.has(focusId)) return
    autoFetchedMetaRef.current.add(focusId)
    const targetId = focusId
    reads.add(targetId)
    setOptionsError(undefined)
    setLoadingOptionsFor(new Set(reads))
    void api
      .call<WebAiOptions>('chats.models', {
        characterId: targetId,
        refresh: forceRefresh || (exploringNativeControls && (needsEffortDiscovery || !verifiedScan)),
      })
      .then((res) => {
        const verified = res.toolsVerified !== false
        const next: CachedProviderOptions = {
          models: res.models ?? [],
          currentModel: res.currentModel ?? '',
          efforts: res.efforts ?? [],
          currentEffort: res.currentEffort ?? '',
          tools: res.tools ?? [],
          verified,
          updatedAt: Date.now(),
        }
        if (!verified || (!next.models.length && next.currentModel && getProviderProfile(focusProviderId).supportsModelSwitch)) {
          autoFetchedMetaRef.current.delete(targetId)
        }
        saveCachedProviderOptions(targetId, next)
        setCacheVersion((v) => v + 1)
        if (activeFocusIdRef.current === targetId) setOptions({ ...next, id: targetId })
      })
      .catch((cause) => {
        autoFetchedMetaRef.current.delete(targetId)
        if (activeFocusIdRef.current === targetId) {
          const msg = (cause as Error).message
          if (optionsMetaStateRef.current.optionsOpen || forceRefresh) {
            setOptionsError({ id: targetId, message: msg })
            setActionError(msg)
          }
          void onRefreshStatus()
        }
      })
      .finally(() => {
        reads.delete(targetId)
        setLoadingOptionsFor(new Set(reads))
      })
  }, [
    active,
    optionsOpen,
    focusId,
    focusProviderId,
    focusCanConnect,
    focusUsesNative,
    axSelected,
    requiresSignIn,
    viewMode,
    exploringNativeControls,
    optionsRefreshTick,
    onRefreshStatus,
  ])

  const loadChromeSessions = useCallback(async (prov: ChatProviderId, refresh = false) => {
    const request = ++chromeRequest.current
    setChromeLoading(true)
    setChromeError('')
    setActionError('')
    try {
      const res = await api
        .call<{
          sessions?: ChatChromeConversation[]
          conversations?: ChatChromeConversation[]
        }>('chats.remote-sessions', { providerId: prov, refresh })
        .catch(() =>
          api.call<{
            sessions?: ChatChromeConversation[]
            conversations?: ChatChromeConversation[]
          }>('chats.chrome-sessions', { providerId: prov, refresh }),
        )
      if (request === chromeRequest.current) {
        const list = res.conversations ?? res.sessions ?? []
        importSessionsCacheRef.current[prov] = list
        setChromeSessions(list)
        setChromeSessionsProvider(prov)
        setChromeError('')
      }
    } catch (cause) {
      const msg = (cause as Error).message
      if (request === chromeRequest.current) {
        setChromeError(msg)
        setActionError(msg)
      }
    } finally {
      if (request === chromeRequest.current) setChromeLoading(false)
    }
  }, [])

  // Load provider/character connectors (including Grok/Gemini djf-mac & djf-GPU) when focusing a character or auth recovers.
  useEffect(() => {
    if (!active || !focusId || !focusCanConnect || !focusProviderId || isRetiredChatProvider(focusProviderId)) return
    if (!['grok', 'gemini', 'chatgpt'].includes(focusProviderId)) return
    let stale = false
    void api
      .call<{ connectors?: ChatConnectorItem[] } | ChatConnectorItem[]>('chats.connectors', {
        characterId: focusId,
        providerId: focusProviderId,
      })
      .then((res) => {
        if (stale) return
        const items = Array.isArray(res) ? res : res?.connectors ?? []
        setConnectorsById((prev) => ({ ...prev, [focusId]: items }))
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [active, focusId, focusCanConnect, focusProviderId, requiresSignIn])

  const chromeProviderConnected =
    chromeProvider === 'fixture' ||
    (nativeEngine && isNativeCapableProvider(chromeProvider)) ||
    chromeConnected
  const importListActive = active && (sidebarTab === 'web' || (createOpen && createTab === 'import'))
  useEffect(() => {
    if (importListActive && chromeProviderConnected) {
      lastImportIndexRef.current = null
      const cached = importSessionsCacheRef.current[chromeProvider]
      if (cached && cached.length > 0) {
        setChromeSessions(cached)
        setChromeSessionsProvider(chromeProvider)
        setChromeError('')
        return
      }
      setChromeSessions([])
      setChromeSessionsProvider(chromeProvider)
      void loadChromeSessions(chromeProvider)
      return () => {
        chromeRequest.current++
      }
    }
  }, [importListActive, chromeProviderConnected, chromeProvider, loadChromeSessions])

  useEffect(() => {
    onCatalog([
      ...characters
        .filter((character) => !character.boardId)
        .map((character) => ({
          id: character.id,
          kind: 'web' as const,
          title: character.name,
          description: getProviderProfile(character.providerId).shortLabel,
          avatar: <WebAiProviderAvatar providerId={character.providerId} className="chats-character-avatar" />,
        })),
      ...groups.map((group) => ({
        id: group.id,
        kind: 'web' as const,
        title: group.name,
        description: isZh ? `AI 群组 · ${group.memberIds.length} 位成员` : `AI group · ${group.memberIds.length}`,
        avatar: (
          <span className="chats-category-group-av">
            <Icon name="organization" />
          </span>
        ),
      })),
    ])
  }, [characters, groups, isZh, onCatalog])

  const categoryId = category?.id
  useEffect(() => {
    if (categoryId) setSidebarTab('characters')
  }, [categoryId])

  const filteredCharacters = useMemo(() => {
    const q = search.trim().toLowerCase()
    const members = category ? new Set(category.members) : undefined
    return characters
      .filter((character) => {
        if (character.boardId && character.id !== focusId) return false
        const profile = getProviderProfile(character.providerId)
        return (
          (!members || members.has(character.id)) &&
          (!q ||
            character.name.toLowerCase().includes(q) ||
            character.providerId.toLowerCase().includes(q) ||
            profile.label.toLowerCase().includes(q) ||
            profile.shortLabel.toLowerCase().includes(q) ||
            (profile.shortLabelZh || '').toLowerCase().includes(q))
        )
      })
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
      .map((character) => ({
        ...character,
        ...(character.id === focusId ? { model: focusDisplayModel, effort: focusDisplayEffort } : {}),
        ...(optimisticModels[character.id] ? { model: optimisticModels[character.id] } : {}),
        ...(optimisticEfforts[character.id] ? { effort: optimisticEfforts[character.id] } : {}),
      }))
  }, [category, characters, focusId, focusDisplayModel, focusDisplayEffort, optimisticModels, optimisticEfforts, search])

  const visibleGroups = useMemo(
    () =>
      groups.filter(
        (group) =>
          (!category || category.members.includes(group.id)) &&
          group.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
      ),
    [category, groups, search],
  )

  const startCreate = useCallback(() => {
    setClaudeAccount('')
    setCreateTab('new')
    setImportLink('')
    setImportCustomName('')
    setImportSearch('')
    setImportSelected([])
    setImportProgress(null)
    setImportBatchError('')
    importSessionsCacheRef.current = {}
    lastImportIndexRef.current = null
    setCreateOpen(true)
  }, [])

  const startImportModal = useCallback(() => {
    if (focusProviderId && focusProviderId !== 'fixture' && !isRetiredChatProvider(focusProviderId)) {
      setChromeProvider(focusProviderId)
    }
    setCreateTab('import')
    setImportLink('')
    setImportCustomName('')
    setImportSearch('')
    setImportSelected([])
    setImportProgress(null)
    setImportBatchError('')
    importSessionsCacheRef.current = {}
    lastImportIndexRef.current = null
    setCreateOpen(true)
  }, [focusProviderId])

  const handleCreateCharacter = async (e: React.FormEvent) => {
    e.preventDefault()
    if (creating || accountUnavailable) return
    const profile = getProviderProfile(newProvider)
    const trimmed = newName.trim() || getProviderShortLabel(profile, isZh)
    setCreating(true)
    setActionError('')
    try {
      const created = await api.call<ChatCharacter>('chats.create', {
        name: trimmed,
        providerId: createProvider,
        color: profile.color,
        ...(createProvider === 'claude_code' ? { accountId: claudeAccount } : {}),
      })
      await loadCharacters()
      openCharacter(created.id)
      setNewName('')
      setCreateOpen(false)
    } catch (cause) {
      setActionError((cause as Error).message)
    } finally {
      setCreating(false)
    }
  }

  const handleRenameSubmit = useCallback(
    async (id: string) => {
      setRenamingId(null)
      const trimmed = renameDraft.trim()
      if (!trimmed || trimmed === characters.find((character) => character.id === id)?.name) return
      try {
        await api.call<ChatCharacter>('chats.update', { id, name: trimmed })
      } catch (cause) {
        setActionError((cause as Error).message)
      }
    },
    [characters, renameDraft],
  )

  const hasQueuedFor = (id: string) =>
    Object.values(outboxesRef.current).some((box) => box.messages.some((message) => message.targets.includes(id)))

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return
    const targetId = deleteTarget.id
    setDeleteTarget(null)
    if (hasQueuedFor(targetId)) {
      setActionError(isZh ? '请先处理该会话的待发送消息。' : 'Resolve the queued messages before deleting this chat.')
      return
    }
    try {
      await api.call('chats.delete', { id: targetId })
      setSelectedIds((prev) => prev.filter((id) => id !== targetId))
      setDrafts(({ [targetId]: _removed, ...rest }) => rest)
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleGroupDeleted = useCallback(
    async (deletedId: string) => {
      setGroupEditor((curr) => (curr && curr !== 'new' && curr.id === deletedId ? undefined : curr))
      updateOutbox(deletedId, () => ({ messages: [], paused: false }))
      setDrafts(({ [deletedId]: _removed, ...rest }) => rest)
      setBatchDrafts(({ [deletedId]: _removed, ...rest }) => rest)
      if (groupId === deletedId) {
        setGroupId(undefined)
        setViewMode('focus')
      }
      await loadCharacters()
    },
    [groupId, loadCharacters, updateOutbox],
  )

  const handleDeleteGroupConfirm = async () => {
    if (!deleteGroupTarget) return
    const target = deleteGroupTarget
    setDeleteGroupTarget(null)
    setActionError('')
    try {
      await api.call('chats.group-delete', { id: target.id })
      await handleGroupDeleted(target.id)
    } catch (cause) {
      setActionError((cause as Error).message)
    }
  }

  const handleFork = useCallback(
    async (id: string, roundId?: string) => {
      try {
        const forked = await api.call<ChatCharacter>('chats.fork', {
          id,
          ...(roundId ? { roundId } : {}),
        })
        openCharacter(forked.id)
        await loadCharacters()
      } catch (cause) {
        setActionError((cause as Error).message)
      }
    },
    [loadCharacters, openCharacter],
  )

  const changeCharacter = async (
    id: string,
    change: () => Promise<unknown>,
    onError?: (err: Error) => boolean,
    opts?: { allowDuringRun?: boolean },
  ) => {
    if (
      characterChange.current.has(id) ||
      (!opts?.allowDuringRun && Object.values(activeRuns.current).some((run) => run.targets.includes(id)))
    ) {
      return
    }
    characterChange.current.add(id)
    setChangingById((prev) => ({ ...prev, [id]: true }))
    setActionError('')
    try {
      await change()
      await loadCharacterDetail(id)
    } catch (cause) {
      const err = cause as Error
      if (!onError?.(err)) setActionError(err.message)
    } finally {
      characterChange.current.delete(id)
      setChangingById(({ [id]: _done, ...rest }) => rest)
    }
  }

  const handleNewChat = (id: string) => {
    if (hasQueuedFor(id)) {
      setActionError(isZh ? '请先处理该会话的待发送消息。' : 'Resolve the queued messages before starting a new chat.')
      return
    }
    return changeCharacter(
      id,
      async () => {
        await api.call('chats.new-chat', { id, keepHistory: true })
        setFreshContext(id)
      },
      undefined,
      { allowDuringRun: true },
    )
  }

  const handleModelChange = async (characterId: string, model: string) => {
    const seq = (modelSwitchSeqRef.current[characterId] ?? 0) + 1
    modelSwitchSeqRef.current[characterId] = seq
    const summary = summaries.get(characterId)
    // 0ms optimistic update: immediately highlight selected model & update pill without locking UI!
    setOptimisticModels((prev) => ({ ...prev, [characterId]: model }))
    setActionError('')
    setSwitchingModelById((prev) => ({ ...prev, [characterId]: true }))
    try {
      const res = await api.call<{
        currentModel?: string
        model?: string
        currentEffort?: string
        efforts?: ChatProviderEffortOption[]
      }>('chats.model-set', { characterId, model })
      if (seq !== modelSwitchSeqRef.current[characterId]) return
      const applied = res?.currentModel || res?.model || model
      setOptimisticModels((prev) => ({ ...prev, [characterId]: applied }))
      setOptions((prev) => {
        const cached = summary ? loadCachedProviderOptions(characterId) : null
        const providerMeta = summary ? status?.providers.find((p) => p.id === summary.providerId) : undefined
        const samePrev = prev && prev.id === characterId ? prev : null
        const baseModels =
          (samePrev?.models?.length ? samePrev.models : undefined) ??
          (cached?.models?.length ? cached.models : undefined) ??
          providerMeta?.models ??
          []
        const hasExplicitEfforts = Array.isArray(res?.efforts)
        const baseEfforts = hasExplicitEfforts
          ? res!.efforts!
          : (samePrev?.efforts?.length ? samePrev.efforts : undefined) ??
            (cached?.efforts?.length ? cached.efforts : undefined) ??
            providerMeta?.efforts ??
            []
        const baseTools =
          (samePrev?.tools?.length ? samePrev.tools : undefined) ??
          (cached?.tools?.length ? cached.tools : undefined) ??
          providerMeta?.tools ??
          []
        const projected = projectSelectedModels(baseModels, applied)
        const updated: CachedProviderOptions = {
          models: projected.models,
          currentModel: projected.resolvedModelName || applied,
          efforts: baseEfforts,
          currentEffort: hasExplicitEfforts
            ? res?.currentEffort || ''
            : res?.currentEffort ||
              samePrev?.currentEffort ||
              cached?.currentEffort ||
              providerMeta?.currentEffort ||
              '',
          tools: baseTools,
          verified: true,
          updatedAt: Date.now(),
        }
        if (summary) {
          saveCachedProviderOptions(characterId, updated)
          setCacheVersion((v) => v + 1)
        }
        return { ...updated, id: characterId }
      })
      await loadCharacterDetail(characterId)
      if (seq === modelSwitchSeqRef.current[characterId]) {
        setOptimisticModels(({ [characterId]: _done, ...rest }) => rest)
      }
    } catch (cause) {
      if (seq === modelSwitchSeqRef.current[characterId]) {
        setOptimisticModels(({ [characterId]: _reverted, ...rest }) => rest)
        setActionError((cause as Error).message)
      }
    } finally {
      if (seq === modelSwitchSeqRef.current[characterId]) {
        setSwitchingModelById(({ [characterId]: _done, ...rest }) => rest)
      }
    }
  }

  const handleEffortChange = async (characterId: string, effort: string) => {
    const seq = (effortSwitchSeqRef.current[characterId] ?? 0) + 1
    effortSwitchSeqRef.current[characterId] = seq
    const summary = summaries.get(characterId)
    setOptimisticEfforts((prev) => ({ ...prev, [characterId]: effort }))
    setActionError('')
    setSwitchingEffortById((prev) => ({ ...prev, [characterId]: true }))
    try {
      const res = await api.call<{
        currentEffort?: string
        effort?: string
        efforts?: ChatProviderEffortOption[]
      }>('chats.effort-set', { characterId, effort })
      if (seq !== effortSwitchSeqRef.current[characterId]) return
      const applied = res?.currentEffort || res?.effort || effort
      // For Grok, clear any stale conflicting think/deep_research tool flags so modes stay strictly mutually exclusive.
      if (summary?.providerId === 'grok') {
        const currentTools = detailsById[characterId]?.tools ?? summary.tools ?? []
        const appliedNorm = applied.trim().toLowerCase().replace(/[\s-]+/g, '_')
        const staleTools: string[] = []
        if (currentTools.includes('think') && appliedNorm !== 'think') staleTools.push('think')
        if (
          currentTools.includes('deep_research') &&
          appliedNorm !== 'deep_search' &&
          appliedNorm !== 'deepsearch' &&
          appliedNorm !== 'deeper_search' &&
          appliedNorm !== 'deepersearch'
        ) {
          staleTools.push('deep_research')
        }
        for (const staleTool of staleTools) {
          await api.call('chats.tool-toggle', { characterId, tool: staleTool, enabled: false }).catch(() => {})
        }
      }
      setOptimisticEfforts((prev) => ({ ...prev, [characterId]: applied }))
      setOptions((prev) => {
        const cached = summary ? loadCachedProviderOptions(characterId) : null
        const providerMeta = summary ? status?.providers.find((p) => p.id === summary.providerId) : undefined
        const samePrev = prev && prev.id === characterId ? prev : null
        const sourceEfforts =
          (res?.efforts?.length ? res.efforts : undefined) ??
          (samePrev?.efforts?.length ? samePrev.efforts : undefined) ??
          (cached?.efforts?.length ? cached.efforts : undefined) ??
          providerMeta?.efforts ??
          []
        const nextEfforts = sourceEfforts.map((item) => ({
          ...item,
          selected: item.name.toLowerCase() === applied.toLowerCase(),
        }))
        const updated: CachedProviderOptions = {
          models:
            (samePrev?.models?.length ? samePrev.models : undefined) ??
            (cached?.models?.length ? cached.models : undefined) ??
            providerMeta?.models ??
            [],
          currentModel:
            samePrev?.currentModel ||
            cached?.currentModel ||
            providerMeta?.currentModel ||
            summary?.model ||
            '',
          tools:
            (samePrev?.tools?.length ? samePrev.tools : undefined) ??
            (cached?.tools?.length ? cached.tools : undefined) ??
            providerMeta?.tools ??
            [],
          verified: samePrev?.verified ?? cached?.verified ?? providerMeta?.toolsVerified ?? true,
          currentEffort: applied,
          efforts: nextEfforts,
          updatedAt: Date.now(),
        }
        if (summary) {
          saveCachedProviderOptions(characterId, updated)
          setCacheVersion((v) => v + 1)
        }
        return { ...updated, id: characterId }
      })
      await loadCharacterDetail(characterId)
      if (seq === effortSwitchSeqRef.current[characterId]) {
        setOptimisticEfforts(({ [characterId]: _done, ...rest }) => rest)
      }
    } catch (cause) {
      if (seq === effortSwitchSeqRef.current[characterId]) {
        setOptimisticEfforts(({ [characterId]: _reverted, ...rest }) => rest)
        setActionError((cause as Error).message)
      }
    } finally {
      if (seq === effortSwitchSeqRef.current[characterId]) {
        setSwitchingEffortById(({ [characterId]: _done, ...rest }) => rest)
      }
    }
  }

  const handleModeSet = async (characterId: string, mode: string) => {
    await changeCharacter(characterId, async () => {
      await api.call('chats.mode-set', { characterId, mode })
    })
  }

  const handleConnectorToggle = async (characterId: string, connector: string) => {
    const current = detailsById[characterId]?.connectors ?? summaries.get(characterId)?.connectors ?? []
    const enabled = !current.some((c) => c.toLowerCase().replace(/[-_]/g, '') === connector.toLowerCase().replace(/[-_]/g, ''))
    setPendingConnectorById((prev) => ({ ...prev, [characterId]: connector }))
    try {
      await changeCharacter(characterId, async () => {
        const res = await api.call<{ connectors?: (ChatConnectorItem | string)[] }>('chats.connector-toggle', {
          characterId,
          connector,
          enabled,
        })
        if (Array.isArray(res?.connectors)) {
          const items = res.connectors
          if (items.length > 0 && typeof items[0] === 'object' && items[0] !== null) {
            setConnectorsById((prev) => ({
              ...prev,
              [characterId]: items.filter((x): x is ChatConnectorItem => Boolean(x && typeof x === 'object')),
            }))
          } else {
            const activeSet = new Set(
              items
                .filter((x): x is string => typeof x === 'string')
                .map((x) => x.toLowerCase().replace(/[-_\s]+/g, '')),
            )
            setConnectorsById((prev) => ({
              ...prev,
              [characterId]: (prev[characterId] ?? []).map((item) => ({
                ...item,
                enabled: activeSet.has((item.id || item.name).toLowerCase().replace(/[-_\s]+/g, '')),
              })),
            }))
          }
        }
      })
    } finally {
      setPendingConnectorById((curr) => {
        if (curr[characterId] !== connector) return curr
        const { [characterId]: _done, ...rest } = curr
        return rest
      })
    }
  }

  const handlePinToggle = useCallback(
    async (characterId: string, pinned: boolean) => {
      try {
        await api.call('chats.pin', { id: characterId, pinned })
        await loadCharacters()
      } catch (cause) {
        setActionError((cause as Error).message)
      }
    },
    [loadCharacters],
  )

  const handleRegenerate = useCallback(
    async (characterId: string, roundId: string) => {
      if (sending || overlappingRun) return
      setActionError('')
      followLatest((v) => v + 1)
      try {
        await api.call('chats.regenerate', { id: characterId, roundId, async: true })
        void loadCharacterDetail(characterId, true)
      } catch (cause) {
        setActionError((cause as Error).message)
      }
    },
    [loadCharacterDetail, overlappingRun, sending],
  )

  const handleEditRound = useCallback(
    async (characterId: string, roundId: string, nextPrompt: string) => {
      if (sending || overlappingRun) return
      setActionError('')
      followLatest((v) => v + 1)
      try {
        await api.call('chats.round-edit', { id: characterId, roundId, prompt: nextPrompt, async: true })
        void loadCharacterDetail(characterId, true)
      } catch (cause) {
        setActionError((cause as Error).message)
      }
    },
    [loadCharacterDetail, overlappingRun, sending],
  )

  const handleQuoteText = useCallback(
    (quoted: string) => {
      const blockquote = quoted
        .trim()
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
      updateDraft((draft) => ({
        ...draft,
        prompt: draft.prompt.trim() ? `${draft.prompt}\n\n${blockquote}\n\n` : `${blockquote}\n\n`,
      }))
      requestAnimationFrame(() => {
        const el = composerRef.current
        if (!el) return
        el.focus({ preventScroll: true })
        const end = el.value.length
        el.setSelectionRange(end, end)
      })
    },
    [updateDraft],
  )

  const handleOpenAuth = useCallback(
    (providerId: ChatProviderId, url?: string) => {
      setActionError('')
      if (nativeEngine) {
        void api
          .call('chats.auth-open', { providerId, ...(url ? { url } : {}) })
          .then(() => void onRefreshStatus())
          .catch((cause) => setActionError((cause as Error).message))
      } else if (url) {
        void api.openExternal(url).catch((cause) => setActionError((cause as Error).message))
      }
    },
    [nativeEngine, onRefreshStatus],
  )

  const handleOpenAuthWebView = useCallback(
    (characterId: string, providerId: ChatProviderId, url?: string) => {
      setActionError('')
      if (nativeEngine && api.mode !== 'web' && isNativeCapableProvider(providerId)) {
        setFocusId(characterId)
        chooseMode('webview')
        return
      }
      handleOpenAuth(providerId, url)
    },
    [nativeEngine, chooseMode, handleOpenAuth],
  )

  const handleToolToggle = async (characterId: string, toolId: string) => {
    const currentTools = detailsById[characterId]?.tools ?? summaries.get(characterId)?.tools ?? []
    const enabled = !currentTools.includes(toolId)
    const summary = summaries.get(characterId)
    setPendingToolById((prev) => ({ ...prev, [characterId]: toolId }))
    try {
      await changeCharacter(
        characterId,
        async () => {
          const res = await api.call<{ tools?: ChatToolState[]; currentModel?: string }>('chats.tool-toggle', {
            characterId,
            tool: toolId,
            enabled,
          })
          if (res?.tools && summary) {
            setOptions((prev) => {
              const cached = loadCachedProviderOptions(characterId)
              const providerMeta = status?.providers.find((p) => p.id === summary.providerId)
              const samePrev = prev && prev.id === characterId ? prev : null
              const base: CachedProviderOptions = {
                models:
                  (samePrev?.models?.length ? samePrev.models : undefined) ??
                  (cached?.models?.length ? cached.models : undefined) ??
                  providerMeta?.models ??
                  [],
                currentModel:
                  res.currentModel ||
                  samePrev?.currentModel ||
                  cached?.currentModel ||
                  providerMeta?.currentModel ||
                  summary.model ||
                  '',
                efforts:
                  (samePrev?.efforts?.length ? samePrev.efforts : undefined) ??
                  (cached?.efforts?.length ? cached.efforts : undefined) ??
                  providerMeta?.efforts ??
                  [],
                currentEffort:
                  samePrev?.currentEffort ||
                  cached?.currentEffort ||
                  providerMeta?.currentEffort ||
                  summary.effort ||
                  '',
                tools: (samePrev ?? cached)?.verified
                  ? (samePrev ?? cached)!.tools.map(tool => res.tools!.find(item => item.id === tool.id) ?? tool)
                  : res.tools!,
                verified: true,
                updatedAt: Date.now(),
              }
              saveCachedProviderOptions(characterId, base)
              setCacheVersion((v) => v + 1)
              return { ...base, id: characterId }
            })
          }
        },
        (err) => {
          // If the live page no longer exposes this tool, immediately prune it from UI & cache!
          if (summary && /当前未找到功能/.test(err.message)) {
            pruneCachedProviderTool(characterId, toolId)
            setOptions((prev) =>
              prev && prev.id === characterId
                ? { ...prev, tools: prev.tools.filter((t) => t.id !== toolId), updatedAt: Date.now() }
                : prev,
            )
            setCacheVersion((v) => v + 1)
            void onRefreshStatus()
            const def = getCapabilityDef(toolId)
            const capName = def ? (isZh ? def.labelZh : def.label) : toolId
            const providerLabel = getProviderProfile(summary.providerId).shortLabel
            setActionError(
              isZh
                ? `${providerLabel} 当前网页未提供「${capName}」，已自动隐藏该开关。`
                : `${providerLabel} does not currently offer "${capName}" on this page — removed from controls.`,
            )
            return true
          }
          return false
        },
      )
    } finally {
      setPendingToolById((curr) => {
        if (curr[characterId] !== toolId) return curr
        const { [characterId]: _done, ...rest } = curr
        return rest
      })
    }
  }

  const handleStageFiles = async (files: FileList | File[]) => {
    const key = draftKey
    const batch = Array.from(files)
    const changeCount = (count: number) => {
      const next = (uploadCounts.current[key] ?? 0) + count
      uploadCounts.current[key] = next
      setUploads((prev) => ({ ...prev, [key]: next }))
    }
    setActionError('')
    changeCount(batch.length)
    try {
      for (const file of batch) {
        try {
          const { id, name, isImage, preview: stagedPreview } = await stageComposerFile(file)
          const imageFlag = Boolean(isImage || isImageFile(file))
          const preview = stagedPreview || (imageFlag ? await readImageDataUrlFallback(file) : undefined)
          const attachment = { id, name, isImage: imageFlag, preview, size: file.size }
          updateDraft((draft) => ({ ...draft, attachments: [...draft.attachments, attachment] }), key)
        } catch (cause) {
          setActionError(`${file.name}: ${(cause as Error).message}`)
        }
      }
    } finally {
      changeCount(-batch.length)
    }
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const data = e.clipboardData
    const files = pastedFiles(data)
    const hasImage = files.some(isImageFile)
    if (axSelected) {
      if (hasImage || files.length > 0) {
        e.preventDefault()
        emitAmbientFeedback({
          icon: 'warning',
          tone: 'error',
          label: isZh
            ? 'Mac 无障碍模式仅支持纯文字，请切换至 Chrome 扩展以粘贴图片'
            : 'Mac AX mode is text-only. Switch to Chrome extension to paste images.',
        })
      }
      return
    }
    if (files.length > 0) {
      // Always preventDefault when pasting images (even if macOS Finder also sets text/plain to the filename!).
      if (hasImage || !data.getData('text/plain')) e.preventDefault()
      void handleStageFiles(files)
      return
    }
    // Fallback to native Electron clipboard image / Finder image file URL when DOM clipboard has no file
    const plain = data.getData('text/plain')
    if (!plain) {
      void readNativeClipboardImage().then((nativeImg) => {
        if (nativeImg) void handleStageFiles([nativeImg])
      })
    }
  }

  const copyReply = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text)
        emitAmbientFeedback({ icon: 'check', tone: 'success', label: isZh ? '已复制' : 'Copied to clipboard' })
      } catch {
        emitAmbientFeedback({ icon: 'warning', tone: 'error', label: isZh ? '复制失败' : 'Could not copy' })
      }
    },
    [isZh],
  )

  const handleCopyAll = () => {
    const parts: string[] = []
    for (const id of targetCharacterIds) {
      const char = detailsById[id]
      const text = char?.rounds
        .slice()
        .reverse()
        .map((round) => (round.status === 'streaming' ? replies.read(round.id) : undefined) ?? round.assistantText)
        .find(Boolean)
      if (char && text) {
        parts.push(viewMode === 'focus' ? text : `## ${char.name} (${char.providerId})\n\n${text}`)
      }
    }
    if (parts.length > 0) {
      void copyReply(parts.join('\n\n---\n\n'))
    }
  }

  const stopAcceptedRun = async (run: WebAiRun) => {
    try {
      await api.call('chats.stop', { runId: run.id })
    } catch (cause) {
      if (activeRuns.current[run.key] !== run) return
      run.stopRequested = false
      setActionError((cause as Error).message)
      setRuns({ ...activeRuns.current })
    }
  }

  const handleStop = async () => {
    const run = activeRuns.current[draftKey]
    if (!run) {
      updateOutbox(draftKey, box => box.messages.length ? { ...box, paused: true } : box)
      try {
        await Promise.all(continuedRounds.map(async ({ characterId, roundId }) => {
          const snapshot = await api.call<{ active: boolean; events: ChatsStreamEvent[] }>('chats.follow', { characterId })
          const event = snapshot.events.find(item => item.event !== 'complete' && item.roundId === roundId)
          if (snapshot.active && event) await api.call('chats.stop', { characterId, runId: event.runId })
        }))
      } catch (cause) {
        setActionError((cause as Error).message)
      }
      return
    }
    if (run.stopRequested) return
    run.stopRequested = true
    updateOutbox(run.key, (box) => (box.messages.length ? { ...box, paused: true } : box))
    setRuns({ ...activeRuns.current })
    if (run.id) await stopAcceptedRun(run)
  }

  const syncChrome = useCallback(async (allProviders = false) => {
    if (syncing) return
    setSyncing(true)
    setActionError('')
    try {
      if (connected || nativeEngine) await api.call('chats.sync', !allProviders && focusSummary ? { providerId: focusSummary.providerId } : {})
      else if (!(await api.call<{ connected: boolean }>('chats.connect')).connected) setSetupOpen(true)
      await onRefreshStatus()
    } catch (cause) {
      setActionError((cause as Error).message)
    } finally {
      setSyncing(false)
    }
  }, [connected, focusSummary, nativeEngine, onRefreshStatus, syncing])

  const executeSlashCommand = async (cmd: string) => {
    slashInsertedByButtonRef.current = null
    setSlashForced(false)
    setSlashDismissed(false)
    if (prompt.trim().startsWith('/')) setPrompt('')
    if (cmd === '/focus') {
      setViewMode('focus')
    } else if (cmd === '/copy-all') {
      handleCopyAll()
    } else if (cmd === '/stop') {
      await handleStop()
    } else if (cmd === '/sync') {
      await syncChrome()
    } else if (cmd === '/new' && focusId) {
      await handleNewChat(focusId)
    } else if (cmd === '/fork' && focusId) {
      await handleFork(focusId)
    } else if (cmd === '/think' && focusId) {
      if (focusSummary?.providerId === 'grok') {
        const cur = focusDisplayEffort.trim().toLowerCase().replace(/[\s-]+/g, '_')
        await handleEffortChange(focusId, cur === 'think' ? 'Auto' : 'Think')
      } else {
        await handleToolToggle(focusId, 'think')
      }
    } else if (cmd === '/search' && focusId) {
      await handleToolToggle(focusId, 'web_search')
    } else if (cmd === '/research' && focusId) {
      if (focusSummary?.providerId === 'grok') {
        const cur = focusDisplayEffort.trim().toLowerCase().replace(/[\s-]+/g, '_')
        const isDeep = cur === 'deep_search' || cur === 'deepsearch' || cur === 'deeper_search' || cur === 'deepersearch'
        await handleEffortChange(focusId, isDeep ? 'Auto' : 'DeepSearch')
      } else {
        await handleToolToggle(focusId, 'deep_research')
      }
    } else if (cmd === '/task' && focusId) {
      const isTaskActive =
        (activeFocusChar?.providerMode ?? focusSummary?.providerMode) === 'task' ||
        (activeFocusChar?.tools ?? focusSummary?.tools ?? []).includes('task')
      await handleModeSet(focusId, isTaskActive ? 'default' : 'task')
    } else if (cmd === '/temp' && focusId) {
      await handleToolToggle(focusId, 'temp_chat')
    } else if (cmd === '/connectors' && focusId) {
      setViewMode('focus')
      setOptionsFor(null)
      requestAnimationFrame(() => {
        const btn =
          document.querySelector<HTMLButtonElement>('[data-chats-connectors-trigger="true"]') ??
          document.querySelector<HTMLButtonElement>('[data-chats-tools-trigger="true"]')
        if (btn) btn.click()
      })
    } else if (cmd === '/word' && focusId) {
      await handleToolToggle(focusId, 'docx')
    } else if (cmd === '/excel' && focusId) {
      await handleToolToggle(focusId, 'xlsx')
    } else if (cmd === '/ppt' && focusId) {
      await handleToolToggle(focusId, 'pptx')
    } else if (cmd === '/image' && focusId) {
      await handleToolToggle(focusId, 'image')
    } else if (cmd === '/video' && focusId) {
      await handleToolToggle(focusId, 'video')
    } else if (cmd === '/canvas' && focusId) {
      await handleToolToggle(focusId, 'canvas')
    } else if (cmd === '/study' && focusId) {
      await handleToolToggle(focusId, 'study')
    } else if (cmd === '/code' && focusId) {
      await handleToolToggle(focusId, 'code')
    } else if (cmd === '/clear') {
      updateDraft(() => EMPTY_DRAFT)
    } else if (cmd === '/effort') {
      setViewMode('focus')
      setOptionsFor(null)
      requestAnimationFrame(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-chats-effort-trigger="true"]')
        if (btn) btn.click()
        else if (focusId) setOptionsFor(focusId)
      })
    } else if (cmd === '/model') {
      setViewMode('focus')
      setOptionsFor(focusId ?? null)
    }
  }

  const pickNativeSlashChoice = (choice: ChatComposerChoice) => {
    slashInsertedByButtonRef.current = null
    setSlashForced(false)
    setSlashDismissed(false)
    setSlashIndex(0)
    // Remove leading slash command filter text and attach the native choice as a selection chip.
    const nextPrompt = /^\/\S*$/.test(prompt) ? '' : prompt
    const nextSelections = [...composerSelections.filter((s) => !(s.trigger === choice.trigger && s.label === choice.label)), choice].slice(0, 6)
    updateDraft((draft) => ({ ...draft, prompt: nextPrompt, composerSelections: nextSelections }))
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
  }

  const focusPendingToolId = focusId ? (pendingToolById[focusId] ?? null) : null
  const focusSwitchingModel = Boolean(focusId && switchingModelById[focusId])
  const focusSwitchingEffort = Boolean(focusId && switchingEffortById[focusId])
  const focusChanging = Boolean(focusId && changingById[focusId])
  const targetBusyControl = targetCharacterIds.some((id) =>
    Boolean(switchingModelById[id] || switchingEffortById[id] || pendingToolById[id]),
  )

  const hasRetiredTarget = targetCharacterIds.some(id => {
    const provider = summaries.get(id)?.providerId
    return provider && isRetiredChatProvider(provider)
  })
  const focusRetired = Boolean(viewMode === 'focus' && focusSummary && isRetiredChatProvider(focusSummary.providerId))

  const canQueue =
    targetCharacterIds.length > 0 &&
    !targetBusyControl &&
    !hasRetiredTarget &&
    !needsRelay &&
    (axSelected ? !attachments.length && !composerSelections.length : viewMode !== 'focus' || !requiresSignIn)
  const willQueue = sending || overlappingRun || Boolean(currentOutbox?.messages.length)

  const dispatchMessage = async (key: string, message: OutboxMessage, direct = false) => {
    const { id, targets, prompt: outgoing, attachments: msgAttachments, composerSelections: msgSelections, skills: msgSkills, groupRevision } = message
    const run: WebAiRun = { key, targets, completed: new Map() }
    activeRuns.current[key] = run
    unconfirmedDrafts.current[key] = { prompt: outgoing, attachments: msgAttachments, composerSelections: msgSelections, skills: msgSkills }
    if (!direct) {
      updateOutbox(key, (box) => ({ ...box, messages: box.messages.filter((entry) => entry.id !== id) }))
    }
    saveDrafts()
    setPendingSubmissions((prev) => ({
      ...prev,
      [key]: {
        message,
        lastRoundIds: Object.fromEntries(targets.map((target) => [target, getLatestRound(detailsById[target])?.id])),
      },
    }))
    setRuns({ ...activeRuns.current })
    setFreshContext((current) => (current && targets.includes(current) ? null : current))
    try {
      const { runId, roundIds } = await api.call<{ runId: string; roundIds: Record<string, string> }>(
        groupRevision === undefined ? 'chats.send' : 'chats.group-send',
        {
          ...(groupRevision === undefined
            ? {
                characterIds: targets,
                ...(msgSelections?.length ? { composerSelections: msgSelections } : {}),
                ...(msgSkills?.length ? { skillIds: msgSkills.map((s) => s.id) } : {}),
              }
            : { id: key, expectedRevision: groupRevision }),
          prompt: outgoing,
          ...(msgAttachments.length ? { attachments: msgAttachments.map((attachment) => attachment.id) } : {}),
          async: true,
        },
      )
      delete unconfirmedDrafts.current[key]
      saveDrafts()
      // The event stream may already have removed the pending bubble before this acknowledgement.
      setPendingSubmissions((prev) => prev[key] ? { ...prev, [key]: { ...prev[key], roundIds } } : prev)
      run.id = runId
      const completed = run.completed.get(runId)
      if (completed !== undefined) finishRun(runId, completed)
      else {
        setRuns({ ...activeRuns.current })
        if (run.stopRequested) void stopAcceptedRun(run)
      }
      run.completed.clear()
    } catch (cause) {
      delete activeRuns.current[key]
      delete unconfirmedDrafts.current[key]
      const errMessage = (cause as Error).message
      if (direct) {
        // Restore rejected direct send straight back to the editable composer so nothing is lost.
        setDrafts((prev) => ({
          ...prev,
          [key]: mergeDrafts({ prompt: outgoing, attachments: msgAttachments, composerSelections: msgSelections, skills: msgSkills }, prev[key] ?? EMPTY_DRAFT),
        }))
        setActionError(errMessage)
      } else {
        updateOutbox(key, (box) => ({
          messages: [message, ...box.messages],
          paused: true,
          error: errMessage,
        }))
      }
      saveDrafts()
      setPendingSubmissions(({ [key]: _failed, ...others }) => others)
      setRuns({ ...activeRuns.current })
    }
  }

  const enqueueMessages = (messages: Draft[]) => {
    const items = messages.map(
      (message): OutboxMessage => ({
        ...message,
        id: crypto.randomUUID(),
        queuedAt: performance.timeOrigin + performance.now(),
        targets: targetCharacterIds,
        ...(currentGroup ? { groupRevision: currentGroup.revision } : {}),
      }),
    )
    updateOutbox(draftKey, (box) => ({ ...box, messages: [...box.messages, ...items] }))
    setActionError('')
  }

  const handleSend = async (fromKeyboard = false) => {
    if (showNativePicker && (nativePicker.selectedSkill || nativePicker.selected)) {
      if (nativePicker.selectedSkill) nativePicker.pickSkill(nativePicker.selectedSkill)
      else if (nativePicker.selected) nativePicker.pick(nativePicker.selected)
      return
    }
    const trimmed = prompt.trim()
    const exactCommand = viewMode !== 'group' ? slashCommands.find((item) => item.cmd === trimmed.toLowerCase()) : undefined
    if (activeUnifiedSlash && slashDismissed && !exactCommand) return
    if (showSlashPalette && activeUnifiedSlash) {
      setSlashIndex(0)
      if (activeUnifiedSlash.kind === 'native') {
        pickNativeSlashChoice(activeUnifiedSlash.entry.choice)
      } else {
        await executeSlashCommand(activeUnifiedSlash.item.cmd)
      }
      return
    }
    if (exactCommand) {
      setSlashIndex(0)
      await executeSlashCommand(exactCommand.cmd)
      return
    }
    if (
      composing.current ||
      uploadCounts.current[draftKey] ||
      (!trimmed && !attachments.length) ||
      !targetCharacterIds.length
    ) {
      return
    }
    if (needsRelay) {
      if (axSelected) setTransportPanel(true)
      else setSetupOpen(true)
      return
    }
    if (!canQueue) {
      const reason = hasRetiredTarget
        ? (isZh ? '该厂商已停用，可继续查看历史消息' : 'This provider is retired. Its conversations remain available.')
        : targetBusyControl
        ? (isZh ? '正在切换模型或能力，请稍候片刻再发送' : 'Switching model or capability — please wait a moment')
        : axSelected && (attachments.length || composerSelections.length)
          ? (isZh ? 'Mac 无障碍模式仅支持纯文字，请移除附件或切换至 Chrome 扩展' : 'Mac AX mode is text-only. Remove attachments or switch to Chrome.')
          : viewMode === 'focus' && requiresSignIn
            ? focusUsesNative
              ? (isZh ? `请先在应用内登录 ${focusProviderProfile?.shortLabel ?? '该平台'}` : `Sign in to ${focusProviderProfile?.shortLabel ?? 'provider'} in Aexus Bot first`)
              : (isZh ? `请先在 Chrome 中登录 ${focusProviderProfile?.shortLabel ?? '该平台'}` : `Sign in to ${focusProviderProfile?.shortLabel ?? 'provider'} in Chrome first`)
            : (isZh ? '当前会话暂不可发送，请检查连接状态' : 'Cannot send right now — check connection status')
      emitAmbientFeedback({ icon: 'warning', tone: 'error', label: reason })
      setActionError(reason)
      return
    }
    // While streaming, Enter smoothly enqueues into the Outbox queue instead of silently doing nothing.
    void fromKeyboard
    const outgoing = trimmed.startsWith('/translate ')
      ? `${isZh ? '请翻译以下内容：' : 'Translate the following:'}\n${trimmed.slice('/translate '.length)}`
      : trimmed
    const nextDraft: Draft = {
      prompt: outgoing,
      attachments,
      composerSelections,
      ...(draftSkills.length ? { skills: draftSkills } : {}),
    }
    setActionError('')
    updateDraft(() => EMPTY_DRAFT)
    followLatest((value) => value + 1)
    composerRef.current?.focus({ preventScroll: true })
    if (!willQueue) {
      // Zero-tick direct dispatch: skip outbox push/pop render cycle for immediate first-token speed!
      const directMessage: OutboxMessage = {
        ...nextDraft,
        id: crypto.randomUUID(),
        queuedAt: performance.timeOrigin + performance.now(),
        targets: targetCharacterIds,
        ...(currentGroup ? { groupRevision: currentGroup.revision } : {}),
      }
      await dispatchMessage(draftKey, directMessage, true)
    } else {
      enqueueMessages([nextDraft])
    }
  }

  const drainOutboxes = useEffectEvent(() => {
    if (!catalogReady) return
    const now = performance.now()
    const waiting = new Map<string, number>()
    let nextDeadline: number | undefined
    const reservedTargets = new Set(Object.values(activeRuns.current).flatMap((run) => run.targets))
    const ready = Object.entries(outboxesRef.current)
      .filter(([, box]) => !box.paused)
      .map(([key, box]) => ({ key, message: box.messages[0] }))
      .sort((left, right) => left.message.queuedAt - right.message.queuedAt)
    for (const { key, message } of ready) {
      const { targets } = message
      const busy =
        activeRuns.current[key] || targets.some((id) => {
          const latest = watchedIds.includes(id) ? getLatestRound(detailsById[id]) : undefined
          return reservedTargets.has(id) || characterChange.current.has(id) ||
            (latest?.status ?? summaries.get(id)?.lastRoundStatus) === 'streaming'
        })
      for (const id of targets) reservedTargets.add(id)
      if (busy) continue
      const recipients = targets.map((id) => summaries.get(id))
      if (recipients.some((recipient) => !recipient)) {
        updateOutbox(key, (box) => ({
          ...box,
          paused: true,
          error: isZh ? '部分收件会话已移除。' : 'A recipient conversation was removed.',
        }))
        continue
      }
      if (
        recipients.some(
          (recipient) =>
            recipient?.providerId !== 'fixture' &&
            (recipient?.transport === 'mac_ax' ? !axReady : !(characterUsesNative(recipient) || chromeConnected)),
        )
      ) {
        continue
      }
      const signInRequired = recipients.some((recipient) => {
        if (!recipient || recipient.transport === 'mac_ax') return false
        if (characterUsesNative(recipient)) {
          const na = status?.nativeAuth?.[recipient.providerId]
          if (
            na &&
            (na.authenticated === false ||
              na.state === 'login_required' ||
              na.state === 'unauthenticated' ||
              na.state === 'challenge_required' ||
              na.state === 'challenge_blocked')
          ) {
            return true
          }
        }
        return Boolean(
          status?.providers.some(
            (provider) =>
              provider.id === recipient.providerId &&
              (provider.status === 'unauthenticated' || provider.status === 'challenge_blocked'),
          ),
        )
      })
      if (signInRequired) {
        updateOutbox(key, (box) => ({
          ...box,
          paused: true,
          error: isZh ? '请先完成网页端登录。' : 'Sign in to the provider before resuming.',
        }))
        continue
      }
      const deadline = outboxDeadlines.current.get(message.id) ?? now + 600 + 10 * Math.floor(Math.random() * 41)
      if (deadline > now) {
        waiting.set(message.id, deadline)
        nextDeadline = Math.min(nextDeadline ?? deadline, deadline)
        continue
      }
      void dispatchMessage(key, message, false)
    }
    outboxDeadlines.current = waiting
    return nextDeadline
  })

  useEffect(() => {
    let timer: number | undefined
    const drain = () => {
      const deadline = drainOutboxes()
      if (deadline !== undefined) {
        timer = window.setTimeout(drain, Math.max(0, Math.ceil(deadline - performance.now())))
      }
    }
    drain()
    return () => window.clearTimeout(timer)
  }, [axReady, catalogReady, changingById, connected, outboxes, runs, status, summaries, detailsById, watchedIds])

  const removeQueuedMessage = (id: string) => {
    if (outboxesRef.current[draftKey]?.messages.length === 1) {
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
    }
    updateOutbox(draftKey, (box) => ({ ...box, messages: box.messages.filter((message) => message.id !== id) }))
  }

  const moveQueuedMessage = (id: string, direction: -1 | 1) =>
    updateOutbox(draftKey, (box) => {
      const index = box.messages.findIndex((message) => message.id === id)
      const destination = index + direction
      const neighbor = box.messages[destination]
      if (index < 0 || !neighbor) return box
      const message = box.messages[index]
      const messages = [...box.messages]
      messages[destination] = { ...message, queuedAt: neighbor.queuedAt }
      messages[index] = { ...neighbor, queuedAt: message.queuedAt }
      return { ...box, messages }
    })

  const editQueuedMessage = (message: OutboxMessage) => {
    const box = outboxesRef.current[draftKey]
    if (!box?.messages.some((entry) => entry.id === message.id)) return
    updateOutbox(draftKey, (current) => ({ ...current, paused: true }))
    setQueuedEdit({ key: draftKey, message })
  }

  const saveQueuedEdit = (nextPrompt: string) => {
    if (!queuedEdit) return
    updateOutbox(queuedEdit.key, (box) => ({
      ...box,
      messages: box.messages.map((message) =>
        message.id === queuedEdit.message.id ? { ...message, prompt: nextPrompt } : message,
      ),
    }))
    setQueuedEdit(undefined)
  }

  const onExpand = useCallback((title: string, text: string, meta?: WebAiReaderMeta) => {
    setReaderCopied(false)
    setReaderModal({ title, text, ...meta })
  }, [])
  const onImageClick = useCallback((src: string, alt: string) => {
    setLightboxZoom(false)
    setLightbox({ src, alt })
  }, [])
  const handleTriggerRoundAction = useCallback(
    async (characterId: string, roundId: string, action: ChatInteractiveAction) => {
      const key = `${roundId}:${action.id}`
      if (triggeringActionKey === key) return
      setTriggeringActionKey(key)
      setActionError('')
      try {
        const res = await api.call<{ ok?: boolean; triggered?: boolean; error?: string; mode?: string }>('chats.round-action', {
          characterId,
          roundId,
          actionId: action.id,
          label: action.label,
        })
        if (res && res.ok === false) {
          throw new Error(res.error || (isZh ? '触发交互按钮失败' : 'Could not trigger action'))
        }
        emitAmbientFeedback({
          icon: 'check',
          tone: 'success',
          label: isZh ? `已执行「${action.label}」` : `Selected "${action.label}"`,
        })
        void loadCharacterDetail(characterId, true)
      } catch (cause) {
        const msg = (cause as Error).message
        setActionError(msg)
        emitAmbientFeedback({ icon: 'warning', tone: 'error', label: msg })
      } finally {
        setTriggeringActionKey((curr) => (curr === key ? null : curr))
      }
    },
    [triggeringActionKey, isZh, loadCharacterDetail],
  )
  const handleConfirmResearch = useCallback(
    async (characterId: string) => {
      if (confirmingResearchFor === characterId) return
      setConfirmingResearchFor(characterId)
      setActionError('')
      try {
        const res = await api.call<{ ok?: boolean; confirmed?: boolean; error?: string }>('chats.confirm-research', {
          characterId,
        })
        if (res && res.ok === false) {
          throw new Error(res.error || (isZh ? '未能启动深度研究' : 'Could not start Deep Research'))
        }
        emitAmbientFeedback({
          icon: 'search-fuzzy',
          tone: 'success',
          label: isZh ? '已确认研究计划，开始深度研究…' : 'Research plan confirmed — starting…',
        })
        void loadCharacterDetail(characterId, true)
      } catch (cause) {
        const msg = (cause as Error).message
        setActionError(msg)
        emitAmbientFeedback({ icon: 'warning', tone: 'error', label: msg })
      } finally {
        setConfirmingResearchFor((curr) => (curr === characterId ? null : curr))
      }
    },
    [confirmingResearchFor, isZh, loadCharacterDetail],
  )
  const handleFocusComposer = useCallback(
    (prefill?: string) => {
      if (prefill) {
        updateDraft((draft) => ({
          ...draft,
          prompt: draft.prompt.trim() ? draft.prompt : prefill,
        }))
      }
      requestAnimationFrame(() => {
        const el = composerRef.current
        if (!el) return
        el.focus({ preventScroll: true })
        const end = el.value.length
        el.setSelectionRange(end, end)
      })
    },
    [updateDraft],
  )
  const handlePickStarter = useCallback(
    (starterPrompt: string) => {
      updateDraft((draft) => ({ ...draft, prompt: starterPrompt }))
      requestAnimationFrame(() => {
        const el = composerRef.current
        if (!el) return
        el.focus({ preventScroll: true })
        const end = el.value.length
        el.setSelectionRange(end, end)
      })
    },
    [updateDraft],
  )
  const onRetry = useCallback(
    (id: string, round: ChatRound) => {
      openCharacter(id)
      setDrafts((prev) => {
        const roundAttachments = round.attachments.map(({ id, name, isImage, size }) => ({ id, name, isImage, size }))
        return {
          ...prev,
          [id]: mergeDrafts(
            { prompt: round.prompt, attachments: roundAttachments, composerSelections: round.composerSelections },
            prev[id] ?? EMPTY_DRAFT,
          ),
        }
      })
      composerRef.current?.focus()
    },
    [openCharacter],
  )
  const handleSyncChromeAuth = useCallback(
    async (providerId?: ChatProviderId, retryContext?: { characterId: string; round: ChatRound }) => {
      if (syncingChromeAuthFor) return
      const targetKey: ChatProviderId | 'all' = providerId ?? 'all'
      setSyncingChromeAuthFor(targetKey)
      setChromeAuthFeedback(null)
      setActionError('')
      try {
        type SyncAuthProviderEntry = {
          imported?: number
          authenticated?: boolean
          state?: string
          error?: string
        }
        type SyncAuthResponse = {
          ok?: boolean
          synced?: boolean
          imported?: number
          authenticated?: boolean
          results?: Record<string, SyncAuthProviderEntry>
          providers?: Record<string, SyncAuthProviderEntry>
          nativeAuth?: ChatStatusSnapshot['nativeAuth']
          error?: string
        }
        const res = await api.call<SyncAuthResponse>(
          'chats.sync-chrome-auth',
          providerId ? { providerId } : {},
        )
        await onRefreshStatus()
        const map = res?.results ?? res?.providers
        const entry = providerId && map ? map[providerId] : undefined
        const nativeEntry = providerId && res?.nativeAuth ? res.nativeAuth[providerId] : undefined
        const anyAuthed =
          nativeEntry?.authenticated ??
          entry?.authenticated ??
          res?.authenticated ??
          (res?.nativeAuth ? Object.values(res.nativeAuth).some((item) => item?.authenticated) : undefined) ??
          (map ? Object.values(map).some((item) => item?.authenticated) : undefined)
        const importedCount =
          entry?.imported ??
          res?.imported ??
          (map ? Object.values(map).reduce((sum, item) => sum + (item?.imported ?? 0), 0) : 0)
        const providerLabel = providerId ? getProviderProfile(providerId).shortLabel : 'Chrome'
        if (anyAuthed === false) {
          const msg = isZh
            ? importedCount > 0
              ? `已导入 ${importedCount} 条 Cookie，但 ${providerLabel} 仍需在应用内登录`
              : `未在 Chrome 中检测到有效的 ${providerLabel} 登录凭据，请先在 Chrome 或应用内登录`
            : importedCount > 0
              ? `Imported ${importedCount} cookies, but ${providerLabel} still requires sign-in`
              : `No active ${providerLabel} session found in Chrome — sign in via Chrome or in-app`
          setChromeAuthFeedback({ tone: 'warn', text: msg })
          emitAmbientFeedback({ icon: 'warning', tone: 'error', label: msg })
        } else {
          const msg = isZh
            ? providerId
              ? `已从 Chrome 同步 ${providerLabel} 登录凭据`
              : '已从 Chrome 同步账号登录凭据'
            : providerId
              ? `Synced ${providerLabel} credentials from Chrome`
              : 'Synced credentials from Chrome'
          setChromeAuthFeedback({ tone: 'success', text: msg })
          emitAmbientFeedback({ icon: 'check', tone: 'success', label: msg })
          if (retryContext && !sending && !overlappingRun) {
            if (retryContext.round.id) {
              void handleRegenerate(retryContext.characterId, retryContext.round.id)
            } else {
              onRetry(retryContext.characterId, retryContext.round)
            }
          }
        }
      } catch (cause) {
        const msg = (cause as Error).message || (isZh ? '同步 Chrome 凭据失败' : 'Failed to sync Chrome credentials')
        setChromeAuthFeedback({ tone: 'warn', text: msg })
        setActionError(msg)
        emitAmbientFeedback({ icon: 'warning', tone: 'error', label: msg })
      } finally {
        setSyncingChromeAuthFor((curr) => (curr === targetKey ? null : curr))
      }
    },
    [handleRegenerate, isZh, onRefreshStatus, onRetry, overlappingRun, sending, syncingChromeAuthFor],
  )

  const replyActions = useMemo(
    () => ({
      replies,
      isZh,
      onExpand,
      onImageClick,
      onFork: handleFork,
      onRetry,
      onRegenerate: (id: string, roundId: string) => void handleRegenerate(id, roundId),
      onEditRound: (id: string, roundId: string, nextPrompt: string) => void handleEditRound(id, roundId, nextPrompt),
      onSaveAsSkill: openSaveTextAsSkill,
      onQuoteText: handleQuoteText,
      onCopy: copyReply,
      connected,
      providerReady: focusProviderReady,
      chromeConnected,
      syncingChromeAuthFor,
      confirmingResearchFor,
      triggeringActionKey,
      onConfirmResearch: (characterId: string) => void handleConfirmResearch(characterId),
      onTriggerRoundAction: (characterId: string, roundId: string, action: ChatInteractiveAction) =>
        void handleTriggerRoundAction(characterId, roundId, action),
      onFocusComposer: handleFocusComposer,
      onSyncChromeAuth: (providerId: ChatProviderId, retryContext?: { characterId: string; round: ChatRound }) =>
        void handleSyncChromeAuth(providerId, retryContext),
      onOpenAuth: handleOpenAuth,
      onOpenWebView: handleOpenAuthWebView,
      onOpenOriginal: (url: string) => void api.openExternal(url).catch((cause) => setActionError((cause as Error).message)),
    }),
    [
      replies,
      isZh,
      onExpand,
      onImageClick,
      handleFork,
      onRetry,
      handleRegenerate,
      handleEditRound,
      openSaveTextAsSkill,
      handleQuoteText,
      copyReply,
      connected,
      focusProviderReady,
      chromeConnected,
      syncingChromeAuthFor,
      confirmingResearchFor,
      triggeringActionKey,
      handleConfirmResearch,
      handleTriggerRoundAction,
      handleFocusComposer,
      handleSyncChromeAuth,
      handleOpenAuth,
      handleOpenAuthWebView,
    ],
  )

  const menuCharacter = actionsMenu?.kind === 'character' ? characters.find((character) => character.id === actionsMenu.id) : undefined
  const menuGroup = actionsMenu?.kind === 'group' ? groups.find((group) => group.id === actionsMenu.id) : undefined
  const conversationActionsLabel = isZh ? '会话操作' : 'Conversation actions'
  const showActionsMenu = useCallback(
    (id: string | null, trigger: HTMLElement) => {
      const box = trigger.getBoundingClientRect()
      const kind: 'header' | 'character' = id === null ? 'header' : 'character'
      setActionsMenu((prev) =>
        prev?.trigger === trigger
          ? null
          : { kind, id, trigger, anchor: { x: box.left, y: box.bottom + 4, originX: box.right, originY: box.top } },
      )
    },
    [],
  )
  const handleContextCharacterMenu = useCallback((id: string, event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.chats-character-actions, .chats-unified-row-menu')
    if (!trigger) return
    setActionsMenu({ kind: 'character', id, trigger, anchor: messageContextAnchor(event) })
  }, [])
  const showGroupActionsMenu = useCallback((id: string, trigger: HTMLElement) => {
    const box = trigger.getBoundingClientRect()
    setActionsMenu((prev) =>
      prev?.trigger === trigger
        ? null
        : { kind: 'group', id, trigger, anchor: { x: box.left, y: box.bottom + 4, originX: box.right, originY: box.top } },
    )
  }, [])
  const handleContextGroupMenu = useCallback((id: string, event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.chats-character-actions, .chats-unified-row-menu')
    if (!trigger) return
    setActionsMenu({ kind: 'group', id, trigger, anchor: messageContextAnchor(event) })
  }, [])

  const handleToggleGridSelect = useCallback((id: string, checked: boolean) => {
    setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)))
  }, [])

  const handleOpenChromeSession = useCallback(
    async (
      sess: Pick<ChatChromeConversation, 'url' | 'title'> & { id?: string },
      opts?: { providerId?: ChatProviderId; customName?: string; closeModal?: boolean },
    ) => {
      const detected = sess.url ? detectProviderFromConversationUrl(sess.url) : null
      const targetProvider = detected ?? opts?.providerId ?? chromeProvider
      if (detected && detected !== chromeProvider) {
        setChromeProvider(detected)
      }
      const linked = sess.url && characters.find((chat) =>
        !chat.groupId && chat.providerId === targetProvider && chat.sessionUrl === sess.url,
      )
      if (linked) {
        openCharacter(linked.id)
        setSidebarTab('characters')
        if (opts?.closeModal) setCreateOpen(false)
        emitAmbientFeedback({
          icon: 'comment-discussion',
          tone: 'success',
          label: isZh ? `已打开已有会话「${linked.name}」` : `Opened "${linked.name}"`,
        })
        return
      }
      setOpeningChrome(true)
      setActionError('')
      try {
        const chosenName = opts?.customName?.trim() || sess.title?.trim() || undefined
        const payload = {
          providerId: targetProvider,
          ...(sess.url ? { url: sess.url } : {}),
          ...(sess.id ? { remoteId: sess.id } : {}),
          ...(sess.title ? { title: sess.title } : {}),
          ...(chosenName ? { name: chosenName } : {}),
        }
        const res = await api
          .call<{ character: ChatCharacter; importedMessages?: number }>('chats.remote-open', payload)
          .catch(() =>
            api.call<{ character: ChatCharacter; importedMessages?: number }>('chats.chrome-open', payload),
          )
        await loadCharacters()
        openCharacter(res.character.id)
        setSidebarTab('characters')
        if (opts?.closeModal) {
          setCreateOpen(false)
          setImportLink('')
          setImportCustomName('')
        }
        const count = typeof res.importedMessages === 'number' ? res.importedMessages : 0
        emitAmbientFeedback({
          icon: 'check',
          tone: 'success',
          label:
            count > 0
              ? isZh
                ? `已导入会话「${res.character.name}」（${count} 条消息）`
                : `Imported "${res.character.name}" (${count} messages)`
              : isZh
                ? `已导入会话「${res.character.name}」`
                : `Imported "${res.character.name}"`,
        })
      } catch (cause) {
        setActionError((cause as Error).message)
      } finally {
        setOpeningChrome(false)
      }
    },
    [characters, chromeProvider, isZh, loadCharacters, openCharacter],
  )

  const handleToggleImportSelection = useCallback(
    (
      sess: ChatChromeConversation,
      providerId: ChatProviderId,
      rowIndex: number,
      visibleUnlinked: Array<{ sess: ChatChromeConversation; index: number }>,
      shiftKey: boolean,
    ) => {
      const key = importSelectionKey(providerId, sess)
      const makeItem = (s: ChatChromeConversation): ImportSelectionItem => ({
        key: importSelectionKey(providerId, s),
        providerId,
        id: s.id,
        url: s.url,
        title: s.title || s.url,
      })
      setImportBatchError('')
      const anchorIndex = lastImportIndexRef.current
      lastImportIndexRef.current = rowIndex
      setImportSelected((prev) => {
        const exists = prev.some((item) => item.key === key)
        if (shiftKey && anchorIndex !== null) {
          const from = Math.min(anchorIndex, rowIndex)
          const to = Math.max(anchorIndex, rowIndex)
          const rangeItems = visibleUnlinked
            .filter((entry) => entry.index >= from && entry.index <= to)
            .map((entry) => makeItem(entry.sess))
          const nextMap = new Map(prev.map((item) => [item.key, item]))
          for (const item of rangeItems) {
            if (exists) nextMap.delete(item.key)
            else nextMap.set(item.key, item)
          }
          return Array.from(nextMap.values())
        }
        if (exists) return prev.filter((item) => item.key !== key)
        return [...prev, makeItem(sess)]
      })
    },
    [],
  )

  const handleAddImportUrlsToSelection = useCallback(() => {
    const parsed = parseImportUrls(importLink, chromeProvider)
    if (!parsed.length) return
    setImportBatchError('')
    setImportSelected((prev) => {
      const next = new Map(prev.map((item) => [item.key, item]))
      for (const item of parsed) {
        if (!next.has(item.key)) {
          next.set(item.key, {
            ...item,
            title: parsed.length === 1 && importCustomName.trim() ? importCustomName.trim() : item.url,
          })
        }
      }
      return Array.from(next.values())
    })
    setImportLink('')
    if (parsed.length === 1) setImportCustomName('')
  }, [chromeProvider, importCustomName, importLink])

  const handleBatchImportSessions = useCallback(
    async (itemsInput: ImportSelectionItem[], opts?: { customName?: string }) => {
      if (openingChrome || !itemsInput.length) return
      const deduped: ImportSelectionItem[] = []
      const seen = new Set<string>()
      for (const item of itemsInput) {
        if (seen.has(item.key)) continue
        seen.add(item.key)
        deduped.push(item)
      }
      if (deduped.length === 1) {
        const only = deduped[0]
        const onlyNormUrl = normalizeImportUrl(only.url)
        const linked = onlyNormUrl && characters.find((chat) =>
          !chat.groupId && chat.providerId === only.providerId && normalizeImportUrl(chat.sessionUrl) === onlyNormUrl,
        )
        if (linked) {
          openCharacter(linked.id)
          setSidebarTab('characters')
          setCreateOpen(false)
          setImportSelected([])
          setImportLink('')
          setImportCustomName('')
          emitAmbientFeedback({
            icon: 'comment-discussion',
            tone: 'success',
            label: isZh ? `已打开已有会话「${linked.name}」` : `Opened "${linked.name}"`,
          })
          return
        }
      }

      setOpeningChrome(true)
      setActionError('')
      setImportBatchError('')
      const succeeded: ChatCharacter[] = []
      const alreadyLinked: ChatCharacterSummary[] = []
      const failed: Array<{ item: ImportSelectionItem; error: string }> = []
      let totalMessages = 0
      const succeededProviders = new Set<ChatProviderId>()

      try {
        for (let i = 0; i < deduped.length; i++) {
          const item = deduped[i]
          const itemNormUrl = normalizeImportUrl(item.url)
          const linked = itemNormUrl && characters.find((chat) =>
            !chat.groupId && chat.providerId === item.providerId && normalizeImportUrl(chat.sessionUrl) === itemNormUrl,
          )
          if (linked) {
            alreadyLinked.push(linked)
            continue
          }
          setImportProgress({
            done: i,
            total: deduped.length,
            currentTitle: item.title || item.url,
            currentProviderId: item.providerId,
          })
          const chosenName =
            (deduped.length === 1 ? opts?.customName?.trim() : undefined) ||
            (item.title && item.title !== item.url ? item.title.trim() : undefined)
          const payload = {
            providerId: item.providerId,
            ...(item.url ? { url: item.url } : {}),
            ...(item.id ? { remoteId: item.id } : {}),
            ...(item.title && item.title !== item.url ? { title: item.title } : {}),
            ...(chosenName ? { name: chosenName } : {}),
          }
          try {
            const res = await api
              .call<{ character: ChatCharacter; importedMessages?: number }>('chats.remote-open', payload)
              .catch(() =>
                api.call<{ character: ChatCharacter; importedMessages?: number }>('chats.chrome-open', payload),
              )
            succeeded.push(res.character)
            succeededProviders.add(item.providerId)
            if (typeof res.importedMessages === 'number') totalMessages += res.importedMessages
          } catch (cause) {
            failed.push({ item, error: (cause as Error).message || String(cause) })
          }
        }

        setImportProgress({ done: deduped.length, total: deduped.length })
        if (succeeded.length > 0) {
          await loadCharacters()
          openCharacter(succeeded[0].id)
          setSidebarTab('characters')
        } else if (alreadyLinked.length > 0 && failed.length === 0) {
          openCharacter(alreadyLinked[0].id)
          setSidebarTab('characters')
        }

        if (failed.length === 0) {
          setCreateOpen(false)
          setImportSelected([])
          setImportLink('')
          setImportCustomName('')
          setImportBatchError('')
          if (succeeded.length === 1) {
            const onlyChar = succeeded[0]
            emitAmbientFeedback({
              icon: 'check',
              tone: 'success',
              label:
                totalMessages > 0
                  ? isZh
                    ? `已导入会话「${onlyChar.name}」（${totalMessages} 条消息）`
                    : `Imported "${onlyChar.name}" (${totalMessages} messages)`
                  : isZh
                    ? `已导入会话「${onlyChar.name}」`
                    : `Imported "${onlyChar.name}"`,
            })
          } else if (succeeded.length > 1) {
            const providerNames = Array.from(succeededProviders)
              .map((pid) => getProviderShortLabel(getProviderProfile(pid), isZh))
              .join(isZh ? '、' : ', ')
            emitAmbientFeedback({
              icon: 'check',
              tone: 'success',
              label: isZh
                ? `已导入 ${succeeded.length} 个会话（${providerNames}${totalMessages > 0 ? `，共 ${totalMessages} 条消息` : ''}）`
                : `Imported ${succeeded.length} conversations (${providerNames}${totalMessages > 0 ? `, ${totalMessages} messages` : ''})`,
            })
          } else if (alreadyLinked.length > 0) {
            emitAmbientFeedback({
              icon: 'comment-discussion',
              tone: 'success',
              label: isZh
                ? `已打开已有会话「${alreadyLinked[0].name}」`
                : `Opened "${alreadyLinked[0].name}"`,
            })
          }
        } else {
          setImportSelected(failed.map((f) => f.item))
          setImportLink('')
          const firstReason = failed[0].error
          const summary =
            succeeded.length > 0
              ? isZh
                ? `已成功导入 ${succeeded.length} 个，另有 ${failed.length} 个导入失败：${firstReason}`
                : `Imported ${succeeded.length}; ${failed.length} failed: ${firstReason}`
              : isZh
                ? `${failed.length} 个会话导入失败：${firstReason}`
                : `Failed to import ${failed.length} conversation(s): ${firstReason}`
          setImportBatchError(summary)
          setActionError(summary)
        }
      } finally {
        setOpeningChrome(false)
        setImportProgress(null)
      }
    },
    [characters, isZh, loadCharacters, openCharacter, openingChrome],
  )

  const handleToggleSidebarTab = useCallback(() => {
    setSidebarTab('characters')
    startImportModal()
  }, [startImportModal])

  useDialogFocus('[data-chats-character-dialog]', active && createOpen, undefined, 'input[name="chat-provider"]:checked')
  useDialogFocus('[data-chats-delete-dialog]', active && Boolean(deleteTarget || deleteGroupTarget))
  useDialogFocus('[data-chats-reader-modal]', active && Boolean(readerModal))
  useDialogFocus('[data-chats-lightbox]', active && Boolean(lightbox))
  useEffect(() => {
    if (!active) return
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event) || event.defaultPrevented) return
      if (lightbox) setLightbox(null)
      else if (readerModal) setReaderModal(null)
      else if (deleteGroupTarget) setDeleteGroupTarget(null)
      else if (deleteTarget) setDeleteTarget(null)
      else if (createOpen) setCreateOpen(false)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [active, lightbox, readerModal, deleteGroupTarget, deleteTarget, createOpen])

  const copyLabel = viewMode === 'focus' ? (isZh ? '复制最新回复' : 'Copy latest reply') : isZh ? '复制全部回复' : 'Copy all replies'
  const canCopyReplies = targetCharacterIds.some((id) => detailsById[id]?.rounds.some((round) => round.assistantText))
  const effectiveCols =
    targetCharacterIds.length <= 1 ? 1 : gridCols === 1 ? 1 : Math.min(gridCols, targetCharacterIds.length)

  const focusHeaderDotState = sending
    ? 'is-working'
    : !focusCanConnect && !axSelected
      ? 'is-offline'
      : requiresSignIn || focusPageError
        ? 'is-warn'
        : focusIsReady || axReady
          ? 'is-ready'
          : 'is-connected'

  const focusHeaderStatusText = focusRetired ? (isZh ? '已停用 · 历史可查看' : 'Retired · History available') : sending
    ? isZh
      ? '正在生成回复…'
      : 'Generating…'
    : axSelected
      ? axReady
        ? isZh
          ? 'Mac AX 就绪'
          : 'Mac AX ready'
        : isZh
          ? 'Mac AX 未就绪'
          : 'Mac AX unavailable'
      : !focusCanConnect
        ? isZh
          ? 'Chrome 未连接'
          : 'Chrome offline'
        : requiresSignIn
          ? isZh
            ? '待登录'
            : 'Sign in required'
          : focusPageError ? (isZh ? '网页未就绪' : 'Page unavailable')
          : focusDisplayModel
            ? focusDisplayEffort
              ? `${focusDisplayModel} · ${focusDisplayEffort}`
              : focusDisplayModel
            : focusIsReady
              ? isZh
                ? '已就绪'
                : 'Ready'
              : isZh
                ? '已就绪'
                : 'Connected'

  const focusGeminiTaskActive =
    focusSummary?.providerId === 'gemini' &&
    ((activeFocusChar?.providerMode ?? focusSummary?.providerMode) === 'task' ||
      (activeFocusChar?.tools ?? focusSummary?.tools ?? []).includes('task'))
  const focusActiveToolCount =
    focusResolvedCapabilities.filter((c) => c.id !== 'task' && c.active).length + (focusGeminiTaskActive ? 1 : 0)
  const rawVisibleError = actionError || loadError || error
  const visibleErrorRecovered = Boolean(
    rawVisibleError &&
      isErrorAutoRecovered({
        rawError: rawVisibleError,
        hasBody: false,
        connected,
        providerReady: focusProviderReady,
        hasLaterDone: false,
      }),
  )
  const visibleError =
    rawVisibleError && !visibleErrorRecovered
      ? formatLocalizedChatError(rawVisibleError, isZh, focusShortLabel || undefined)
      : ''

  useEffect(() => {
    setActionError('')
  }, [focusId])

  useEffect(() => {
    if (
      actionError &&
      isErrorAutoRecovered({
        rawError: actionError,
        hasBody: false,
        connected,
        providerReady: focusProviderReady,
        hasLaterDone: false,
      })
    ) {
      setActionError('')
    }
  }, [actionError, connected, focusProviderReady])

  // Keep sidebar memoization intact while typing in the active conversation:
  // omit the currently focused character's live typing draft and preserve reference identity when unchanged.
  const prevSidebarDrafts = useRef<Record<string, Draft>>({})
  const sidebarDrafts = useMemo(() => {
    const excludeKey = viewMode === 'focus' ? focusId : undefined
    const next: Record<string, Draft> = {}
    for (const [k, v] of Object.entries(drafts)) {
      if (k === excludeKey) continue
      if (v.prompt.trim() || v.attachments.length) next[k] = v
    }
    const prev = prevSidebarDrafts.current
    const nextKeys = Object.keys(next)
    const prevKeys = Object.keys(prev)
    if (
      nextKeys.length === prevKeys.length &&
      nextKeys.every((k) => prev[k]?.prompt === next[k].prompt && prev[k]?.attachments.length === next[k].attachments.length)
    ) {
      return prev
    }
    prevSidebarDrafts.current = next
    return next
  }, [drafts, focusId, viewMode])

  const openNewGroup = useCallback(() => setGroupEditor('new'), [])
  const closeMobileDirectory = useCallback(() => setMobileDirectoryOpen(false), [])
  const startRename = useCallback((id: string, name: string) => {
    setRenamingId(id)
    setRenameDraft(name)
  }, [])
  const submitRename = useCallback((id: string) => void handleRenameSubmit(id), [handleRenameSubmit])
  const cancelRename = useCallback(() => setRenamingId(null), [])
  const toggleProviderStatus = useCallback(
    (open?: boolean) => setProviderStatusOpen((curr) => (typeof open === 'boolean' ? open : !curr)),
    [],
  )
  const triggerSyncChrome = useCallback(() => void syncChrome(true), [syncChrome])
  const openSetupPanel = useCallback(() => {
    setOptionsFor(null)
    setSetupOpen(true)
    setMobileDirectoryOpen(false)
  }, [])
  const openTransportPanel = useCallback(() => setTransportPanel(true), [])
  const refreshChromeSessions = useCallback(
    () => void loadChromeSessions(chromeProvider, true),
    [chromeProvider, loadChromeSessions],
  )
  const openChromeSession = useCallback(
    (sess: Pick<ChatChromeConversation, 'url' | 'title'> & { id?: string }) => void handleOpenChromeSession(sess),
    [handleOpenChromeSession],
  )

  const handleToggleDockOptions = useCallback(
    (force?: boolean) => {
      if (!focusId) return
      setActionError('')
      setOptionsFor((curr) => {
        const isOpen = curr === focusId
        const next = typeof force === 'boolean' ? force : !isOpen
        return next ? focusId : null
      })
    },
    [focusId],
  )
  const handleRefreshDockOptions = useCallback(
    (openModelPanel = true) => {
      if (!focusId) return
      setActionError('')
      if (openModelPanel) setOptionsFor(focusId)
      setOptionsRefreshTick((n) => n + 1)
    },
    [focusId],
  )
  const onSelectFocusModel = useEffectEvent((model: string) => {
    if (focusId) void handleModelChange(focusId, model)
  })
  const handleSelectDockModel = useCallback((model: string) => onSelectFocusModel(model), [])
  const onSelectFocusEffort = useEffectEvent((effort: string) => {
    if (focusId) void handleEffortChange(focusId, effort)
  })
  const handleSelectDockEffort = useCallback((effort: string) => onSelectFocusEffort(effort), [])
  const onToggleFocusTool = useEffectEvent((toolId: string) => {
    if (focusId) void handleToolToggle(focusId, toolId)
  })
  const handleToggleDockTool = useCallback((toolId: string) => onToggleFocusTool(toolId), [])
  const onTriggerSlashAction = useEffectEvent(() => {
    setOptionsFor(null)
    if (showSlashPalette) {
      setSlashForced(false)
      setSlashDismissed(true)
      if (prompt === '/') {
        slashInsertedByButtonRef.current = null
        setPrompt('')
      }
      return
    }
    setSlashDismissed(false)
    setSlashIndex(0)
    if (!prompt.trim()) {
      slashInsertedByButtonRef.current = draftKey
      setSlashForced(false)
      setPrompt('/')
    } else if (!prompt.startsWith('/')) {
      slashInsertedByButtonRef.current = null
      setSlashForced(true)
    } else {
      slashInsertedByButtonRef.current = null
    }
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }))
  })
  const handleTriggerSlash = useCallback(() => onTriggerSlashAction(), [])
  const handleOpenModelPicker = useCallback(() => {
    if (focusId) setOptionsFor(focusId)
  }, [focusId])

  const onSelectFocusMode = useEffectEvent((mode: string) => {
    if (focusId) void handleModeSet(focusId, mode)
  })
  const handleSelectDockMode = useCallback((mode: string) => onSelectFocusMode(mode), [])
  const onToggleFocusConnector = useEffectEvent((connectorId: string) => {
    if (focusId) void handleConnectorToggle(focusId, connectorId)
  })
  const handleToggleDockConnector = useCallback((connectorId: string) => onToggleFocusConnector(connectorId), [])
  const handleOpenWebView = useCallback(() => {
    chooseMode('webview')
  }, [chooseMode])

  const fallbackFocusChar = useMemo<ChatCharacter | undefined>(
    () => (focusSummary ? { ...focusSummary, rounds: [] } : undefined),
    [focusSummary],
  )
  const focusPending = focusSummary ? pendingFor(focusSummary.id) : undefined
  const focusHasRounds = Boolean(activeFocusChar?.rounds.length || focusPending)
  const focusUnavailable = focusRetired || needsRelay || (!axSelected && requiresSignIn)
  const heroShowingSignInCta = Boolean(
    !focusHasRounds && viewMode === 'focus' && focusSummary && !axSelected && focusCanConnect && requiresSignIn,
  )
  const emptyHeroSlot = useMemo(
    () =>
      !focusHasRounds && viewMode === 'focus' && focusSummary ? (
        <WebAiEmptyHero
          summary={focusSummary}
          character={activeFocusChar}
          providerView={focusProvider}
          nativeAuthEntry={focusNativeAuth}
          displayModel={focusDisplayModel}
          displayEffort={focusDisplayEffort}
          hasVerifiedScan={focusHasVerifiedScan}
          isZh={isZh}
          connected={chromeConnected}
          nativeEngine={focusUsesNative}
          axSelected={axSelected}
          unavailable={focusUnavailable}
          onPickStarter={handlePickStarter}
          onOpenSetup={openSetupPanel}
          onOpenWebView={handleOpenWebView}
          onOpenModelPicker={handleOpenModelPicker}
        />
      ) : undefined,
    [
      focusHasRounds,
      viewMode,
      focusSummary,
      activeFocusChar,
      focusProvider,
      focusNativeAuth,
      focusDisplayModel,
      focusDisplayEffort,
      focusHasVerifiedScan,
      isZh,
      chromeConnected,
      focusUsesNative,
      axSelected,
      focusUnavailable,
      handlePickStarter,
      openSetupPanel,
      handleOpenWebView,
      handleOpenModelPicker,
    ],
  )

  useEffect(() => {
    if (!onSidebarSnapshot) return
    onSidebarSnapshot({
      characters,
      groups,
      catalogReady,
      runningCharacterIds,
      drafts: sidebarDrafts,
      outboxes,
      viewMode,
      focusId,
      currentGroupId: currentGroup?.id,
      connected: chromeConnected,
      nativeEngine,
      axSelected,
      axReady,
      syncing,
      syncingChromeAuthFor,
      chromeAuthFeedback,
      actionsMenuKind: actionsMenu?.kind ?? null,
      actionsMenuId: actionsMenu?.id ?? null,
      renamingId,
      renameDraft,
    })
  }, [
    onSidebarSnapshot,
    characters,
    groups,
    catalogReady,
    runningCharacterIds,
    sidebarDrafts,
    outboxes,
    viewMode,
    focusId,
    currentGroup?.id,
    chromeConnected,
    nativeEngine,
    axSelected,
    axReady,
    syncing,
    syncingChromeAuthFor,
    chromeAuthFeedback,
    actionsMenu?.kind,
    actionsMenu?.id,
    renamingId,
    renameDraft,
  ])

  useEffect(() => {
    if (!bridgeRef) return
    bridgeRef.current = {
      openCharacter,
      openGroup,
      openCreate: () => {
        onEnsureVisible?.()
        startCreate()
      },
      openNewGroup: () => {
        onEnsureVisible?.()
        openNewGroup()
      },
      openImport: () => {
        onEnsureVisible?.()
        startImportModal()
      },
      startRename,
      setRenameDraft,
      submitRename,
      cancelRename,
      openCharacterMenu: showActionsMenu,
      contextCharacterMenu: handleContextCharacterMenu,
      openGroupMenu: showGroupActionsMenu,
      contextGroupMenu: handleContextGroupMenu,
      syncChrome: triggerSyncChrome,
      syncChromeAuth: handleSyncChromeAuth,
      openSetup: () => {
        onEnsureVisible?.()
        openSetupPanel()
      },
      openAuth: (pid, url) => {
        onEnsureVisible?.()
        handleOpenAuth(pid, url)
      },
      openTransport: () => {
        onEnsureVisible?.()
        openTransportPanel()
      },
      refresh: () => {
        void loadCharacters()
        void onRefreshStatus()
      },
    }
    return () => {
      bridgeRef.current = null
    }
  }, [
    bridgeRef,
    openCharacter,
    openGroup,
    onEnsureVisible,
    startCreate,
    openNewGroup,
    startImportModal,
    startRename,
    setRenameDraft,
    submitRename,
    cancelRename,
    showActionsMenu,
    handleContextCharacterMenu,
    showGroupActionsMenu,
    handleContextGroupMenu,
    triggerSyncChrome,
    handleSyncChromeAuth,
    openSetupPanel,
    handleOpenAuth,
    openTransportPanel,
    loadCharacters,
    onRefreshStatus,
  ])

  return (
    <div
      className={`chats-web-layout${hideSidebar ? ' is-unified-stage' : ''}`}
      data-chats-web-layout="true"
      data-show-directory={hideSidebar ? false : mobileDirectoryOpen}
    >
      {!hideSidebar && (
      <WebAiSidebar
        isZh={isZh}
        sidebarTab={sidebarTab}
        onToggleSidebarTab={handleToggleSidebarTab}
        characters={characters}
        filteredCharacters={filteredCharacters}
        groups={groups}
        visibleGroups={visibleGroups}
        catalogReady={catalogReady}
        category={category}
        onShowAll={onShowAll}
        search={search}
        onSearchChange={setSearch}
        viewMode={viewMode}
        focusId={focusId}
        currentGroupId={currentGroup?.id}
        selectedIds={selectedIds}
        onToggleGridSelect={handleToggleGridSelect}
        onOpenCharacter={openCharacter}
        onOpenGroup={openGroup}
        onOpenNewGroup={openNewGroup}
        onStartCreate={startCreate}
        onStartImport={startImportModal}
        onCloseMobileDirectory={closeMobileDirectory}
        renamingId={renamingId}
        renameDraft={renameDraft}
        onStartRename={startRename}
        onRenameDraftChange={setRenameDraft}
        onRenameSubmit={submitRename}
        onCancelRename={cancelRename}
        actionsMenuId={actionsMenu?.kind === 'character' ? actionsMenu.id : null}
        groupActionsMenuId={actionsMenu?.kind === 'group' ? actionsMenu.id : null}
        onOpenCharacterMenu={showActionsMenu}
        onContextCharacterMenu={handleContextCharacterMenu}
        onOpenGroupMenu={showGroupActionsMenu}
        onContextGroupMenu={handleContextGroupMenu}
        runningCharacterIds={runningCharacterIds}
        drafts={sidebarDrafts}
        outboxes={outboxes}
        status={status}
        connected={chromeConnected}
        nativeEngine={nativeEngine}
        loading={loading}
        syncing={syncing}
        syncingChromeAuthFor={syncingChromeAuthFor}
        chromeAuthFeedback={chromeAuthFeedback}
        axSelected={axSelected}
        axReady={axReady}
        providerStatusOpen={providerStatusOpen}
        onToggleProviderStatus={toggleProviderStatus}
        onSyncChrome={triggerSyncChrome}
        onSyncChromeAuth={handleSyncChromeAuth}
        onOpenSetup={openSetupPanel}
        onOpenAuth={handleOpenAuth}
        onOpenTransport={openTransportPanel}
        chromeProvider={chromeProvider}
        onChromeProviderChange={setChromeProvider}
        chromeSessions={chromeSessions}
        chromeLoading={chromeLoading}
        chromeError={chromeError}
        openingChrome={openingChrome}
        onRefreshChromeSessions={refreshChromeSessions}
        onOpenChromeSession={openChromeSession}
        themeToggle={themeToggle}
      />
      )}

      {/* Main Stage (supports whole-stage drag & drop for files/images) */}
      <div
        className={`chats-stage${dragOver ? ' is-drag-over' : ''}`}
        onDragEnter={(e) => {
          if (axSelected || !e.dataTransfer?.types?.includes('Files')) return
          e.preventDefault()
          dragDepth.current += 1
          setDragOver(true)
        }}
        onDragOver={(e) => {
          if (axSelected || !e.dataTransfer?.types?.includes('Files')) return
          e.preventDefault()
        }}
        onDragLeave={(e) => {
          if (axSelected || !e.dataTransfer?.types?.includes('Files')) return
          e.preventDefault()
          dragDepth.current = Math.max(0, dragDepth.current - 1)
          if (dragDepth.current === 0) setDragOver(false)
        }}
        onDrop={(e) => {
          dragDepth.current = 0
          setDragOver(false)
          if (axSelected || !e.dataTransfer?.files?.length) return
          e.preventDefault()
          void handleStageFiles(e.dataTransfer.files)
        }}
      >
        <header className="chats-stage-toolbar" data-chats-focus-bar={viewMode === 'focus' && focusSummary ? 'true' : undefined}>
          <button
            type="button"
            className="chats-toolbar-btn chats-mobile-nav"
            onClick={() => {
              setFindFor(undefined)
              setMobileDirectoryOpen(true)
            }}
            title={isZh ? '返回会话' : 'Chats'}
            aria-label={isZh ? '返回会话' : 'Chats'}
          >
            <Icon name="arrow-left" />
          </button>

          <div className="chats-thread-identity">
            {currentGroup && <WebAiGroupAvatarCluster group={currentGroup} characters={characters} />}
            {(viewMode === 'focus' || viewMode === 'webview') && focusSummary && (
              <span className="chats-header-provider-avatar">
                <WebAiProviderAvatar
                  providerId={focusSummary.providerId}
                  state={sending ? 'working' : 'idle'}
                  className="chats-character-avatar"
                />
              </span>
            )}
            <div className="chats-thread-label" key={currentGroup?.id ?? ((viewMode === 'focus' || viewMode === 'webview') ? focusId : 'grid')}>
              <div className="chats-thread-title-row">
                <h2 title={currentGroup?.name ?? focusDisplayName ?? uiText('Web AI')}>
                  {currentGroup?.name ??
                    (viewMode === 'grid' ? (isZh ? '并行多聊' : 'Parallel Grid') : focusDisplayName || uiText('Web AI'))}
                </h2>
                {(viewMode === 'focus' || viewMode === 'webview') && focusSummary && focusProviderProfile && focusDisplayName !== focusShortLabel && (
                  <span
                    className="chats-header-provider-badge"
                    data-provider-id={focusSummary.providerId}
                    style={{ '--provider-color': focusProviderProfile.color } as React.CSSProperties}
                  >
                    {focusShortLabel}
                  </span>
                )}
              </div>
              {currentGroup && (() => {
                const groupMembers = resolveGroupMembers(currentGroup, characters)
                const memberNames = groupMembers.map((m) => m.name).join(', ')
                return (
                  <span className="chats-header-status-line" title={memberNames || undefined}>
                    <span className="chats-header-status-text">
                      {isZh ? `${currentGroup.memberIds.length} 位成员` : `${currentGroup.memberIds.length} members`}
                      {memberNames ? ` · ${memberNames}` : ''}
                    </span>
                  </span>
                )
              })()}
              {(viewMode === 'focus' || viewMode === 'webview') && focusSummary && (
                <span className="chats-header-status-line">
                  <i className={`chats-header-status-dot ${focusHeaderDotState}`} />
                  <span className="chats-header-status-text">{focusSummary.accountId && `${focusSummary.accountId} · `}{focusHeaderStatusText}</span>
                  {!axSelected && focusActiveToolCount > 0 && (
                    <span className="chats-header-active-tools">
                      · {isZh ? `已开启 ${focusActiveToolCount} 项` : `${focusActiveToolCount} active`}
                    </span>
                  )}
                </span>
              )}
              {viewMode === 'grid' && (
                <span>
                  {targetCharacterIds.length > 0
                    ? isZh
                      ? `已选 ${targetCharacterIds.length} 个 AI 并行对比`
                      : `${targetCharacterIds.length} AIs selected`
                    : isZh
                      ? '在下方或左侧勾选多个 AI 同时提问'
                      : 'Select multiple AIs below or in the sidebar'}
                </span>
              )}
            </div>
          </div>

          <div className="chats-thread-controls">
            {currentGroup && (
              <button
                type="button"
                className="chats-icon-btn"
                disabled={sending || Boolean(currentOutbox)}
                title={isZh ? '管理群组' : 'Manage group'}
                aria-label={isZh ? '管理群组' : 'Manage group'}
                onClick={() => setGroupEditor(currentGroup)}
              >
                <Icon name="settings-gear" />
              </button>
            )}
            {viewMode === 'focus' && !axSelected && requiresSignIn && focusSummary && (() => {
              const isChallenge =
                focusNativeAuth?.state === 'challenge_required' ||
                focusNativeAuth?.state === 'challenge_blocked' ||
                focusProvider?.status === 'challenge_blocked'
              return (
              <>
                {focusUsesNative && chromeConnected && !isChallenge && (
                  <button
                    type="button"
                    className="chats-toolbar-btn"
                    data-chats-sync-chrome-auth="true"
                    disabled={Boolean(syncingChromeAuthFor)}
                    title={isZh ? '从已登录的 Chrome 浏览器一键导入会话凭据' : 'Import session credentials from Chrome'}
                    onClick={() => void handleSyncChromeAuth(focusSummary.providerId)}
                  >
                    <Icon
                      name={
                        syncingChromeAuthFor === focusSummary.providerId || syncingChromeAuthFor === 'all'
                          ? 'loading'
                          : 'cloud-download'
                      }
                    />
                    <span>
                      {syncingChromeAuthFor === focusSummary.providerId || syncingChromeAuthFor === 'all'
                        ? isZh
                          ? '导入中…'
                          : 'Syncing…'
                        : isZh
                          ? '同步凭据'
                          : 'Sync'}
                    </span>
                  </button>
                )}
                {!heroShowingSignInCta && (
                  <button
                    type="button"
                    className="chats-toolbar-btn chats-unlogged-btn"
                    data-chats-unlogged="true"
                    title={focusProvider?.statusDetail || (isZh ? '应用内打开官方登录窗口' : 'Sign in to official page in App')}
                    onClick={() => {
                      const targetUrl = focusProvider?.url || focusProviderProfile?.url
                      if (focusUsesNative) {
                        if (isChallenge) chooseMode('webview')
                        else handleOpenAuth(focusSummary.providerId, targetUrl)
                      } else if (targetUrl) {
                        void api.openExternal(targetUrl).catch((cause) => setActionError((cause as Error).message))
                      }
                    }}
                  >
                    {isChallenge
                      ? isZh ? '去验证' : 'Verify'
                      : focusUsesNative
                        ? isZh ? '登录' : 'Sign in'
                        : isZh ? '去登录' : 'Sign in'}
                    <Icon name={focusUsesNative ? (isChallenge ? 'shield' : 'key') : 'link-external'} />
                  </button>
                )}
                <button
                  type="button"
                  className="chats-icon-btn"
                  disabled={syncing}
                  title={isZh ? '检查登录状态' : 'Recheck sign-in'}
                  aria-label={isZh ? '检查登录' : 'Check sign-in'}
                  onClick={() => void syncChrome()}
                >
                  <Icon name="refresh" />
                </button>
              </>
              )
            })()}
            {!currentGroup && characters.length > 0 && focusSummary && focusSummary.providerId !== 'fixture' && !focusRetired && (
              <div className="chats-mode-toggle" role="group" aria-label={isZh ? '对话视图模式' : 'Chat layout mode'}>
                <button
                  type="button"
                  data-chats-mode="focus"
                  aria-pressed={viewMode === 'focus'}
                  title={isZh ? '单聊专注视图 (/focus)' : 'Focus single chat (/focus)'}
                  onClick={() => chooseMode('focus')}
                >
                  <Icon name="comment-discussion" />
                  <span>{isZh ? '单聊' : 'Focus'}</span>
                </button>
                <button
                  type="button"
                  data-chats-mode="webview"
                  aria-pressed={viewMode === 'webview'}
                  title={isZh ? '在应用内无缝切换官方网页端视图' : 'Switch to embedded official Web View'}
                  onClick={() => chooseMode('webview')}
                >
                  <Icon name="globe" />
                  <span>{isZh ? '网页端' : 'Web'}</span>
                </button>
              </div>
            )}
            {viewMode === 'focus' && focusSummary && (
              <>
                {focusProviderProfile && (
                  <button
                    type="button"
                    className="chats-icon-btn"
                    title={isZh ? `在 Chrome 中打开 ${focusShortLabel}` : `Open ${focusShortLabel} in Chrome`}
                    aria-label={isZh ? '在 Chrome 中打开' : 'Open in Chrome'}
                    onClick={() => {
                      const url = focusSummary.sessionUrl || focusProvider?.url || focusProviderProfile.url
                      void api.openExternal(url).catch((cause) => setActionError((cause as Error).message))
                    }}
                  >
                    <Icon name="link-external" />
                  </button>
                )}
                <button
                  type="button"
                  className={`chats-icon-btn chats-access-icon-btn${(focusSummary.access?.grants.length ?? 0) > 0 ? ' has-grants' : ''}`}
                  data-chats-access-trigger="true"
                  title={isZh ? '管理此会话的员工授权（独立于 Board）' : 'Manage employee access for this conversation (independent of Boards)'}
                  aria-label={isZh ? '员工授权' : 'Employee Access'}
                  onClick={() => setAccessModalChat({ id: focusSummary.id, name: focusSummary.name })}
                >
                  <Icon name="shield" />
                  {(focusSummary.access?.grants.length ?? 0) > 0 && (
                    <em className="chats-access-trigger-badge">{focusSummary.access?.grants.length}</em>
                  )}
                </button>
                <button
                  type="button"
                  className="chats-icon-btn"
                  title={isZh ? '搜索对话 (⌘F)' : 'Find in conversation (⌘F)'}
                  aria-label={isZh ? '搜索对话' : 'Find in conversation'}
                  aria-pressed={findOpen}
                  onClick={findOpen ? closeFind : openFind}
                >
                  <Icon name="search" />
                </button>
                <button
                  type="button"
                  className="chats-toolbar-btn chats-new-chat-pill"
                  title={isZh ? '开启全新上下文，保留本地历史 (/new)' : 'Start fresh remote chat, keep history (/new)'}
                  aria-label={isZh ? '新对话' : 'New Chat'}
                  disabled={focusChanging || hasQueuedFor(focusSummary.id)}
                  onClick={() => void handleNewChat(focusSummary.id)}
                >
                  <Icon name="add" />
                  <span>{isZh ? '新对话' : 'New Chat'}</span>
                </button>
              </>
            )}
            {viewMode === 'grid' && targetCharacterIds.length > 1 && (
              <div className="chats-mode-toggle" data-chats-grid-cols="true" role="group" aria-label={isZh ? '列数' : 'Grid columns'}>
                {([1, 2, 3] as const).map((cols) => (
                  <button
                    key={cols}
                    type="button"
                    data-chats-grid-cols={cols}
                    aria-pressed={effectiveCols === cols}
                    title={isZh ? `${cols} 列显示` : `${cols} column${cols > 1 ? 's' : ''}`}
                    onClick={() => setGridCols(cols)}
                  >
                    <span>{cols}×</span>
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              className="chats-icon-btn"
              title={isZh ? '更多会话操作' : 'More chat actions'}
              aria-label={isZh ? '更多会话操作' : 'More chat actions'}
              aria-haspopup="menu"
              aria-expanded={actionsMenu?.kind === 'header'}
              onClick={(event) => showActionsMenu(null, event.currentTarget)}
            >
              <Icon name="ellipsis" />
            </button>
          </div>
        </header>

        {status && !axSelected && targetCharacterIds.length > 0 && needsRelay && (
          <aside className="chats-relay-notice" aria-label={isZh ? '连接 Chrome' : 'Chrome connection'}>
            <div className="chats-relay-summary">
              <Icon name="plug" />
              <div>
                <strong>
                  {status.extensionListenError
                    ? isZh
                      ? 'Chrome 扩展通道未能启动'
                      : 'Chrome relay could not start'
                    : status.extensionNeedsUpdate
                      ? isZh
                        ? 'Chrome 扩展正在同步更新'
                        : 'Chrome extension update required'
                      : isZh
                        ? '未连接到 Chrome 扩展'
                        : 'Chrome extension not connected'}
                </strong>
                <p>
                  {status.extensionListenError
                    ? isZh
                      ? `本机端口 ${status.extensionPort} 未能启动监听。`
                      : `Core could not listen on port ${status.extensionPort}.`
                    : status.extensionNeedsUpdate
                      ? isZh
                        ? '已尝试自动重载扩展；如未恢复，请在 chrome://extensions 点击刷新 Aexus Bot Chats Relay。'
                        : 'Auto-reload was triggered; if it stays offline, click Reload on Aexus Bot Chats Relay in chrome://extensions.'
                      : isZh
                        ? '在你登录 AI 网站的 Chrome 用户资料中启用 Aexus Bot 扩展，草稿会自动保留。'
                        : 'Enable the Aexus Bot extension in the Chrome profile you use for AI sites. Your draft is saved.'}
                </p>
              </div>
              <button
                type="button"
                className="chats-toolbar-btn"
                aria-controls="chats-relay-setup"
                aria-expanded={setupOpen}
                onClick={() => setSetupOpen(!setupOpen)}
              >
                {isZh ? '连接指南' : 'Set up Chrome'}
              </button>
              <button
                type="button"
                className="chats-toolbar-btn"
                disabled={syncing || loading}
                aria-label={isZh ? '重新连接 Chrome' : 'Reconnect Chrome'}
                title={isZh ? '重新连接 Chrome' : 'Reconnect Chrome'}
                onClick={() => void syncChrome()}
              >
                <Icon name="refresh" />
                {isZh ? '重新连接' : 'Reconnect'}
              </button>
            </div>
            <div id="chats-relay-setup" className="chats-relay-setup" hidden={!setupOpen}>
              <ol>
                <li>
                  {isZh ? '用已登录 AI 网站的 Chrome 用户资料打开' : 'In the Chrome profile signed in to your AI sites, open'}{' '}
                  <code>chrome://extensions</code>
                </li>
                <li>
                  {isZh
                    ? '开启「开发者模式」，点「加载已解压的扩展程序」，选择下面的文件夹。'
                    : 'Turn on Developer mode, select Load unpacked, and choose the folder below.'}
                </li>
              </ol>
              {api.mode === 'web' && (
                <p>{isZh ? '扩展需加载在运行 Core 的机器上。' : 'Load the extension on the machine running Core.'}</p>
              )}
              <div className="chats-relay-path">
                <code>{status.extensionDir}</code>
                <button
                  type="button"
                  className="chats-toolbar-btn"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(status.extensionDir)
                      setCopiedPath(true)
                    } catch (cause) {
                      setActionError((cause as Error).message)
                    }
                  }}
                >
                  <Icon name="copy" />
                  {copiedPath ? (isZh ? '已复制' : 'Copied') : isZh ? '复制路径' : 'Copy folder'}
                </button>
              </div>
            </div>
          </aside>
        )}

        {freshContext && viewMode === 'focus' && freshContext === focusId && (
          <div className="chats-context-note" role="status">
            <Icon name="refresh" />
            <span>
              {isZh
                ? '下一条消息将开启全新远端上下文，本地历史记录已保留。'
                : 'Your next message starts a fresh context. History is preserved.'}
            </span>
          </div>
        )}

        {visibleError && (
          <div className="chats-action-error" role="alert">
            <Icon name="warning" className="chats-action-error-icon" />
            <span className="chats-action-error-text">{visibleError}</span>
            {actionError && (
              <button
                type="button"
                className="chats-icon-btn"
                title={isZh ? '关闭提示' : 'Dismiss'}
                aria-label={isZh ? '关闭提示' : 'Dismiss'}
                onClick={() => setActionError('')}
              >
                <Icon name="close" />
              </button>
            )}
            {!actionError && loadError && (
              <button
                type="button"
                className="chats-toolbar-btn"
                onClick={() => {
                  void loadCharacters()
                  for (const id of watchedIds) void loadCharacterDetail(id, true)
                }}
              >
                {isZh ? '重新加载' : 'Reload'}
              </button>
            )}
          </div>
        )}

        {currentGroup ? (
          <WebAiGroupTranscript
            key={currentGroup.id}
            group={currentGroup}
            details={detailsById}
            active={active}
            followRequest={followRequest}
            pending={targetCharacterIds.every((id) => pendingFor(id)) ? pendingSubmissions[draftKey]?.message : undefined}
            {...replyActions}
            onRetry={(_id, round) => {
              updateDraft((draft) =>
                mergeDrafts(
                  { prompt: round.prompt, attachments: round.attachments.map(({ id, name, isImage, size }) => ({ id, name, isImage, size })) },
                  draft,
                ),
              )
              composerRef.current?.focus()
            }}
          />
        ) : viewMode === 'webview' && focusSummary ? (
          <WebAiEmbeddedView
            key={`webview:${focusSummary.id}`}
            active={active && viewMode === 'webview'}
            target="web"
            id={focusSummary.id}
            providerId={focusSummary.providerId}
            providerLabel={focusProviderProfile?.label ?? focusSummary.name}
            providerColor={focusProviderProfile?.color}
            url={focusSummary.sessionUrl || focusProvider?.url || focusProviderProfile?.url}
            isZh={isZh}
            nativeSupported={api.mode !== 'web' && nativeEngine}
            overlayBlocked={Boolean(
              parentOverlayOpen ||
                createOpen ||
                deleteTarget ||
                deleteGroupTarget ||
                batchOpen ||
                readerModal ||
                lightbox ||
                actionsMenu ||
                optionsOpen ||
                providerStatusOpen ||
                transportPanel ||
                groupEditor ||
                queuedEdit,
            )}
            chromeConnected={connected}
            syncingChrome={Boolean(syncingChromeAuthFor)}
            onSyncChromeAuth={() => void handleSyncChromeAuth(focusSummary.providerId)}
            onBackToNative={() => {
              chooseMode('focus')
              void onRefreshStatus()
            }}
            onSynced={() => void onRefreshStatus()}
          />
        ) : viewMode === 'focus' && focusSummary ? (
          <WebAiTranscript
            key={`transcript:${focusSummary.id}`}
            summary={focusSummary}
            character={activeFocusChar}
            active={active}
            followRequest={followRequest}
            pending={focusPending}
            unavailable={focusUnavailable}
            findOpen={findOpen}
            findInput={searchRef}
            onCloseFind={closeFind}
            emptySlot={emptyHeroSlot}
            {...replyActions}
          />
        ) : (
          <div className="chats-stage-body chats-grid-scroll">
            {targetCharacterIds.length ? (
              (() => {
                const gridItems = targetCharacterIds.map((id) => {
                  const char = detailsById[id]
                  const summary = characters.find((character) => character.id === id)!
                  const profile = getProviderProfile(summary.providerId)
                  const pending = pendingFor(id)
                  const latestRound = pending ? undefined : getLatestRound(char)
                  const outgoing = pending ?? latestRound
                  const promptText = outgoing?.prompt?.trim() || ''
                  return { id, char, summary, profile, pending, latestRound, outgoing, promptText }
                })
                // Deduplicate identical user prompt bubbles across parallel Grid cards into ONE shared turn header.
                let sharedPromptText = ''
                let sharedSample: (typeof gridItems)[number] | undefined
                if (gridItems.length > 1) {
                  const counts = new Map<string, { count: number; sample: (typeof gridItems)[number] }>()
                  for (const item of gridItems) {
                    if (!item.promptText) continue
                    const existing = counts.get(item.promptText)
                    if (existing) existing.count += 1
                    else counts.set(item.promptText, { count: 1, sample: item })
                  }
                  let bestCount = 1
                  for (const [text, entry] of counts) {
                    if (entry.count > bestCount) {
                      bestCount = entry.count
                      sharedPromptText = text
                      sharedSample = entry.sample
                    }
                  }
                }
                return (
                  <div className="chats-grid-turn-wrap">
                    {sharedPromptText && sharedSample && (
                      <div className="chats-grid-shared-prompt" data-chats-grid-shared-prompt="true">
                        <div className="chats-outgoing">
                          <div className="chats-prompt-actions">
                            <button
                              type="button"
                              className="chats-icon-btn"
                              title={isZh ? '复制消息' : 'Copy message'}
                              aria-label={isZh ? '复制消息' : 'Copy message'}
                              onClick={() => void copyReply(sharedSample!.outgoing?.prompt || sharedPromptText)}
                            >
                              <Icon name="copy" />
                            </button>
                          </div>
                          <div className="chats-prompt-bubble">
                            <MessageBubbleTail />
                            <div className="chats-bubble-heading is-outgoing">{isZh ? '我' : 'You'}</div>
                            <div className="chats-prompt-text">{sharedSample.outgoing?.prompt || sharedPromptText}</div>
                            {Boolean(sharedSample.outgoing?.attachments.length) && (
                              <div className="chats-grid-shared-attachments">
                                {sharedSample.outgoing!.attachments.map((file) => (
                                  <span className="attachment-pill" key={file.id}>
                                    <Icon name="attach" />
                                    {file.name}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                          <span
                            className="message-author-avatar chats-message-avatar is-outgoing"
                            data-author-kind="operator"
                            aria-label={isZh ? '我' : 'You'}
                          >
                            <UserMessageAvatar profile={userProfile} />
                          </span>
                        </div>
                      </div>
                    )}
                    <div className={`reply-grid cols-${effectiveCols}`}>
                      {gridItems.map(({ id, char, summary, profile, pending, latestRound, promptText }) => (
                        <WebAiGridReply
                          key={id}
                          id={id}
                          name={summary.name}
                          provider={getProviderShortLabel(profile, isZh)}
                          providerId={summary.providerId}
                          round={latestRound}
                          pending={pending}
                          index={Math.max(0, (char?.rounds.length ?? 1) - 1)}
                          loading={!char}
                          inGrid
                          hidePrompt={Boolean(sharedPromptText && promptText === sharedPromptText)}
                          {...replyActions}
                        />
                      ))}
                    </div>
                  </div>
                )
              })()
            ) : !characters.length && catalogReady ? (
              <div className="chats-start-empty" data-chats-start-empty="true">
                <div className="chats-start-empty-card hub-empty-state">
                  <div className="hub-empty-state__icon chats-start-empty-icon" aria-hidden="true">
                    <Icon name="comment-discussion" />
                  </div>
                  <h3 className="hub-empty-state__title">
                    {isZh ? '开启网页 AI 对话' : 'Start a Web AI chat'}
                  </h3>
                  <p className="hub-empty-state__desc">
                    {isZh
                      ? '支持 ChatGPT、Gemini、Grok、Claude、DeepSeek、Kimi、豆包与通义千问，一站式新建或导入对话。'
                      : 'Chat with ChatGPT, Gemini, Grok, Claude, DeepSeek, Kimi, Doubao, and Qwen in one place.'}
                  </p>
                  <div className="hub-empty-state__actions chats-start-empty-actions">
                    <button type="button" className="chats-new-btn chats-primary-btn" onClick={startCreate}>
                      <Icon name="add" />
                      <span>{isZh ? '新建会话' : 'New Conversation'}</span>
                    </button>
                    <button type="button" className="chats-toolbar-btn" onClick={startImportModal}>
                      <Icon name="cloud-download" />
                      <span>{isZh ? '导入会话' : 'Import Conversation'}</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : viewMode === 'grid' && characters.length ? (
              <div className="chats-grid-empty" data-chats-grid-empty="true">
                <div className="chats-grid-empty-head">
                  <Icon name="grid" className="chats-grid-empty-icon" />
                  <h3>{isZh ? '并行多 AI 对比' : 'Compare AIs in Parallel'}</h3>
                  <p>
                    {isZh
                      ? '点击下方 AI 快速加入并行对比，或直接在左侧勾选。'
                      : 'Pick AIs below to message them simultaneously, or check them in the sidebar.'}
                  </p>
                </div>
                <div className="chats-grid-quick-picks" role="group" aria-label={isZh ? '快速选择 AI' : 'Quick select AIs'}>
                  {characters.map((char) => {
                    const prof = getProviderProfile(char.providerId)
                    const label = isZh && char.name === prof.shortLabel && prof.shortLabelZh ? prof.shortLabelZh : char.name
                    return (
                      <button
                        key={char.id}
                        type="button"
                        className="chats-grid-quick-chip"
                        data-grid-quick-pick={char.id}
                        onClick={() => handleToggleGridSelect(char.id, true)}
                      >
                        <WebAiProviderAvatar providerId={char.providerId} size={18} />
                        <span>{label}</span>
                        <Icon name="add" />
                      </button>
                    )
                  })}
                </div>
                <div className="chats-grid-empty-actions">
                  <button
                    type="button"
                    className="chats-new-btn chats-primary-btn"
                    data-grid-select-all="true"
                    onClick={() => setSelectedIds(characters.slice(0, 6).map((c) => c.id))}
                  >
                    <Icon name="check-all" />
                    <span>
                      {characters.length > 6
                        ? isZh ? '快速选择前 6 个 AI' : 'Select top 6 AIs'
                        : isZh ? `全选 ${characters.length} 个 AI` : `Select all ${characters.length} AIs`}
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              <p className="chats-stage-empty">
                {isZh ? '正在加载会话…' : 'Loading conversations…'}
              </p>
            )}
          </div>
        )}

        {currentOutbox && (
          <WebAiOutbox
            key={`outbox:${draftKey}`}
            box={currentOutbox}
            isZh={isZh}
            offline={needsRelay || (viewMode === 'focus' && !axSelected && requiresSignIn)}
            recipientName={viewMode !== 'focus' ? (id) => summaries.get(id)?.name ?? id : undefined}
            onPause={() => updateOutbox(draftKey, (box) => ({ ...box, paused: true }))}
            onResume={() => updateOutbox(draftKey, (box) => ({ messages: box.messages, paused: false }))}
            onEdit={editQueuedMessage}
            onMove={moveQueuedMessage}
            onRemove={removeQueuedMessage}
          />
        )}

        {/* Unified Multi-Session Composer */}
        {!focusRetired && viewMode !== 'webview' && (characters.length > 0 || currentGroup) && (() => {
          const gridNoTargets = viewMode === 'grid' && targetCharacterIds.length === 0
          return (
          <div className={`chats-composer${gridNoTargets ? ' is-grid-empty-targets' : ''}`}>
            {showSlashPalette && (
              <div
                className="slash-palette"
                id="chats-command-list"
                data-chats-slash-palette="true"
                role="listbox"
                aria-label={isZh ? '快捷命令' : 'Commands'}
              >
                {nativeTarget && (
                  <div className="slash-palette-native-header">
                    <span>{isZh ? '快捷命令' : 'Commands'}</span>
                    <button
                      type="button"
                      className="slash-palette-sync-btn"
                      disabled={nativePicker.refreshing}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => void nativePicker.refreshTrigger('/')}
                    >
                      <Icon name="refresh" />
                      <span>{nativePicker.refreshing ? (isZh ? '同步中…' : 'Syncing…') : (isZh ? '同步' : 'Sync')}</span>
                    </button>
                  </div>
                )}
                {nativeSlashChoices.length > 0 && (
                  <div className="slash-palette-group">
                    <div className="slash-palette-group-title">
                      {isZh
                        ? `${focusShortLabel} 快捷动作`
                        : `${focusShortLabel} Actions`}
                    </div>
                    {nativeSlashChoices.map((entry, idx) => {
                      const isSelected = activeUnifiedSlash?.kind === 'native' && activeUnifiedSlash.entry === entry
                      return (
                        <button
                          key={`native:${entry.choice.kind}:${entry.choice.label}`}
                          type="button"
                          id={`chats-command-native-${idx}`}
                          role="option"
                          aria-selected={isSelected}
                          className="slash-palette-item"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => pickNativeSlashChoice(entry.choice)}
                        >
                          <span className="slash-palette-icon">
                            <Icon name={entry.icon} />
                          </span>
                          <span className="slash-palette-main">
                            <strong>{entry.displayCmd}</strong>
                            {entry.displayDesc && <span className="slash-palette-desc">{entry.displayDesc}</span>}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
                {(['capability', 'session'] as const).map((group) => {
                  const groupItems = slashMatches.filter((item) => item.group === group)
                  if (!groupItems.length) return null
                  const capabilityHeading =
                    viewMode === 'grid'
                      ? gridSelectedProviders.length === 1
                        ? (() => {
                            const onlyLabel = getProviderShortLabel(getProviderProfile(gridSelectedProviders[0]), isZh)
                            return isZh ? `${onlyLabel} 可用能力` : `${onlyLabel} Capabilities`
                          })()
                        : isZh
                          ? '快捷命令'
                          : 'Slash commands'
                      : isZh
                        ? `${focusShortLabel} 可用能力`
                        : `${focusShortLabel} Capabilities`
                  return (
                    <div key={group} className="slash-palette-group">
                      <div className="slash-palette-group-title">
                        {group === 'capability'
                          ? capabilityHeading
                          : isZh
                            ? '会话与视图命令'
                            : 'Session & View'}
                      </div>
                      {groupItems.map((item) => {
                        const isSelected = activeUnifiedSlash?.kind === 'command' && activeUnifiedSlash.item === item
                        return (
                          <button
                            key={item.cmd}
                            type="button"
                            id={`chats-command-${item.cmd.slice(1)}`}
                            role="option"
                            aria-selected={isSelected}
                            className="slash-palette-item"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              setSlashIndex(0)
                              void executeSlashCommand(item.cmd)
                            }}
                          >
                            <span className="slash-palette-icon">
                              <Icon name={item.icon} />
                            </span>
                            <span className="slash-palette-main">
                              <strong>{item.cmd}</strong>
                              <span className="slash-palette-desc">{item.desc}</span>
                            </span>
                            {item.toolId && (
                              <span className={`slash-palette-state${item.active ? ' is-on' : ''}`}>
                                {item.active ? (isZh ? '已开启' : 'ON') : isZh ? '关闭' : 'OFF'}
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>
                  )
                })}
              </div>
            )}
            {showNativePicker && (
              <NativeComposerOptions
                picker={nativePicker}
                isZh={isZh}
                nativeEngine={nativeEngine}
                providerLabel={focusShortLabel}
                hasDraftToSave={Boolean(prompt.replace(/(?:^|\s)@[^\s]*$/, '').trim())}
                onSaveDraftAsSkill={() => openSaveTextAsSkill(prompt)}
                onOpenSkillModal={(mode) => setSkillModalState({ mode })}
              />
            )}
            {(draftSkills.length > 0 || composerSelections.length > 0) && (
              <div className="chats-composer-chips-row">
                <ChatSkillChips
                  skills={draftSkills}
                  isZh={isZh}
                  onRemove={removeLocalSkillFromDraft}
                  onInspect={(skill) => setSkillModalState({ mode: 'browse', skillId: skill.id })}
                />
                <NativeComposerChips
                  selections={composerSelections}
                  providerLabel={focusShortLabel}
                  onRemove={nativePicker.remove}
                  isZh={isZh}
                />
              </div>
            )}

            {viewMode === 'grid' && targetCharacterIds.length > 0 && (
              <div className="chats-target-strip" aria-label={isZh ? '收件会话' : 'Recipients'}>
                <span>{isZh ? '并行发送给' : 'Send in parallel to'}</span>
                {targetCharacterIds.map((id) => {
                  const target = characters.find((character) => character.id === id)
                  if (!target) return null
                  return (
                    <span key={id} className="chats-target-chip">
                      <WebAiProviderAvatar providerId={target.providerId} size={14} />
                      <span>{target.name}</span>
                      <button
                        type="button"
                        className="chats-target-chip-remove"
                        data-remove-grid-target={id}
                        aria-label={isZh ? `移除 ${target.name}` : `Remove ${target.name}`}
                        title={isZh ? `移除 ${target.name}` : `Remove ${target.name}`}
                        onClick={() => handleToggleGridSelect(id, false)}
                      >
                        <Icon name="close" />
                      </button>
                    </span>
                  )
                })}
              </div>
            )}

            {gridNoTargets && (
              <div className="chats-grid-composer-hint" role="status" data-chats-grid-composer-hint="true">
                <Icon name="info" />
                <span>{isZh ? '请先在上方或左侧选择至少 1 个 AI 即可并行发送' : 'Select at least 1 AI above or in the sidebar to send in parallel'}</span>
              </div>
            )}

            {attachments.length > 0 && (
              <div className="attachment-strip" data-chats-attachments="true">
                {attachments.map((att) => {
                  const isImg = Boolean(att.isImage || att.preview || /\.(?:png|jpe?g|webp|gif|bmp|avif)$/i.test(att.name))
                  const sizeLabel = formatFileSize(att.size)
                  if (isImg) {
                    return (
                      <div key={att.id} className="chats-attachment-card is-image" data-attachment-name={att.name}>
                        {att.preview ? (
                          <img className="chats-draft-thumbnail" src={att.preview} alt={att.name} />
                        ) : (
                          <span className="chats-draft-thumbnail chats-draft-thumbnail-placeholder" aria-hidden="true">
                            <Icon name="file-media" />
                          </span>
                        )}
                        <div className="chats-attachment-card-meta">
                          <span className="chats-attachment-card-name" title={att.name}>{att.name}</span>
                          {sizeLabel && <small className="chats-attachment-card-size">{sizeLabel}</small>}
                        </div>
                        <button
                          type="button"
                          data-remove-attachment="true"
                          title={isZh ? `移除 ${att.name}` : `Remove ${att.name}`}
                          aria-label={isZh ? `移除 ${att.name}` : `Remove ${att.name}`}
                          className="chats-icon-btn chats-attachment-remove-btn"
                          onClick={() =>
                            updateDraft((draft) => ({
                              ...draft,
                              attachments: draft.attachments.filter((file) => file.id !== att.id),
                            }))
                          }
                        >
                          <Icon name="close" />
                        </button>
                      </div>
                    )
                  }
                  return (
                    <span key={att.id} className="attachment-pill" data-attachment-name={att.name}>
                      <Icon name="attach" />
                      <span>{att.name}</span>
                      {sizeLabel && <small className="chats-attachment-pill-size">{sizeLabel}</small>}
                      <button
                        type="button"
                        data-remove-attachment="true"
                        title={isZh ? `移除 ${att.name}` : `Remove ${att.name}`}
                        aria-label={isZh ? `移除 ${att.name}` : `Remove ${att.name}`}
                        className="chats-icon-btn chats-attachment-remove-btn"
                        onClick={() =>
                          updateDraft((draft) => ({
                            ...draft,
                            attachments: draft.attachments.filter((file) => file.id !== att.id),
                          }))
                        }
                      >
                        <Icon name="close" />
                      </button>
                    </span>
                  )
                })}
              </div>
            )}

            {draftAccountNotices.length > 0 && (
              <div className="chats-account-image-notice" role="status">
                <div>{draftAccountNotices.map(account => <div key={account.id}><strong>{account.label}</strong> · {claudeImageNotice(account.imageStatus,isZh)}</div>)}</div>
                <button type="button" className="chats-cap-inline-link" onClick={() => setAccountRefresh(n => n + 1)}>{isZh ? '重新检查' : 'Check again'}</button>
              </div>
            )}
            {uploading && (
              <span className="chats-reply-status" role="status">
                {isZh ? '正在添加附件…' : 'Adding attachments…'}
              </span>
            )}
            {overlappingRun && (
              <span className="chats-reply-status" role="status">
                {isZh ? '所选会话正在另一处生成回复。' : 'A selected conversation is replying in another view.'}
              </span>
            )}

            {/* Truthful Unified Capability, Model & Thinking Effort Dock (zero fake buttons!) */}
            {viewMode === 'focus' && focusSummary && fallbackFocusChar && !focusRetired && (
              <WebAiCapabilityBar
                key={focusSummary.id}
                character={{
                  ...(activeFocusChar ?? fallbackFocusChar),
                  ...(focusOptimisticModel ? { model: focusOptimisticModel } : {}),
                  ...(focusOptimisticEffort ? { effort: focusOptimisticEffort } : {}),
                }}
                providerView={focusProvider}
                nativeAuthEntry={focusNativeAuth}
                isZh={isZh}
                connected={chromeConnected}
                nativeEngine={focusUsesNative}
                axSelected={axSelected}
                busy={sending || overlappingRun}
                pendingToolId={focusPendingToolId}
                pendingConnectorId={focusId ? (pendingConnectorById[focusId] ?? null) : null}
                switchingModel={focusSwitchingModel}
                switchingEffort={focusSwitchingEffort}
                optionsOpen={optionsOpen}
                optionsLoading={optionsLoading}
                optionsError={optionsError?.id === focusId ? optionsError?.message : undefined}
                liveOptions={focusEffectiveOptions}
                connectors={focusId ? (connectorsById[focusId] ?? []) : []}
                onToggleOptions={handleToggleDockOptions}
                onRefreshOptions={handleRefreshDockOptions}
                onSelectModel={handleSelectDockModel}
                onSelectEffort={handleSelectDockEffort}
                onSelectMode={handleSelectDockMode}
                onToggleTool={handleToggleDockTool}
                onToggleConnector={handleToggleDockConnector}
                onOpenWebView={handleOpenWebView}
                onSyncChromeAuth={
                  focusUsesNative && chromeConnected
                    ? () => void handleSyncChromeAuth(focusSummary.providerId)
                    : undefined
                }
                syncingChromeAuth={Boolean(
                  syncingChromeAuthFor === focusSummary.providerId || syncingChromeAuthFor === 'all',
                )}
                onReconnect={syncChrome}
                reconnecting={syncing}
                onOpenSetup={openSetupPanel}
              />
            )}

            <div className="chats-composer-row">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files?.length) void handleStageFiles(e.target.files)
                  e.target.value = ''
                }}
              />
              <textarea
                ref={composerRef}
                id="prompt-input"
                rows={1}
                aria-label={isZh ? '消息' : 'Message'}
                aria-controls={showSlashPalette ? 'chats-command-list' : showNativePicker ? nativePicker.listId : undefined}
                aria-activedescendant={
                  showSlashPalette && activeSlashId
                    ? activeSlashId
                    : showNativePicker && nativePicker.selectedSkill
                      ? `${nativePicker.listId}-${nativePicker.skillChoices.indexOf(nativePicker.selectedSkill)}`
                      : showNativePicker && nativePicker.selected
                        ? `${nativePicker.listId}-${nativePicker.skillChoices.length + nativePicker.choices.indexOf(nativePicker.selected)}`
                        : undefined
                }
                value={prompt}
                disabled={gridNoTargets}
                onFocus={() => setMobileDirectoryOpen(false)}
                onChange={(e) => {
                  if (e.target.value !== '/') slashInsertedByButtonRef.current = null
                  setSlashDismissed(false)
                  setSlashForced(false)
                  setSlashIndex(0)
                  setPrompt(e.target.value)
                  if (!composing.current) nativePicker.sync(e.currentTarget)
                }}
                onSelect={(e) => {
                  if (!composing.current) nativePicker.sync(e.currentTarget)
                }}
                onCompositionStart={() => {
                  composing.current = true
                }}
                onCompositionEnd={(e) => {
                  composing.current = false
                  nativePicker.sync(e.currentTarget)
                }}
                onBlur={() => {
                  composing.current = false
                }}
                onPaste={handlePaste}
                onKeyDown={(e) => {
                  if (composing.current || isImeComposing(e.nativeEvent)) return
                  if (showNativePicker && nativePicker.onKeyDown(e, showSlashPalette)) {
                    if (e.key === 'Escape') {
                      setSlashDismissed(true)
                      if (prompt === '/') {
                        slashInsertedByButtonRef.current = null
                        setPrompt('')
                      }
                    }
                    return
                  }
                  if (e.key === 'Escape' && showSlashPalette) {
                    e.stopPropagation()
                    setSlashForced(false)
                    setSlashDismissed(true)
                    if (prompt === '/') {
                      slashInsertedByButtonRef.current = null
                      setPrompt('')
                    }
                  } else if (showSlashPalette && unifiedSlashEntries.length > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                    e.preventDefault()
                    setSlashIndex(
                      (index) =>
                        (index + (e.key === 'ArrowDown' ? 1 : unifiedSlashEntries.length - 1)) % unifiedSlashEntries.length,
                    )
                  } else if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    if (!e.repeat) void handleSend(true)
                  }
                }}
                placeholder={
                  gridNoTargets
                    ? (isZh ? '先选择要并行对话的 AI…' : 'Select AIs above to message in parallel…')
                    : composerTitle + composerHint
                }
              />
            </div>

            <div className="chats-composer-actions">
              <div className="chats-composer-tools">
                <button
                  type="button"
                  className="chats-icon-btn"
                  title={
                    axSelected
                      ? isZh
                        ? 'Mac AX 模式暂不支持附件上传'
                        : 'Attachments unavailable in Mac AX mode'
                      : focusProviderProfile && !focusProviderProfile.supportsUpload
                        ? isZh
                          ? `${focusShortLabel} 网页端暂不支持文件上传`
                          : `${focusShortLabel} does not support file upload`
                        : isZh
                          ? '添加文件或图片'
                          : 'Attach files or images'
                  }
                  aria-label={isZh ? '添加附件' : 'Attach files'}
                  disabled={gridNoTargets || axSelected || Boolean(viewMode === 'focus' && focusProviderProfile && !focusProviderProfile.supportsUpload)}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Icon name="attach" />
                </button>
                {!axSelected && (
                  <VoiceRecorder
                    conversation={`web-ai:${draftKey}`}
                    disabled={gridNoTargets || Boolean(viewMode === 'focus' && focusProviderProfile && !focusProviderProfile.supportsUpload)}
                    onRecorded={(file) => void handleStageFiles([file])}
                  />
                )}
                <button
                  type="button"
                  className="chats-icon-btn"
                  data-chats-batch-trigger="true"
                  disabled={gridNoTargets || hasRetiredTarget || !targetCharacterIds.length}
                  title={isZh ? '批量发送消息' : 'Send multiple messages'}
                  aria-label={isZh ? '批量发送消息' : 'Send multiple messages'}
                  onClick={() => setBatchOpen(true)}
                >
                  <Icon name="layers" />
                </button>
                {viewMode !== 'group' && !axSelected && (
                  <>
                    <button
                      type="button"
                      className={`chats-icon-btn native-composer-trigger${showNativePicker ? ' is-active' : ''}`}
                      data-chats-mention-trigger="true"
                      disabled={gridNoTargets}
                      aria-label={isZh ? '调用本软件通用 Skill 与云端原生 @' : 'Invoke Aexus Universal @Skills & cloud-native @'}
                      title={isZh ? '调用本软件通用 @Skill 与云端原生 @（清晰区分）' : 'Invoke Aexus Universal @Skills & cloud-native @'}
                      onClick={() => nativePicker.openWith('@')}
                    >
                      @
                    </button>
                    <button
                      type="button"
                      className="chats-icon-btn"
                      data-chats-skills-library-btn="true"
                      aria-label={isZh ? '通用 Skill 库（全厂商复用）' : 'Universal Skills Library (All LLMs)'}
                      title={isZh ? '通用 Skill 库（一次保存，所有 LLM 厂商 @ 复用）' : 'Universal @Skills Library (Reuse across all LLMs)'}
                      onClick={() => setSkillModalState({ mode: localSkills.length ? 'browse' : 'create' })}
                    >
                      <Icon name="sparkle" />
                    </button>
                  </>
                )}
                {viewMode !== 'group' && (
                  <button
                    type="button"
                    className={`chats-icon-btn chats-slash-trigger${showSlashPalette ? ' is-active' : ''}`}
                    data-chats-slash-trigger="true"
                    disabled={gridNoTargets}
                    title={isZh ? '快捷命令与网页原生指令 (/)' : 'Commands & native page actions (/)'}
                    aria-label={isZh ? '快捷命令' : 'Slash commands'}
                    onClick={handleTriggerSlash}
                  >
                    /
                  </button>
                )}
              </div>

              <div className="chats-send-controls">
                {sending && (
                  <button
                    type="button"
                    className="chats-stop-btn chats-stop-pill"
                    data-chats-stop-btn="true"
                    aria-label={isZh ? '停止生成' : 'Stop'}
                    title={isZh ? '停止当前回复并暂停队列 (/stop)' : 'Stop current reply and pause the queue (/stop)'}
                    disabled={stopping}
                    onClick={() => void handleStop()}
                  >
                    <Icon name="primitive-square" />
                    <span>{stopping ? (isZh ? '停止中…' : 'Stopping…') : (isZh ? '停止生成' : 'Stop')}</span>
                  </button>
                )}
                {(!sending || showSlashPalette || Boolean(prompt.trim() || attachments.length)) && (
                  <button
                    type="button"
                    className="chats-new-btn"
                    disabled={gridNoTargets || (!showSlashPalette && (!canQueue || uploading || (!prompt.trim() && !attachments.length)))}
                    onClick={() => void handleSend(false)}
                  >
                    <Icon name={willQueue && !showSlashPalette ? 'arrow-up' : 'send'} />
                    <span>
                      {showSlashPalette
                        ? isZh
                          ? '运行'
                          : 'Run'
                        : willQueue
                          ? isZh
                            ? '排队'
                            : 'Queue'
                          : isZh
                            ? '发送'
                            : 'Send'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </div>
          )
        })()}
      </div>

      {active && batchOpen && (
        <WebAiBatchDialog
          names={currentGroup ? [currentGroup.name] : targetCharacterIds.map((id) => summaries.get(id)?.name ?? id)}
          draft={batchDrafts[draftKey] ?? EMPTY_BATCH_DRAFT}
          isZh={isZh}
          disabled={!targetCharacterIds.length || hasRetiredTarget}
          onChange={(nextDraft) => setBatchDrafts((prev) => ({ ...prev, [draftKey]: nextDraft }))}
          onClose={() => setBatchOpen(false)}
          onSend={(batchMessages) => {
            setBatchOpen(false)
            setBatchDrafts(({ [draftKey]: _cleared, ...rest }) => rest)
            if (!batchMessages.length || !targetCharacterIds.length) return
            enqueueMessages(batchMessages.map((text) => ({ prompt: text, attachments: [] })))
            if (!needsRelay && !(viewMode === 'focus' && !axSelected && requiresSignIn)) {
              updateOutbox(draftKey, (box) => (box.paused ? { ...box, paused: false, error: undefined } : box))
            }
            followLatest((v) => v + 1)
          }}
        />
      )}

      {active && queuedEdit?.key === draftKey && (
        <WebAiEditQueuedDialog
          isZh={isZh}
          message={queuedEdit.message}
          onClose={() => setQueuedEdit(undefined)}
          onSave={saveQueuedEdit}
        />
      )}

      {active && groupEditor && (
        <WebAiGroupEditor
          group={groupEditor === 'new' ? undefined : groupEditor}
          characters={characters}
          isZh={isZh}
          onClose={() => setGroupEditor(undefined)}
          onSave={async (group) => {
            await loadCharacters()
            openGroup(group.id)
            setGroupEditor(undefined)
          }}
          onDelete={handleGroupDeleted}
        />
      )}

      {active && transportPanel && (viewMode === 'focus' || viewMode === 'webview') && focusSummary && (
        <ChatsTransport
          isZh={isZh}
          transport={focusSummary.transport ?? (focusUsesNative ? 'native_webview' : 'chrome_extension')}
          nativeAvailable={nativeEngine && isNativeCapableProvider(focusSummary.providerId)}
          providerId={focusSummary.providerId}
          isGroup={Boolean(currentGroup || focusSummary.groupId)}
          status={axStatus}
          latestMetrics={getLatestRound(activeFocusChar)?.protocolMetrics}
          saving={transportSaving}
          error={transportError}
          onMode={(mode) => void chooseTransport(mode)}
          onRequest={() => void refreshAx(true)}
          onClose={() => setTransportPanel(false)}
        />
      )}

      {active && actionsMenu?.kind === 'header' && (
        <MessageMenu
          label={isZh ? '更多会话操作' : 'More chat actions'}
          anchor={actionsMenu.anchor}
          trigger={actionsMenu.trigger}
          owner={actionsMenu.trigger.parentElement}
          onClose={() => setActionsMenu(null)}
        >
          {viewMode !== 'webview' && (
            <button
              type="button"
              role="menuitem"
              disabled={!targetCharacterIds.length || hasRetiredTarget}
              onClick={() => {
                setActionsMenu(null)
                setBatchOpen(true)
              }}
            >
              <Icon name="layers" />
              {isZh ? '批量发送消息' : 'Send multiple messages'}
            </button>
          )}
          {currentGroup && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setActionsMenu(null)
                onOrganize(currentGroup.id)
              }}
            >
              <Icon name="tag" />
              {isZh ? '加入分类' : 'Organize conversation'}
            </button>
          )}
          {viewMode === 'focus' && focusSummary && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setActionsMenu(null)
                void handleFork(focusSummary.id)
              }}
            >
              <Icon name="git-branch" />
              {isZh ? '分支会话' : 'Fork conversation'}
            </button>
          )}
          {(viewMode === 'focus' || viewMode === 'webview') && focusSummary && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setActionsMenu(null)
                setTransportPanel(true)
              }}
            >
              <Icon name={axSelected ? 'accessibility' : 'plug'} />
              {isZh ? '连接详情' : 'Connection details'}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            disabled={syncing}
            onClick={() => {
              setActionsMenu(null)
              void syncChrome()
            }}
          >
            <Icon name="refresh" />
            {nativeEngine ? (isZh ? '刷新账号与连接状态' : 'Refresh account status') : (isZh ? '同步 Chrome 登录态' : 'Sync Chrome status')}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canCopyReplies}
            onClick={() => {
              setActionsMenu(null)
              handleCopyAll()
            }}
          >
            <Icon name="copy" />
            {copyLabel}
          </button>
          {currentGroup && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = currentGroup
                setActionsMenu(null)
                setDeleteGroupTarget(target)
              }}
            >
              <Icon name="trash" />
              {isZh ? '删除群组' : 'Delete group'}
            </button>
          )}
        </MessageMenu>
      )}

      {catalogActive && menuGroup && actionsMenu && (
        <MessageMenu
          label={isZh ? '群组操作' : 'Group actions'}
          anchor={actionsMenu.anchor}
          trigger={actionsMenu.trigger}
          owner={actionsMenu.trigger.parentElement}
          onClose={() => setActionsMenu(null)}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menuGroup
              setActionsMenu(null)
              onEnsureVisible?.()
              setGroupEditor(target)
            }}
          >
            <Icon name="settings-gear" />
            {isZh ? '管理群组' : 'Manage group'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menuGroup
              setActionsMenu(null)
              onOrganize(target.id)
            }}
          >
            <Icon name="tag" />
            {isZh ? '加入分类' : 'Organize conversation'}
          </button>
          <button
            type="button"
            role="menuitem"
            data-chats-group-menu-delete="true"
            onClick={() => {
              const target = menuGroup
              setActionsMenu(null)
              onEnsureVisible?.()
              setDeleteGroupTarget(target)
            }}
          >
            <Icon name="trash" />
            {isZh ? '删除群组' : 'Delete group'}
          </button>
        </MessageMenu>
      )}

      {catalogActive && menuCharacter && actionsMenu && (
        <MessageMenu
          label={conversationActionsLabel}
          anchor={actionsMenu.anchor}
          trigger={actionsMenu.trigger}
          owner={actionsMenu.trigger.parentElement}
          onClose={() => setActionsMenu(null)}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menuCharacter
              setActionsMenu(null)
              void handlePinToggle(target.id, !target.pinned)
            }}
          >
            <Icon name="pinned" />
            {menuCharacter.pinned ? (isZh ? '取消置顶' : 'Unpin') : isZh ? '置顶会话' : 'Pin conversation'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setActionsMenu(null)
              onOrganize(menuCharacter.id)
            }}
          >
            <Icon name="tag" />
            {isZh ? '加入分类' : 'Organize conversation'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setActionsMenu(null)
              const menuProf = getProviderProfile(menuCharacter.providerId)
              const menuDisplayName =
                isZh && menuCharacter.name === menuProf.shortLabel && menuProf.shortLabelZh
                  ? menuProf.shortLabelZh
                  : menuCharacter.name
              setRenamingId(menuCharacter.id)
              setRenameDraft(menuDisplayName)
            }}
          >
            <Icon name="edit" />
            {isZh ? '重命名' : 'Rename'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setActionsMenu(null)
              onEnsureVisible?.()
              void handleFork(menuCharacter.id)
            }}
          >
            <Icon name="git-branch" />
            {isZh ? '分支会话' : 'Fork conversation'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setActionsMenu(null)
              onEnsureVisible?.()
              setDeleteTarget(menuCharacter)
            }}
          >
            <Icon name="trash" />
            {isZh ? '删除' : 'Delete'}
          </button>
        </MessageMenu>
      )}

      {/* Create or Import Existing Conversation Dialog */}
      {createOpen && (
        <div className="chats-modal-backdrop" onClick={() => setCreateOpen(false)}>
          <form
            role="dialog"
            aria-modal="true"
            aria-label={
              createTab === 'import'
                ? isZh ? '导入会话' : 'Import Conversation'
                : isZh ? '新建会话' : 'New Conversation'
            }
            data-chats-character-dialog="true"
            className="chats-modal-card chats-create-modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              if (createTab === 'import') {
                e.preventDefault()
                if (openingChrome) return
                const parsedUrls = parseImportUrls(importLink, chromeProvider)
                const combined = [...importSelected, ...parsedUrls]
                if (combined.length > 0) {
                  void handleBatchImportSessions(combined, {
                    customName: combined.length === 1 ? importCustomName.trim() || undefined : undefined,
                  })
                }
                return
              }
              void handleCreateCharacter(e)
            }}
          >
            <div className="chats-create-modal-head">
              <h3 style={{ margin: 0, fontSize: 15 }}>
                {createTab === 'import'
                  ? isZh ? '导入会话' : 'Import Conversations'
                  : isZh ? '新建 Web AI 对话' : 'New Web AI Chat'}
              </h3>
              <button
                type="button"
                className="chats-create-modal-close"
                title={isZh ? '关闭' : 'Close'}
                aria-label={isZh ? '关闭' : 'Close'}
                onClick={() => setCreateOpen(false)}
              >
                <Icon name="close" />
              </button>
            </div>

            <div className="chats-create-mode-tabs" role="tablist" aria-label={isZh ? '创建方式' : 'Creation mode'}>
              <button
                type="button"
                role="tab"
                data-chats-create-tab="new"
                aria-selected={createTab === 'new'}
                className={`chats-create-mode-tab${createTab === 'new' ? ' is-active' : ''}`}
                onClick={() => {
                  setImportBatchError('')
                  lastImportIndexRef.current = null
                  setCreateTab('new')
                }}
              >
                <Icon name="add" />
                <span>{isZh ? '新建空白对话' : 'New Chat'}</span>
              </button>
              <button
                type="button"
                role="tab"
                data-chats-create-tab="import"
                aria-selected={createTab === 'import'}
                className={`chats-create-mode-tab${createTab === 'import' ? ' is-active' : ''}`}
                onClick={() => {
                  if (newProvider !== 'fixture' && !isRetiredChatProvider(newProvider)) {
                    setChromeProvider(newProvider)
                  }
                  setImportBatchError('')
                  lastImportIndexRef.current = null
                  setCreateTab('import')
                }}
              >
                <Icon name="cloud-download" />
                <span>{isZh ? '导入已有会话' : 'Import Existing'}</span>
              </button>
            </div>

            {createTab === 'new' ? (
              <>
                <div className="chats-create-field">
                  <span className="chats-create-field-label">
                    {isZh ? '选择网页端 AI 服务' : 'Choose Web AI Provider'}
                  </span>
                  <div
                    className="chats-create-provider-grid"
                    role="radiogroup"
                    aria-label={isZh ? '网页端 AI 服务' : 'Web AI Provider'}
                  >
                    {WEB_AI_MODAL_PROVIDERS.map((pid) => {
                      const prof = getProviderProfile(pid)
                      const pView = status?.providers.find((p) => p.id === (pid === 'claude' && newProvider === pid ? createProvider : pid))
                      const pidNative = nativeEngine && isNativeCapableProvider(pid)
                      const pidNativeAuth = pidNative ? status?.nativeAuth?.[pid] : undefined
                      const selected = newProvider === pid
                      const isChallenge =
                        pidNativeAuth?.state === 'challenge_required' ||
                        pidNativeAuth?.state === 'challenge_blocked' ||
                        pView?.status === 'challenge_blocked'
                      const needsLogin =
                        isChallenge ||
                        (pidNativeAuth
                          ? pidNativeAuth.authenticated === false ||
                            pidNativeAuth.state === 'login_required' ||
                            pidNativeAuth.state === 'unauthenticated'
                          : pView?.status === 'unauthenticated')
                      const isReady =
                        !needsLogin &&
                        (pidNative
                          ? pidNativeAuth
                            ? pidNativeAuth.authenticated === true
                            : pView?.status === 'ready'
                          : chromeConnected && pView?.status === 'ready')
                      return (
                        <label
                          key={pid}
                          data-provider-option={pid}
                          className={`chats-create-provider-card${selected ? ' is-selected' : ''}`}
                        >
                          <input
                            type="radio"
                            name="chat-provider"
                            value={pid}
                            checked={selected}
                            aria-labelledby={`chat-provider-label-${pid}`}
                            onChange={() => setNewProvider(pid)}
                          />
                          <WebAiProviderAvatar providerId={pid} size={26} />
                          <span className="chats-create-provider-card-copy" id={`chat-provider-label-${pid}`}>
                            <strong>{getProviderShortLabel(prof, isZh)}</strong>
                            {isReady ? (
                              <small className="is-ready">{isZh ? '已就绪' : 'Ready'}</small>
                            ) : isChallenge ? (
                              <small className="is-warn">{isZh ? '需验证' : 'Verify'}</small>
                            ) : needsLogin ? (
                              <small className="is-warn">{isZh ? '待登录' : 'Sign in'}</small>
                            ) : null}
                          </span>
                          {selected && (
                            <span className="chats-create-provider-check" aria-hidden="true">
                              <Icon name="check" />
                            </span>
                          )}
                        </label>
                      )
                    })}
                  </div>
                </div>

                {newProvider === 'claude' && (
                  <div className="chats-create-field">
                    <label className="chats-create-field-label" htmlFor="chats-claude-account">{isZh ? 'Claude 账号' : 'Claude account'}</label>
                    <select id="chats-claude-account" value={claudeAccount} onChange={e => setClaudeAccount(e.target.value)}>
                      <option value="">{isZh ? 'Claude 官网（当前登录账号）' : 'Claude.ai (signed-in account)'}</option>
                      {claudeAccounts.map(account => <option key={account.id} value={account.id}>{account.label} · Copilot</option>)}
                    </select>
                    {accountsState === 'ready' && selectedAccountNotice && <small role="status">{selectedAccountNotice}</small>}
                    {accountsState === 'loading' && <small role="status">{isZh ? '正在读取工作台账号…' : 'Loading portal accounts…'}</small>}
                    {accountsState === 'error' && <small role="status">{isZh ? '无法读取工作台账号。' : 'Could not load portal accounts. '}
                      <button type="button" className="chats-cap-inline-link" onClick={() => setAccountRefresh(n => n + 1)}>{isZh ? '重试' : 'Retry'}</button>
                    </small>}
                  </div>
                )}

                <label className="chats-create-field">
                  <span className="chats-create-field-label">
                    {isZh ? '会话名称（可选，默认使用平台名）' : 'Name (optional, defaults to provider name)'}
                  </span>
                  <input
                    name="name"
                    aria-label={isZh ? '会话名称' : 'Conversation Name'}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder={getProviderShortLabel(getProviderProfile(newProvider), isZh)}
                    className="chats-modal-input"
                  />
                </label>

                {(() => {
                  const previewProfile = getProviderProfile(createProvider)
                  return (
                    <div className="chats-create-cap-preview">
                      <small>{isZh ? '服务基础特性（更多模式将在连接后按实际网页自动检测）：' : 'Base capabilities (live page tools are detected automatically):'}</small>
                      <div className="chats-create-cap-tags">
                        {previewProfile.supportsModelSwitch && (
                          <span>
                            <Icon name="cpu" />
                            {isZh ? '支持模型切换' : 'Model switch'}
                          </span>
                        )}
                        {previewProfile.supportsThinkingEffort && (
                          <span>
                            <Icon name="sliders" />
                            {isZh ? '思考程度调节' : 'Thinking effort'}
                          </span>
                        )}
                        {previewProfile.supportsUpload && (
                          <span>
                            <Icon name="attach" />
                            {isZh ? '文件/图片上传' : 'Uploads'}
                          </span>
                        )}
                        {previewProfile.supportsNativeMentions && (
                          <span>
                            <span>@</span>
                            {isZh ? '原生应用/技能' : 'Native Apps'}
                          </span>
                        )}
                      </div>
                    </div>
                  )
                })()}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 }}>
                  <button type="button" className="chats-toolbar-btn" onClick={() => setCreateOpen(false)}>
                    {isZh ? '取消' : 'Cancel'}
                  </button>
                  <button type="submit" className="chats-new-btn" disabled={creating || accountUnavailable}>
                    {creating ? (isZh ? '正在创建…' : 'Creating…') : isZh ? '创建' : 'Create'}
                  </button>
                </div>
              </>
            ) : (
              (() => {
                const importProviderIds = WEB_AI_MODAL_PROVIDERS
                const activeProviderProfile = getProviderProfile(chromeProvider)
                const activeProviderLabel = getProviderShortLabel(activeProviderProfile, isZh)
                const activeNativeEntry = nativeEngine && isNativeCapableProvider(chromeProvider) ? status?.nativeAuth?.[chromeProvider] : undefined
                const activeProvView = status?.providers.find((p) => p.id === chromeProvider)
                const activeIsChallenge = Boolean(
                  activeNativeEntry?.state === 'challenge_required' ||
                    activeNativeEntry?.state === 'challenge_blocked' ||
                    activeProvView?.status === 'challenge_blocked',
                )
                const activeNeedsAuth = Boolean(
                  activeIsChallenge ||
                    (activeNativeEntry
                      ? activeNativeEntry.authenticated === false ||
                        activeNativeEntry.state === 'login_required' ||
                        activeNativeEntry.state === 'unauthenticated'
                      : activeProvView?.status === 'unauthenticated'),
                )
                const term = importSearch.trim().toLowerCase()
                const activeProviderSessions = chromeSessionsProvider === chromeProvider ? chromeSessions : []
                const filteredImportSessions = term
                  ? activeProviderSessions.filter((sess) => `${sess.title || ''} ${sess.url || ''}`.toLowerCase().includes(term))
                  : activeProviderSessions
                const selectedKeySet = new Set(importSelected.map((item) => item.key))
                const selectedCountByProvider = new Map<ChatProviderId, number>()
                for (const item of importSelected) {
                  selectedCountByProvider.set(item.providerId, (selectedCountByProvider.get(item.providerId) ?? 0) + 1)
                }
                const visibleUnlinkedEntries = filteredImportSessions
                  .map((sess, index) => {
                    const sessNormUrl = normalizeImportUrl(sess.url)
                    return {
                      sess,
                      index,
                      linked: Boolean(
                        sessNormUrl &&
                          characters.some(
                            (c) =>
                              !c.groupId &&
                              c.providerId === chromeProvider &&
                              normalizeImportUrl(c.sessionUrl) === sessNormUrl,
                          ),
                      ),
                    }
                  })
                  .filter((entry) => !entry.linked)
                const allVisibleSelected =
                  visibleUnlinkedEntries.length > 0 &&
                  visibleUnlinkedEntries.every((entry) => selectedKeySet.has(importSelectionKey(chromeProvider, entry.sess)))
                const parsedInputUrls = parseImportUrls(importLink, chromeProvider)
                const detectedFromLink = parsedInputUrls.length === 1 ? detectProviderFromConversationUrl(parsedInputUrls[0].url) : null
                const combinedKeySet = new Set([...selectedKeySet, ...parsedInputUrls.map((u) => u.key)])
                const totalToImport = combinedKeySet.size
                const combinedProviders = new Set<ChatProviderId>([
                  ...importSelected.map((i) => i.providerId),
                  ...parsedInputUrls.map((u) => u.providerId),
                ])
                const selectedProviderLabels = Array.from(selectedCountByProvider.keys()).map((pid) =>
                  getProviderShortLabel(getProviderProfile(pid), isZh),
                )
                return (
                  <div className="chats-import-modal-body" data-chats-import-panel="true">
                    <div className="chats-import-provider-row">
                      <div className="chats-import-provider-chips" role="radiogroup" aria-label={isZh ? '选择平台' : 'Choose provider'}>
                        {importProviderIds.map((pid) => {
                          const prof = getProviderProfile(pid)
                          const isSelected = chromeProvider === pid
                          const countForProvider = selectedCountByProvider.get(pid) ?? 0
                          return (
                            <button
                              key={pid}
                              type="button"
                              role="radio"
                              aria-checked={isSelected}
                              data-import-provider={pid}
                              data-import-provider-count={countForProvider > 0 ? String(countForProvider) : undefined}
                              className={`chats-import-provider-chip${isSelected ? ' is-selected' : ''}${countForProvider > 0 ? ' has-picked' : ''}`}
                              onClick={() => setChromeProvider(pid)}
                            >
                              <WebAiProviderAvatar providerId={pid} size={15} />
                              <span>{getProviderShortLabel(prof, isZh)}</span>
                              {countForProvider > 0 && (
                                <em className="chats-import-provider-count">{countForProvider}</em>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    <div className="chats-import-search-bar">
                      <div className="chats-import-search-row">
                        <Icon name="search" />
                        <input
                          type="search"
                          data-chats-import-search="true"
                          value={importSearch}
                          onChange={(e) => {
                            lastImportIndexRef.current = null
                            setImportSearch(e.target.value)
                          }}
                          placeholder={isZh ? `搜索 ${activeProviderLabel} 已有会话…` : `Filter ${activeProviderLabel} conversations…`}
                        />
                        {importSearch && (
                          <button
                            type="button"
                            className="chats-icon-btn"
                            title={isZh ? '清空' : 'Clear'}
                            aria-label={isZh ? '清空' : 'Clear'}
                            onClick={() => {
                              lastImportIndexRef.current = null
                              setImportSearch('')
                            }}
                          >
                            <Icon name="close" />
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        className="chats-toolbar-btn chats-import-refresh-btn"
                        disabled={chromeLoading || !chromeProviderConnected}
                        title={isZh ? '刷新远端会话列表' : 'Refresh remote sessions'}
                        onClick={() => void loadChromeSessions(chromeProvider, true)}
                      >
                        <Icon name="refresh" />
                        <span>{chromeLoading ? (isZh ? '加载中…' : 'Loading…') : (isZh ? '刷新' : 'Refresh')}</span>
                      </button>
                    </div>

                    {visibleUnlinkedEntries.length > 0 && (
                      <div className="chats-import-list-toolbar">
                        <span className="chats-import-list-hint">
                          {isZh
                            ? '勾选会话批量导入（切换上方平台可跨厂商多选）'
                            : 'Pick sessions to import (switch providers to multi-select)'}
                        </span>
                        <button
                          type="button"
                          className="chats-import-select-all-btn"
                          data-chats-import-select-all="true"
                          disabled={openingChrome}
                          onClick={() => {
                            setImportBatchError('')
                            setImportSelected((prev) => {
                              const next = new Map(prev.map((item) => [item.key, item]))
                              if (allVisibleSelected) {
                                for (const entry of visibleUnlinkedEntries) {
                                  next.delete(importSelectionKey(chromeProvider, entry.sess))
                                }
                              } else {
                                for (const entry of visibleUnlinkedEntries) {
                                  const key = importSelectionKey(chromeProvider, entry.sess)
                                  if (!next.has(key)) {
                                    next.set(key, {
                                      key,
                                      providerId: chromeProvider,
                                      id: entry.sess.id,
                                      url: entry.sess.url,
                                      title: entry.sess.title || entry.sess.url,
                                    })
                                  }
                                }
                              }
                              return Array.from(next.values())
                            })
                          }}
                        >
                          {allVisibleSelected
                            ? isZh ? '取消当前全选' : 'Deselect all'
                            : isZh ? `全选当前 (${visibleUnlinkedEntries.length})` : `Select all (${visibleUnlinkedEntries.length})`}
                        </button>
                      </div>
                    )}

                    <div className="chats-import-session-list" aria-busy={chromeLoading || openingChrome}>
                      {!chromeProviderConnected ? (
                        <div className="chats-import-empty">
                          <p>{isZh ? '请先连接服务以读取远端已有会话。' : 'Connect first to list existing remote conversations.'}</p>
                          <button type="button" className="chats-toolbar-btn" onClick={() => { setCreateOpen(false); openSetupPanel() }}>
                            {isZh ? '查看连接指南' : 'Set up connection'}
                          </button>
                        </div>
                      ) : chromeLoading && filteredImportSessions.length === 0 ? (
                        <div className="chats-import-empty">
                          <span>{isZh ? `正在读取 ${activeProviderLabel} 已有会话…` : `Loading ${activeProviderLabel} conversations…`}</span>
                        </div>
                      ) : filteredImportSessions.length === 0 && (activeNeedsAuth || chromeError) ? (
                        <div className="chats-chrome-history-auth-card" data-chats-import-auth-needed="true">
                          <p>
                            {chromeError ||
                              (activeIsChallenge
                                ? isZh
                                  ? `${activeProviderLabel} 需先完成一次安全验证才能读取已有会话。`
                                  : `Complete verification for ${activeProviderLabel} to load history.`
                                : isZh
                                  ? `请先登录 ${activeProviderLabel} 账号后再导入已有会话。`
                                  : `Sign in to ${activeProviderLabel} to import conversations.`)}
                          </p>
                          <div className="chats-chrome-history-auth-actions">
                            {chromeConnected && !activeIsChallenge && (
                              <button
                                type="button"
                                className="chats-toolbar-btn"
                                disabled={Boolean(syncingChromeAuthFor)}
                                onClick={() => void handleSyncChromeAuth(chromeProvider)}
                              >
                                <Icon name="cloud-download" />
                                <span>{isZh ? '从 Chrome 同步凭据' : 'Sync from Chrome'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              className="chats-new-btn"
                              onClick={() => {
                                setCreateOpen(false)
                                handleOpenAuth(chromeProvider, activeProviderProfile.url)
                              }}
                            >
                              <Icon name={activeIsChallenge ? 'shield' : 'key'} />
                              <span>{activeIsChallenge ? (isZh ? '去验证' : 'Verify') : (isZh ? '去登录' : 'Sign in')}</span>
                            </button>
                          </div>
                        </div>
                      ) : filteredImportSessions.length === 0 ? (
                        <div className="chats-import-empty">
                          <span>
                            {importSearch.trim()
                              ? isZh ? '没有匹配的已有会话' : 'No matching conversations'
                              : isZh ? `暂未检测到 ${activeProviderLabel} 远端历史，可直接粘贴会话链接导入` : `No remote conversations found on ${activeProviderLabel} — paste a link below`}
                          </span>
                        </div>
                      ) : (
                        filteredImportSessions.map((sess, rowIdx) => {
                          const sessNormUrl = normalizeImportUrl(sess.url)
                          const linked = Boolean(
                            sessNormUrl &&
                              characters.some(
                                (c) =>
                                  !c.groupId &&
                                  c.providerId === chromeProvider &&
                                  normalizeImportUrl(c.sessionUrl) === sessNormUrl,
                              ),
                          )
                          const rowKey = importSelectionKey(chromeProvider, sess)
                          const checked = !linked && selectedKeySet.has(rowKey)
                          return (
                            <button
                              key={sess.id || sess.url}
                              type="button"
                              role={linked ? undefined : 'checkbox'}
                              aria-checked={linked ? undefined : checked}
                              data-chats-import-session="true"
                              data-import-provider-row={chromeProvider}
                              data-remote-imported={linked ? 'true' : undefined}
                              data-selected={checked ? 'true' : undefined}
                              className={`chats-import-session-row${linked ? ' is-imported' : ''}${checked ? ' is-selected' : ''}`}
                              disabled={openingChrome}
                              onClick={(e) => {
                                if (linked) {
                                  void handleOpenChromeSession(sess, {
                                    providerId: chromeProvider,
                                    closeModal: true,
                                  })
                                  return
                                }
                                handleToggleImportSelection(
                                  sess,
                                  chromeProvider,
                                  rowIdx,
                                  visibleUnlinkedEntries,
                                  e.shiftKey,
                                )
                              }}
                            >
                              <span
                                className={`chats-import-checkbox${checked ? ' is-checked' : ''}${linked ? ' is-linked' : ''}`}
                                aria-hidden="true"
                              >
                                {(checked || linked) && <Icon name="check" />}
                              </span>
                              <WebAiProviderAvatar providerId={chromeProvider} size={18} />
                              <span className="chats-import-session-title" title={sess.title || sess.url}>
                                {sess.title || sess.url}
                              </span>
                              <span className={`chats-remote-import-tag${linked ? ' is-imported' : checked ? ' is-selected' : ''}`}>
                                {linked
                                  ? isZh ? '已导入 · 打开' : 'Imported · Open'
                                  : checked
                                    ? isZh ? '已选' : 'Selected'
                                    : isZh ? '选择' : 'Select'}
                              </span>
                            </button>
                          )
                        })
                      )}
                    </div>

                    {importSelected.length > 0 && (
                      <div className="chats-import-selection-tray" data-chats-import-tray="true">
                        <div className="chats-import-tray-head">
                          <span>
                            {isZh
                              ? `已选 ${importSelected.length} 个会话${selectedProviderLabels.length > 1 ? `（跨 ${selectedProviderLabels.length} 个平台：${selectedProviderLabels.join('、')}）` : `（${selectedProviderLabels[0]}）`}`
                              : `${importSelected.length} selected (${selectedProviderLabels.join(', ')})`}
                          </span>
                          <button
                            type="button"
                            className="chats-import-tray-clear"
                            data-chats-import-clear="true"
                            disabled={openingChrome}
                            onClick={() => {
                              setImportSelected([])
                              setImportBatchError('')
                              lastImportIndexRef.current = null
                            }}
                          >
                            {isZh ? '清空' : 'Clear'}
                          </button>
                        </div>
                        <div className="chats-import-tray-chips">
                          {importSelected.map((item) => (
                            <span
                              key={item.key}
                              className="chats-import-tray-chip"
                              data-chats-import-chip-provider={item.providerId}
                              title={`${getProviderShortLabel(getProviderProfile(item.providerId), isZh)} · ${item.title || item.url}`}
                            >
                              <WebAiProviderAvatar providerId={item.providerId} size={13} />
                              <span className="chats-import-tray-chip-label">{item.title || item.url}</span>
                              <button
                                type="button"
                                className="chats-import-tray-chip-remove"
                                disabled={openingChrome}
                                aria-label={isZh ? `移除 ${item.title || item.url}` : `Remove ${item.title || item.url}`}
                                onClick={() => setImportSelected((prev) => prev.filter((x) => x.key !== item.key))}
                              >
                                <Icon name="close" />
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {importProgress && openingChrome && (
                      <div className="chats-import-progress-banner" data-chats-import-progress="true" role="status">
                        {importProgress.currentProviderId && (
                          <WebAiProviderAvatar providerId={importProgress.currentProviderId} size={15} />
                        )}
                        <span className="chats-import-progress-text">
                          {isZh
                            ? `正在导入 (${Math.min(importProgress.done + 1, importProgress.total)}/${importProgress.total})${importProgress.currentTitle ? `：${importProgress.currentTitle}` : '…'}`
                            : `Importing (${Math.min(importProgress.done + 1, importProgress.total)}/${importProgress.total})${importProgress.currentTitle ? `: ${importProgress.currentTitle}` : '…'}`}
                        </span>
                      </div>
                    )}

                    {importBatchError && (
                      <div className="chats-import-error-banner" role="alert">
                        <Icon name="warning" />
                        <span>{importBatchError}</span>
                      </div>
                    )}

                    <div className="chats-import-url-section">
                      <span className="chats-create-field-label">
                        {isZh ? '或粘贴已有会话链接（支持多个链接，自动识别平台）' : 'Or paste existing conversation URL(s) (auto-detects providers)'}
                      </span>
                      <div className="chats-import-url-inputs">
                        <input
                          type="text"
                          data-chats-import-url="true"
                          value={importLink}
                          onChange={(e) => {
                            const val = e.target.value
                            setImportLink(val)
                            setImportBatchError('')
                            const parsedNow = parseImportUrls(val, chromeProvider)
                            if (parsedNow.length === 1) {
                              const detected = detectProviderFromConversationUrl(parsedNow[0].url)
                              if (detected && detected !== chromeProvider) setChromeProvider(detected)
                            }
                          }}
                          placeholder="https://chatgpt.com/c/... / gemini.google.com/app/... / claude.ai/chat/..."
                          className="chats-modal-input"
                        />
                        {detectedFromLink && (
                          <span className="chats-import-detected-badge" data-detected-provider={detectedFromLink}>
                            <WebAiProviderAvatar providerId={detectedFromLink} size={14} />
                            <span>{getProviderShortLabel(getProviderProfile(detectedFromLink), isZh)}</span>
                          </span>
                        )}
                        {parsedInputUrls.length > 1 && (
                          <span className="chats-import-detected-badge" data-detected-url-count={String(parsedInputUrls.length)}>
                            <span>
                              {isZh ? `${parsedInputUrls.length} 个链接` : `${parsedInputUrls.length} URLs`}
                            </span>
                          </span>
                        )}
                        {parsedInputUrls.length > 0 && (
                          <button
                            type="button"
                            className="chats-toolbar-btn chats-import-add-url-btn"
                            data-chats-import-add-url="true"
                            disabled={openingChrome}
                            title={isZh ? '加入待导入列表以继续多选' : 'Add to selection queue'}
                            onClick={handleAddImportUrlsToSelection}
                          >
                            <Icon name="add" />
                            <span>{isZh ? '加入待选' : 'Add'}</span>
                          </button>
                        )}
                      </div>
                      {totalToImport <= 1 && (
                        <input
                          type="text"
                          data-chats-import-name="true"
                          value={importCustomName}
                          onChange={(e) => setImportCustomName(e.target.value)}
                          placeholder={isZh ? '自定义会话名称（可选，留空自动使用原会话标题）' : 'Custom conversation name (optional, defaults to conversation title)'}
                          className="chats-modal-input"
                        />
                      )}
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 }}>
                      <button type="button" className="chats-toolbar-btn" disabled={openingChrome} onClick={() => setCreateOpen(false)}>
                        {isZh ? '取消' : 'Cancel'}
                      </button>
                      <button type="submit" className="chats-new-btn" data-chats-import-submit="true" disabled={openingChrome || totalToImport === 0}>
                        <Icon name="cloud-download" />
                        <span>
                          {openingChrome && importProgress
                            ? isZh
                              ? `正在导入 ${Math.min(importProgress.done + 1, importProgress.total)}/${importProgress.total}…`
                              : `Importing ${Math.min(importProgress.done + 1, importProgress.total)}/${importProgress.total}…`
                            : openingChrome
                              ? isZh ? '正在导入…' : 'Importing…'
                              : totalToImport === 0
                                ? isZh ? '导入会话' : 'Import Conversations'
                                : totalToImport === 1
                                  ? isZh ? '导入 1 个会话' : 'Import 1 Conversation'
                                  : combinedProviders.size > 1
                                    ? isZh
                                      ? `导入 ${totalToImport} 个会话（${combinedProviders.size} 个平台）`
                                      : `Import ${totalToImport} Conversations (${combinedProviders.size} providers)`
                                    : isZh
                                      ? `导入 ${totalToImport} 个会话`
                                      : `Import ${totalToImport} Conversations`}
                        </span>
                      </button>
                    </div>
                  </div>
                )
              })()
            )}
          </form>
        </div>
      )}

      {/* Confirm Delete Dialog */}
      {deleteTarget && (
        <div className="chats-modal-backdrop" onClick={() => setDeleteTarget(null)}>
          <div
            role="dialog"
            aria-modal="true"
            data-chats-delete-dialog="true"
            aria-label={isZh ? '删除会话' : 'Delete conversation'}
            className="chats-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: 0, fontSize: 15 }}>
              {isZh ? `删除会话「${deleteTarget.name}」？` : `Delete "${deleteTarget.name}"?`}
            </h3>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fg-dim)' }}>
              {isZh
                ? '将删除该会话及其本地记录。'
                : 'This deletes the conversation and its local transcript.'}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="chats-toolbar-btn" onClick={() => setDeleteTarget(null)}>
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                className="chats-confirm-delete chats-toolbar-btn"
                style={{ color: 'var(--red)' }}
                onClick={() => void handleDeleteConfirm()}
              >
                {isZh ? '删除' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Group Dialog */}
      {deleteGroupTarget && (
        <div className="chats-modal-backdrop" onClick={() => setDeleteGroupTarget(null)}>
          <div
            role="dialog"
            aria-modal="true"
            data-chats-delete-dialog="true"
            aria-label={isZh ? '删除群组' : 'Delete group'}
            className="chats-modal-card"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: 0, fontSize: 15 }}>
              {isZh ? `删除群组「${deleteGroupTarget.name}」？` : `Delete group "${deleteGroupTarget.name}"?`}
            </h3>
            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--fg-dim)' }}>
              {isZh
                ? '将删除该群组编排，成员各自的独立会话记录会被保留。'
                : 'This deletes the group. Individual member conversations remain intact.'}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" className="chats-toolbar-btn" onClick={() => setDeleteGroupTarget(null)}>
                {isZh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                className="chats-confirm-delete chats-toolbar-btn chats-danger-btn is-solid"
                data-chats-confirm-group-delete="true"
                onClick={() => void handleDeleteGroupConfirm()}
              >
                {isZh ? '删除群组' : 'Delete group'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Reader Modal */}
      {readerModal && (() => {
        const formattedTime = formatReaderTimestamp(readerModal.timestamp, isZh)
        const metaParts = [readerModal.model, formattedTime].filter(Boolean).join(' · ')
        return (
          <div className="chats-modal-backdrop" onClick={() => setReaderModal(null)}>
            <div
              role="dialog"
              aria-modal="true"
              className="reader-modal"
              data-chats-reader-modal="true"
              onClick={(e) => e.stopPropagation()}
            >
              <header className="reply-card-header chats-reader-header">
                {readerModal.providerId && (
                  <WebAiProviderAvatar providerId={readerModal.providerId} size={22} className="chats-reader-avatar" />
                )}
                <strong>{readerModal.title}</strong>
                {metaParts && (
                  <span className="chats-reader-meta-pill" data-chats-reader-meta="true" title={metaParts}>
                    {metaParts}
                  </span>
                )}
                <div className="chats-reader-actions">
                  <button
                    type="button"
                    className={`chats-toolbar-btn chats-reader-copy-btn${readerCopied ? ' is-copied' : ''}`}
                    data-chats-reader-copy="true"
                    aria-label={isZh ? '复制全部内容' : 'Copy reply'}
                    onClick={() => {
                      void copyReply(readerModal.text).then(() => {
                        setReaderCopied(true)
                        if (readerCopyTimerRef.current !== null) window.clearTimeout(readerCopyTimerRef.current)
                        readerCopyTimerRef.current = window.setTimeout(() => {
                          readerCopyTimerRef.current = null
                          setReaderCopied(false)
                        }, 1600)
                      })
                    }}
                  >
                    <Icon name={readerCopied ? 'check' : 'copy'} />
                    <span>{readerCopied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制' : 'Copy')}</span>
                  </button>
                  <button
                    type="button"
                    className="chats-icon-btn"
                    title={isZh ? '关闭 (Esc)' : 'Close (Esc)'}
                    aria-label={isZh ? '关闭' : 'Close'}
                    onClick={() => setReaderModal(null)}
                  >
                    <Icon name="close" />
                  </button>
                </div>
              </header>
              <div className="reply-card-body" style={{ overflowY: 'auto' }}>
                <WebAiMarkdown
                  text={readerModal.text}
                  onImageClick={(src, alt) => setLightbox({ src, alt })}
                />
              </div>
            </div>
          </div>
        )
      })()}

      {/* Image Lightbox Modal */}
      {lightbox && (
        <div
          className="chats-modal-backdrop"
          onClick={() => {
            setLightboxZoom(false)
            setLightbox(null)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={lightbox.alt}
            className={`lightbox-modal${lightboxZoom ? ' is-zoomed' : ''}`}
            data-chats-lightbox="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="lightbox-stage">
              <img
                ref={lightboxImgRef}
                src={lightbox.src}
                alt={lightbox.alt}
                className={lightboxZoom ? 'is-zoomed' : undefined}
                onClick={() => setLightboxZoom((z) => !z)}
                title={lightboxZoom ? (isZh ? '点击缩小 (1x)' : 'Click to zoom out (1x)') : (isZh ? '点击放大 (2x)' : 'Click to zoom in (2x)')}
              />
            </div>
            <div className="lightbox-toolbar">
              <button
                type="button"
                className="chats-toolbar-btn"
                onClick={() => setLightboxZoom((z) => !z)}
                title={lightboxZoom ? (isZh ? '还原 1x' : 'Reset zoom 1x') : (isZh ? '放大 2x' : 'Zoom 2x')}
              >
                <Icon name={lightboxZoom ? 'zoom-out' : 'zoom-in'} />
                <span>{lightboxZoom ? '1x' : '2x'}</span>
              </button>
              <button
                type="button"
                className="chats-toolbar-btn"
                onClick={async () => {
                  const encodeCanvasToPng = (source: CanvasImageSource, width: number, height: number) => {
                    const canvas = document.createElement('canvas')
                    canvas.width = width
                    canvas.height = height
                    const ctx = canvas.getContext('2d')
                    if (!ctx) return Promise.resolve<Blob | null>(null)
                    ctx.drawImage(source, 0, 0)
                    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
                  }
                  try {
                    let pngBlob: Blob | null = null
                    const imgEl = lightboxImgRef.current
                    if (imgEl && imgEl.complete && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
                      try {
                        pngBlob = await encodeCanvasToPng(imgEl, imgEl.naturalWidth, imgEl.naturalHeight)
                      } catch {
                        // Cross-origin image may taint canvas; fall through to fetch.
                      }
                    }
                    if (!pngBlob) {
                      const response = await fetch(lightbox.src)
                      if (!response.ok) throw new Error('Image fetch failed')
                      const blob = await response.blob()
                      if (blob.type === 'image/png') {
                        pngBlob = blob
                      } else {
                        const bitmap = await createImageBitmap(blob)
                        try {
                          pngBlob = await encodeCanvasToPng(bitmap, bitmap.width, bitmap.height)
                        } finally {
                          bitmap.close()
                        }
                      }
                    }
                    if (!pngBlob || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
                      throw new Error('Image clipboard unavailable')
                    }
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
                    emitAmbientFeedback({ icon: 'check', tone: 'success', label: isZh ? '已复制图片' : 'Image copied' })
                  } catch {
                    const isShareableUrl = /^https?:\/\//i.test(lightbox.src)
                    if (isShareableUrl) {
                      try {
                        await navigator.clipboard.writeText(lightbox.src)
                        emitAmbientFeedback({ icon: 'check', tone: 'success', label: isZh ? '已复制图片链接' : 'Image URL copied' })
                        return
                      } catch {
                        // Fall through to honest error feedback below.
                      }
                    }
                    emitAmbientFeedback({
                      icon: 'warning',
                      tone: 'error',
                      label: isZh ? '无法直接复制图片，请点击「下载」保存' : 'Could not copy image — use Download instead',
                    })
                  }
                }}
              >
                <Icon name="copy" />
                <span>{isZh ? '复制图片' : 'Copy'}</span>
              </button>
              <button
                type="button"
                className="chats-toolbar-btn"
                onClick={() => {
                  const link = document.createElement('a')
                  link.href = lightbox.src
                  const safeName = (lightbox.alt || 'image').replace(/[^\w.-]+/g, '_')
                  link.download = /\.(?:png|jpe?g|webp|gif|avif)$/i.test(safeName) ? safeName : `${safeName}.png`
                  document.body.appendChild(link)
                  link.click()
                  link.remove()
                }}
              >
                <Icon name="cloud-download" />
                <span>{isZh ? '下载' : 'Download'}</span>
              </button>
              <button
                type="button"
                className="chats-toolbar-btn"
                onClick={() => {
                  setLightboxZoom(false)
                  setLightbox(null)
                }}
              >
                <Icon name="close" />
                <span>{isZh ? '关闭 (Esc)' : 'Close (Esc)'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {accessModalChat && (
        <ChatsAccessModal
          mode="chat"
          targetId={accessModalChat.id}
          targetName={accessModalChat.name}
          onClose={() => setAccessModalChat(null)}
          onSaved={() => void loadCharacters()}
        />
      )}
      {skillModalState && (
        <ChatsSkillModal
          theme={resolvedUiTheme}
          isZh={isZh}
          skills={localSkills}
          initialMode={skillModalState.mode}
          initialSkillId={skillModalState.skillId}
          initialDraft={skillModalState.initialDraft}
          onSave={saveSkill}
          onDelete={deleteSkill}
          onPickSkill={attachLocalSkillToDraft}
          onClose={() => setSkillModalState(null)}
        />
      )}
    </div>
  )
})
