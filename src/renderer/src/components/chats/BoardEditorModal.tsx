import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatBoardQuickSlot, ChatProviderId, ChatStatusSnapshot } from '../../../../shared/chats'
import {
  CHAT_BOARD_PRESETS,
  QUICK_DISPATCH_PROVIDER_IDS,
  formatProviderModeLabel,
  getProviderModes,
  getProviderProfile,
  getProviderShortLabel,
  isChatGptProModel,
  resolveSafeChatGptModel,
} from '../../../../shared/chats-capabilities'
import { Icon } from '../Icon'
import { WebAiProviderAvatar } from './WebAiProviderAvatar'
import {
  BOARD_ACCENT_OPTIONS,
  boardAccentHex,
  displayBoardName,
  type BoardAccentId,
  type BoardDefinition,
  type BoardGridCols,
  type BoardIconId,
  type BoardPatch,
} from './useChatsBoard'

const MAX_PER_SLOT = 12
const MAX_TOTAL_SLOTS = 24

function slotKey(providerId: ChatProviderId, modeId: string): string {
  return `${providerId}:${modeId}`
}

function totalSlotCount(slots: readonly ChatBoardQuickSlot[]): number {
  return slots.reduce((sum, s) => sum + Math.max(0, Number(s.count) || 0), 0)
}

type BoardEditorModalProps = {
  mode: 'create' | 'edit'
  initial?: BoardDefinition
  defaultName: string
  theme: 'light' | 'dark'
  isZh: boolean
  status?: ChatStatusSnapshot | null
  canDelete?: boolean
  onSave: (patch: BoardPatch) => void
  onDelete?: () => void
  onClose: () => void
}

