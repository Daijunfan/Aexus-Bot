import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type { ChatGroupView } from '../../../../shared/chat-groups'
import type { ChatStatusSnapshot } from '../../../../shared/chats'
import { useI18n } from '../../i18n'
import { isImeComposing } from '../../utils/clientPlatform'
import { Icon } from '../Icon'
import { PortraitImage } from '../PortraitImage'
import { BotGroupAvatar } from './BotGroupAvatar'
import { WebAiMarkdown } from './WebAiMarkdown'
import {
  useChatsBoard,
  type BoardTarget,
  type BoardTargetStatus,
  type BoardTurn,
} from './useChatsBoard'
import '../../styles/chats-board.css'

export interface BoardSubpageProps {
  active: boolean
  status: ChatStatusSnapshot | null
  groups: ChatGroupView[]
  onRefreshStatus: () => Promise<void>
  themeToggle?: ReactNode
}

type GridCols = 'auto' | '2' | '3'

function TargetAvatar({ target }: { target: BoardTarget }) {
  if (target.kind === 'bot' && target.group) {
    return <BotGroupAvatar group={target.group} />
  }
  return (
    <PortraitImage
      avatar={target.character?.avatar}
      color={target.character?.color}
      className="chats-board-portrait"
    />
  )
}

function statusLabel(status: BoardTargetStatus, isZh: boolean, statusText?: string): string {
  if (status === 'streaming' && statusText) return statusText
  switch (status) {
    case 'sending':
      return isZh ? '发送中' : 'Sending'
    case 'streaming':
      return isZh ? '生成中' : 'Streaming'
    case 'done':
      return isZh ? '完成' : 'Done'
    case 'error':
      return isZh ? '失败' : 'Error'
    default:
      return isZh ? '就绪' : 'Idle'
  }
}

