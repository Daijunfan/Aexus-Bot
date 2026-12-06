import '../styles/bots-command-craft.css'
import { formatMessageClock, formatMessageDateTime } from '../message-time'
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { OutboundReceipt } from '../../../shared/types'
import type { ChatDelivery } from '../../../shared/chat-groups'
import { retryableChatDelivery, steerableChatDelivery } from '../../../shared/chat-groups'
import { translate as uiText, useI18n } from '../i18n'
import { Icon } from '../components/Icon'
import { MessageMenu } from '../components/MessageMenu'
import { emitAmbientFeedback } from './ambientFeedback'
import { playMessageMotion } from './surfaceMotion'

export type DeliveryMemberInfo = {
  id: string
  title: string
  color?: string
  ready?: boolean
  busy?: boolean
  canSteer?: boolean
  steerTopicId?: string
}

type Milestones = { deliveredAt?: number; readAt?: number }
const receiptState = ({ deliveredAt, readAt }: Milestones) =>
  readAt !== undefined ? 'read' : deliveredAt !== undefined ? 'delivered' : 'sent'
const needsAttention = (item: ChatDelivery) =>
  (item.status === 'failed' || item.status === 'interrupted') &&
  (item.mode !== 'awareness' || item.readAt === undefined)
const deliveryError = (error: string) =>
  error.includes('Employee is reserved by a scheduled task')
    ? 'The member was running a scheduled task when delivery was attempted. Retry after it finishes.'
    : error
const stateLabel = {
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  queued: 'Queued',
  failed: 'Not delivered',
} as const

function ReceiptTimes({ deliveredAt, readAt }: Milestones) {
  return (
    <span className="message-receipt-times">
      {(
        [
          ['Delivered', deliveredAt, 'Not yet delivered'],
          ['Read', readAt, 'Not yet read'],
        ] as const
      ).map(([label, value, pending]) => (
        <span key={label}>
          <span>{uiText(label)}</span>
          {value === undefined ? (
            <small>{uiText(pending)}</small>
          ) : (
            <time dateTime={new Date(value).toISOString()} title={formatMessageDateTime(value, true)}>
              {formatMessageClock(value, true)}
            </time>
          )}
        </span>
      ))}
    </span>
  )
}

function deliveryIcon(delivery: ChatDelivery): string {
  if (delivery.mode === 'awareness') return delivery.readAt !== undefined ? 'eye' : 'eye'
  if (delivery.status === 'running' || delivery.status === 'routing') return 'loading'
  if (delivery.status === 'queued' || delivery.status === 'pending') return 'clock'
  if (delivery.status === 'completed') return 'check'
  return 'warning'
}