export const BoardEditorModal = memo(function BoardEditorModal({
  mode,
  initial,
  defaultName,
  theme,
  isZh,
  status,
  canDelete = false,
  onSave,
  onDelete,
  onClose,
}: BoardEditorModalProps) {
  const [name, setName] = useState(initial ? displayBoardName(initial, isZh) : defaultName)
  const [description, setDescription] = useState(initial?.description ?? '')
  const icon: BoardIconId = initial?.icon ?? 'broadcast'
  const [accent, setAccent] = useState<BoardAccentId>(initial?.accent ?? 'indigo')
  const [slots, setSlots] = useState<ChatBoardQuickSlot[]>(() =>
    initial?.defaultSlots?.length ? initial.defaultSlots.map((s) => ({ ...s })) : [],
  )
  const [freshPerSend, setFreshPerSend] = useState(Boolean(initial?.freshPerSend))
  const [columns, setColumns] = useState<BoardGridCols>(initial?.columns ?? 'auto')
  const [systemPrefix, setSystemPrefix] = useState(initial?.systemPrefix ?? '')
  const [pinned, setPinned] = useState(Boolean(initial?.pinned))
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
      if (body) body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' })
    })
    return () => cancelAnimationFrame(raf)
  }, [advancedOpen])

  useEffect(() => {
    const input = nameInputRef.current
    if (!input) return
    input.focus()
    if (mode === 'create') input.select()
  }, [mode])

  const providerStatusById = useMemo(() => {
    const map = new Map<ChatProviderId, NonNullable<ChatStatusSnapshot['providers']>[number]>()
    for (const p of status?.providers ?? []) map.set(p.id, p)
    return map
  }, [status?.providers])

  const slotByKey = useMemo(() => {
    const map = new Map<string, ChatBoardQuickSlot>()
    for (const s of slots) map.set(slotKey(s.providerId, s.mode || 'chat'), s)
    return map
  }, [slots])

  const totalCount = useMemo(() => totalSlotCount(slots), [slots])

  const setSlotCount = useCallback(
    (providerId: ChatProviderId, modeId: string, nextCount: number) => {
      const safeMode = providerId === 'chatgpt' && (modeId === 'work' || modeId === 'task') ? 'chat' : modeId
      const k = slotKey(providerId, safeMode)
      setSlots((prev) => {
        const existing = prev.find((s) => slotKey(s.providerId, s.mode || 'chat') === k)
        const prevCount = existing?.count ?? 0
        const prevTotal = totalSlotCount(prev)
        const clamped = Math.max(0, Math.min(MAX_PER_SLOT, nextCount))
        const delta = clamped - prevCount
        if (delta > 0 && prevTotal + delta > MAX_TOTAL_SLOTS) return prev
        const rest = prev.filter((s) => slotKey(s.providerId, s.mode || 'chat') !== k)
        if (clamped <= 0) return rest
        const pInfo = providerStatusById.get(providerId)
        const sameProviderPeer = prev.find((s) => s.providerId === providerId)
        const defaultModel =
          existing?.model ??
          sameProviderPeer?.model ??
          (providerId === 'chatgpt' ? resolveSafeChatGptModel(pInfo?.models) : undefined)
        const defaultEffort =
          existing?.effort ??
          sameProviderPeer?.effort ??
          (providerId === 'chatgpt' ? 'extra_high' : undefined)
        return [
          ...rest,
          {
            providerId,
            mode: safeMode,
            count: clamped,
            ...(defaultModel ? { model: defaultModel } : {}),
            ...(defaultEffort ? { effort: defaultEffort } : {}),
            ...(existing?.tools?.length ? { tools: existing.tools } : {}),
          },
        ]
      })
    },
    [providerStatusById],
  )

  const updateProviderConfig = useCallback(
    (providerId: ChatProviderId, patch: { model?: string; effort?: string }) => {
      setSlots((prev) =>
        prev.map((s) => {
          if (s.providerId !== providerId) return s
          const next = { ...s }
          if ('model' in patch) {
            if (patch.model) next.model = patch.model
            else delete next.model
          }
          if ('effort' in patch) {
            if (patch.effort) next.effort = patch.effort
            else delete next.effort
          }
          return next
        }),
      )
    },
    [],
  )

  const applyPreset = useCallback(
    (presetId: string) => {
      const preset = CHAT_BOARD_PRESETS.find((p) => p.id === presetId)
      if (!preset) return
      const cgptModels = providerStatusById.get('chatgpt')?.models
      setSlots(
        preset.slots.map((s) => ({
          ...s,
          ...(s.providerId === 'chatgpt'
            ? {
                mode: 'chat',
                model: s.model || resolveSafeChatGptModel(cgptModels),
                effort: s.effort || 'extra_high',
              }
            : {}),
        })),
      )
      setAccent(preset.accent)
      if (mode === 'create' || !name.trim() || name.trim() === defaultName) {
        setName(isZh ? preset.nameZh : preset.nameEn)
      }
    },
    [defaultName, isZh, mode, name, providerStatusById],
  )

  const handleSubmit = useCallback(() => {
    const finalName = name.trim() || defaultName
    onSave({
      name: finalName,
      description: description.trim(),
      icon,
      accent,
      defaultSlots: slots,
      freshPerSend,
      columns,
      systemPrefix: systemPrefix.trim(),
      pinned,
    })
  }, [accent, columns, defaultName, description, freshPerSend, icon, name, onSave, pinned, slots, systemPrefix])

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

  const providerCards = useMemo(() => {
    return QUICK_DISPATCH_PROVIDER_IDS.map((providerId) => {
      const profile = getProviderProfile(providerId)
      const modes = getProviderModes(providerId)
      const pInfo = providerStatusById.get(providerId)
      const providerSlots = slots.filter((s) => s.providerId === providerId)
      const providerTotal = providerSlots.reduce((sum, s) => sum + s.count, 0)
      const activeModel = providerSlots[0]?.model ?? ''
      const activeEffort = providerSlots[0]?.effort ?? ''
      const models = (pInfo?.models ?? []).filter((m) => Boolean(m.id || m.name))
      const efforts =
        pInfo?.efforts?.length
          ? pInfo.efforts
          : (profile.defaultEfforts ?? []).map((e) => ({
              id: e.id,
              name: isZh ? (e.labelZh ?? e.label) : e.label,
            }))
      return {
        providerId,
        label: getProviderShortLabel(profile, isZh),
        modes,
        providerTotal,
        activeModel,
        activeEffort,
        models,
        efforts,
        supportsModelSwitch: profile.supportsModelSwitch,
      }
    })
  }, [isZh, providerStatusById, slots])

  const accentHex = boardAccentHex(accent)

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
        className="chats-board-modal is-fresh-config"
        role="dialog"
        aria-modal="true"
        aria-labelledby="chats-board-modal-title"
        data-board-config-modal="true"
        style={{ '--board-accent': accentHex } as React.CSSProperties}
      >
        <header className="chats-board-modal-header">
          <div className="chats-board-modal-title-wrap">
            <div className="chats-board-modal-title-meta">
              <h2 id="chats-board-modal-title">
                {mode === 'create'
                  ? (isZh ? '新建群发讨论板' : 'New Fresh-Spawn Board')
                  : (isZh ? '配置讨论板发送方案' : 'Configure Board Dispatch')}
              </h2>
              <p>
                {isZh
                  ? '讨论板只向新建网页端对话群发，绝不干扰已有单聊；可随时调整厂商、模式、模型与并发数。'
                  : 'Boards only message freshly spawned web chats — never existing 1:1 threads. Edit providers, modes & counts anytime.'}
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
          <label className="chats-board-field">
            <span>{isZh ? '讨论板名称' : 'Board Name'}</span>
            <input
              ref={nameInputRef}
              type="text"
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isZh ? '例如：GPT 多发 · Extra High、三家混合对比' : 'e.g. Multi-GPT Extra High, Frontier Trio'}
            />
          </label>

          {/* 1-Click Fresh-Spawn Presets */}
          <section className="chats-board-modal-section">
            <div className="chats-board-modal-sec-head">
              <div className="chats-board-modal-sec-title">
                <span>{isZh ? '一键方案预设' : 'Instant Templates'}</span>
              </div>
              {totalCount > 0 && (
                <button
                  type="button"
                  className="chats-board-link-btn"
                  onClick={() => setSlots([])}
                >
                  {isZh ? '清空配置' : 'Clear slots'}
                </button>
              )}
            </div>
            <div className="chats-board-quick-presets" data-board-config-presets="true">
              {CHAT_BOARD_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="chats-board-quick-preset-chip"
                  data-board-preset={preset.id}
                  title={isZh ? preset.descZh : preset.descEn}
                  onClick={() => applyPreset(preset.id)}
                >
                  <Icon name="sparkle" />
                  <span>{isZh ? preset.nameZh : preset.nameEn}</span>
                </button>
              ))}
            </div>
          </section>

          {/* Safety Banner */}
          <div className="chats-board-quick-safety is-inline" data-board-config-safety="true">
            <Icon name="shield" />
            <span>
              {isZh
                ? '安全兜底：同厂商多会话严格 ≥500ms（±10ms 抖动）错峰发车 + 瞬时限流自动延迟重试；ChatGPT 默认聊天模式 + Extra High（保留 Pro 配额）。'
                : 'Safety lock: Same-vendor sessions strictly pace ≥500ms (±10ms jitter) with delayed transient retry; ChatGPT defaults to Chat mode + Extra High (Pro reserved).'}
            </span>
          </div>

          {/* Centerpiece: Fresh-Spawn Provider Slot Configurator */}
          <section className="chats-board-modal-section">
            <div className="chats-board-modal-sec-head">
              <div className="chats-board-modal-sec-title">
                <span>{isZh ? '默认新建会话配置' : 'Default Fresh-Spawn Targets'}</span>
                <span className="chats-board-count-badge" data-board-config-total={totalCount}>
                  {isZh ? `共 ${totalCount} 个新会话` : `${totalCount} fresh chat${totalCount === 1 ? '' : 's'}`}
                </span>
              </div>
            </div>

            <div className="chats-board-quick-grid is-editor" data-board-slot-grid="true">
              {providerCards.map((card) => (
                <section
                  key={card.providerId}
                  className={`chats-board-quick-provider${card.providerTotal > 0 ? ' is-selected' : ''}`}
                  data-config-provider={card.providerId}
                >
                  <header className="chats-board-quick-provider-head">
                    <div className="chats-board-quick-provider-id">
                      <WebAiProviderAvatar providerId={card.providerId} size={20} />
                      <strong>{card.label}</strong>
                    </div>
                    {card.providerTotal > 0 && (
                      <span className="chats-board-quick-provider-badge" data-config-provider-count={card.providerId}>
                        ×{card.providerTotal}
                      </span>
                    )}
                  </header>

                  <div className="chats-board-quick-modes">
                    {card.modes.map((m) => {
                      const slot = slotByKey.get(slotKey(card.providerId, m.id))
                      const count = slot?.count ?? 0
                      const modeTitle = formatProviderModeLabel(card.providerId, m.id, isZh, true)
                      const modeDesc = isZh ? m.descriptionZh : m.description
                      return (
                        <div
                          key={m.id}
                          className={`chats-board-quick-mode-row${count > 0 ? ' is-active' : ''}`}
                          data-config-slot={`${card.providerId}:${m.id}`}
                          title={modeDesc}
                        >
                          <button
                            type="button"
                            className="chats-board-quick-mode-label"
                            onClick={() => setSlotCount(card.providerId, m.id, count > 0 ? count + 1 : 1)}
                          >
                            <Icon name={m.icon} />
                            <span>{modeTitle}</span>
                          </button>
                          <div className="chats-board-quick-stepper">
                            <button
                              type="button"
                              className="chats-board-quick-step-btn"
                              data-config-dec={`${card.providerId}:${m.id}`}
                              disabled={count <= 0}
                              aria-label={`${isZh ? '减少' : 'Decrease'} ${card.label} ${modeTitle}`}
                              onClick={() => setSlotCount(card.providerId, m.id, count - 1)}
                            >
                              −
                            </button>
                            <span className="chats-board-quick-step-val" data-config-val={`${card.providerId}:${m.id}`}>
                              {count}
                            </span>
                            <button
                              type="button"
                              className="chats-board-quick-step-btn"
                              data-config-inc={`${card.providerId}:${m.id}`}
                              disabled={count >= MAX_PER_SLOT || totalCount >= MAX_TOTAL_SLOTS}
                              aria-label={`${isZh ? '增加' : 'Increase'} ${card.label} ${modeTitle}`}
                              onClick={() => setSlotCount(card.providerId, m.id, count + 1)}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {card.providerTotal > 0 && (card.models.length > 0 || card.efforts.length > 0) && (
                    <div className="chats-board-slot-params" data-config-params={card.providerId}>
                      {card.supportsModelSwitch && card.models.length > 0 && (
                        <label className="chats-board-slot-select">
                          <span>{isZh ? '模型' : 'Model'}</span>
                          <select
                            value={card.activeModel}
                            data-config-model={card.providerId}
                            onChange={(e) => updateProviderConfig(card.providerId, { model: e.target.value })}
                          >
                            <option value="">{isZh ? '官网默认' : 'Provider default'}</option>
                            {card.models.map((m) => {
                              const isPro = card.providerId === 'chatgpt' && (isChatGptProModel(m.id) || isChatGptProModel(m.name))
                              return (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                  {isPro ? (isZh ? '（Pro 配额珍贵）' : ' (Pro quota)') : ''}
                                </option>
                              )
                            })}
                          </select>
                        </label>
                      )}
                      {card.efforts.length > 0 && (
                        <label className="chats-board-slot-select">
                          <span>{isZh ? '推理' : 'Effort'}</span>
                          <select
                            value={card.activeEffort}
                            data-config-effort={card.providerId}
                            onChange={(e) => updateProviderConfig(card.providerId, { effort: e.target.value })}
                          >
                            <option value="">{isZh ? '默认' : 'Default'}</option>
                            {card.efforts.map((e) => (
                              <option key={e.id} value={e.id}>
                                {e.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>
                  )}
                </section>
              ))}
            </div>
          </section>

          {/* Fresh-Per-Send Toggle */}
          <label className="chats-board-pin-toggle is-fresh-option" data-board-fresh-toggle="true">
            <input
              type="checkbox"
              checked={freshPerSend}
              onChange={(e) => setFreshPerSend(e.target.checked)}
            />
            <span>
              {isZh
                ? '每次发送都自动开启全新对话（关闭则本板内可继续追问已新建的会话，也可随时一键重开）'
                : 'Spawn brand-new chats on every send (when off, follow-ups continue on this Board’s newly spawned chats)'}
            </span>
          </label>

          {/* Collapsible Advanced Section */}
          <section ref={advancedRef} className={`chats-board-advanced-section ${advancedOpen ? 'is-open' : ''}`}>
            <button
              type="button"
              className="chats-board-advanced-toggle"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <Icon name={advancedOpen ? 'chevron-down' : 'chevron-right'} />
              <span>{isZh ? '外观、列数与公共前置指令' : 'Appearance, Layout & Prefix'}</span>
              {(description.trim() || systemPrefix.trim() || pinned || columns !== 'auto') && (
                <span className="chats-board-advanced-dot" aria-hidden="true" />
              )}
            </button>

            {advancedOpen && (
              <div className="chats-board-advanced-body">
                <label className="chats-board-field">
                  <span>{isZh ? '用途备注（可选）' : 'Description (optional)'}</span>
                  <input
                    type="text"
                    maxLength={120}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder={isZh ? '例如：3 路 GPT Extra High 并发对比架构方案' : 'e.g. 3× GPT Extra High parallel comparison'}
                  />
                </label>

                <div className="chats-board-appearance-row">
                  <div className="chats-board-appearance-group">
                    <span className="chats-board-field-label">{isZh ? '主题色' : 'Accent'}</span>
                    <div className="chats-board-color-row" role="radiogroup" aria-label={isZh ? '主题色' : 'Accent color'}>
                      {BOARD_ACCENT_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={accent === opt.id}
                          className={`chats-board-color-dot ${accent === opt.id ? 'is-active' : ''}`}
                          style={{ '--dot-color': opt.hex } as React.CSSProperties}
                          title={isZh ? opt.labelZh : opt.labelEn}
                          onClick={() => setAccent(opt.id)}
                        >
                          {accent === opt.id && <Icon name="check" />}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="chats-board-appearance-group">
                    <span className="chats-board-field-label">{isZh ? '默认布局列数' : 'Default Columns'}</span>
                    <div className="chats-board-cols-switch is-modal">
                      {(['auto', '1', '2', '3'] as const).map((col) => (
                        <button
                          key={col}
                          type="button"
                          className={`chats-board-cols-btn ${columns === col ? 'is-active' : ''}`}
                          onClick={() => setColumns(col)}
                        >
                          {col === 'auto' ? (isZh ? '自动' : 'Auto') : `${col}×`}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <label className="chats-board-field">
                  <div className="chats-board-field-head">
                    <span>{isZh ? '公共前置指令（可选）' : 'Shared System Prefix (optional)'}</span>
                    <small>{isZh ? '每次发送时自动附加在提问之前' : 'Prepended automatically to every broadcast'}</small>
                  </div>
                  <textarea
                    rows={3}
                    value={systemPrefix}
                    onChange={(e) => setSystemPrefix(e.target.value)}
                    placeholder={
                      isZh
                        ? '例如：请先用 3 条要点给出核心结论，再列出潜在风险与执行步骤。'
                        : 'e.g. Start with 3 concise bullet takeaways, then list risks and next steps.'
                    }
                  />
                </label>

                <label className="chats-board-pin-toggle">
                  <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
                  <span>{isZh ? '置顶此讨论板' : 'Pin this board to top of sidebar'}</span>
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
                className={`chats-board-danger-btn ${confirmDelete ? 'is-confirming' : ''}`}
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true)
                    return
                  }
                  onDelete()
                }}
              >
                <Icon name={confirmDelete ? 'check' : 'trash'} />
                <span>
                  {confirmDelete
                    ? (isZh ? '再次点击确认删除' : 'Click again to delete')
                    : (isZh ? '删除讨论板' : 'Delete Board')}
                </span>
              </button>
            )}
          </div>
          <div className="chats-board-modal-footer-right">
            <button type="button" className="chats-board-secondary-btn" onClick={onClose}>
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button
              type="button"
              className="chats-board-primary-btn"
              data-board-config-save="true"
              onClick={handleSubmit}
            >
              <Icon name="check" />
              <span>
                {mode === 'create'
                  ? (isZh ? '创建讨论板' : 'Create Board')
                  : (isZh ? '保存配置' : 'Save Config')}
              </span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content
})
