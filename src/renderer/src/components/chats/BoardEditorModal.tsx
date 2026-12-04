import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatProviderId } from '../../../../shared/chats'
import { Icon } from '../Icon'
import { BoardTargetAvatar } from './BoardTargetAvatar'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import {
  BOARD_ACCENT_OPTIONS,
  BOARD_ICON_OPTIONS,
  boardAccentHex,
  displayBoardName,
  type BoardAccentId,
  type BoardDefinition,
  type BoardGridCols,
  type BoardIconId,
  type BoardPatch,
  type BoardTarget,
} from './useChatsBoard'

type BoardEditorModalProps = {
  mode: 'create' | 'edit'
  initial?: BoardDefinition
  defaultName: string
  theme: 'light' | 'dark'
  isZh: boolean
  webTargets: BoardTarget[]
  botTargets: BoardTarget[]
  allTargets: BoardTarget[]
  canDelete?: boolean
  onRefreshSessions: () => void
  onSave: (patch: BoardPatch) => void
  onDelete?: () => void
  onClose: () => void
}

type VendorGroup = {
  id: string
  label: string
  providerId?: ChatProviderId
  accentColor: string
  items: BoardTarget[]
}

const VENDOR_ORDER: readonly string[] = [
  'chatgpt',
  'gemini',
  'grok',
  'claude',
  'deepseek',
  'qwen',
  'doubao',
  'kimi',
  'perplexity',
  'aistudio',
  'dots',
]

const VENDOR_DISPLAY: Record<string, { label: string; labelZh?: string; providerId?: ChatProviderId; color: string }> = {
  chatgpt: { label: 'ChatGPT', providerId: 'chatgpt', color: '#10a37f' },
  gemini: { label: 'Gemini', providerId: 'gemini', color: '#4285f4' },
  grok: { label: 'Grok', providerId: 'grok', color: '#64748b' },
  claude: { label: 'Claude', providerId: 'claude', color: '#d97757' },
  deepseek: { label: 'DeepSeek', providerId: 'deepseek', color: '#4d6bfe' },
  qwen: { label: 'Qwen', labelZh: '通义千问', providerId: 'qwen', color: '#6366f1' },
  doubao: { label: 'Doubao', labelZh: '豆包', providerId: 'doubao', color: '#3b82f6' },
  kimi: { label: 'Kimi', providerId: 'kimi', color: '#0ea5e9' },
  perplexity: { label: 'Perplexity', providerId: 'perplexity', color: '#20b2aa' },
  aistudio: { label: 'AI Studio', providerId: 'aistudio', color: '#1a73e8' },
  dots: { label: 'Dot', color: '#8b5cf6' },
}

function normalizeVendorCategoryId(target: BoardTarget): string {
  const raw = String(target.vendorId || '').trim().toLowerCase()
  if (raw === 'claude_code') return 'claude'
  if (raw === 'grokbot') return 'grok'
  return raw || 'other'
}

