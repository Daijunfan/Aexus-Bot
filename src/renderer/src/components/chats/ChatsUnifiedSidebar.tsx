import { memo, useMemo, useState, type CSSProperties, type MouseEvent, type MutableRefObject, type ReactNode } from 'react'
import {
  inChatsCategory,
  isRetiredChatProvider,
  type ChatCharacterSummary,
  type ChatProviderId,
  type ChatStatusSnapshot,
  type WebAiChatGroupView,
} from '../../../../shared/chats'
import {
  chatModelLabel,
  getProviderProfile,
  getProviderShortLabel,
  isNativeWebAiProvider,
} from '../../../../shared/chats-capabilities'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import { conversationKey, plainMessagePreview, type ConversationPreferences } from '../../../../shared/messenger'
import { translate as uiText } from '../../i18n'
import { formatMessageClock, formatMessageDateTime } from '../../message-time'
import { clientModSymbol, isImeComposing } from '../../utils/clientPlatform'
import { handleTelegramRippleClick, handleTelegramRipplePointerDown } from '../../chat/telegramRipple'
import { NativeBotRows } from '../BotDirectory'
import { botIssueLabel } from '../BotIssueNotice'
import { Icon } from '../Icon'
import { MessageMenu } from '../MessageMenu'
import { useMessengerMeta } from '../useMessenger'
import { BotGroupAvatar } from './BotGroupAvatar'
import { BoardTargetAvatar } from './BoardTargetAvatar'
import { formatQuickSlotChip, quickSlotTotalCount } from './BoardQuickLaunchModal'
import {
  ChatsCategoryRail,
  displayChatsCategoryName,
  type CategoryCandidate,
  type ChatsCategory,
} from './ChatsCategories'
import type {
  BoardSidebarBridge,
  BoardSidebarSnapshot,
  DotGrokSidebarBridge,
  DotGrokSidebarSnapshot,
  WebAiSidebarBridge,
  WebAiSidebarSnapshot,
} from './chatsUnifiedBridge'
import { boardAccentHex, displayBoardName, type BoardDefinition, type BoardTarget } from './useChatsBoard'
import { WebAiProviderStatusPopover } from './WebAiCapabilityDock'
import { WebAiGroupAvatarCluster, resolveGroupMembers } from './WebAiGroups'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'

const EMPTY_PREFS: ConversationPreferences = {}

function dateLabel(value: number | null): string {
  if (!value) return ''
  const date = new Date(value)
  return date.toDateString() === new Date().toDateString()
    ? formatMessageClock(value)
    : `${date.getMonth() + 1}/${date.getDate()}`
}

