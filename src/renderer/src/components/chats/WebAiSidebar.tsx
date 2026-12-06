import { memo, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import {
  CHAT_PROVIDER_IDS,
  isRetiredChatProvider,
  type ChatCharacterSummary,
  type ChatChromeConversation,
  type ChatProviderId,
  type ChatStatusSnapshot,
  type WebAiChatGroupView,
} from '../../../../shared/chats'
import { chatModelLabel, getProviderProfile, getProviderShortLabel, isNativeWebAiProvider } from '../../../../shared/chats-capabilities'
import { translate as uiText } from '../../i18n'
import { isImeComposing } from '../../utils/clientPlatform'
import { Icon } from '../Icon'
import { AppSelect } from '../AppSelect'
import { WebAiGroupAvatarCluster } from './WebAiGroups'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import type { CategoryCandidate, ChatsCategory } from './ChatsCategories'
import type { Outbox } from './WebAiOutbox'
import { WebAiProviderStatusPopover } from './WebAiCapabilityDock'

export type SidebarDraftPreview = {
  prompt: string
  attachments: { id: string; name: string }[]
}

export const WebAiSidebar = memo(function WebAiSidebar({
  isZh,
  sidebarTab,
  onToggleSidebarTab,
  characters,
  filteredCharacters,
  groups,
  visibleGroups,
  catalogReady,
  category,
  onShowAll,
  search,
  onSearchChange,
  viewMode,
  focusId,
  currentGroupId,
  selectedIds,
  onToggleGridSelect,
  onOpenCharacter,
  onOpenGroup,
  onOpenNewGroup,
  onStartCreate,
  onStartImport,
  onCloseMobileDirectory,
  renamingId,
  renameDraft,
  onStartRename,
  onRenameDraftChange,
  onRenameSubmit,
  onCancelRename,
  actionsMenuId,
  groupActionsMenuId,
  onOpenCharacterMenu,
  onContextCharacterMenu,
  onOpenGroupMenu,
  onContextGroupMenu,
  runningCharacterIds,
  drafts,
  outboxes,
  status,
  connected,
  nativeEngine = false,
  loading,
  syncing,
  syncingChromeAuthFor = null,
  chromeAuthFeedback = null,
  axSelected,
  axReady,
  providerStatusOpen,
  onToggleProviderStatus,
  onSyncChrome,
  onSyncChromeAuth,
  onOpenSetup,
  onOpenAuth,
  onOpenTransport,
  chromeProvider,
  onChromeProviderChange,
  chromeSessions,
  chromeLoading,
  chromeError = '',
  openingChrome,
  onRefreshChromeSessions,
  onOpenChromeSession,
  themeToggle,
}: {
  isZh: boolean
  sidebarTab: 'characters' | 'web'
  onToggleSidebarTab: () => void
  characters: ChatCharacterSummary[]
  filteredCharacters: ChatCharacterSummary[]
  groups: WebAiChatGroupView[]
  visibleGroups: WebAiChatGroupView[]
  catalogReady: boolean
  category?: ChatsCategory
  onShowAll: () => void
  search: string
  onSearchChange: (value: string) => void
  viewMode: 'grid' | 'focus' | 'group' | 'webview'
  focusId?: string
  currentGroupId?: string
  selectedIds: string[]
  onToggleGridSelect: (id: string, checked: boolean) => void
  onOpenCharacter: (id: string) => void
  onOpenGroup: (id: string) => void
  onOpenNewGroup: () => void
  onStartCreate: () => void
  onStartImport?: () => void
  onCloseMobileDirectory: () => void
  renamingId: string | null
  renameDraft: string
  onStartRename: (id: string, name: string) => void
  onRenameDraftChange: (value: string) => void
  onRenameSubmit: (id: string) => void
  onCancelRename: () => void
  actionsMenuId: string | null | undefined
  groupActionsMenuId?: string | null
  onOpenCharacterMenu: (id: string, trigger: HTMLElement) => void
  onContextCharacterMenu: (id: string, event: MouseEvent<HTMLDivElement>) => void
  onOpenGroupMenu?: (id: string, trigger: HTMLElement) => void
  onContextGroupMenu?: (id: string, event: MouseEvent<HTMLDivElement>) => void
  runningCharacterIds: Set<string>
  drafts: Record<string, SidebarDraftPreview>
  outboxes: Record<string, Outbox>
  status: ChatStatusSnapshot | null
  connected: boolean
  nativeEngine?: boolean
  loading: boolean
  syncing: boolean
  syncingChromeAuthFor?: ChatProviderId | 'all' | null
  chromeAuthFeedback?: { tone: 'success' | 'warn'; text: string } | null
  axSelected: boolean
  axReady: boolean
  providerStatusOpen: boolean
  onToggleProviderStatus: (open?: boolean) => void
  onSyncChrome: () => void
  onSyncChromeAuth?: (providerId?: ChatProviderId) => void
  onOpenSetup: () => void
  onOpenAuth?: (providerId: ChatProviderId, url?: string) => void
  onOpenTransport: () => void
  chromeProvider: ChatProviderId
  onChromeProviderChange: (id: ChatProviderId) => void
  chromeSessions: ChatChromeConversation[]
  chromeLoading: boolean
  chromeError?: string
  openingChrome: boolean
  onRefreshChromeSessions: () => void
  onOpenChromeSession: (session: Pick<ChatChromeConversation, 'url' | 'title'> & { id?: string }) => void
  themeToggle?: ReactNode
  onCatalog?: (items: CategoryCandidate[]) => void
}) {
  const [chromeLink, setChromeLink] = useState('')
  const [chromeFilter, setChromeFilter] = useState('')
  const conversationActionsLabel = isZh ? '会话操作' : 'Conversation actions'
  const effectiveConnected = connected || nativeEngine

  const usedProviderIds = [...new Set(characters.map((c) => c.providerId).filter((id) => id !== 'fixture'))]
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
  const totalSignedInCount = allProviderIds.filter((id) => isProviderReady(id)).length
  const effectiveReadyCount = totalSignedInCount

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

  return (
    <aside className="chats-sidebar" data-chats-sidebar="true" aria-label={isZh ? '会话列表' : 'Conversations'}>
      <header className="chats-sidebar-top">
        <div className="chats-sidebar-title">
          <h2>
            <span>{sidebarTab === 'web' ? (isZh ? '导入已有会话' : 'Import Chats') : uiText('Web AI', [], isZh ? 'zh-CN' : 'en')}</span>
            {sidebarTab === 'characters' && (
              <span className="chats-sidebar-count">
                {category ? filteredCharacters.length + visibleGroups.length : characters.length + groups.length}
              </span>
            )}
          </h2>
          {sidebarTab === 'characters' && (
            <button
              type="button"
              className="chats-icon-btn chats-mobile-nav"
              title={isZh ? '打开对话' : 'Open conversation'}
              aria-label={isZh ? '打开对话' : 'Open conversation'}
              onClick={onCloseMobileDirectory}
            >
              <Icon name="arrow-right" />
            </button>
          )}
        </div>
        <div className="chats-sidebar-tools">
          {themeToggle}
          <button
            type="button"
            className="chats-icon-btn"
            disabled={characters.length < 2}
            title={isZh ? '新建群组' : 'New group'}
            aria-label={isZh ? '新建群组' : 'New group'}
            onClick={onOpenNewGroup}
          >
            <Icon name="organization" />
          </button>
          <button
            type="button"
            className={`chats-sidebar-import-pill${sidebarTab === 'web' ? ' is-active' : ''}`}
            data-chats-sidebar-tab={sidebarTab === 'web' ? 'characters' : 'web'}
            data-chats-import-trigger="true"
            aria-pressed={sidebarTab === 'web' ? true : undefined}
            aria-label={isZh ? '导入已有会话' : 'Import existing conversation'}
            title={isZh ? '导入网页端已有会话' : 'Import an existing web conversation'}
            onClick={() => {
              if (onStartImport) onStartImport()
              else onToggleSidebarTab()
            }}
          >
            <Icon name="cloud-download" />
            <span>{isZh ? '导入' : 'Import'}</span>
          </button>
          <button
            type="button"
            className="chats-sidebar-new-pill"
            data-chats-new-character="true"
            title={isZh ? '新建或导入 Web AI 会话' : 'New or import Web AI chat'}
            aria-label={isZh ? '新建会话' : 'New Conversation'}
            onClick={onStartCreate}
          >
            <Icon name="add" />
            <span>{isZh ? '新建' : 'New'}</span>
          </button>
        </div>
      </header>

      {sidebarTab === 'characters' ? (
        <>
          <div className="chats-search-box">
            <Icon name="search" />
            <input
              id="sidebar-search"
              data-chats-search="true"
              type="search"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event.nativeEvent)) return
                if (event.key === 'Escape' && search) {
                  event.preventDefault()
                  onSearchChange('')
                } else if (event.key === 'Enter' && search.trim() && filteredCharacters.length) {
                  event.preventDefault()
                  onOpenCharacter(filteredCharacters[0].id)
                } else if (event.key === 'Enter' && search.trim() && visibleGroups.length) {
                  event.preventDefault()
                  onOpenGroup(visibleGroups[0].id)
                } else if (event.key === 'ArrowDown' && (filteredCharacters.length || visibleGroups.length)) {
                  event.preventDefault()
                  event.currentTarget.closest('aside')?.querySelector<HTMLButtonElement>('.chats-character-open')?.focus()
                }
              }}
              aria-label={isZh ? '搜索会话' : 'Search conversations'}
              placeholder={isZh ? '搜索会话…' : 'Search conversations…'}
            />
            {search && (
              <button
                type="button"
                className="chats-icon-btn chats-search-clear"
                title={isZh ? '清空搜索' : 'Clear search'}
                aria-label={isZh ? '清空搜索' : 'Clear search'}
                onClick={() => onSearchChange('')}
              >
                <Icon name="close" />
              </button>
            )}
          </div>

          <div className="chats-character-list" role="list">
            {visibleGroups.map((group) => (
              <div
                key={group.id}
                role="listitem"
                data-group-id={group.id}
                className={`chats-character-item chats-group-row${currentGroupId === group.id ? ' is-selected' : ''}`}
                onContextMenu={(event) => onContextGroupMenu?.(group.id, event)}
              >
                <button
                  type="button"
                  className="chats-character-open"
                  aria-label={group.name}
                  aria-current={currentGroupId === group.id || undefined}
                  onClick={() => onOpenGroup(group.id)}
                />
                <WebAiGroupAvatarCluster group={group} characters={characters} compact />
                <div className="chats-character-meta">
                  <div className="chats-character-name-row">
                    <span className="chats-character-name" title={group.name}>{group.name}</span>
                    {Boolean(outboxes[group.id]?.messages.length) && (
                      <span className="chats-outbox-badge">{outboxes[group.id].messages.length}</span>
                    )}
                  </div>
                  <span className="chats-character-sub">
                    {isZh ? `${group.memberIds.length} 位成员` : `${group.memberIds.length} members`}
                  </span>
                </div>
                {onOpenGroupMenu && (
                  <button
                    type="button"
                    className="chats-icon-btn chats-character-actions"
                    data-chats-group-actions={group.id}
                    title={isZh ? '群组操作' : 'Group actions'}
                    aria-label={`${isZh ? '群组操作' : 'Group actions'} · ${group.name}`}
                    aria-haspopup="menu"
                    aria-expanded={groupActionsMenuId === group.id}
                    onClick={(event) => onOpenGroupMenu(group.id, event.currentTarget)}
                  >
                    <Icon name="ellipsis" />
                  </button>
                )}
              </div>
            ))}

            {filteredCharacters.length === 0 && visibleGroups.length === 0 ? (
              <div className="chats-sidebar-empty-state">
                {search.trim()
                  ? isZh
                    ? '没有匹配的会话'
                    : 'No matching conversations'
                  : !catalogReady
                    ? isZh
                      ? '正在加载会话…'
                      : 'Loading conversations…'
                    : category
                      ? isZh
                        ? '此分类还没有会话'
                        : 'No conversations in this category'
                      : isZh
                        ? '暂无会话，点右上角「新建」开始'
                        : 'No conversations yet'}
                {category && (
                  <button type="button" className="chats-toolbar-btn chats-category-empty-action" onClick={onShowAll}>
                    {isZh ? '查看全部会话' : 'Show all conversations'}
                  </button>
                )}
              </div>
            ) : (
              filteredCharacters.map((char) => {
                const isSelected = viewMode === 'grid' && selectedIds.includes(char.id)
                const isFocused = (viewMode === 'focus' || viewMode === 'webview') && focusId === char.id
                const profile = getProviderProfile(char.providerId)
                const providerShortLabel = getProviderShortLabel(profile, isZh)
                const displayName =
                  isZh && char.name === profile.shortLabel && profile.shortLabelZh ? profile.shortLabelZh : char.name
                const provState = status?.providers.find((p) => p.id === char.providerId)
                const rowRunning = runningCharacterIds.has(char.id)
                const rowUsesNative =
                  nativeEngine &&
                  isNativeWebAiProvider(char.providerId) &&
                  char.transport !== 'chrome_extension' &&
                  char.transport !== 'mac_ax'
                const rowNativeAuth = rowUsesNative ? status?.nativeAuth?.[char.providerId] : undefined
                const rowIsChallenge = Boolean(
                  (rowNativeAuth &&
                    (rowNativeAuth.state === 'challenge_required' || rowNativeAuth.state === 'challenge_blocked')) ||
                    provState?.status === 'challenge_blocked',
                )
                const rowNativeUnauth = Boolean(
                  rowNativeAuth &&
                    (rowNativeAuth.authenticated === false ||
                      rowNativeAuth.state === 'login_required' ||
                      rowNativeAuth.state === 'unauthenticated' ||
                      rowNativeAuth.state === 'challenge_required' ||
                      rowNativeAuth.state === 'challenge_blocked'),
                )
                const rowExplicitChrome = Boolean(nativeEngine && char.transport === 'chrome_extension' && connected)
                const rowNeedsLogin =
                  char.transport !== 'mac_ax' &&
                  !rowExplicitChrome &&
                  (rowNativeUnauth || provState?.status === 'unauthenticated' || provState?.status === 'challenge_blocked')
                const rowEffectiveConnected = rowUsesNative || connected
                const rowVerifiedReady =
                  !rowNeedsLogin &&
                  (char.providerId === 'fixture' ||
                    (char.transport === 'mac_ax'
                      ? axReady
                      : rowUsesNative
                        ? rowNativeAuth
                          ? rowNativeAuth.authenticated === true
                          : provState?.status === 'ready' && provState?.authenticated !== false
                        : rowEffectiveConnected && provState?.status === 'ready'))
                const rowConnectedIdle = char.transport !== 'mac_ax' && rowEffectiveConnected && !rowNeedsLogin && !rowVerifiedReady
                const rowRetired = isRetiredChatProvider(char.providerId)
                const rowDotState = rowRetired
                  ? 'offline'
                  : rowRunning
                    ? 'working'
                    : rowNeedsLogin
                      ? 'attention'
                      : rowVerifiedReady
                        ? 'ready'
                        : rowConnectedIdle
                          ? 'connected'
                          : 'offline'
                const isRenaming = renamingId === char.id
                const savedDraft = drafts[char.id]
                const rawModelLabel = chatModelLabel(char.providerId,char.model)
                const effortLabel = char.effort || ''
                const activeModelLabel =
                  rawModelLabel && !/^(?:instant|pro|\d+)$/i.test(rawModelLabel.trim())
                    ? effortLabel
                      ? `${rawModelLabel} · ${effortLabel}`
                      : rawModelLabel
                    : effortLabel
                const lastPreview = char.lastAssistantPreview?.replace(/[*`#_]+/g, '').trim() || char.lastPrompt?.trim()
                return (
                  <div
                    key={char.id}
                    role="listitem"
                    className={`chats-character-item${isSelected || isFocused ? ' is-selected' : ''}`}
                    data-character-id={char.id}
                    onContextMenu={(event) => {
                      if (isRenaming) return
                      onContextCharacterMenu(char.id, event)
                    }}
                    onDoubleClick={() => onStartRename(char.id, displayName)}
                  >
                    {!isRenaming && (
                      <button
                        type="button"
                        className="chats-character-open"
                        aria-label={char.name}
                        aria-current={isFocused ? 'true' : undefined}
                        onClick={() => onOpenCharacter(char.id)}
                      />
                    )}
                    {viewMode === 'grid' && (
                      <input
                        type="checkbox"
                        className="chats-recipient-toggle"
                        checked={isSelected}
                        aria-label={isZh ? `选择 ${char.name}` : `Select ${char.name}`}
                        onChange={(event) => onToggleGridSelect(char.id, event.currentTarget.checked)}
                      />
                    )}
                    <span className="chats-row-avatar-wrap">
                      <WebAiProviderAvatar
                        providerId={char.providerId}
                        state={rowRunning ? 'working' : 'idle'}
                        className="chats-character-avatar"
                      />
                      <i
                        className="chats-row-status-dot"
                        data-state={rowDotState}
                        title={
                          rowRetired
                            ? isZh
                              ? '已归档平台（只读）'
                              : 'Archived provider (read-only)'
                            : rowRunning
                            ? isZh
                              ? '正在生成回复…'
                              : 'Generating…'
                            : rowIsChallenge
                              ? isZh
                                ? `${providerShortLabel} 需完成安全验证`
                                : `${providerShortLabel} requires security verification`
                              : rowNeedsLogin
                                ? isZh
                                  ? `${providerShortLabel} · 待登录`
                                  : `${providerShortLabel} · Sign in required`
                                : rowVerifiedReady
                                  ? isZh
                                    ? '已就绪'
                                    : 'Ready'
                                  : rowConnectedIdle
                                    ? isZh
                                      ? '已就绪'
                                      : 'Connected'
                                    : isZh
                                      ? '等待连接 Chrome'
                                      : 'Chrome offline'
                        }
                      />
                    </span>
                    <div className="chats-character-meta">
                      <div className="chats-character-name-row">
                        {isRenaming ? (
                          <input
                            type="text"
                            data-chats-rename-input="true"
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => onRenameDraftChange(e.target.value)}
                            onKeyDown={(e) => {
                              if (isImeComposing(e.nativeEvent)) return
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                e.currentTarget.blur()
                              } else if (e.key === 'Escape') {
                                e.stopPropagation()
                                onCancelRename()
                              }
                            }}
                            onBlur={() => onRenameSubmit(char.id)}
                            className="chats-rename-inline-input"
                          />
                        ) : (
                          <span className="chats-character-name" title={displayName}>{displayName}</span>
                        )}
                        {char.pinned && (
                          <span className="chats-pin-indicator" title={isZh ? '已置顶' : 'Pinned'}>
                            <Icon name="pinned" />
                          </span>
                        )}
                        {displayName !== providerShortLabel && <span
                          className="chats-row-provider-badge"
                          data-provider-id={char.providerId}
                          style={{ '--provider-color': profile.color } as CSSProperties}
                        >
                          {providerShortLabel}
                        </span>}
                        {char.forkedFromId && (
                          <span
                            className="chats-fork-indicator"
                            data-chats-fork-indicator="true"
                            title={isZh ? '分支会话' : 'Forked conversation'}
                            aria-label={isZh ? '分支会话' : 'Forked conversation'}
                          >
                            <Icon name="git-branch" />
                          </span>
                        )}
                        {outboxes[char.id]?.messages.length > 0 && (
                          <span className="chats-outbox-badge" title={isZh ? '待发送消息' : 'Queued messages'}>
                            {outboxes[char.id].messages.length}
                          </span>
                        )}
                      </div>
                      <div className="chats-character-preview">
                        <span className="chats-character-sub">
                          {char.accountId && <b>{char.accountId} · </b>}
                          {savedDraft && (savedDraft.prompt.trim() || savedDraft.attachments.length) ? (
                            <>
                              <b className="chats-draft-tag">{isZh ? '草稿' : 'Draft'}</b>
                              {' · '}{savedDraft.prompt.trim() || savedDraft.attachments[0]?.name}
                            </>
                          ) : rowRunning ? (
                            <span className="chats-row-working">{isZh ? '正在生成回复…' : 'Responding…'}</span>
                          ) : rowIsChallenge ? (
                            <span className="chats-row-warn">{isZh ? '需安全验证' : 'Verify required'}</span>
                          ) : lastPreview ? (
                            <>
                              {activeModelLabel && <span className="chats-row-model-inline">{activeModelLabel} · </span>}
                              {lastPreview}
                            </>
                          ) : activeModelLabel ? (
                            <>
                              {activeModelLabel}
                              {' · '}
                              {isZh ? '新对话' : 'New chat'}
                            </>
                          ) : (
                            <>{isZh ? '新对话' : 'New chat'}</>
                          )}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="chats-icon-btn chats-character-actions"
                      title={conversationActionsLabel}
                      aria-label={`${conversationActionsLabel} · ${char.name}`}
                      aria-haspopup="menu"
                      aria-expanded={actionsMenuId === char.id}
                      onDoubleClick={(event) => event.stopPropagation()}
                      onClick={(event) => onOpenCharacterMenu(char.id, event.currentTarget)}
                    >
                      <Icon name="ellipsis" />
                    </button>
                  </div>
                )
              })
            )}
          </div>
        </>
      ) : (
        <div id="panel-web" data-chats-chrome-list="true" className="chats-chrome-history-panel">
          <p className="chats-chrome-history-hint">
            {isZh
              ? '选择已有会话或粘贴链接，一键导入并保留上下文'
              : 'Pick a remote chat or paste a link to import it with context'}
          </p>
          <div className="chats-chrome-history-controls">
            <AppSelect
              value={chromeProvider}
              aria-label={isZh ? '选择网页端历史平台' : 'Choose Web History provider'}
              onChange={(e) => onChromeProviderChange(e.target.value as ChatProviderId)}
              className="chats-chrome-provider-select"
              renderChoice={(val, label) => (
                <span className="chats-provider-select-choice">
                  <WebAiProviderAvatar providerId={val as ChatProviderId} size={16} />
                  <span>{label}</span>
                </span>
              )}
            >
              {CHAT_PROVIDER_IDS.filter(p => p !== 'fixture' && !isRetiredChatProvider(p)).map((p) => (
                <option key={p} value={p}>
                  {p === 'claude_code' ? getProviderProfile(p).label : getProviderProfile(p).shortLabel}
                </option>
              ))}
            </AppSelect>
            <button
              type="button"
              className="chats-toolbar-btn"
              disabled={chromeLoading || (!(connected || (nativeEngine && isNativeWebAiProvider(chromeProvider))) && chromeProvider !== 'fixture')}
              aria-label={isZh ? '刷新网页历史' : 'Refresh Web History'}
              title={isZh ? '刷新网页历史' : 'Refresh Web History'}
              onClick={onRefreshChromeSessions}
            >
              <Icon name="refresh" />
            </button>
          </div>
          <div className="chats-search-box chats-chrome-history-search">
            <Icon name="search" />
            <input
              type="search"
              data-chats-remote-search="true"
              value={chromeFilter}
              onChange={(e) => setChromeFilter(e.target.value)}
              aria-label={isZh ? '筛选远端历史会话' : 'Filter remote sessions'}
              placeholder={isZh ? '搜索网页历史会话…' : 'Filter web conversations…'}
            />
            {chromeFilter && (
              <button
                type="button"
                className="chats-icon-btn chats-search-clear"
                title={isZh ? '清空筛选' : 'Clear filter'}
                aria-label={isZh ? '清空筛选' : 'Clear filter'}
                onClick={() => setChromeFilter('')}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
          <form className="chats-chrome-history-link" aria-busy={openingChrome} onSubmit={(event) => {
            event.preventDefault()
            if (!openingChrome && chromeLink.trim()) {
              onOpenChromeSession({ url: chromeLink.trim(), title: '' })
              setChromeLink('')
            }
          }}>
            <input
              type="url"
              className="chats-modal-input"
              aria-label={isZh ? '网页会话链接' : 'Conversation link'}
              placeholder={isZh ? '粘贴已有会话链接导入（自动识别平台）' : 'Paste any conversation URL to import'}
              value={chromeLink}
              onChange={(event) => setChromeLink(event.target.value)}
            />
            <button type="submit" className="chats-toolbar-btn" disabled={openingChrome || !chromeLink.trim()}>
              {openingChrome ? (isZh ? '导入中…' : 'Importing…') : (isZh ? '导入会话' : 'Import')}
            </button>
          </form>
          <div className="chats-chrome-history-list" aria-busy={chromeLoading}>
            {!(connected || (nativeEngine && isNativeWebAiProvider(chromeProvider))) && chromeProvider !== 'fixture' ? (
              <button type="button" className="chats-toolbar-btn" onClick={onOpenSetup}>
                {isZh ? '连接后导入远端历史' : 'Connect to import remote history'}
              </button>
            ) : (() => {
              const filteredRemote = chromeFilter.trim()
                ? chromeSessions.filter((sess) =>
                    `${sess.title || ''} ${sess.url || ''}`.toLowerCase().includes(chromeFilter.trim().toLowerCase()),
                  )
                : chromeSessions
              const providerNeedsAuth = isProviderUnauth(chromeProvider)
              const providerProfile = getProviderProfile(chromeProvider)
              const nativeEntry = status?.nativeAuth?.[chromeProvider]
              const isChallenge = Boolean(
                nativeEntry && (nativeEntry.state === 'challenge_required' || nativeEntry.state === 'challenge_blocked'),
              )
              if (chromeLoading && !filteredRemote.length) {
                return (
                  <div className="chats-sidebar-empty-state">
                    {isZh ? '加载远端会话中…' : 'Loading remote sessions…'}
                  </div>
                )
              }
              if (filteredRemote.length === 0 && (providerNeedsAuth || chromeError)) {
                return (
                  <div className="chats-chrome-history-auth-card" data-chats-remote-auth-needed="true">
                    <p>
                      {chromeError ||
                        (isChallenge
                          ? isZh
                            ? `${providerProfile.shortLabel} 需先完成一次应用内安全验证才能读取历史会话。`
                            : `Complete in-app security verification for ${providerProfile.shortLabel} to load history.`
                          : isZh
                            ? `请先登录 ${providerProfile.shortLabel} 或从 Chrome 同步凭据后再导入历史会话。`
                            : `Sign in to ${providerProfile.shortLabel} or sync Chrome credentials to import history.`)}
                    </p>
                    <div className="chats-chrome-history-auth-actions">
                      {connected && !isChallenge && onSyncChromeAuth && (
                        <button
                          type="button"
                          className="chats-toolbar-btn"
                          disabled={Boolean(syncingChromeAuthFor)}
                          onClick={() => onSyncChromeAuth(chromeProvider)}
                        >
                          <Icon name="cloud-download" />
                          <span>{isZh ? '同步凭据' : 'Sync'}</span>
                        </button>
                      )}
                      {onOpenAuth && (
                        <button
                          type="button"
                          className="chats-new-btn"
                          onClick={() => onOpenAuth(chromeProvider, providerProfile.url)}
                        >
                          <Icon name={isChallenge ? 'shield' : 'key'} />
                          <span>{isChallenge ? (isZh ? '去验证' : 'Verify') : (isZh ? '去登录' : 'Sign in')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )
              }
              if (filteredRemote.length === 0) {
                return (
                  <div className="chats-sidebar-empty-state">
                    {chromeFilter.trim()
                      ? isZh ? '没有匹配的网页历史会话' : 'No matching remote sessions'
                      : isZh ? '暂无可导入的远端历史会话' : 'No remote sessions found'}
                  </div>
                )
              }
              return filteredRemote.map((sess) => {
                const alreadyLinked = Boolean(
                  sess.url && characters.some((c) => !c.groupId && c.providerId === chromeProvider && c.sessionUrl === sess.url),
                )
                return (
                  <button
                    key={sess.id || sess.url}
                    type="button"
                    data-chats-remote-session="true"
                    data-remote-imported={alreadyLinked ? 'true' : undefined}
                    className={`chats-toolbar-btn chats-chrome-history-row${alreadyLinked ? ' is-imported' : ''}`}
                    disabled={openingChrome || chromeLoading}
                    title={sess.title || sess.url}
                    onClick={() => onOpenChromeSession(sess)}
                  >
                    <span>{sess.title || sess.url}</span>
                    <small className={`chats-remote-import-tag${alreadyLinked ? ' is-imported' : ''}`}>
                      {alreadyLinked
                        ? isZh ? '已导入' : 'Open'
                        : isZh ? '导入会话' : 'Import'}
                    </small>
                    <Icon name="arrow-right" />
                  </button>
                )
              })
            })()}
          </div>
        </div>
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
            syncingChromeAuthFor={syncingChromeAuthFor}
            chromeAuthFeedback={chromeAuthFeedback}
            isZh={isZh}
            onSync={onSyncChrome}
            onSyncChromeAuth={onSyncChromeAuth}
            onOpenSetup={onOpenSetup}
            onOpenAuth={onOpenAuth}
            onClose={() => onToggleProviderStatus(false)}
          />
        )}
        <button
          type="button"
          className="chats-relay-indicator"
          data-chats-waiting-extension={!effectiveConnected ? 'true' : undefined}
          aria-expanded={providerStatusOpen}
          onClick={() => {
            if (axSelected) onOpenTransport()
            else if (status) onToggleProviderStatus(!providerStatusOpen)
            else onOpenSetup()
          }}
          disabled={syncing}
          title={effectiveConnected ? (isZh ? '查看各 AI 平台登录与连接状态' : 'View provider status') : (isZh ? '连接服务' : 'Connect')}
        >
          <span className={`chats-status-dot is-${footerDotState}`} />
          <span className="chats-relay-indicator-label">{footerLabel}</span>
          <Icon name="chevron-up" className="chats-relay-chevron" />
        </button>
      </footer>
    </aside>
  )
})