const BoardCard = memo(function BoardCard({
  target,
  turns,
  isZh,
  onRetry,
}: {
  target: BoardTarget
  turns: BoardTurn[]
  isZh: boolean
  onRetry: (targetKey: string, prompt: string, turnId: string) => void
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)

  const relevantTurns = useMemo(
    () =>
      turns
        .filter((turn) => target.key in turn.results)
        .map((turn) => ({ turn, result: turn.results[target.key] })),
    [target.key, turns],
  )

  const latest = relevantTurns.length > 0 ? relevantTurns[relevantTurns.length - 1] : undefined
  const currentStatus: BoardTargetStatus = latest?.result.status ?? 'idle'
  const isBusy = currentStatus === 'sending' || currentStatus === 'streaming'

  useEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [relevantTurns.length, latest?.result.text, latest?.result.status])

  const handleCopy = useCallback(() => {
    const text = latest?.result.text?.trim()
    if (!text) return
    void navigator.clipboard?.writeText(text).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }, [latest?.result.text])

  const handleRetry = useCallback(() => {
    if (!latest) return
    onRetry(target.key, latest.turn.prompt, latest.turn.id)
  }, [latest, onRetry, target.key])

  return (
    <article
      className="chats-board-card"
      data-board-card={target.key}
      data-status={currentStatus}
      style={{ '--board-vendor-color': target.accentColor } as React.CSSProperties}
    >
      <header className="chats-board-card-header">
        <div className="chats-board-card-identity">
          <TargetAvatar target={target} />
          <div className="chats-board-card-meta">
            <div className="chats-board-card-title-row">
              <strong className="chats-board-card-name" title={target.name}>
                {target.name}
              </strong>
              <span className="chats-board-vendor-pill">{target.vendorLabel}</span>
            </div>
            {target.model && (
              <span className="chats-board-card-model" title={target.model}>
                {target.model}
              </span>
            )}
          </div>
        </div>
        <div className="chats-board-card-actions">
          <span className={`chats-board-status-pill is-${currentStatus}`}>
            {isBusy && <span className="chats-board-status-dot" aria-hidden="true" />}
            <span>{statusLabel(currentStatus, isZh, latest?.result.statusText)}</span>
          </span>
          {latest?.result.text && (
            <button
              type="button"
              className="chats-board-icon-btn"
              title={copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制最新回复' : 'Copy reply')}
              aria-label={copied ? (isZh ? '已复制' : 'Copied') : (isZh ? '复制最新回复' : 'Copy reply')}
              onClick={handleCopy}
            >
              <Icon name={copied ? 'check' : 'copy'} />
            </button>
          )}
          {latest && !isBusy && (
            <button
              type="button"
              className="chats-board-icon-btn"
              title={isZh ? '重试此 AI' : 'Retry this AI'}
              aria-label={isZh ? '重试此 AI' : 'Retry this AI'}
              onClick={handleRetry}
            >
              <Icon name="refresh" />
            </button>
          )}
        </div>
      </header>

      <div ref={bodyRef} className="chats-board-card-body">
        {relevantTurns.length === 0 ? (
          <div className="chats-board-card-idle">
            <span>{isZh ? '等待广播提问…' : 'Ready for broadcast…'}</span>
          </div>
        ) : (
          relevantTurns.map(({ turn, result }) => (
            <div key={turn.id} className="chats-board-turn">
              <div className="chats-board-turn-prompt" title={turn.prompt}>
                {turn.prompt}
              </div>
              <div className="chats-board-turn-reply">
                {result.text ? (
                  <WebAiMarkdown
                    text={result.text}
                    streaming={result.status === 'streaming'}
                  />
                ) : result.status === 'sending' || result.status === 'streaming' ? (
                  <div className="chats-board-thinking">
                    <span className="chats-board-thinking-dot" />
                    <span className="chats-board-thinking-dot" />
                    <span className="chats-board-thinking-dot" />
                    {result.statusText && <span>{result.statusText}</span>}
                  </div>
                ) : null}
                {result.status === 'error' && result.error && (
                  <div className="chats-board-error-banner" role="alert">
                    <Icon name="warning" />
                    <span>{result.error}</span>
                  </div>
                )}
                {result.status === 'done' && typeof result.latencyMs === 'number' && result.latencyMs > 0 && (
                  <div className="chats-board-latency">
                    {(result.latencyMs / 1000).toFixed(1)}s
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </article>
  )
})

export const BoardSubpage = memo(function BoardSubpage({
  active,
  status,
  groups,
  onRefreshStatus,
  themeToggle,
}: BoardSubpageProps) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'

  const {
    boards,
    activeBoard,
    webTargets,
    botTargets,
    allTargets,
    selectedTargets,
    activeTurns,
    isStreaming,
    catalogError,
    loadCharacters,
    createBoard,
    renameBoard,
    deleteBoard,
    selectBoard,
    toggleTarget,
    selectAllTargets,
    clearTargets,
    sendPrompt,
    retryTarget,
    stopAll,
    clearTurns,
  } = useChatsBoard(active, status, groups)

  const [prompt, setPrompt] = useState('')
  const [cols, setCols] = useState<GridCols>('auto')
  const [search, setSearch] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)

  const selectedKeySet = useMemo(
    () => new Set(activeBoard.targetKeys),
    [activeBoard.targetKeys],
  )

  const filteredWeb = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return webTargets
    return webTargets.filter(
      (t) => t.name.toLowerCase().includes(q) || t.vendorLabel.toLowerCase().includes(q),
    )
  }, [search, webTargets])

  const filteredBots = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return botTargets
    return botTargets.filter(
      (t) => t.name.toLowerCase().includes(q) || t.vendorLabel.toLowerCase().includes(q),
    )
  }, [search, botTargets])

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    }
  }, [renamingId])

  const resizeComposer = useCallback(() => {
    const el = composerRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`
  }, [])

  const handleSend = useCallback(() => {
    const text = prompt.trim()
    if (!text || selectedTargets.length === 0) return
    setPrompt('')
    if (composerRef.current) composerRef.current.style.height = 'auto'
    void sendPrompt(text)
  }, [prompt, selectedTargets.length, sendPrompt])

  const handleComposerKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (isImeComposing(e)) return
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleSend()
      }
    },
    [handleSend],
  )

  const startRename = useCallback((id: string, currentName: string) => {
    setRenamingId(id)
    setRenameDraft(currentName)
  }, [])

  const commitRename = useCallback(() => {
    if (renamingId && renameDraft.trim()) {
      renameBoard(renamingId, renameDraft.trim())
    }
    setRenamingId(null)
  }, [renameBoard, renameDraft, renamingId])

  const handleCreateBoard = useCallback(() => {
    const id = createBoard(isZh ? `讨论板 ${boards.length + 1}` : `Board ${boards.length + 1}`)
    setRenamingId(id)
    setRenameDraft(isZh ? `讨论板 ${boards.length + 1}` : `Board ${boards.length + 1}`)
  }, [boards.length, createBoard, isZh])

  const handleRefresh = useCallback(() => {
    void loadCharacters()
    void onRefreshStatus()
  }, [loadCharacters, onRefreshStatus])

  const canSend = prompt.trim().length > 0 && selectedTargets.length > 0

  return (
    <div className="chats-board-layout" data-board-id={activeBoard.id}>
      <aside className="chats-board-sidebar" aria-label={isZh ? '多 AI 讨论板侧栏' : 'Board sidebar'}>
        <div className="chats-board-sidebar-section chats-board-switcher-section">
          <div className="chats-board-section-head">
            <span className="chats-board-section-title">
              {isZh ? '讨论板' : 'Boards'}
            </span>
            <button
              type="button"
              className="chats-board-mini-action"
              onClick={handleCreateBoard}
              title={isZh ? '新建讨论板' : 'New Board'}
            >
              <Icon name="add" />
              <span>{isZh ? '新建' : 'New'}</span>
            </button>
          </div>
          <div className="chats-board-list" role="listbox" aria-label={isZh ? '讨论板列表' : 'Saved boards'}>
            {boards.map((board) => {
              const isCurrent = board.id === activeBoard.id
              const validCount = board.targetKeys.filter((k) =>
                allTargets.some((t) => t.key === k),
              ).length
              return (
                <div
                  key={board.id}
                  className={`chats-board-list-item ${isCurrent ? 'is-active' : ''}`}
                  role="option"
                  aria-selected={isCurrent}
                  onClick={() => selectBoard(board.id)}
                >
                  {renamingId === board.id ? (
                    <input
                      ref={renameInputRef}
                      className="chats-board-rename-input"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={commitRename}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename()
                        else if (e.key === 'Escape') setRenamingId(null)
                      }}
                    />
                  ) : (
                    <>
                      <span
                        className="chats-board-list-name"
                        title={board.name}
                        onDoubleClick={(e) => {
                          e.stopPropagation()
                          startRename(board.id, board.name)
                        }}
                      >
                        {board.name}
                      </span>
                      <span className="chats-board-list-count">{validCount}</span>
                      <span className="chats-board-list-ops">
                        <button
                          type="button"
                          className="chats-board-row-btn"
                          title={isZh ? '重命名' : 'Rename'}
                          aria-label={isZh ? '重命名' : 'Rename'}
                          onClick={(e) => {
                            e.stopPropagation()
                            startRename(board.id, board.name)
                          }}
                        >
                          <Icon name="edit" />
                        </button>
                        {boards.length > 1 && (
                          <button
                            type="button"
                            className="chats-board-row-btn is-danger"
                            title={isZh ? '删除' : 'Delete'}
                            aria-label={isZh ? '删除' : 'Delete'}
                            onClick={(e) => {
                              e.stopPropagation()
                              deleteBoard(board.id)
                            }}
                          >
                            <Icon name="trash" />
                          </button>
                        )}
                      </span>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        <div className="chats-board-sidebar-divider" />

        <div className="chats-board-sidebar-section chats-board-targets-section">
          <div className="chats-board-section-head">
            <span className="chats-board-section-title">
              {isZh ? '目标会话' : 'Target Sessions'}
            </span>
            <div className="chats-board-quick-ops">
              {allTargets.length > 0 && (
                <>
                  <button
                    type="button"
                    className="chats-board-link-btn"
                    onClick={() => selectAllTargets()}
                  >
                    {isZh ? '全选' : 'All'}
                  </button>
                  <button
                    type="button"
                    className="chats-board-link-btn"
                    onClick={() => clearTargets()}
                    disabled={selectedTargets.length === 0}
                  >
                    {isZh ? '清空' : 'Clear'}
                  </button>
                </>
              )}
              <button
                type="button"
                className="chats-board-row-btn"
                title={isZh ? '刷新会话列表' : 'Refresh sessions'}
                aria-label={isZh ? '刷新会话列表' : 'Refresh sessions'}
                onClick={handleRefresh}
              >
                <Icon name="refresh" />
              </button>
            </div>
          </div>

          {allTargets.length > 5 && (
            <label className="chats-board-search">
              <Icon name="search" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={isZh ? '筛选会话…' : 'Filter sessions…'}
              />
            </label>
          )}

          {catalogError && (
            <div className="chats-board-sidebar-error" role="alert">
              {catalogError}
            </div>
          )}

          <div className="chats-board-targets-scroll">
            <div className="chats-board-group-block">
              <div className="chats-board-group-label">
                <span>Web AI</span>
                <small>{webTargets.length}</small>
              </div>
              {filteredWeb.length === 0 ? (
                <p className="chats-board-group-empty">
                  {webTargets.length === 0
                    ? (isZh ? '请先在 Web AI 中添加会话' : 'Add sessions in Web AI first')
                    : (isZh ? '无匹配的 Web AI 会话' : 'No matching Web AI sessions')}
                </p>
              ) : (
                <ul className="chats-board-target-list">
                  {filteredWeb.map((target) => {
                    const checked = selectedKeySet.has(target.key)
                    return (
                      <li key={target.key}>
                        <label
                          className={`chats-board-target-row ${checked ? 'is-checked' : ''}`}
                          style={{ '--board-vendor-color': target.accentColor } as React.CSSProperties}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTarget(target.key)}
                          />
                          <span className="chats-board-checkbox" aria-hidden="true">
                            {checked && <Icon name="check" />}
                          </span>
                          <TargetAvatar target={target} />
                          <span className="chats-board-target-info">
                            <span className="chats-board-target-name" title={target.name}>
                              {target.name}
                            </span>
                            <span className="chats-board-target-sub">
                              <span className="chats-board-vendor-pill is-compact">{target.vendorLabel}</span>
                              {target.transport === 'mac_ax' && (
                                <span className="chats-board-ax-tag">AX</span>
                              )}
                            </span>
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div className="chats-board-group-block">
              <div className="chats-board-group-label">
                <span>Dot &amp; Grok</span>
                <small>{botTargets.length}</small>
              </div>
              {filteredBots.length === 0 ? (
                <p className="chats-board-group-empty">
                  {botTargets.length === 0
                    ? (isZh ? '请先在 Dot & Grok 中添加会话' : 'Add sessions in Dot & Grok first')
                    : (isZh ? '无匹配的 Dot & Grok 会话' : 'No matching Dot & Grok sessions')}
                </p>
              ) : (
                <ul className="chats-board-target-list">
                  {filteredBots.map((target) => {
                    const checked = selectedKeySet.has(target.key)
                    return (
                      <li key={target.key}>
                        <label
                          className={`chats-board-target-row ${checked ? 'is-checked' : ''}`}
                          style={{ '--board-vendor-color': target.accentColor } as React.CSSProperties}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleTarget(target.key)}
                          />
                          <span className="chats-board-checkbox" aria-hidden="true">
                            {checked && <Icon name="check" />}
                          </span>
                          <TargetAvatar target={target} />
                          <span className="chats-board-target-info">
                            <span className="chats-board-target-name" title={target.name}>
                              {target.name}
                            </span>
                            <span className="chats-board-target-sub">
                              <span className="chats-board-vendor-pill is-compact">{target.vendorLabel}</span>
                            </span>
                          </span>
                        </label>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
        </div>
      </aside>

      <main className="chats-board-stage">
        <header className="chats-stage-toolbar chats-board-toolbar">
          <div className="chats-board-toolbar-left">
            <h2 className="chats-board-toolbar-title" title={activeBoard.name}>
              {activeBoard.name}
            </h2>
            <span className="chats-board-count-badge">
              {selectedTargets.length} {selectedTargets.length === 1 ? 'AI' : 'AIs'}
            </span>
          </div>

          <div className="chats-board-toolbar-right">
            <div className="chats-board-cols-switch" role="group" aria-label={isZh ? '网格列数' : 'Grid columns'}>
              {(['auto', '2', '3'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`chats-board-cols-btn ${cols === option ? 'is-active' : ''}`}
                  aria-pressed={cols === option}
                  onClick={() => setCols(option)}
                >
                  {option === 'auto' ? (isZh ? '自动' : 'Auto') : `${option}×`}
                </button>
              ))}
            </div>

            {activeTurns.length > 0 && !isStreaming && (
              <button
                type="button"
                className="chats-board-toolbar-btn"
                onClick={clearTurns}
                title={isZh ? '清空当前讨论记录' : 'Clear board history'}
              >
                <Icon name="clear-all" />
                <span>{isZh ? '清屏' : 'Clear'}</span>
              </button>
            )}

            {isStreaming && (
              <button
                type="button"
                className="chats-board-toolbar-btn is-stop"
                onClick={() => void stopAll()}
              >
                <Icon name="debug-stop" />
                <span>{isZh ? '停止' : 'Stop'}</span>
              </button>
            )}

            {themeToggle}
          </div>
        </header>

        <div className="chats-board-grid-scroll">
          {selectedTargets.length === 0 ? (
            <div className="chats-board-empty-stage">
              <div className="chats-thread-empty chats-board-empty-card">
                <div className="chats-board-empty-icon">
                  <Icon name="broadcast" />
                </div>
                <h3>{isZh ? '多 AI 同步广播' : 'Multi-AI Broadcast Board'}</h3>
                <p>
                  {allTargets.length > 0
                    ? (isZh
                        ? '在左侧勾选任意 Web AI 与 Dot & Grok 会话（支持同一厂商多个会话），一次提问即可同步对比全部回复。'
                        : 'Select any Web AI and Dot & Grok sessions on the left — including multiple sessions from the same vendor — to broadcast one prompt and compare replies side by side.')
                    : (isZh
                        ? '还没有可用会话。请先在 Web AI 或 Dot & Grok 标签页中添加会话。'
                        : 'No sessions available yet. Add sessions in Web AI or Dot & Grok first.')}
                </p>
                {allTargets.length > 0 && (
                  <button
                    type="button"
                    className="chats-board-primary-btn"
                    onClick={() => selectAllTargets()}
                  >
                    {isZh ? `全部勾选 (${allTargets.length})` : `Select All (${allTargets.length})`}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="chats-board-grid" data-cols={cols}>
              {selectedTargets.map((target) => (
                <BoardCard
                  key={target.key}
                  target={target}
                  turns={activeTurns}
                  isZh={isZh}
                  onRetry={(key, p, turnId) => void retryTarget(key, p, turnId)}
                />
              ))}
            </div>
          )}
        </div>

        <div className="chats-board-composer-wrap">
          <div className="chats-composer chats-board-composer">
            <textarea
              ref={composerRef}
              className="chats-board-composer-input"
              rows={1}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value)
                resizeComposer()
              }}
              onKeyDown={handleComposerKeyDown}
              disabled={selectedTargets.length === 0}
              placeholder={
                selectedTargets.length === 0
                  ? (isZh ? '请先在左侧选择至少一个 AI 会话…' : 'Select at least one AI session on the left…')
                  : (isZh
                      ? `向已选的 ${selectedTargets.length} 个 AI 同步发送消息…`
                      : `Broadcast a prompt to ${selectedTargets.length} selected ${selectedTargets.length === 1 ? 'AI' : 'AIs'}…`)
              }
            />
            {isStreaming && !prompt.trim() ? (
              <button
                type="button"
                className="chats-board-send-btn is-stop"
                onClick={() => void stopAll()}
                title={isZh ? '停止全部' : 'Stop all'}
                aria-label={isZh ? '停止全部' : 'Stop all'}
              >
                <Icon name="debug-stop" />
              </button>
            ) : (
              <button
                type="button"
                className="chats-board-send-btn"
                disabled={!canSend}
                onClick={handleSend}
                title={isZh ? '广播发送 (Enter)' : 'Broadcast (Enter)'}
                aria-label={isZh ? '广播发送' : 'Broadcast'}
              >
                <Icon name="arrow-up" />
              </button>
            )}
          </div>
        </div>
      </main>
    </div>
  )
})