function parseIsoMs(iso?: string): number {
  if (!iso) return 0
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

type UnifiedItem =
  | {
      id: string
      kind: 'board'
      pinned: boolean
      sortTime: number
      board: BoardDefinition
    }
  | {
      id: string
      kind: 'web'
      subkind: 'web-group'
      pinned: boolean
      sortTime: number
      group: WebAiChatGroupView
    }
  | {
      id: string
      kind: 'web'
      subkind: 'web-chat'
      pinned: boolean
      sortTime: number
      character: ChatCharacterSummary
    }
  | {
      id: string
      kind: 'dot-grok'
      pinned: boolean
      sortTime: number
      group: ChatGroupView
    }

type Props = {
  isZh: boolean
  activeStage: 'web' | 'dot-grok' | 'board'
  status: ChatStatusSnapshot | null
  loading: boolean
  categories: ChatsCategory[]
  selectedCategory?: ChatsCategory
  candidates: CategoryCandidate[]
  candidatesReady: boolean
  dotGrokUnread: number
  sidebarCollapsed: boolean
  themeToggle?: ReactNode
  webSnapshot: WebAiSidebarSnapshot | null
  dotSnapshot: DotGrokSidebarSnapshot | null
  boardSnapshot: BoardSidebarSnapshot | null
  webBridgeRef: MutableRefObject<WebAiSidebarBridge | null>
  dotBridgeRef: MutableRefObject<DotGrokSidebarBridge | null>
  boardBridgeRef: MutableRefObject<BoardSidebarBridge | null>
  onSelectCategory: (id?: string) => void
  onCreateCategory: () => void
  onEditCategory: (category: ChatsCategory) => void
  onRemoveCategory: (id: string) => void | Promise<void>
  onToggleSidebar: (next?: boolean) => void
  onOpenWebCharacter: (id: string) => void
  onOpenWebGroup: (id: string) => void
  onOpenCloudBot: (id: string) => void
  onOpenBoard: (id: string) => void
  onRefreshAll: () => void
}

export const ChatsUnifiedSidebar = memo(function ChatsUnifiedSidebar({
  isZh,
  activeStage,
  status,
  loading,
  categories,
  selectedCategory,
  candidates,
  candidatesReady,
  dotGrokUnread,
  sidebarCollapsed,
  themeToggle,
  webSnapshot,
  dotSnapshot,
  boardSnapshot,
  webBridgeRef,
  dotBridgeRef,
  boardBridgeRef,
  onSelectCategory,
  onCreateCategory,
  onEditCategory,
  onRemoveCategory,
  onToggleSidebar,
  onOpenWebCharacter,
  onOpenWebGroup,
  onOpenCloudBot,
  onOpenBoard,
  onRefreshAll,
}: Props) {
  const meta = useMessengerMeta()
  const conversationsPrefs = meta?.state.conversations ?? {}
  const [search, setSearch] = useState('')
  const [newMenu, setNewMenu] = useState<{ x: number; y: number; trigger: HTMLButtonElement } | null>(null)
  const [providerStatusOpen, setProviderStatusOpen] = useState(false)
  const [boardDetailOpen, setBoardDetailOpen] = useState(true)

  const characters = webSnapshot?.characters ?? []
  const webGroups = webSnapshot?.groups ?? []
  const botGroups = dotSnapshot?.botGroups ?? []
  const nativeCandidates = dotSnapshot?.nativeCandidates ?? []
  const nativeBotItems = dotSnapshot?.nativeBotItems ?? []
  const liveStreams = dotSnapshot?.liveStreams ?? {}
  const boards = boardSnapshot?.boards ?? []
  const targetsByKey = boardSnapshot?.targetsByKey ?? new Map<string, BoardTarget>()
  const streamingBoardIds = boardSnapshot?.streamingBoardIds ?? new Set<string>()
  const turnCountsByBoard = boardSnapshot?.turnCountsByBoard ?? {}

  const needle = search.trim().toLocaleLowerCase()

  // Standalone Web AI characters (exclude Board-spawned sessions from the main list)
  const standaloneWebChars = useMemo(
    () => characters.filter((c) => !c.boardId),
    [characters],
  )

  const allItems = useMemo<UnifiedItem[]>(() => {
    const items: UnifiedItem[] = []
    for (const board of boards) {
      items.push({
        id: board.id,
        kind: 'board',
        pinned: Boolean(board.pinned),
        sortTime: board.updatedAt || board.createdAt || 0,
        board,
      })
    }
    for (const group of webGroups) {
      const latestMemberMs = group.conversations.reduce(
        (max, c) => Math.max(max, parseIsoMs(c.updatedAt), parseIsoMs(c.createdAt)),
        0,
      )
      items.push({
        id: group.id,
        kind: 'web',
        subkind: 'web-group',
        pinned: false,
        sortTime: latestMemberMs,
        group,
      })
    }
    for (const character of standaloneWebChars) {
      items.push({
        id: character.id,
        kind: 'web',
        subkind: 'web-chat',
        pinned: Boolean(character.pinned),
        sortTime: parseIsoMs(character.updatedAt) || parseIsoMs(character.createdAt),
        character,
      })
    }
    for (const group of botGroups) {
      const key = conversationKey('group', group.id)
      items.push({
        id: group.id,
        kind: 'dot-grok',
        pinned: Boolean(conversationsPrefs[key]?.pinned),
        sortTime: group.lastMessage?.createdAt ?? group.createdAt ?? 0,
        group,
      })
    }
    items.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (b.sortTime !== a.sortTime) return b.sortTime - a.sortTime
      return a.id.localeCompare(b.id)
    })
    return items
  }, [boards, webGroups, standaloneWebChars, botGroups, conversationsPrefs])

  const visibleItems = useMemo(() => {
    return allItems.filter((item) => {
      if (selectedCategory && !inChatsCategory(selectedCategory, { id: item.id, kind: item.kind })) {
        return false
      }
      if (!needle) return true
      if (item.kind === 'board') {
        const name = displayBoardName(item.board, isZh)
        const slots = (item.board.defaultSlots ?? []).map((s) => formatQuickSlotChip(s, isZh)).join(' ')
        return `${name} ${item.board.description ?? ''} ${slots}`.toLocaleLowerCase().includes(needle)
      }
      if (item.kind === 'dot-grok') {
        return [item.group.name, item.group.bot?.provider, item.group.bot?.nativeId, item.group.lastMessage?.text]
          .filter(Boolean)
          .join(' ')
          .toLocaleLowerCase()
          .includes(needle)
      }
      if (item.subkind === 'web-group') {
        const members = resolveGroupMembers(item.group, characters).map((m) => m.name).join(' ')
        return `${item.group.name} ${members}`.toLocaleLowerCase().includes(needle)
      }
      const profile = getProviderProfile(item.character.providerId)
      return [
        item.character.name,
        item.character.providerId,
        profile.label,
        profile.shortLabel,
        profile.shortLabelZh,
        item.character.lastAssistantPreview,
        item.character.lastPrompt,
      ]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase()
        .includes(needle)
    })
  }, [allItems, selectedCategory, needle, isZh, characters])

  const showNativeAvailable = useMemo(() => {
    if (selectedCategory && selectedCategory.id !== 'type:dot-grok') return []
    return nativeCandidates.filter((item) => {
      if (!needle) return true
      return [item.name, item.localName, item.descriptionPreview, item.provider, item.nativeId]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase()
        .includes(needle)
    })
  }, [selectedCategory, nativeCandidates, needle])

  const activeBoard = useMemo(
    () => (activeStage === 'board' && boardSnapshot ? boards.find((b) => b.id === boardSnapshot.activeBoardId) : undefined),
    [activeStage, boardSnapshot, boards],
  )
  const activeBoardTargets = useMemo(
    () =>
      activeBoard
        ? activeBoard.targetKeys
            .map((key) => targetsByKey.get(key))
            .filter((t): t is BoardTarget => Boolean(t))
        : [],
    [activeBoard, targetsByKey],
  )

  // Provider connection footer summary (reuses WebAiSidebar logic)
  const connected = webSnapshot?.connected ?? false
  const nativeEngine = webSnapshot?.nativeEngine ?? Boolean(status?.nativeWebViewAvailable)
  const axSelected = webSnapshot?.axSelected ?? false
  const axReady = webSnapshot?.axReady ?? false
  const syncing = webSnapshot?.syncing ?? false
  const effectiveConnected = connected || nativeEngine

  const usedProviderIds = useMemo(
    () => [...new Set(characters.map((c) => c.providerId).filter((id) => id !== 'fixture'))],
    [characters],
  )
  const isNativeProvider = (id: ChatProviderId) => nativeEngine && isNativeWebAiProvider(id)
  const isProviderUnauth = (id: ChatProviderId) => {
    const prov = status?.providers.find((p) => p.id === id)
    if (isNativeProvider(id)) {
      const na = status?.nativeAuth?.[id]
      if (na) {
        return (
          na.authenticated === false ||
          na.state === 'login_required' ||
          na.state === 'unauthenticated' ||
          na.state === 'challenge_required' ||
          na.state === 'challenge_blocked'
        )
      }
    }
    return prov?.status === 'unauthenticated' || prov?.status === 'challenge_blocked'
  }
  const isProviderReady = (id: ChatProviderId) => {
    if (isProviderUnauth(id)) return false
    const prov = status?.providers.find((p) => p.id === id)
    if (isNativeProvider(id)) {
      const na = status?.nativeAuth?.[id]
      if (na) return na.authenticated === true
      return prov?.status === 'ready' && prov?.authenticated !== false
    }
    return prov?.status === 'ready'
  }
  const allProviderIds = [
    ...new Set([
      ...usedProviderIds.filter((id) => !isRetiredChatProvider(id)),
      ...(status?.providers
        ?.filter((p) => p.id !== 'fixture' && !isRetiredChatProvider(p.id) && (p.id !== 'claude_code' || usedProviderIds.includes('claude_code')))
        .map((p) => p.id) ?? []),
    ]),
  ]
  const activeUsedProviderIds = usedProviderIds.filter((id) => !isRetiredChatProvider(id))
  const needLoginCount = activeUsedProviderIds.filter((id) => isProviderUnauth(id)).length
  const effectiveReadyCount = allProviderIds.filter((id) => isProviderReady(id)).length

  const footerDotState = axSelected
    ? axReady
      ? 'ready'
      : 'offline'
    : !effectiveConnected
      ? 'offline'
      : needLoginCount > 0
        ? 'attention'
        : effectiveReadyCount > 0
          ? 'ready'
          : 'attention'

  const footerLabel = axSelected
    ? isZh
      ? 'Mac 无障碍'
      : 'Mac Accessibility'
    : nativeEngine
      ? needLoginCount > 0
        ? isZh
          ? `账号状态 · ${needLoginCount} 项待登录`
          : `Account Status · ${needLoginCount} sign in`
        : effectiveReadyCount > 0
          ? isZh
            ? `账号状态 · ${effectiveReadyCount} 项已就绪`
            : `Account Status · ${effectiveReadyCount} connected`
          : isZh
            ? '未登录账号'
            : 'No accounts linked'
      : !connected
        ? loading && !status
          ? isZh
            ? '检查连接中…'
            : 'Checking connection…'
          : isZh
            ? '连接 Chrome'
            : 'Connect Chrome'
        : needLoginCount > 0
          ? isZh
            ? `Chrome 已连接 · ${needLoginCount} 项待登录`
            : `Chrome connected · ${needLoginCount} sign in`
          : effectiveReadyCount > 0
            ? isZh
              ? `Chrome 已连接 · ${effectiveReadyCount} 项已就绪`
              : `Chrome connected · ${effectiveReadyCount} connected`
            : isZh
              ? '未登录账号'
              : 'No accounts linked'

  const openNewMenu = (trigger: HTMLButtonElement) => {
    const box = trigger.getBoundingClientRect()
    setNewMenu({ x: box.right - 200, y: box.bottom + 6, trigger })
  }

  const openUnifiedItem = (item: UnifiedItem) => {
    if (item.kind === 'board') onOpenBoard(item.board.id)
    else if (item.kind === 'dot-grok') onOpenCloudBot(item.group.id)
    else if (item.subkind === 'web-group') onOpenWebGroup(item.group.id)
    else onOpenWebCharacter(item.character.id)
  }

  const handleRowKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, onActivate: () => void) => {
    if (isImeComposing(event.nativeEvent)) return
    const target = event.target as HTMLElement | null
    if (target && target !== event.currentTarget && target.closest('input, textarea, button')) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onActivate()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const list = event.currentTarget.parentElement
      if (!list) return
      const rows = [...list.querySelectorAll<HTMLElement>('.chats-unified-row')]
      const idx = rows.indexOf(event.currentTarget)
      if (idx < 0) return
      event.preventDefault()
      const next = rows[event.key === 'ArrowDown' ? Math.min(rows.length - 1, idx + 1) : Math.max(0, idx - 1)]
      next?.focus()
    }
  }

  const handleBoardRowContext = (event: MouseEvent<HTMLDivElement>, boardId: string) => {
    event.preventDefault()
    event.stopPropagation()
    boardBridgeRef.current?.openContextMenu(boardId, event.clientX, event.clientY)
  }

  const renderBoardRow = (board: BoardDefinition) => {
    const isCurrent = activeStage === 'board' && boardSnapshot?.activeBoardId === board.id
    const memberTargets = board.targetKeys
      .map((key) => targetsByKey.get(key))
      .filter((t): t is BoardTarget => Boolean(t))
    const slotList = board.defaultSlots ?? []
    const slotCount = quickSlotTotalCount(slotList)
    const memberCount = memberTargets.length > 0 ? memberTargets.length : slotCount
    const isBoardStreaming = streamingBoardIds.has(board.id)
    const turnCount = turnCountsByBoard[board.id] ?? 0
    const itemAccent = boardAccentHex(board.accent)
    const boardTitle = displayBoardName(board, isZh)
    const subtitle =
      slotList.length > 0
        ? slotList
            .slice(0, 3)
            .map((s) => formatQuickSlotChip(s, isZh))
            .join(' · ') + (slotList.length > 3 ? ` +${slotList.length - 3}` : '')
        : memberTargets.length > 0
          ? memberTargets
              .slice(0, 3)
              .map((t) => [t.name, t.character?.accountId].filter(Boolean).join(' · '))
              .join(' · ') + (memberTargets.length > 3 ? ` +${memberTargets.length - 3}` : '')
          : board.description?.trim() || (isZh ? '点击配置新建群发方案' : 'Configure fresh-spawn slots')

    const clusterProviders =
      memberTargets.length > 0
        ? memberTargets.slice(0, 4).map((mt) => ({ key: mt.key, target: mt }))
        : slotList.slice(0, 4).map((s, idx) => ({ key: `${s.providerId}:${s.mode || 'chat'}:${idx}`, providerId: s.providerId }))

    return (
      <div
        key={`board:${board.id}`}
        role="listitem"
        tabIndex={0}
        className={`chats-unified-row chats-unified-board-row${isCurrent ? ' is-selected is-active' : ''}`}
        data-board-item={board.id}
        data-chats-row-kind="board"
        data-selected={isCurrent ? 'true' : undefined}
        style={{ '--board-item-accent': itemAccent } as CSSProperties}
        onClick={() => onOpenBoard(board.id)}
        onKeyDown={(e) => handleRowKeyDown(e, () => onOpenBoard(board.id))}
        onDoubleClick={() => boardBridgeRef.current?.openEditModal(board.id)}
        onContextMenu={(e) => handleBoardRowContext(e, board.id)}
      >
        <div className={`chats-unified-board-avatar${clusterProviders.length === 1 ? ' is-single' : ''}`} aria-hidden="true">
          {clusterProviders.length > 0 ? (
            clusterProviders.map((entry) =>
              'target' in entry ? (
                <span key={entry.key} className="chats-unified-board-cell">
                  <BoardTargetAvatar target={entry.target} />
                </span>
              ) : (
                <span key={entry.key} className="chats-unified-board-cell">
                  <WebAiProviderAvatar providerId={entry.providerId} size={clusterProviders.length === 1 ? 26 : 15} />
                </span>
              ),
            )
          ) : (
            <span
              className="chats-unified-board-fallback"
              style={{
                background: `color-mix(in srgb, ${itemAccent} 16%, transparent)`,
                color: itemAccent,
              }}
            >
              <Icon name="layout" />
            </span>
          )}
          {isBoardStreaming && <i className="chats-unified-live-badge" aria-hidden="true" />}
        </div>

        <div className="chats-unified-row-body">
          <div className="chats-unified-row-top">
            <strong className="chats-unified-row-title" title={boardTitle}>
              {boardTitle}
            </strong>
            <span className="chats-unified-kind-pill is-board">
              {isZh ? '讨论板' : 'Board'}
            </span>
            {board.pinned && (
              <span className="chats-unified-pin" title={isZh ? '已置顶' : 'Pinned'}>
                <Icon name="pinned" />
              </span>
            )}
            {memberCount > 0 && (
              <span className="chats-unified-count-chip" title={isZh ? `${memberCount} 个 AI` : `${memberCount} AIs`}>
                {memberCount}
              </span>
            )}
          </div>
          <div className="chats-unified-row-sub" title={subtitle}>
            <span className="chats-unified-row-preview">{subtitle}</span>
            {turnCount > 0 && (
              <span className="chats-unified-meta-time">
                {turnCount}
                {isZh ? '轮' : 't'}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          className="chats-unified-row-menu"
          aria-label={isZh ? `${boardTitle} 操作` : `Actions for ${boardTitle}`}
          onClick={(e) => {
            e.stopPropagation()
            const box = e.currentTarget.getBoundingClientRect()
            boardBridgeRef.current?.openContextMenu(board.id, box.right, box.bottom + 4)
          }}
        >
          <Icon name="ellipsis" />
        </button>
      </div>
    )
  }

  const renderWebGroupRow = (group: WebAiChatGroupView) => {
    const isCurrent = activeStage === 'web' && webSnapshot?.viewMode === 'group' && webSnapshot.currentGroupId === group.id
    const members = resolveGroupMembers(group, characters)
    const memberNames = members.map((m) => m.name).join(' · ')
    const isRunning = group.conversations.some((c) => webSnapshot?.runningCharacterIds.has(c.id))
    const subtitle = isRunning
      ? isZh ? '正在回复…' : 'Responding…'
      : memberNames || (isZh ? `${group.memberIds.length} 位成员` : `${group.memberIds.length} members`)

    return (
      <div
        key={`wcg:${group.id}`}
        role="listitem"
        tabIndex={0}
        className={`chats-unified-row chats-group-row${isCurrent ? ' is-selected is-active' : ''}`}
        data-chats-row-kind="web-group"
        data-chats-group-id={group.id}
        data-selected={isCurrent ? 'true' : undefined}
        onClick={() => onOpenWebGroup(group.id)}
        onKeyDown={(e) => handleRowKeyDown(e, () => onOpenWebGroup(group.id))}
        onContextMenu={(e) => webBridgeRef.current?.contextGroupMenu(group.id, e)}
      >
        <div className="chats-unified-avatar">
          <WebAiGroupAvatarCluster group={group} characters={characters} />
        </div>
        <div className="chats-unified-row-body">
          <div className="chats-unified-row-top">
            <strong className="chats-unified-row-title" title={group.name}>
              {group.name}
            </strong>
            <span className="chats-unified-kind-pill is-group">{isZh ? '群组' : 'Group'}</span>
          </div>
          <div className="chats-unified-row-sub" title={subtitle}>
            <span className={`chats-unified-row-preview${isRunning ? ' is-live' : ''}`}>{subtitle}</span>
          </div>
        </div>
        <button
          type="button"
          className="chats-unified-row-menu"
          aria-label={isZh ? `${group.name} 操作` : `Actions for ${group.name}`}
          onClick={(e) => {
            e.stopPropagation()
            webBridgeRef.current?.openGroupMenu(group.id, e.currentTarget)
          }}
        >
          <Icon name="ellipsis" />
        </button>
      </div>
    )
  }

  const renderWebCharRow = (character: ChatCharacterSummary) => {
    const isCurrent =
      activeStage === 'web' &&
      (webSnapshot?.viewMode === 'focus' || webSnapshot?.viewMode === 'webview') &&
      webSnapshot.focusId === character.id
    const isRunning = Boolean(webSnapshot?.runningCharacterIds.has(character.id))
    const profile = getProviderProfile(character.providerId)
    const providerShort = getProviderShortLabel(profile, isZh)
    const displayName =
      isZh && character.name === profile.shortLabel && profile.shortLabelZh
        ? profile.shortLabelZh
        : character.name
    const draft = webSnapshot?.drafts[character.id]
    const hasDraft = Boolean(draft?.prompt?.trim() || draft?.attachments?.length)
    const queuedCount = webSnapshot?.outboxes[character.id]?.messages.length ?? 0
    const isRenaming = webSnapshot?.renamingId === character.id
    const modelLabel = character.model ? chatModelLabel(character.providerId, character.model) : ''
    const previewText = isRunning
      ? isZh ? '正在回复…' : 'Responding…'
      : queuedCount > 0
        ? isZh ? `${queuedCount} 条待发送` : `${queuedCount} queued`
        : hasDraft
          ? `${isZh ? '草稿' : 'Draft'} · ${draft?.prompt?.trim() || (isZh ? '附件' : 'Attachment')}`
          : character.lastAssistantPreview ||
            character.lastPrompt ||
            (modelLabel || (isZh ? '新对话' : 'New chat'))
    const ready = isProviderReady(character.providerId)
    const unauth = isProviderUnauth(character.providerId)
    const dotClass = isRunning ? 'is-live' : unauth ? 'is-warn' : ready ? 'is-ready' : 'is-idle'

    return (
      <div
        key={`cc:${character.id}`}
        role="listitem"
        tabIndex={0}
        className={`chats-unified-row chats-character-item${isCurrent ? ' is-selected is-active' : ''}`}
        data-chats-row-kind="web-chat"
        data-character-id={character.id}
        data-provider-id={character.providerId}
        data-selected={isCurrent ? 'true' : undefined}
        onClick={() => {
          if (!isRenaming) onOpenWebCharacter(character.id)
        }}
        onKeyDown={(e) => {
          if (!isRenaming) handleRowKeyDown(e, () => onOpenWebCharacter(character.id))
        }}
        onContextMenu={(e) => webBridgeRef.current?.contextCharacterMenu(character.id, e)}
      >
        <div className="chats-unified-avatar">
          <WebAiProviderAvatar
            providerId={character.providerId}
            state={isRunning ? 'working' : 'idle'}
            className="chats-character-avatar"
          />
          <i className={`chats-unified-status-dot ${dotClass}`} aria-hidden="true" />
        </div>
        <div className="chats-unified-row-body">
          <div className="chats-unified-row-top">
            {isRenaming ? (
              <input
                type="text"
                className="chats-rename-input"
                autoFocus
                value={webSnapshot?.renameDraft ?? ''}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => webBridgeRef.current?.setRenameDraft(e.target.value)}
                onBlur={() => webBridgeRef.current?.submitRename(character.id)}
                onKeyDown={(e) => {
                  if (isImeComposing(e.nativeEvent)) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    webBridgeRef.current?.submitRename(character.id)
                  } else if (e.key === 'Escape') {
                    e.preventDefault()
                    webBridgeRef.current?.cancelRename()
                  }
                }}
              />
            ) : (
              <>
                <strong className="chats-unified-row-title" title={displayName}>
                  {displayName}
                </strong>
                {displayName !== providerShort && (
                  <span
                    className="chats-unified-kind-pill"
                    data-provider-id={character.providerId}
                    style={{ '--provider-color': profile.color } as CSSProperties}
                  >
                    {providerShort}
                  </span>
                )}
                {character.pinned && (
                  <span className="chats-unified-pin" title={isZh ? '已置顶' : 'Pinned'}>
                    <Icon name="pinned" />
                  </span>
                )}
              </>
            )}
          </div>
          <div className="chats-unified-row-sub" title={previewText}>
            <span className={`chats-unified-row-preview${isRunning ? ' is-live' : hasDraft ? ' is-draft' : ''}`}>
              {modelLabel && !isRunning && !hasDraft && character.lastAssistantPreview
                ? `${modelLabel} · ${previewText}`
                : previewText}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="chats-unified-row-menu"
          aria-label={isZh ? `${displayName} 操作` : `Actions for ${displayName}`}
          onClick={(e) => {
            e.stopPropagation()
            webBridgeRef.current?.openCharacterMenu(character.id, e.currentTarget)
          }}
        >
          <Icon name="ellipsis" />
        </button>
      </div>
    )
  }

  const renderCloudBotRow = (group: ChatGroupView) => {
    const key = conversationKey('group', group.id)
    const prefs = conversationsPrefs[key] ?? EMPTY_PREFS
    const isCurrent = activeStage === 'dot-grok' && dotSnapshot?.selectedGroupId === group.id
    const unread = !isCurrent && (Boolean(prefs.unread) || Boolean(group.unread))
    const timestamp = group.lastMessage?.createdAt ?? null
    const bot = group.bot!
    const matchedNative = nativeBotItems.find(
      (item) =>
        item.connectionId === group.id ||
        (item.provider === bot.provider && (item.nativeId === bot.nativeId || item.messagingId === bot.remoteId)),
    )
    const idleSubtitle =
      bot.kind === 'group'
        ? bot.description?.trim() || matchedNative?.descriptionPreview?.trim() || (isZh ? 'Grok 群组' : 'Grok group')
        : bot.title?.trim() ||
          matchedNative?.title?.trim() ||
          bot.description?.trim() ||
          matchedNative?.descriptionPreview?.trim() ||
          (bot.provider === 'dots' ? 'OpenAI Dot' : 'Grok Bot')

    const snippet = bot.issue ? (
      <span className="message-bot-issue">
        <Icon name="warning" />
        {botIssueLabel(bot.issue)}
      </span>
    ) : group.lastMessage ? (
      <>
        <b className="message-snippet-author">
          {group.lastMessage.author?.kind === 'operator' ? uiText('You') : group.lastMessage.authorName || group.name}:{' '}
        </b>
        {group.lastMessage.removed ? uiText('Message withdrawn') : plainMessagePreview(group.lastMessage.text)}
      </>
    ) : (
      idleSubtitle
    )

    return (
      <div
        key={`bot:${group.id}`}
        role="listitem"
        tabIndex={0}
        className={`chats-unified-row chats-unified-bot-row message-contact-wrap${isCurrent ? ' is-selected is-active' : ''}`}
        data-conversation-key={key}
        data-chat={group.id}
        data-chats-row-kind="dot-grok"
        data-bot-provider={bot.provider}
        data-selected={isCurrent ? 'true' : undefined}
        data-unread={unread || undefined}
        onClick={() => onOpenCloudBot(group.id)}
        onKeyDown={(e) => handleRowKeyDown(e, () => onOpenCloudBot(group.id))}
        onContextMenu={(e) => dotBridgeRef.current?.contextRowMenu(e, group)}
      >
        <div className="chats-unified-avatar">
          <BotGroupAvatar
            group={group}
            state={liveStreams[group.id]?.state}
            activeMemberId={liveStreams[group.id]?.activeAgentId}
          />
        </div>
        <div className="chats-unified-row-body">
          <div className="chats-unified-row-top">
            <strong className="chats-unified-row-title" title={group.name}>
              {group.name}
            </strong>
            <span className="chats-unified-kind-pill is-bot">
              {bot.provider === 'dots' ? 'Dot' : bot.kind === 'group' ? (isZh ? 'Grok 群' : 'Grok Group') : 'Grok'}
            </span>
            {prefs.pinned && (
              <span className="chats-unified-pin" title={isZh ? '已置顶' : 'Pinned'}>
                <Icon name="pinned" />
              </span>
            )}
            {timestamp && (
              <time
                className="chats-unified-meta-time"
                dateTime={new Date(timestamp).toISOString()}
                title={formatMessageDateTime(timestamp, true)}
              >
                {dateLabel(timestamp)}
              </time>
            )}
          </div>
          <div className="chats-unified-row-sub">
            <span className="chats-unified-row-preview">{snippet}</span>
            {unread && (
              <i className="chats-unified-unread-dot" aria-label={uiText('Unread group messages')} />
            )}
          </div>
        </div>
        <button
          type="button"
          className="chats-unified-row-menu"
          aria-label={uiText('Actions for {0}', [group.name])}
          onClick={(e) => {
            e.stopPropagation()
            dotBridgeRef.current?.openRowMenu(e.currentTarget, group)
          }}
        >
          <Icon name="ellipsis" />
        </button>
      </div>
    )
  }

  const activeCategoryLabel = selectedCategory ? displayChatsCategoryName(selectedCategory, isZh) : isZh ? '对话' : 'Chats'

  return (
    <aside
      className="chats-sidebar chats-unified-sidebar"
      data-chats-sidebar="true"
      data-chats-unified-sidebar="true"
      aria-label={isZh ? 'Chats 会话列表' : 'Chats directory'}
      onPointerDownCapture={(event) => handleTelegramRipplePointerDown(event, '.chats-unified-row')}
      onClickCapture={(event) => handleTelegramRippleClick(event, '.chats-unified-row')}
    >
      <header className="chats-sidebar-top chats-unified-header">
        <div className="chats-sidebar-title">
          <h2>
            <span>{activeCategoryLabel}</span>
            <span className="chats-sidebar-count">{visibleItems.length}</span>
          </h2>
        </div>
        <div className="chats-sidebar-tools">
          {themeToggle}
          {!sidebarCollapsed && (
            <button
              type="button"
              className="chats-icon-btn"
              data-chats-collapse-sidebar="true"
              aria-label={isZh ? '收起侧栏' : 'Collapse sidebar'}
              title={`${isZh ? '收起侧栏' : 'Collapse sidebar'} (${clientModSymbol()}\\)`}
              onClick={() => onToggleSidebar(true)}
            >
              <Icon name="layout-sidebar-left-off" />
            </button>
          )}
          <button
            type="button"
            className="chats-icon-btn"
            aria-label={isZh ? '刷新列表' : 'Refresh list'}
            title={isZh ? '刷新会话、机器人与讨论板' : 'Refresh chats, bots & boards'}
            onClick={onRefreshAll}
          >
            <Icon name="refresh" />
          </button>
          <button
            type="button"
            className="chats-sidebar-new-pill"
            data-chats-unified-new="true"
            aria-haspopup="menu"
            aria-expanded={Boolean(newMenu)}
            onClick={(e) => openNewMenu(e.currentTarget)}
          >
            <Icon name="add" />
            <span>{isZh ? '新建' : 'New'}</span>
          </button>
        </div>
      </header>

      <div className="chats-unified-search-wrap">
        <label className="chats-search-box">
          <Icon name="search" />
          <input
            type="search"
            aria-label={isZh ? '搜索对话、机器人或讨论板' : 'Search chats, bots, or boards'}
            placeholder={isZh ? '搜索对话、机器人或讨论板…' : 'Search chats, bots, or boards…'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e.nativeEvent)) return
              if (e.key === 'Escape' && search) {
                e.preventDefault()
                setSearch('')
              } else if (e.key === 'Enter' && visibleItems.length > 0) {
                e.preventDefault()
                openUnifiedItem(visibleItems[0])
              } else if (e.key === 'ArrowDown') {
                const firstRow = e.currentTarget.closest('.chats-unified-sidebar')?.querySelector<HTMLElement>('.chats-unified-row')
                if (firstRow) {
                  e.preventDefault()
                  firstRow.focus()
                }
              }
            }}
          />
          {search && (
            <button
              type="button"
              className="chats-search-clear"
              aria-label={isZh ? '清空搜索' : 'Clear search'}
              onClick={() => setSearch('')}
            >
              <Icon name="close" />
            </button>
          )}
        </label>
      </div>

      <div className="chats-unified-category-bar">
        <ChatsCategoryRail
          categories={categories}
          selected={selectedCategory?.id}
          candidates={candidates}
          candidatesReady={candidatesReady}
          dotGrokUnread={dotGrokUnread}
          isZh={isZh}
          onSelect={onSelectCategory}
          onCreate={onCreateCategory}
          onEdit={onEditCategory}
          onRemove={onRemoveCategory}
        />
      </div>

      <div className="chats-unified-list" role="list" aria-label={isZh ? '对话列表' : 'Conversations'}>
        {visibleItems.map((item) => {
          if (item.kind === 'board') return renderBoardRow(item.board)
          if (item.kind === 'dot-grok') return renderCloudBotRow(item.group)
          if (item.subkind === 'web-group') return renderWebGroupRow(item.group)
          return renderWebCharRow(item.character)
        })}

        {showNativeAvailable.length > 0 && (
          <div className="chats-unified-native-section">
            <div className="chats-unified-section-label">
              <span>{isZh ? '可连接的云端 Bot' : 'Available Cloud Bots'}</span>
              <small>{showNativeAvailable.length}</small>
            </div>
            <NativeBotRows
              items={showNativeAvailable}
              directory={nativeBotItems}
              opening={dotSnapshot?.nativeOpeningKey ?? null}
              onOpen={(item) => dotBridgeRef.current?.openNative(item)}
              onManage={(item) => dotBridgeRef.current?.manageNative(item)}
            />
          </div>
        )}

        {visibleItems.length === 0 && showNativeAvailable.length === 0 && (
          <div className="chats-unified-empty hub-empty-state">
            <Icon name={needle ? 'search' : selectedCategory ? 'folder' : 'comment-discussion'} />
            <strong>
              {needle
                ? isZh ? '没有匹配的对话' : 'No matching conversations'
                : selectedCategory
                  ? isZh ? '此分类还没有对话' : 'No items in this category'
                  : isZh ? '还没有对话或讨论板' : 'No chats or boards yet'}
            </strong>
            <div className="chats-unified-empty-actions">
              {(needle || selectedCategory) && (
                <button
                  type="button"
                  className="chats-category-empty-action"
                  onClick={() => {
                    setSearch('')
                    if (selectedCategory) onSelectCategory()
                  }}
                >
                  {selectedCategory && !needle ? (isZh ? '查看全部' : 'Show all') : isZh ? '清除筛选' : 'Clear filters'}
                </button>
              )}
              {selectedCategory && !needle && (
                <button
                  type="button"
                  className="chats-category-empty-action is-secondary"
                  onClick={() => onEditCategory(selectedCategory)}
                >
                  {isZh ? '添加条目到此分类' : 'Edit category'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Active Board Sessions / Launch Slots Drawer (shown only while a Board is open) */}
      {activeBoard && (
        <section
          className={`chats-unified-board-drawer${boardDetailOpen ? ' is-open' : ' is-collapsed'}`}
          data-board-sidebar-slots="true"
          aria-label={isZh ? '当前讨论板配置与会话' : 'Active board slots and sessions'}
        >
          <div className="chats-unified-board-drawer-head">
            <button
              type="button"
              className="chats-unified-board-drawer-toggle"
              aria-expanded={boardDetailOpen}
              onClick={() => setBoardDetailOpen((v) => !v)}
            >
              <Icon name={boardDetailOpen ? 'chevron-down' : 'chevron-right'} />
              <span className="chats-unified-board-drawer-title">
                {activeBoardTargets.length > 0
                  ? isZh ? `本板会话 (${activeBoardTargets.length})` : `Board sessions (${activeBoardTargets.length})`
                  : isZh
                    ? `群发方案 (${quickSlotTotalCount(activeBoard.defaultSlots ?? [])})`
                    : `Launch slots (${quickSlotTotalCount(activeBoard.defaultSlots ?? [])})`}
              </span>
            </button>
            <button
              type="button"
              className="chats-unified-board-drawer-edit"
              title={isZh ? '配置此讨论板的新建群发方案' : 'Configure launch slots'}
              onClick={() => boardBridgeRef.current?.openEditModal(activeBoard.id)}
            >
              <Icon name="sliders" />
              <span>{isZh ? '配置' : 'Edit'}</span>
            </button>
          </div>
          {boardDetailOpen && (
            <div className="chats-unified-board-drawer-body">
              {activeBoardTargets.length > 0 ? (
                activeBoardTargets.map((target) => (
                  <button
                    key={target.key}
                    type="button"
                    className="chats-unified-board-session-row"
                    onClick={() => boardBridgeRef.current?.openSession(target)}
                    title={isZh ? `打开单聊：${target.name}` : `Open session: ${target.name}`}
                  >
                    <BoardTargetAvatar target={target} />
                    <span className="chats-unified-board-session-name">{target.name}</span>
                    <span className="chats-unified-board-session-vendor">{target.vendorLabel}</span>
                  </button>
                ))
              ) : (activeBoard.defaultSlots ?? []).length > 0 ? (
                (activeBoard.defaultSlots ?? []).map((slot, idx) => (
                  <button
                    key={`${slot.providerId}:${slot.mode || 'chat'}:${idx}`}
                    type="button"
                    className="chats-unified-board-session-row"
                    onClick={() => boardBridgeRef.current?.openEditModal(activeBoard.id)}
                  >
                    <WebAiProviderAvatar providerId={slot.providerId} size={18} />
                    <span className="chats-unified-board-session-name">{formatQuickSlotChip(slot, isZh)}</span>
                    <span className="chats-unified-board-session-vendor">×{slot.count}</span>
                  </button>
                ))
              ) : (
                <div className="chats-unified-board-drawer-empty">
                  {isZh ? '仅向新建网页对话群发，点击右上角配置方案。' : 'Spawns fresh web chats on send. Click Edit to configure slots.'}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <footer className="chats-sidebar-footer">
        {providerStatusOpen && status && (
          <WebAiProviderStatusPopover
            providers={status.providers}
            activeProviderIds={usedProviderIds}
            nativeAuth={status.nativeAuth}
            connected={connected}
            nativeEngine={nativeEngine}
            syncing={syncing}
            syncingChromeAuthFor={webSnapshot?.syncingChromeAuthFor ?? null}
            chromeAuthFeedback={webSnapshot?.chromeAuthFeedback ?? null}
            isZh={isZh}
            onSync={() => webBridgeRef.current?.syncChrome()}
            onSyncChromeAuth={(pid) => webBridgeRef.current?.syncChromeAuth(pid)}
            onOpenSetup={() => webBridgeRef.current?.openSetup()}
            onOpenAuth={(pid, url) => webBridgeRef.current?.openAuth(pid, url)}
            onClose={() => setProviderStatusOpen(false)}
          />
        )}
        <button
          type="button"
          className="chats-relay-indicator"
          data-chats-waiting-extension={!effectiveConnected ? 'true' : undefined}
          aria-expanded={providerStatusOpen}
          onClick={() => {
            if (axSelected) webBridgeRef.current?.openTransport()
            else if (status) setProviderStatusOpen((v) => !v)
            else webBridgeRef.current?.openSetup()
          }}
          disabled={syncing}
          title={effectiveConnected ? (isZh ? '查看各 AI 平台登录与连接状态' : 'View provider status') : isZh ? '连接服务' : 'Connect'}
        >
          <span className={`chats-status-dot is-${footerDotState}`} />
          <span className="chats-relay-indicator-label">{footerLabel}</span>
          <Icon name="chevron-up" className="chats-relay-chevron" />
        </button>
      </footer>

      {newMenu && (
        <MessageMenu
          anchor={newMenu}
          trigger={newMenu.trigger}
          label={isZh ? '新建对话或讨论板' : 'Create new item'}
          onClose={() => setNewMenu(null)}
        >
          <span className="messenger-menu-label">{isZh ? '新建' : 'CREATE'}</span>
          <button
            type="button"
            role="menuitem"
            data-chats-new-web="true"
            onClick={() => {
              setNewMenu(null)
              webBridgeRef.current?.openCreate()
            }}
          >
            <Icon name="comment-discussion" />
            {isZh ? '新建 Web AI 对话' : 'New Web AI chat'}
          </button>
          <button
            type="button"
            role="menuitem"
            data-board-create="true"
            onClick={() => {
              setNewMenu(null)
              boardBridgeRef.current?.createBoard()
            }}
          >
            <Icon name="layout" />
            {isZh ? '新建多模型讨论板 (Board)' : 'New Multi-AI Board'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setNewMenu(null)
              webBridgeRef.current?.openNewGroup()
            }}
          >
            <Icon name="organization" />
            {isZh ? '新建 Web AI 群组' : 'New Web AI group'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setNewMenu(null)
              webBridgeRef.current?.openImport()
            }}
          >
            <Icon name="cloud-download" />
            {isZh ? '导入已有网页会话' : 'Import web conversations'}
          </button>
          <hr />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setNewMenu(null)
              dotBridgeRef.current?.manageNative(undefined, 'group')
            }}
          >
            <Icon name="organization" />
            {isZh ? '新建 Grok 群组' : 'New Grok group'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setNewMenu(null)
              dotBridgeRef.current?.manageNative()
            }}
          >
            <Icon name="robot" />
            {isZh ? '管理云端 Bot 与群组' : 'Manage Cloud Bots'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setNewMenu(null)
              dotBridgeRef.current?.openLinkDialog()
            }}
          >
            <Icon name="link" />
            {isZh ? '关联 Chrome 云端会话' : 'Link Chrome bot session'}
          </button>
        </MessageMenu>
      )}
    </aside>
  )
})