export const BoardEditorModal = memo(function BoardEditorModal({
  mode,
  initial,
  defaultName,
  theme,
  isZh,
  allTargets,
  canDelete = false,
  onRefreshSessions,
  onSave,
  onDelete,
  onClose,
}: BoardEditorModalProps) {
  const [name, setName] = useState(initial ? displayBoardName(initial, isZh) : defaultName)
  const [description, setDescription] = useState(initial?.description ?? '')
  const [icon, setIcon] = useState<BoardIconId>(initial?.icon ?? 'broadcast')
  const [accent, setAccent] = useState<BoardAccentId>(initial?.accent ?? 'indigo')
  const [targetKeys, setTargetKeys] = useState<string[]>(() => initial?.targetKeys?.slice() ?? [])
  const [columns, setColumns] = useState<BoardGridCols>(initial?.columns ?? 'auto')
  const [systemPrefix, setSystemPrefix] = useState(initial?.systemPrefix ?? '')
  const [pinned, setPinned] = useState(Boolean(initial?.pinned))
  const [activeVendor, setActiveVendor] = useState<string>('all')
  const [sessionQuery, setSessionQuery] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(() =>
    Boolean(mode === 'edit' && (initial?.description?.trim() || initial?.systemPrefix?.trim())),
  )
  const [confirmDelete, setConfirmDelete] = useState(false)
  const nameInputRef = useRef<HTMLInputElement>(null)
  const modalBodyRef = useRef<HTMLDivElement>(null)
  const advancedRef = useRef<HTMLElement>(null)
  const didMountRef = useRef(false)

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true
      return
    }
    if (!advancedOpen) return
    const raf = requestAnimationFrame(() => {
      advancedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
      const body = modalBodyRef.current
      if (body) {
        body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' })
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [advancedOpen])

  useEffect(() => {
    const input = nameInputRef.current
    if (!input) return
    input.focus()
    if (mode === 'create') input.select()
  }, [mode])

  const targetByKey = useMemo(() => {
    const map = new Map<string, BoardTarget>()
    for (const item of allTargets) map.set(item.key, item)
    return map
  }, [allTargets])

  const selectedKeySet = useMemo(() => new Set(targetKeys), [targetKeys])

  const selectedTargets = useMemo(
    () => targetKeys.map((key) => targetByKey.get(key)).filter((item): item is BoardTarget => Boolean(item)),
    [targetKeys, targetByKey],
  )

  // Group every existing Web AI & Cloud Bot session cleanly by vendor/model family
  const vendorGroups = useMemo<VendorGroup[]>(() => {
    const buckets = new Map<string, BoardTarget[]>()
    for (const target of allTargets) {
      const vid = normalizeVendorCategoryId(target)
      const list = buckets.get(vid)
      if (list) list.push(target)
      else buckets.set(vid, [target])
    }
    const orderedIds = [...buckets.keys()].sort((a, b) => {
      const ia = VENDOR_ORDER.indexOf(a)
      const ib = VENDOR_ORDER.indexOf(b)
      if (ia !== -1 && ib !== -1) return ia - ib
      if (ia !== -1) return -1
      if (ib !== -1) return 1
      return a.localeCompare(b)
    })
    return orderedIds.map((id) => {
      const items = buckets.get(id) ?? []
      const meta = VENDOR_DISPLAY[id]
      return {
        id,
        label: meta ? (isZh ? (meta.labelZh ?? meta.label) : meta.label) : (items[0]?.vendorLabel ?? id),
        providerId: meta?.providerId,
        accentColor: meta?.color ?? items[0]?.accentColor ?? '#6366f1',
        items,
      }
    })
  }, [allTargets, isZh])

  // If the currently active vendor tab disappears after a refresh, gracefully fall back to All
  useEffect(() => {
    if (activeVendor !== 'all' && !vendorGroups.some((g) => g.id === activeVendor)) {
      setActiveVendor('all')
    }
  }, [activeVendor, vendorGroups])

  const visibleGroups = useMemo<VendorGroup[]>(() => {
    const q = sessionQuery.trim().toLowerCase()
    const scoped = activeVendor === 'all' ? vendorGroups : vendorGroups.filter((g) => g.id === activeVendor)
    if (!q) return scoped
    return scoped
      .map((group) => ({
        ...group,
        items: group.items.filter(
          (item) =>
            item.name.toLowerCase().includes(q) ||
            item.vendorLabel.toLowerCase().includes(q) ||
            (item.model || '').toLowerCase().includes(q) ||
            group.label.toLowerCase().includes(q),
        ),
      }))
      .filter((group) => group.items.length > 0)
  }, [activeVendor, sessionQuery, vendorGroups])

  const visibleTargets = useMemo(() => visibleGroups.flatMap((g) => g.items), [visibleGroups])

  const toggleTargetKey = useCallback((key: string) => {
    setTargetKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }, [])

  const moveTarget = useCallback((key: string, delta: -1 | 1) => {
    setTargetKeys((prev) => {
      const idx = prev.indexOf(key)
      const nextIdx = idx + delta
      if (idx === -1 || nextIdx < 0 || nextIdx >= prev.length) return prev
      const next = prev.slice()
      const [moved] = next.splice(idx, 1)
      next.splice(nextIdx, 0, moved)
      return next
    })
  }, [])

  const selectItems = useCallback((items: BoardTarget[]) => {
    const keys = items.map((item) => item.key)
    setTargetKeys((prev) => Array.from(new Set([...prev, ...keys])))
  }, [])

  const toggleGroupSelection = useCallback((items: BoardTarget[]) => {
    const keys = items.map((item) => item.key)
    setTargetKeys((prev) => {
      const prevSet = new Set(prev)
      const allSelected = keys.length > 0 && keys.every((k) => prevSet.has(k))
      if (allSelected) {
        const drop = new Set(keys)
        return prev.filter((k) => !drop.has(k))
      }
      return Array.from(new Set([...prev, ...keys]))
    })
  }, [])

  const clearAllSelected = useCallback(() => {
    setTargetKeys([])
  }, [])

  const handleSubmit = useCallback(() => {
    const finalName = name.trim() || defaultName
    onSave({
      name: finalName,
      description: description.trim(),
      icon,
      accent,
      targetKeys,
      columns,
      systemPrefix: systemPrefix.trim(),
      pinned,
    })
  }, [accent, columns, defaultName, description, icon, name, onSave, pinned, systemPrefix, targetKeys])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        handleSubmit()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSubmit, onClose])

  const accentHex = boardAccentHex(accent)

  const renderVendorGlyph = (group: VendorGroup) =>
    group.providerId ? (
      <WebAiProviderAvatar providerId={group.providerId} size={15} />
    ) : (
      <span
        className="chats-board-vendor-tab-dot"
        style={{ background: group.accentColor }}
        aria-hidden="true"
      />
    )

  const content = (
    <div
      className="chats-board-modal-backdrop"
      data-theme={theme}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="chats-board-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="chats-board-modal-title"
        style={{ '--board-accent': accentHex } as React.CSSProperties}
      >
        <header className="chats-board-modal-header">
          <div className="chats-board-modal-title-wrap">
            <span className="chats-board-modal-preview-icon" aria-hidden="true">
              <Icon name={icon} />
            </span>
            <div className="chats-board-modal-title-meta">
              <h2 id="chats-board-modal-title">
                {mode === 'create'
                  ? (isZh ? '新建讨论板' : 'New Board')
                  : (isZh ? '管理讨论板' : 'Customize Board')}
              </h2>
              <p>
                {isZh
                  ? '按厂商分类多选已有 AI 会话，打造你的专属对比面板'
                  : 'Multi-select existing AI sessions organized by vendor'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="chats-board-modal-close"
            title={isZh ? '关闭' : 'Close'}
            aria-label={isZh ? '关闭' : 'Close'}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>

        <div ref={modalBodyRef} className="chats-board-modal-body">
          {/* Top Compact Name Field */}
          <label className="chats-board-field">
            <span>{isZh ? '讨论板名称' : 'Board Name'}</span>
            <input
              ref={nameInputRef}
              type="text"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isZh ? '例如：观点对比、架构评审、深度研报' : 'e.g. Strategy Review, Coding Council'}
            />
          </label>

          {/* Centerpiece: Vendor-Categorized Multi-Select AI Member Picker */}
          <section className="chats-board-modal-section chats-board-picker-section">
            <div className="chats-board-modal-sec-head">
              <div className="chats-board-modal-sec-title">
                <span>{isZh ? '选择 AI 成员' : 'Select AI Members'}</span>
                <span className="chats-board-count-badge">
                  {isZh ? `已选 ${selectedTargets.length}` : `${selectedTargets.length} selected`}
                </span>
              </div>
              <div className="chats-board-quick-ops">
                {visibleTargets.length > 0 && (
                  <button
                    type="button"
                    className="chats-board-link-btn"
                    onClick={() => selectItems(visibleTargets)}
                  >
                    {isZh ? '全选' : 'Select All'}
                  </button>
                )}
                {targetKeys.length > 0 && (
                  <button
                    type="button"
                    className="chats-board-link-btn"
                    onClick={clearAllSelected}
                  >
                    {isZh ? '清空' : 'Clear'}
                  </button>
                )}
                <button
                  type="button"
                  className="chats-board-row-btn"
                  title={isZh ? '刷新会话列表' : 'Refresh sessions'}
                  aria-label={isZh ? '刷新会话列表' : 'Refresh sessions'}
                  onClick={onRefreshSessions}
                >
                  <Icon name="refresh" />
                </button>
              </div>
            </div>

            {/* Vendor Category Filter Tabs (Always starts with All) */}
            {allTargets.length > 0 && (
              <div
                className="chats-board-vendor-tabs"
                role="tablist"
                aria-label={isZh ? '按厂商分类筛选' : 'Filter by AI vendor'}
                data-board-vendor-tabs="true"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeVendor === 'all'}
                  data-board-vendor-tab="all"
                  className={`chats-board-vendor-tab ${activeVendor === 'all' ? 'is-active' : ''}`}
                  onClick={() => setActiveVendor('all')}
                >
                  <span>{isZh ? '全部' : 'All'}</span>
                  <span className="chats-board-vendor-tab-count">{allTargets.length}</span>
                </button>
                {vendorGroups.map((group) => {
                  const selectedInVendor = group.items.filter((item) => selectedKeySet.has(item.key)).length
                  const isActive = activeVendor === group.id
                  return (
                    <button
                      key={group.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      data-board-vendor-tab={group.id}
                      className={`chats-board-vendor-tab ${isActive ? 'is-active' : ''} ${selectedInVendor > 0 ? 'has-selected' : ''}`}
                      onClick={() => setActiveVendor(group.id)}
                    >
                      {renderVendorGlyph(group)}
                      <span>{group.label}</span>
                      <span className={`chats-board-vendor-tab-count ${selectedInVendor > 0 ? 'is-selected' : ''}`}>
                        {selectedInVendor > 0 ? `${selectedInVendor}/${group.items.length}` : group.items.length}
                      </span>
                    </button>
                  )
                })}
              </div>
            )}

            {allTargets.length > 4 && (
              <label className="chats-board-search chats-board-modal-search">
                <Icon name="search" />
                <input
                  type="search"
                  value={sessionQuery}
                  onChange={(e) => setSessionQuery(e.target.value)}
                  placeholder={isZh ? '搜索会话名称、模型或厂商…' : 'Search by session, model, or vendor…'}
                />
              </label>
            )}

            {/* Categorized Multi-Select Member List */}
            <div className="chats-board-vendor-list-scroll" data-board-member-list="true">
              {allTargets.length === 0 ? (
                <p className="chats-board-group-empty">
                  {isZh
                    ? '暂无已有会话。请先在 Web AI 或 Cloud Bots 中创建会话，再回到这里多选添加。'
                    : 'No sessions yet. Create sessions in Web AI or Cloud Bots first, then multi-select them here.'}
                </p>
              ) : visibleGroups.length === 0 ? (
                <p className="chats-board-group-empty">
                  {isZh ? '没有匹配的模型会话' : 'No matching sessions found'}
                </p>
              ) : (
                visibleGroups.map((group) => {
                  const selectedInGroup = group.items.filter((item) => selectedKeySet.has(item.key)).length
                  const allGroupSelected = selectedInGroup === group.items.length && group.items.length > 0
                  return (
                    <div
                      key={group.id}
                      className="chats-board-vendor-group"
                      data-board-vendor-group={group.id}
                    >
                      <div className="chats-board-vendor-group-head">
                        <div className="chats-board-vendor-group-title">
                          {renderVendorGlyph(group)}
                          <strong>{group.label}</strong>
                          <small>{group.items.length}</small>
                        </div>
                        {group.items.length > 1 && (
                          <button
                            type="button"
                            className="chats-board-link-btn"
                            onClick={() => toggleGroupSelection(group.items)}
                          >
                            {allGroupSelected
                              ? (isZh ? '取消本组' : 'Deselect')
                              : (isZh ? '全选本组' : 'Select group')}
                          </button>
                        )}
                      </div>
                      <ul className="chats-board-target-list chats-board-vendor-grid" data-count={group.items.length}>
                        {group.items.map((target) => {
                          const checked = selectedKeySet.has(target.key)
                          const distinctVendor = target.name.trim().toLowerCase() !== target.vendorLabel.trim().toLowerCase()
                          const subLabel =
                            target.model ||
                            (target.kind === 'bot'
                              ? (isZh ? '云端机器人' : 'Cloud Bot')
                              : distinctVendor
                                ? target.vendorLabel
                                : '')
                          const hasSubMeta = Boolean(subLabel || target.character?.accountId || target.transport === 'mac_ax')
                          return (
                            <li key={target.key}>
                              <label
                                className={`chats-board-target-row ${checked ? 'is-checked' : ''}`}
                                style={{ '--board-vendor-color': target.accentColor } as React.CSSProperties}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleTargetKey(target.key)}
                                />
                                <span className="chats-board-checkbox" aria-hidden="true">
                                  {checked && <Icon name="check" />}
                                </span>
                                <BoardTargetAvatar target={target} />
                                <span className="chats-board-target-info">
                                  <span className="chats-board-target-name" title={target.name}>
                                    {target.name}
                                  </span>
                                  {hasSubMeta && (
                                    <span className="chats-board-target-sub">
                                      {subLabel && (
                                        <span className="chats-board-target-model" title={subLabel}>
                                          {subLabel}
                                        </span>
                                      )}
                                      {target.character?.accountId && (
                                        <span className="chats-board-ax-tag">{target.character.accountId}</span>
                                      )}
                                      {target.transport === 'mac_ax' && <span className="chats-board-ax-tag">AX</span>}
                                    </span>
                                  )}
                                </span>
                              </label>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  )
                })
              )}
            </div>

            {/* Selected Lineup Order Strip */}
            {selectedTargets.length > 0 && (
              <div className="chats-board-selected-order" aria-label={isZh ? '已选 AI 展示顺序' : 'Selected AI display order'}>
                {selectedTargets.map((target, index) => {
                  const chipColor =
                    normalizeVendorCategoryId(target) === 'chatgpt' ? '#10a37f' : target.accentColor
                  return (
                  <span
                    key={target.key}
                    className="chats-board-order-chip"
                    style={{ '--board-vendor-color': chipColor } as React.CSSProperties}
                  >
                    <span className="chats-board-order-idx">{index + 1}</span>
                    <span className="chats-board-order-name">
                      {[target.name, target.character?.accountId].filter(Boolean).join(' · ')}
                    </span>
                    <span className="chats-board-order-ops">
                      <button
                        type="button"
                        disabled={index === 0}
                        title={isZh ? '前移' : 'Move left'}
                        aria-label={isZh ? '前移' : 'Move left'}
                        onClick={() => moveTarget(target.key, -1)}
                      >
                        <Icon name="chevron-left" />
                      </button>
                      <button
                        type="button"
                        disabled={index === selectedTargets.length - 1}
                        title={isZh ? '后移' : 'Move right'}
                        aria-label={isZh ? '后移' : 'Move right'}
                        onClick={() => moveTarget(target.key, 1)}
                      >
                        <Icon name="chevron-right" />
                      </button>
                      <button
                        type="button"
                        title={isZh ? '移除' : 'Remove'}
                        aria-label={isZh ? '移除' : 'Remove'}
                        onClick={() => toggleTargetKey(target.key)}
                      >
                        <Icon name="close" />
                      </button>
                    </span>
                  </span>
                  )
                })}
              </div>
            )}
          </section>

          {/* Clean Collapsible Secondary Settings: Appearance, Columns & Shared Prefix */}
          <section ref={advancedRef} className="chats-board-advanced-box">
            <button
              type="button"
              className="chats-board-advanced-toggle"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <span className="chats-board-advanced-toggle-left">
                <Icon name={advancedOpen ? 'chevron-down' : 'chevron-right'} />
                <span>{isZh ? '外观、布局与前置指令' : 'Appearance, Layout & Prefix'}</span>
              </span>
              <span className="chats-board-advanced-summary">
                {columns === 'auto' ? (isZh ? '自动列数' : 'Auto grid') : `${columns}×`}
                {systemPrefix.trim() ? (isZh ? ' · 含前置指令' : ' · Prefix') : ''}
                {pinned ? (isZh ? ' · 置顶' : ' · Pinned') : ''}
              </span>
            </button>

            {advancedOpen && (
              <div className="chats-board-advanced-body">
                <label className="chats-board-field">
                  <span>{isZh ? '简介（可选）' : 'Description (Optional)'}</span>
                  <input
                    type="text"
                    maxLength={120}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={isZh ? '一句话说明这个讨论板的用途' : 'Short note for this board'}
                  />
                </label>

                <div className="chats-board-appearance-grid">
                  <div className="chats-board-field">
                    <span>{isZh ? '图标' : 'Icon'}</span>
                    <div className="chats-board-icon-picker" role="radiogroup" aria-label={isZh ? '讨论板图标' : 'Board icon'}>
                      {BOARD_ICON_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={icon === opt.id}
                          className={`chats-board-icon-choice ${icon === opt.id ? 'is-selected' : ''}`}
                          title={isZh ? opt.labelZh : opt.labelEn}
                          aria-label={isZh ? opt.labelZh : opt.labelEn}
                          onClick={() => setIcon(opt.id)}
                        >
                          <Icon name={opt.id} />
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="chats-board-field">
                    <span>{isZh ? '主题色' : 'Accent Color'}</span>
                    <div className="chats-board-color-picker" role="radiogroup" aria-label={isZh ? '主题色' : 'Accent color'}>
                      {BOARD_ACCENT_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={accent === opt.id}
                          className={`chats-board-color-swatch ${accent === opt.id ? 'is-selected' : ''}`}
                          style={{ '--swatch-hex': opt.hex } as React.CSSProperties}
                          title={isZh ? opt.labelZh : opt.labelEn}
                          aria-label={isZh ? opt.labelZh : opt.labelEn}
                          onClick={() => setAccent(opt.id)}
                        >
                          {accent === opt.id && <Icon name="check" />}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="chats-board-modal-layout-row">
                  <div className="chats-board-field">
                    <span>{isZh ? '默认网格列数' : 'Default Grid Layout'}</span>
                    <div className="chats-board-cols-switch" role="radiogroup" aria-label={isZh ? '默认网格列数' : 'Default grid layout'}>
                      {(['auto', '1', '2', '3'] as const).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          role="radio"
                          aria-checked={columns === opt}
                          className={`chats-board-cols-btn ${columns === opt ? 'is-active' : ''}`}
                          onClick={() => setColumns(opt)}
                        >
                          {opt === 'auto' ? (isZh ? '自动' : 'Auto') : `${opt}×`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <label className="chats-board-pin-toggle">
                    <input
                      type="checkbox"
                      checked={pinned}
                      onChange={(e) => setPinned(e.target.checked)}
                    />
                    <span className="chats-board-checkbox" aria-hidden="true">
                      {pinned && <Icon name="check" />}
                    </span>
                    <span>{isZh ? '置顶在左侧栏顶部' : 'Pin to top of sidebar'}</span>
                  </label>
                </div>

                <label className="chats-board-field">
                  <span>{isZh ? '共享前置指令 / 讨论规则（可选）' : 'Shared Prompt Prefix (Optional)'}</span>
                  <textarea
                    rows={2}
                    value={systemPrefix}
                    onChange={(e) => setSystemPrefix(e.target.value)}
                    placeholder={
                      isZh
                        ? '例如：请先用一句话给出明确立场，再从底层机制和反方风险拆解。每次广播将自动附加此指令。'
                        : 'e.g. Start with a concise verdict, then compare trade-offs and edge cases. Prepended automatically on broadcast.'
                    }
                  />
                </label>
              </div>
            )}
          </section>
        </div>

        <footer className="chats-board-modal-footer">
          <div className="chats-board-modal-footer-left">
            {mode === 'edit' && canDelete && onDelete && (
              <button
                type="button"
                className={`chats-board-modal-danger-btn ${confirmDelete ? 'is-confirming' : ''}`}
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true)
                    return
                  }
                  onDelete()
                }}
                onBlur={() => setConfirmDelete(false)}
              >
                <Icon name="trash" />
                <span>
                  {confirmDelete
                    ? (isZh ? '再次点击确认删除' : 'Click again to confirm')
                    : (isZh ? '删除讨论板' : 'Delete Board')}
                </span>
              </button>
            )}
          </div>
          <div className="chats-board-modal-footer-right">
            <button type="button" className="chats-board-modal-cancel-btn" onClick={onClose}>
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button type="button" className="chats-board-primary-btn" onClick={handleSubmit}>
              {mode === 'create'
                ? (isZh ? '创建讨论板' : 'Create Board')
                : (isZh ? '保存更改' : 'Save Changes')}
            </button>
          </div>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
})
