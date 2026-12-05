import { memo, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import type { ChatBoardQuickSlot, ChatProviderId } from '../../../../shared/chats'
import {
  QUICK_DISPATCH_PROVIDER_IDS,
  formatProviderModeLabel,
  getProviderModes,
  getProviderProfile,
  getProviderShortLabel,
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
  const modeLabel = formatProviderModeLabel(slot.providerId, slot.mode || 'chat', isZh, true)
  return `${providerLabel} ${modeLabel} ×${slot.count}`
}

type QuickPreset = {
  id: string
  labelEn: string
  labelZh: string
  slots: ChatBoardQuickSlot[]
}

const QUICK_LAUNCH_PRESETS: readonly QuickPreset[] = [
  {
    id: 'gemini-dual',
    labelEn: 'Gemini Chat×2 + Work×1',
    labelZh: 'Gemini Chat×2 + Work×1',
    slots: [
      { providerId: 'gemini', mode: 'chat', count: 2 },
      { providerId: 'gemini', mode: 'task', count: 1 },
    ],
  },
  {
    id: 'grok-builder',
    labelEn: 'Grok Chat×1 + Builder×2',
    labelZh: 'Grok Chat×1 + Builder×2',
    slots: [
      { providerId: 'grok', mode: 'chat', count: 1 },
      { providerId: 'grok', mode: 'builder', count: 2 },
    ],
  },
  {
    id: 'frontier-trio',
    labelEn: 'Gemini + ChatGPT + Claude',
    labelZh: 'Gemini + ChatGPT + Claude',
    slots: [
      { providerId: 'gemini', mode: 'chat', count: 1 },
      { providerId: 'chatgpt', mode: 'chat', count: 1 },
      { providerId: 'claude', mode: 'chat', count: 1 },
    ],
  },
]

export const BoardQuickLaunchModal = memo(function BoardQuickLaunchModal({
  theme = 'light',
  isZh,
  slots,
  hasExistingMembers,
  includeExisting,
  onChangeSlots,
  onChangeIncludeExisting,
  onClose,
}: {
  theme?: 'light' | 'dark'
  isZh: boolean
  slots: ChatBoardQuickSlot[]
  hasExistingMembers: boolean
  includeExisting: boolean
  onChangeSlots: (next: ChatBoardQuickSlot[]) => void
  onChangeIncludeExisting: (next: boolean) => void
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
    const k = slotKey(providerId, modeId)
    const prevCount = countByKey.get(k) ?? 0
    const clamped = Math.max(0, Math.min(MAX_PER_SLOT, nextCount))
    const delta = clamped - prevCount
    if (delta > 0 && totalCount + delta > MAX_TOTAL_SLOTS) return
    const filtered = slots.filter((s) => slotKey(s.providerId, s.mode || 'chat') !== k)
    if (clamped > 0) {
      filtered.push({ providerId, mode: modeId, count: clamped })
    }
    onChangeSlots(filtered)
  }

  const providerCards = useMemo(() => {
    return QUICK_DISPATCH_PROVIDER_IDS.map((providerId) => {
      const profile = getProviderProfile(providerId)
      const modes = getProviderModes(providerId)
      const providerTotal = modes.reduce((sum, m) => sum + (countByKey.get(slotKey(providerId, m.id)) ?? 0), 0)
      return {
        providerId,
        label: getProviderShortLabel(profile, isZh),
        color: profile.color,
        modes,
        providerTotal,
      }
    })
  }, [countByKey, isZh])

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
                {isZh ? '一键自动建会话并群发' : 'Quick Auto-Spawn Dispatch'}
              </h2>
              <p>
                {isZh
                  ? '无需提前新建会话 — 直接选择厂商、云原生模式与并发数量，发送时自动创建并同步群发。'
                  : 'No pre-created chats needed — pick providers, cloud-native modes & counts; sessions spawn automatically on send.'}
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
                ? '安全兜底：同一 LLM 厂商下任意两个会话发送间隔严格保证 ≥ 500ms（±10ms 防风控抖动），跨厂商并行发车。'
                : 'Safety lock: Same-vendor sessions are strictly spaced ≥ 500ms (±10ms jitter); different vendors run in parallel.'}
            </span>
          </div>
          <div className="chats-board-quick-presets">
            {QUICK_LAUNCH_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="chats-board-quick-preset-chip"
                data-quick-preset={preset.id}
                onClick={() => onChangeSlots(preset.slots.map((s) => ({ ...s })))}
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
            {hasExistingMembers && totalCount > 0 && (
              <label className="chats-board-quick-existing-toggle">
                <input
                  type="checkbox"
                  checked={includeExisting}
                  onChange={(e) => onChangeIncludeExisting(e.target.checked)}
                />
                <span>{isZh ? '同时发送给讨论板已有成员' : 'Also send to existing board members'}</span>
              </label>
            )}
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
              onClick={onClose}
            >
              <Icon name="check" />
              <span>
                {totalCount > 0
                  ? isZh
                    ? `确认 (${totalCount} 个会话)`
                    : `Arm ${totalCount} Session${totalCount === 1 ? '' : 's'}`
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