/** These are transport/recipient milestones, independent of task progress or inbound read marks. */
export function MessageReceipt({
  outbound,
  deliveries,
  members,
  memberName,
  onOpenRecipient,
  onPeekRecipient,
  canOpenRecipient,
  onRetry,
  onReassign,
  onSteer,
  canSteerMessage = true,
  messageTopicId = 'general',
}: {
  outbound?: OutboundReceipt
  deliveries?: ChatDelivery[]
  members?: DeliveryMemberInfo[]
  memberName?: (id: string) => string
  onOpenRecipient?: (id: string) => void
  onPeekRecipient?: (id: string) => void
  canOpenRecipient?: (id: string) => boolean
  onRetry?: (employeeIds: string[]) => Promise<void>
  onReassign?: (fromEmployeeId: string, toEmployeeId: string) => Promise<void>
  onSteer?: (
    employeeIds?: string[],
  ) => Promise<{ steeredEmployeeIds: string[]; skipped?: { employeeId: string; reason: string }[] } | void>
  canSteerMessage?: boolean
  messageTopicId?: string
}) {
  useI18n()
  const trigger = useRef<HTMLButtonElement>(null)
  const [point, setPoint] = useState<{ x: number; y: number; originX: number; originY: number } | null>(null)
  const [reassignMenu, setReassignMenu] = useState<{
    fromId: string
    anchor: { x: number; y: number; originX: number; originY: number }
  } | null>(null)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [steeringId, setSteeringId] = useState<string | null>(null)
  const [reassigningTo, setReassigningTo] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [steering, setSteering] = useState(false)
  const [error, setError] = useState('')
  const isCurrentMember = (id: string) =>
    members !== undefined ? members.some((m) => m.id === id) : (canOpenRecipient?.(id) ?? true)
  const activeDeliveries = deliveries?.filter((item) => isCurrentMember(item.employeeId)) ?? []
  const retryable = activeDeliveries.filter(retryableChatDelivery)
  const memberCanSteer = (id: string) => {
    const member = members?.find((m) => m.id === id)
    return Boolean(member?.canSteer && (member.steerTopicId === undefined || member.steerTopicId === messageTopicId))
  }
  const steerable =
    onSteer && canSteerMessage
      ? activeDeliveries.filter((item) => steerableChatDelivery(item) && memberCanSteer(item.employeeId))
      : []
  const total = deliveries?.length ?? 0
  const delivered = deliveries?.filter((item) => item.deliveredAt !== undefined).length ?? 0
  const read = deliveries?.filter((item) => item.readAt !== undefined).length ?? 0
  const present = !!outbound || total > 0
  const activeDelivered = activeDeliveries.filter((item) => item.deliveredAt !== undefined).length
  const activeRead = activeDeliveries.filter((item) => item.readAt !== undefined).length
  const allActiveFailed =
    activeDeliveries.length > 0 &&
    activeDeliveries.every((item) => item.status === 'failed' || item.status === 'interrupted')
  const stage = total
    ? activeDeliveries.length > 0
      ? activeRead
        ? 'read'
        : activeDelivered
          ? 'delivered'
          : allActiveFailed
            ? 'failed'
            : activeDeliveries.some((item) => item.status === 'queued')
              ? 'queued'
              : 'sent'
      : read > 0
        ? 'read'
        : delivered > 0
          ? 'delivered'
          : 'sent'
    : receiptState(outbound ?? {})
  const activeWorkDeliveries = activeDeliveries.filter((item) => item.mode !== 'awareness')
  const allActiveWorkSteered =
    activeWorkDeliveries.length > 0 &&
    activeWorkDeliveries.every((item) => item.steeredAt !== undefined && item.readAt !== undefined)
  const label =
    total && allActiveWorkSteered && stage === 'read'
      ? uiText('Steered')
      : total && read > 0 && read < total
        ? uiText('Read {0} of {1}', [read, total])
        : total && read === 0 && delivered > 0 && delivered < total
          ? uiText('Delivered {0} of {1}', [delivered, total])
          : uiText(stateLabel[stage])
  const attention = activeDeliveries.filter(needsAttention).length
  const attentionLabel = attention
    ? uiText(attention === 1 ? '{0} delivery needs attention' : '{0} deliveries need attention', [attention])
    : ''
  const displayLabel =
    attention > 0
      ? allActiveFailed || (total === 1 && attention === 1)
        ? uiText('{0} failed', [attention])
        : `${label} · ${uiText('{0} failed', [attention])}`
      : label
  const triggerIcon =
    stage === 'failed' || (attention > 0 && (allActiveFailed || (total === 1 && attention === 1)))
      ? 'warning'
      : stage === 'queued'
        ? 'clock'
        : stage === 'sent'
          ? 'check'
          : allActiveWorkSteered
            ? 'arrow-up-right'
            : 'check-all'
  const signature = present ? total + ':' + delivered + ':' + read + ':' + stage : ''
  const previous = useRef(signature)
  useLayoutEffect(() => {
    if (previous.current === signature) return
    previous.current = signature
    if (!present || !trigger.current) return
    const icon = trigger.current.querySelector('.codicon')
    if (!icon) return
    const animation = playMessageMotion(
      icon,
      [
        { opacity: 0.45, transform: 'translateY(2px) scale(.8)' },
        { opacity: 1, transform: 'none' },
      ],
      220,
    )
    return () => animation?.cancel()
  }, [signature, present])
  if (!present) return null

  const memberInfo = (id: string): DeliveryMemberInfo => {
    const found = members?.find((m) => m.id === id)
    if (found) return found
    return { id, title: memberName?.(id) ?? uiText('Former member') }
  }

  const close = () => {
    setPoint(null)
    trigger.current?.focus()
  }

  const retry = async (targetIds?: string[]) => {
    if (retrying || !onRetry) return
    const ids = targetIds ?? retryable.map((item) => item.employeeId)
    if (!ids.length) return
    setRetrying(true)
    if (ids.length === 1) setRetryingId(ids[0])
    setError('')
    try {
      await onRetry(ids)
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setRetrying(false)
      setRetryingId(null)
    }
  }

  const steer = async (targetIds?: string[]) => {
    if (steering || !onSteer) return
    const ids = targetIds ?? steerable.map((item) => item.employeeId)
    if (!ids.length) return
    setSteering(true)
    if (ids.length === 1) setSteeringId(ids[0])
    setError('')
    try {
      const result = await onSteer(targetIds)
      const count = result?.steeredEmployeeIds?.length ?? ids.length
      if (count > 0) {
        emitAmbientFeedback({
          icon: 'arrow-up-right',
          tone: 'success',
          label: uiText('Steered {0} active turn(s)', [count]),
        })
      } else {
        const message = result?.skipped?.[0]?.reason || uiText('No active steerable turns remained for this message.')
        setError(message)
        if (!point) {
          emitAmbientFeedback({ icon: 'warning', tone: 'warning', label: uiText(message) })
        }
      }
    } catch (cause) {
      const message = (cause as Error).message
      setError(message)
      if (!point) {
        emitAmbientFeedback({ icon: 'warning', tone: 'error', label: uiText(message) })
      }
    } finally {
      setSteering(false)
      setSteeringId(null)
    }
  }

  const reassign = async (fromId: string, toId: string) => {
    if (!onReassign || reassigningTo) return
    setReassigningTo(toId)
    setError('')
    try {
      await onReassign(fromId, toId)
      setReassignMenu(null)
      emitAmbientFeedback({
        icon: 'arrow-swap',
        tone: 'success',
        label: uiText('Reassigned to {0} as Work task', [memberInfo(toId).title]),
      })
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setReassigningTo(null)
    }
  }

  const openDetailsAt = (el: HTMLElement) => {
    const box = el.getBoundingClientRect()
    setError('')
    setPoint(point ? null : { x: box.right - 340, y: box.bottom + 7, originX: box.right, originY: box.bottom })
  }

  // Group capsules: show all Work + attention items first, plus up to 2 Awareness capsules (overflow collapses into +N aware)
  const workAndAlert = activeDeliveries.filter((d) => d.mode !== 'awareness' || needsAttention(d))
  const awarenessOnly = activeDeliveries.filter((d) => d.mode === 'awareness' && !needsAttention(d))
  const visibleAwareness = awarenessOnly.slice(0, Math.max(0, 4 - workAndAlert.length))
  const hiddenAwarenessCount = Math.max(0, awarenessOnly.length - visibleAwareness.length)
  const visibleCapsules = [...workAndAlert, ...visibleAwareness]

  const reassignCandidates = (fromId: string) =>
    (members ?? []).filter((m) => m.id !== fromId && m.ready !== false)

  return (
    <>
      <button
        ref={trigger}
        className="message-receipt"
        data-receipt-state={stage}
        data-receipt-attention={attention || undefined}
        aria-label={[uiText('{0} · Delivery details', [displayLabel]), attentionLabel].filter(Boolean).join(' · ')}
        title={[uiText('Message delivery details'), attentionLabel].filter(Boolean).join(' · ')}
        aria-haspopup="dialog"
        aria-expanded={!!point}
        onClick={(event) => openDetailsAt(event.currentTarget)}
      >
        <Icon name={triggerIcon} />
        <span>{displayLabel}</span>
      </button>

      {(visibleCapsules.length > 0 || hiddenAwarenessCount > 0 || steerable.length > 0) && (
        <div className="receipt-capsule-strip" data-receipt-capsules="true">
          {steerable.length > 0 && (
            <button
              type="button"
              className="receipt-capsule-steer-all"
              data-receipt-steer-all="true"
              disabled={steering}
              aria-busy={steering}
              title={uiText('Inject this queued message into active turns now')}
              onClick={(event) => {
                event.stopPropagation()
                void steer()
              }}
            >
              <Icon name={steering ? 'loading' : 'arrow-up-right'} />
              <span>{uiText(steering ? 'Steering…' : 'Steer now')}</span>
            </button>
          )}
          {visibleCapsules.map((delivery) => {
            const info = memberInfo(delivery.employeeId)
            const isWork = delivery.mode !== 'awareness'
            const isFailed = needsAttention(delivery)
            const canRetryOne = !!onRetry && retryableChatDelivery(delivery)
            const canReassignOne = !!onReassign && isWork && reassignCandidates(delivery.employeeId).length > 0
            const isActiveWork = isWork && (delivery.status === 'running' || delivery.status === 'routing' || delivery.status === 'queued')
            const tooltip = [
              info.title,
              isWork ? uiText('Work') : uiText('Awareness'),
              uiText(delivery.status),
              delivery.steeredAt !== undefined ? uiText('Steered into active turn') : '',
              delivery.reassignedFrom ? uiText('Reassigned from {0}', [memberInfo(delivery.reassignedFrom).title]) : '',
              delivery.reassignedTo ? uiText('Reassigned to {0}', [memberInfo(delivery.reassignedTo).title]) : '',
              delivery.error ? uiText(deliveryError(delivery.error)) : '',
            ]
              .filter(Boolean)
              .join(' · ')
            return (
              <span
                key={delivery.employeeId}
                className={`receipt-capsule ${isWork ? 'is-work' : 'is-awareness'}${delivery.steeredAt !== undefined ? ' is-steered' : ''}`}
                data-receipt-capsule={delivery.employeeId}
                data-delivery-mode={isWork ? 'work' : 'awareness'}
                data-delivery-status={delivery.status}
                data-delivery-steered={delivery.steeredAt !== undefined ? 'true' : undefined}
                style={info.color ? ({ '--capsule-accent': info.color } as CSSProperties) : undefined}
                title={tooltip}
              >
                <button
                  type="button"
                  className="receipt-capsule-main"
                  onClick={(event) => {
                    event.stopPropagation()
                    if (isActiveWork && onPeekRecipient) {
                      onPeekRecipient(delivery.employeeId)
                    } else if (onOpenRecipient && (canOpenRecipient?.(delivery.employeeId) ?? true)) {
                      openDetailsAt(event.currentTarget)
                    } else {
                      openDetailsAt(event.currentTarget)
                    }
                  }}
                >
                  {isWork ? (
                    <span className="receipt-capsule-dot" aria-hidden="true" />
                  ) : (
                    <Icon name={deliveryIcon(delivery)} />
                  )}
                  <span>{info.title}</span>
                  <span className="receipt-capsule-mode-tag">
                    {isWork ? (
                      delivery.reassignedTo ? (
                        `→ ${memberInfo(delivery.reassignedTo).title}`
                      ) : isFailed ? null : (
                        <Icon name={deliveryIcon(delivery)} />
                      )
                    ) : delivery.readAt !== undefined ? (
                      '✓'
                    ) : (
                      ''
                    )}
                  </span>
                </button>

                {isFailed && canRetryOne && (
                  <button
                    type="button"
                    className="receipt-capsule-action"
                    data-receipt-retry-one={delivery.employeeId}
                    disabled={retrying}
                    title={uiText('Retry failed')}
                    onClick={(event) => {
                      event.stopPropagation()
                      void retry([delivery.employeeId])
                    }}
                  >
                    <Icon name={retryingId === delivery.employeeId ? 'loading' : 'refresh'} />
                    <span>{uiText('Retry')}</span>
                  </button>
                )}

                {isFailed && canReassignOne && (
                  <button
                    type="button"
                    className="receipt-capsule-action is-reassign"
                    data-receipt-reassign-trigger={delivery.employeeId}
                    disabled={!!reassigningTo}
                    title={uiText('Reassign to another member')}
                    onClick={(event) => {
                      event.stopPropagation()
                      const box = event.currentTarget.getBoundingClientRect()
                      setError('')
                      setReassignMenu({
                        fromId: delivery.employeeId,
                        anchor: { x: box.left, y: box.bottom + 6, originX: box.left, originY: box.bottom },
                      })
                    }}
                  >
                    <Icon name="arrow-swap" />
                    <span>{uiText('Reassign')}</span>
                  </button>
                )}
              </span>
            )
          })}

          {hiddenAwarenessCount > 0 && (
            <button
              type="button"
              className="receipt-capsule-overflow"
              data-receipt-aware-overflow="true"
              onClick={(event) => {
                event.stopPropagation()
                openDetailsAt(event.currentTarget)
              }}
            >
              <Icon name="eye" />
              <span>{uiText('+{0} aware', [hiddenAwarenessCount])}</span>
            </button>
          )}
        </div>
      )}

      {reassignMenu && (
        <MessageMenu
          anchor={reassignMenu.anchor}
          role="dialog"
          nativeKeys
          label={uiText('Reassign to another member')}
          className="message-receipt-menu receipt-reassign-menu"
          onClose={() => setReassignMenu(null)}
        >
          <header>
            <div>
              <strong>{uiText('Reassign to another member')}</strong>
              <small>{memberInfo(reassignMenu.fromId).title}</small>
            </div>
            <button aria-label={uiText('Close delivery details')} onClick={() => setReassignMenu(null)}>
              <Icon name="close" />
            </button>
          </header>
          {error && (
            <p role="alert" className="message-receipt-error">
              {uiText(error)}
            </p>
          )}
          <ul className="receipt-reassign-list" data-receipt-reassign-list="true">
            {reassignCandidates(reassignMenu.fromId).length === 0 ? (
              <li className="receipt-reassign-status">{uiText('No other ready group members available.')}</li>
            ) : (
              reassignCandidates(reassignMenu.fromId).map((candidate) => (
                <li key={candidate.id}>
                  <button
                    type="button"
                    className="receipt-reassign-item"
                    data-receipt-reassign-to={candidate.id}
                    disabled={!!reassigningTo}
                    onClick={() => void reassign(reassignMenu.fromId, candidate.id)}
                  >
                    <span className="receipt-reassign-who">
                      <span
                        className="receipt-capsule-dot"
                        style={candidate.color ? ({ '--capsule-accent': candidate.color } as CSSProperties) : undefined}
                      />
                      <span>{candidate.title}</span>
                    </span>
                    <span className={`receipt-reassign-status${candidate.busy ? ' is-busy' : ''}`}>
                      {reassigningTo === candidate.id
                        ? uiText('Retrying…')
                        : candidate.busy
                          ? uiText('Working')
                          : uiText('Ready')}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </MessageMenu>
      )}

      {point && (
        <MessageMenu
          anchor={point}
          role="dialog"
          nativeKeys
          label={uiText('Message delivery details')}
          className="message-receipt-menu"
          onClose={() => setPoint(null)}
        >
          <header>
            <div>
              <strong>{uiText('Message delivery details')}</strong>
              {total > 0 && (
                <small>{uiText(total === 1 ? '{0} recipient' : '{0} recipients', [total])}</small>
              )}
            </div>
            <button aria-label={uiText('Close delivery details')} onClick={close}>
              <Icon name="close" />
            </button>
          </header>
          {total > 0 ? (
            <ul className="message-receipt-list" tabIndex={0} aria-label={uiText('Message recipients')}>
              {deliveries!.map((delivery) => {
                const currentMember = isCurrentMember(delivery.employeeId)
                const name = memberName?.(delivery.employeeId) ?? uiText('Former member')
                const available = !!onOpenRecipient && (canOpenRecipient?.(delivery.employeeId) ?? true)
                const canRetryOne = currentMember && !!onRetry && retryableChatDelivery(delivery)
                const canSteerOne =
                  currentMember &&
                  !!onSteer &&
                  canSteerMessage &&
                  steerableChatDelivery(delivery) &&
                  memberCanSteer(delivery.employeeId)
                const canPeekOne = currentMember && !!onPeekRecipient
                const candidates = reassignCandidates(delivery.employeeId)
                return (
                  <li key={delivery.employeeId} data-task-state={delivery.status}>
                    <div className="message-receipt-person">
                      <button
                        disabled={!available}
                        aria-label={uiText('Open private conversation with {0}', [name])}
                        title={uiText(available ? 'Open the full private conversation' : 'Conversation unavailable')}
                        onClick={() => {
                          close()
                          onOpenRecipient?.(delivery.employeeId)
                        }}
                      >
                        <span>{name}</span>
                        {available && <Icon name="arrow-up-right" />}
                      </button>
                      <span data-receipt-state={delivery.readAt === undefined ? 'unread' : 'read'}>
                        <Icon name={delivery.readAt === undefined ? 'circle-outline' : 'check-all'} />
                        {uiText(delivery.readAt === undefined ? 'Unread' : 'Read')}
                      </span>
                    </div>
                    <ReceiptTimes deliveredAt={delivery.deliveredAt} readAt={delivery.readAt} />
                    <div className="message-receipt-task">
                      <span>{uiText(delivery.mode === 'awareness' ? 'Context only' : 'Task status')}</span>
                      {(delivery.mode !== 'awareness' ||
                        (delivery.readAt === undefined &&
                          ['pending', 'routing', 'queued', 'failed', 'interrupted'].includes(delivery.status))) && (
                        <strong>{uiText(delivery.status)}</strong>
                      )}
                    </div>
                    {delivery.steeredAt !== undefined && (
                      <small>{uiText('Steered into active turn')} · {formatMessageClock(delivery.steeredAt, true)}</small>
                    )}
                    {delivery.reassignedFrom && (
                      <small>{uiText('Reassigned from {0}', [memberInfo(delivery.reassignedFrom).title])}</small>
                    )}
                    {delivery.reassignedTo && (
                      <small>{uiText('Reassigned to {0}', [memberInfo(delivery.reassignedTo).title])}</small>
                    )}
                    {delivery.error && needsAttention(delivery) && (
                      <p className="message-receipt-error">{uiText(deliveryError(delivery.error))}</p>
                    )}
                    {(canSteerOne || canPeekOne || canRetryOne || (onReassign && candidates.length > 0)) && (
                      <div className="receipt-row-actions">
                        {canSteerOne && (
                          <button
                            type="button"
                            className="receipt-row-btn is-steer"
                            data-receipt-steer-one={delivery.employeeId}
                            disabled={steering}
                            onClick={() => void steer([delivery.employeeId])}
                          >
                            <Icon name={steeringId === delivery.employeeId ? 'loading' : 'arrow-up-right'} />
                            <span>{uiText('Steer now')}</span>
                          </button>
                        )}
                        {canPeekOne && (
                          <button
                            type="button"
                            className="receipt-row-btn"
                            onClick={() => {
                              close()
                              onPeekRecipient?.(delivery.employeeId)
                            }}
                          >
                            <Icon name="tools" />
                            <span>{uiText('Live tools')}</span>
                          </button>
                        )}
                        {canRetryOne && (
                          <button
                            type="button"
                            className="receipt-row-btn"
                            disabled={retrying}
                            onClick={() => void retry([delivery.employeeId])}
                          >
                            <Icon name="refresh" />
                            <span>{uiText('Retry')}</span>
                          </button>
                        )}
                        {onReassign && candidates.length > 0 && (
                          <button
                            type="button"
                            className="receipt-row-btn"
                            onClick={(event) => {
                              const box = event.currentTarget.getBoundingClientRect()
                              setPoint(null)
                              setReassignMenu({
                                fromId: delivery.employeeId,
                                anchor: { x: box.left, y: box.bottom + 6, originX: box.left, originY: box.bottom },
                              })
                            }}
                          >
                            <Icon name="arrow-swap" />
                            <span>{uiText('Reassign')}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            outbound && (
              <div className="message-receipt-private">
                <ReceiptTimes deliveredAt={outbound.deliveredAt} readAt={outbound.readAt} />
              </div>
            )
          )}
          {onSteer && steerable.length > 0 && (
            <footer className="message-receipt-recovery">
              <p>
                {uiText('Promote queued recipients into their currently running turns in this group without duplicating execution.')}
              </p>
              {error && !retryable.length && (
                <p role="alert" className="message-receipt-error">
                  {uiText(error)}
                </p>
              )}
              <button type="button" data-receipt-steer-footer="true" disabled={steering} onClick={() => void steer()}>
                <Icon name={steering ? 'loading' : 'arrow-up-right'} />
                {uiText(steering ? 'Steering…' : 'Steer queued')}
              </button>
            </footer>
          )}
          {onRetry && retryable.length > 0 && (
            <footer className="message-receipt-recovery">
              <p>
                {uiText('Retry only recipients who have not received this message. Existing replies and tasks stay intact.')}
              </p>
              {error && (
                <p role="alert" className="message-receipt-error">
                  {uiText(error)}
                </p>
              )}
              <button type="button" disabled={retrying} onClick={() => void retry()}>
                <Icon name={retrying ? 'loading' : 'refresh'} />
                {uiText(retrying ? 'Retrying…' : 'Retry undelivered')}
              </button>
            </footer>
          )}
        </MessageMenu>
      )}
    </>
  )
}
