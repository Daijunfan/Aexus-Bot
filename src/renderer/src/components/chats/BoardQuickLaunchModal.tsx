import { memo, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import type { ChatBoardQuickSlot, ChatProviderId, ChatStatusSnapshot } from '../../../../shared/chats'
import {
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
import '../../styles/chats-board-quick.css'

const MAX_PER_SLOT = 12
const MAX_TOTAL_SLOTS = 24

function slotKey(providerId: ChatProviderId, modeId: string): string {
  return `${providerId}:${modeId}`
}

export function quickSlotTotalCount(slots: readonly ChatBoardQuickSlot[]): number {
  return slots.reduce((sum, s) => sum + Math.max(0, Number(s.count) || 0), 0)
}

export function formatQuickSlotChip(slot: ChatBoardQuickSlot, isZh: boolean): string {
  const profile = getProviderProfile(slot.providerId)
  const providerLabel = getProviderShortLabel(profile, isZh)
  const rawMode = slot.mode || 'chat'
  const modeLabel =
    isZh && rawMode === 'chat'
      ? '聊天'
      : isZh && (rawMode === 'task' || rawMode === 'work')
        ? '任务'
        : formatProviderModeLabel(slot.providerId, rawMode, isZh, true)
  const effortSuffix =
    slot.providerId === 'chatgpt' && slot.effort === 'extra_high'
      ? ' · Extra High'
      : slot.effort && slot.effort !== 'auto' && slot.effort !== 'medium'
        ? ` · ${slot.effort}`
        : ''
  return `${providerLabel} ${modeLabel}${effortSuffix} ×${slot.count}`
}

type QuickPreset = {
  id: string
  labelEn: string
  labelZh: string
  slots: ChatBoardQuickSlot[]
}

const QUICK_LAUNCH_PRESETS: readonly QuickPreset[] = [
  {
    id: 'gpt-multi',
    labelEn: 'GPT Extra High ×3',
    labelZh: 'GPT Extra High ×3',
    slots: [{ providerId: 'chatgpt', mode: 'chat', count: 3, effort: 'extra_high' }],
  },
  {
    id: 'gemini-dual',
    labelEn: 'Gemini Chat×2 + Task×1',
    labelZh: 'Gemini 聊天×2 + 任务×1',
    slots: [
      { providerId: 'gemini', mode: 'chat', count: 2 },
      { providerId: 'gemini', mode: 'task', count: 1 },
    ],
  },
  {
    id: 'grok-builder',
    labelEn: 'Grok Chat×1 + Builder×2',
    labelZh: 'Grok 聊天×1 + Builder×2',
    slots: [
      { providerId: 'grok', mode: 'chat', count: 1 },
      { providerId: 'grok', mode: 'builder', count: 2 },
    ],
  },
  {
    id: 'trio-mix',
    labelEn: 'GPT + Gemini + Grok',
    labelZh: 'GPT + Gemini + Grok 三家',
    slots: [
      { providerId: 'chatgpt', mode: 'chat', count: 1, effort: 'extra_high' },
      { providerId: 'gemini', mode: 'chat', count: 1 },
      { providerId: 'grok', mode: 'chat', count: 1 },
    ],
  },
]

export const BoardQuickLaunchModal = memo(function BoardQuickLaunchModal({
  theme = 'light',
  isZh,
  status,
  slots,
  onChangeSlots,
  onSaveAsDefault,
  onClose,
}: {
  theme?: 'light' | 'dark'
  isZh: boolean
  status?: ChatStatusSnapshot | null
  slots: ChatBoardQuickSlot[]
  onChangeSlots: (next: ChatBoardQuickSlot[]) => void
  onSaveAsDefault?: (next: ChatBoardQuickSlot[]) => void
  onClose: () => void
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const providerStatusById = useMemo(() => {
    const map = new Map<ChatProviderId, NonNullable<ChatStatusSnapshot['providers']>[number]>()
    for (const p of status?.providers ?? []) map.set(p.id, p)
    return map
  }, [status?.providers])

  const countByKey = useMemo(() => {
    const map = new Map<string, number>()
    for (const s of slots) {
      const k = slotKey(s.providerId, s.mode || 'chat')
      map.set(k, (map.get(k) ?? 0) + s.count)
    }
    return map
  }, [slots])

  const totalCount = useMemo(() => quickSlotTotalCount(slots), [slots])

  const setSlotCount = (providerId: ChatProviderId, modeId: string, nextCount: number) => {
    const safeMode = providerId === 'chatgpt' && (modeId === 'work' || modeId === 'task') ? 'chat' : modeId
    const k = slotKey(providerId, safeMode)
    const existing = slots.find((s) => slotKey(s.providerId, s.mode || 'chat') === k)
    const prevCount = countByKey.get(k) ?? 0
    const clamped = Math.max(0, Math.min(MAX_PER_SLOT, nextCount))
    const delta = clamped - prevCount
    if (delta > 0 && totalCount + delta > MAX_TOTAL_SLOTS) return
    const filtered = slots.filter((s) => slotKey(s.providerId, s.mode || 'chat') !== k)
    if (clamped > 0) {
      const pInfo = providerStatusById.get(providerId)
      const peer = slots.find((s) => s.providerId === providerId)
      const model =
        existing?.model ??
        peer?.model ??
        (providerId === 'chatgpt' ? resolveSafeChatGptModel(pInfo?.models) : undefined)
      const effort =
        existing?.effort ??
        peer?.effort ??
        (providerId === 'chatgpt' ? 'extra_high' : undefined)
      filtered.push({
        providerId,
        mode: safeMode,
        count: clamped,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        ...(existing?.tools?.length ? { tools: existing.tools } : {}),
      })
    }
    onChangeSlots(filtered)
  }

  const updateProviderParam = (providerId: ChatProviderId, patch: { model?: string; effort?: string }) => {
    onChangeSlots(
      slots.map((s) => {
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
  }

  const providerCards = useMemo(() => {
    return QUICK_DISPATCH_PROVIDER_IDS.map((providerId) => {
      const profile = getProviderProfile(providerId)
      const modes = getProviderModes(providerId)
      const pInfo = providerStatusById.get(providerId)
      const providerSlots = slots.filter((s) => s.providerId === providerId)
      const providerTotal = modes.reduce((sum, m) => sum + (countByKey.get(slotKey(providerId, m.id)) ?? 0), 0)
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
        color: profile.color,
        modes,
        providerTotal,
        activeModel: providerSlots[0]?.model ?? '',
        activeEffort: providerSlots[0]?.effort ?? '',
        models,
        efforts,
        supportsModelSwitch: profile.supportsModelSwitch,
      }
    })
  }, [countByKey, isZh, providerStatusById, slots])

  const modalNode = (
    <div
      className="chats-board-quick-backdrop"
      data-theme={theme}
      data-board-quick-modal="true"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="chats-board-quick-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="chats-board-quick-title"
      >
        <header className="chats-board-quick-head">
          <div className="chats-board-quick-head-left">
            <span className="chats-board-quick-orb" aria-hidden="true">
              <Icon name="zap" />
            </span>
            <div>
              <h2 id="chats-board-quick-title">
                {isZh ? '新建会话群发配置' : 'Fresh-Spawn Dispatch Slots'}
              </h2>
              <p>
                {isZh
                  ? '只对新建网页端会话群发，绝不干扰已有单聊 — 自由配置厂商、聊天/任务模式、模型与并发数量。'
                  : 'Only spawns brand-new web chats — never existing 1:1 threads. Configure providers, Chat/Task modes, models & counts.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="chats-board-quick-close"
            aria-label={isZh ? '关闭' : 'Close'}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>

        <div className="chats-board-quick-banner">
          <div className="chats-board-quick-safety" data-board-quick-safety="true">
            <Icon name="shield" />
            <span>
              {isZh
                ? '延迟兜底：同一 LLM 厂商下任意两个会话发送间隔严格保证 ≥ 500ms（±10ms 防风控抖动），瞬时限流自动延迟重试，跨厂商并行发车。'
                : 'Safety lock: Same-vendor sessions strictly pace ≥ 500ms (±10ms jitter) with automatic delayed retry; different vendors run in parallel.'}
            </span>
          </div>
          <div className="chats-board-quick-presets">
            {QUICK_LAUNCH_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="chats-board-quick-preset-chip"
                data-quick-preset={preset.id}
                onClick={() => {
                  const cgptModels = providerStatusById.get('chatgpt')?.models
                  const safeCgptModel = resolveSafeChatGptModel(cgptModels)
                  onChangeSlots(
                    preset.slots.map((s) =>
                      s.providerId === 'chatgpt'
                        ? { ...s, mode: 'chat', effort: s.effort || 'extra_high', ...(s.model ? {} : safeCgptModel ? { model: safeCgptModel } : {}) }
                        : { ...s },
                    ),
                  )
                }}
              >
                <Icon name="sparkle" />
                <span>{isZh ? preset.labelZh : preset.labelEn}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="chats-board-quick-body">
          <div className="chats-board-quick-grid">
            {providerCards.map((card) => (
              <section
                key={card.providerId}
                className={`chats-board-quick-provider${card.providerTotal > 0 ? ' is-selected' : ''}`}
                data-quick-provider={card.providerId}
              >
                <header className="chats-board-quick-provider-head">
                  <div className="chats-board-quick-provider-id">
                    <WebAiProviderAvatar providerId={card.providerId} size={20} />
                    <strong>{card.label}</strong>
                  </div>
                  {card.providerTotal > 0 && (
                    <span className="chats-board-quick-provider-badge" data-quick-provider-count={card.providerId}>
                      ×{card.providerTotal}
                    </span>
                  )}
                </header>

                <div className="chats-board-quick-modes">
                  {card.modes.map((mode) => {
                    const count = countByKey.get(slotKey(card.providerId, mode.id)) ?? 0
                    const modeTitle = isZh ? mode.shortLabelZh : mode.shortLabel
                    const modeDesc = isZh ? mode.descriptionZh : mode.description
                    return (
                      <div
                        key={mode.id}
                        className={`chats-board-quick-mode-row${count > 0 ? ' is-active' : ''}`}
                        data-quick-slot={`${card.providerId}:${mode.id}`}
                        title={modeDesc}
                      >
                        <button
                          type="button"
                          className="chats-board-quick-mode-label"
                          onClick={() => setSlotCount(card.providerId, mode.id, count > 0 ? count + 1 : 1)}
                        >
                          <Icon name={mode.icon} />
                          <span>{modeTitle}</span>
                        </button>
                        <div className="chats-board-quick-stepper">
                          <button
                            type="button"
                            className="chats-board-quick-step-btn"
                            data-quick-dec={`${card.providerId}:${mode.id}`}
                            disabled={count <= 0}
                            aria-label={`${isZh ? '减少' : 'Decrease'} ${card.label} ${modeTitle}`}
                            onClick={() => setSlotCount(card.providerId, mode.id, count - 1)}
                          >
                            −
                          </button>
                          <span className="chats-board-quick-step-val" data-quick-val={`${card.providerId}:${mode.id}`}>
                            {count}
                          </span>
                          <button
                            type="button"
                            className="chats-board-quick-step-btn"
                            data-quick-inc={`${card.providerId}:${mode.id}`}
                            disabled={count >= MAX_PER_SLOT || totalCount >= MAX_TOTAL_SLOTS}
                            aria-label={`${isZh ? '增加' : 'Increase'} ${card.label} ${modeTitle}`}
                            onClick={() => setSlotCount(card.providerId, mode.id, count + 1)}
                          >
                            +
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {card.providerTotal > 0 && (card.models.length > 0 || card.efforts.length > 0) && (
                  <div className="chats-board-slot-params">
                    {card.supportsModelSwitch && card.models.length > 0 && (
                      <label className="chats-board-slot-select">
                        <span>{isZh ? '模型' : 'Model'}</span>
                        <select
                          value={card.activeModel}
                          onChange={(e) => updateProviderParam(card.providerId, { model: e.target.value })}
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
                          onChange={(e) => updateProviderParam(card.providerId, { effort: e.target.value })}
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
        </div>

        <footer className="chats-board-quick-foot">
          <div className="chats-board-quick-foot-left">
            <span className="chats-board-quick-total" data-quick-total-count={totalCount}>
              {totalCount > 0
                ? isZh
                  ? `已配置自动新建 ${totalCount} 个会话（上限 ${MAX_TOTAL_SLOTS}）`
                  : `Armed to auto-spawn ${totalCount} session${totalCount === 1 ? '' : 's'} (max ${MAX_TOTAL_SLOTS})`
                : isZh
                  ? '点击任意厂商模式右侧 + 号选择并发数'
                  : 'Click + beside any provider mode to arm sessions'}
            </span>
          </div>
          <div className="chats-board-quick-foot-right">
            {totalCount > 0 && (
              <button
                type="button"
                className="chats-board-quick-clear-btn"
                data-quick-clear="true"
                onClick={() => onChangeSlots([])}
              >
                {isZh ? '清空' : 'Clear'}
              </button>
            )}
            <button
              type="button"
              className="chats-board-quick-done-btn"
              data-quick-confirm="true"
              onClick={() => {
                onSaveAsDefault?.(slots)
                onClose()
              }}
            >
              <Icon name="check" />
              <span>
                {totalCount > 0
                  ? isZh
                    ? `保存并就绪 (${totalCount} 个新会话)`
                    : `Save & Arm (${totalCount})`
                  : isZh
                    ? '完成'
                    : 'Done'}
              </span>
            </button>
          </div>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modalNode, document.body) : modalNode
})
