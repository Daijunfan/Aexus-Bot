import { useState } from 'react'
import { formatBytes as formatCardBytes } from '../../../shared/format/bytes'
import type { MessageVisualCard as VisualCardData, VisualCardBlock, VisualCardJumpTarget } from '../../../shared/visual-cards'
import { api } from '../api'
import { Icon } from '../components/Icon'
import { useMessenger } from '../components/useMessenger'
import { translate as uiText, useI18n } from '../i18n'
import { MessageImage } from './MessageImage'

export const READER_TARGET_JUMP_KEY = 'aexus.readerTargetJump'
export const READER_TARGET_JUMP_EVENT = 'aexus:jump-reader-document'
export const MISSION_TARGET_JUMP_KEY = 'aexus.missionTargetPageId'
export const MISSION_TARGET_BLOCK_KEY = 'aexus.missionTargetBlockId'
export const MISSION_TARGET_JUMP_EVENT = 'aexus:jump-mission-page'

async function performCardJump(jump: VisualCardJumpTarget, messenger: ReturnType<typeof useMessenger>) {
  switch (jump.kind) {
    case 'channel-post':
      if (messenger) {
        await messenger.navigate({ conversation: 'channel:' + jump.channelId, id: jump.postId })
      } else {
        await api.call('view.open', { kind: 'messages', channelId: jump.channelId })
      }
      return
    case 'notebook-page': {
      const detail = { pageId: jump.pageId, ...(jump.blockId ? { blockId: jump.blockId } : {}) }
      try {
        sessionStorage.setItem(MISSION_TARGET_JUMP_KEY, jump.pageId)
        if (jump.blockId) sessionStorage.setItem(MISSION_TARGET_BLOCK_KEY, jump.blockId)
        else sessionStorage.removeItem(MISSION_TARGET_BLOCK_KEY)
      } catch {}
      await api.call('view.open', { kind: 'plan' })
      window.dispatchEvent(new CustomEvent(MISSION_TARGET_JUMP_EVENT, { detail }))
      return
    }
    case 'external-notion':
      await api.call('external.open', { url: jump.url })
      return
    case 'reader-document': {
      const detail = { documentId: jump.documentId, page: jump.page, studySetId: jump.studySetId }
      try {
        sessionStorage.setItem(READER_TARGET_JUMP_KEY, JSON.stringify(detail))
      } catch {}
      await api.call('view.open', {
        kind: 'library',
        librarySection: 'reader',
        ...(jump.documentId ? { readerDocumentId: jump.documentId } : {}),
      })
      window.dispatchEvent(new CustomEvent(READER_TARGET_JUMP_EVENT, { detail }))
      return
    }
    case 'employee-chat':
      await api.call('view.open', { kind: jump.workbench ? 'conversation' : 'messages', employee: jump.employeeId })
      return
    case 'group-chat':
      await api.call('view.open', { kind: 'messages', chatId: jump.groupId })
      return
    case 'library-section':
      await api.call('view.open', { kind: 'library', librarySection: jump.section })
      return
  }
}

function renderBlock(block: VisualCardBlock, idx: number) {
  switch (block.kind) {
    case 'heading':
      return (
        <h4 key={idx} className={`vc-block-heading is-l${block.level}`}>
          {block.text}
        </h4>
      )
    case 'paragraph':
      return (
        <p key={idx} className="vc-block-paragraph">
          {block.text}
        </p>
      )
    case 'callout':
      return (
        <div key={idx} className={`vc-block-callout is-${block.tone ?? 'accent'}`}>
          {block.icon && <span className="vc-callout-icon">{block.icon}</span>}
          <span>{block.text}</span>
        </div>
      )
    case 'checklist':
      return (
        <ul key={idx} className="vc-block-checklist">
          {block.items.map((item, i) => (
            <li key={i} className={item.checked ? 'is-done' : ''}>
              <span className="vc-check-mark" aria-hidden="true">
                {item.checked ? '✓' : ''}
              </span>
              <span>{item.text}</span>
            </li>
          ))}
        </ul>
      )
    case 'code':
      return (
        <pre key={idx} className="vc-block-code" data-lang={block.language}>
          <code>{block.code}</code>
        </pre>
      )
    case 'quote':
      return (
        <blockquote key={idx} className="vc-block-quote">
          <p>{block.text}</p>
          {(block.note || block.meta) && (
            <footer>
              {block.meta && <span>{block.meta}</span>}
              {block.note && <small>{block.note}</small>}
            </footer>
          )}
        </blockquote>
      )
    case 'table':
      return (
        <div key={idx} className="vc-block-table-wrap">
          <table className="vc-block-table">
            <thead>
              <tr>
                {block.columns.map((col, i) => (
                  <th key={i}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'bars':
      return (
        <div key={idx} className="vc-block-bars">
          {block.title && <div className="vc-bars-title">{block.title}</div>}
          {block.items.map((item, i) => (
            <div key={i} className="vc-bar-row">
              <div className="vc-bar-head">
                <span>{item.label}</span>
                <strong>{item.display}</strong>
              </div>
              <div className="vc-bar-track">
                <div
                  className="vc-bar-fill"
                  style={{ width: `${Math.max(4, Math.min(100, Math.round(item.ratio * 100)))}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )
    default:
      return null
  }
}

export function MessageVisualCards({
  cards,
  employee,
  group,
  messageId,
}: {
  cards?: VisualCardData[]
  employee?: string
  group?: string
  messageId?: string
}) {
  if (!cards?.length) return null
  return (
    <div className="message-visual-cards">
      {cards.map((card) => (
        <VisualCardItem key={card.id} card={card} employee={employee} group={group} messageId={messageId} />
      ))}
    </div>
  )
}

function VisualCardItem({
  card,
  employee,
  group,
  messageId,
}: {
  card: VisualCardData
  employee?: string
  group?: string
  messageId?: string
}) {
  useI18n()
  const messenger = useMessenger()
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [localApproval, setLocalApproval] = useState(card.approval)

  const approval = card.approval?.status && card.approval.status !== 'pending' ? card.approval : localApproval ?? card.approval
  const blocks = card.blocks ?? []
  const collapsible = blocks.length > 3
  const visibleBlocks = collapsible && !expanded ? blocks.slice(0, 3) : blocks

  const handleApproval = async (decision: 'approve' | 'deny', executeNow = false) => {
    if (!approval || busy) return
    setBusy(true)
    setError('')
    try {
      const res = (await api.call<any>('storage.approve', {
        requestId: approval.requestId,
        decision,
        grantScope: 'once',
        executeNow,
      })) as any
      const nextReq = res?.request
      setLocalApproval({
        ...approval,
        status: nextReq?.status ?? (decision === 'approve' ? (executeNow ? 'executed' : 'approved') : 'denied'),
        freedBytes: nextReq?.execution?.freedBytes ?? res?.freedBytes,
        removedFiles: nextReq?.execution?.removedFiles ?? res?.removedFiles,
      })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className={`message-visual-card is-${card.kind}`}
      data-visual-card-id={card.id}
      data-visual-card-kind={card.kind}
    >
      {card.coverGradient && (
        <div className="vc-cover" style={{ background: card.coverGradient }}>
          {card.icon && <span className="vc-cover-icon">{card.icon}</span>}
          {card.badge && <span className={`vc-badge is-${card.badgeTone ?? 'accent'}`}>{card.badge}</span>}
        </div>
      )}

      <div className="vc-body">
        <header className="vc-header">
          {!card.coverGradient && card.icon && <span className="vc-header-icon">{card.icon}</span>}
          <div className="vc-header-copy">
            <strong>{card.title}</strong>
            {card.subtitle && <small>{card.subtitle}</small>}
          </div>
          {!card.coverGradient && card.badge && (
            <span className={`vc-badge is-${card.badgeTone ?? 'accent'}`}>{card.badge}</span>
          )}
        </header>

        {card.summary && <p className="vc-summary">{card.summary}</p>}

        {!!card.metrics?.length && (
          <div className="vc-metrics">
            {card.metrics.map((metric, idx) => (
              <div key={idx} className={`vc-metric is-${metric.tone ?? 'neutral'}`}>
                <small>{metric.label}</small>
                <strong>{metric.value}</strong>
                {metric.hint && <span>{metric.hint}</span>}
              </div>
            ))}
          </div>
        )}

        {!!card.images?.length && (
          <div className="vc-snapshots">
            {card.images.map((img, idx) => (
              <div key={idx} className="vc-snapshot-frame">
                {img.path && (employee || group) ? (
                  <MessageImage
                    employee={employee}
                    group={group}
                    path={img.path}
                    messageId={messageId}
                    caption={img.caption || card.title}
                  />
                ) : img.dataUrl ? (
                  <img src={img.dataUrl} alt={img.caption || card.title} />
                ) : null}
                {img.jump && ((card.images?.length ?? 0) > 1 || img.jump.kind !== card.jump?.kind) && (
                  <button
                    type="button"
                    className="vc-snapshot-jump"
                    onClick={() => void performCardJump(img.jump!, messenger)}
                  >
                    <Icon name="link-external" />
                    <span>{img.jump.label || uiText('Open source')}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {!!visibleBlocks.length && (
          <div className="vc-blocks">{visibleBlocks.map((block, idx) => renderBlock(block, idx))}</div>
        )}

        {collapsible && (
          <button
            type="button"
            className="vc-expand-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
            <span>
              {expanded
                ? uiText('Collapse card details')
                : uiText('Show all {0} sections', [blocks.length])}
            </span>
          </button>
        )}

        {approval && (
          <div className={`vc-approval-box is-${approval.status ?? 'pending'}`} data-storage-request-id={approval.requestId}>
            <div className="vc-approval-path" title={approval.targetPath}>
              <Icon name="folder-opened" />
              <code>{approval.targetPath}</code>
            </div>
            {approval.status === 'pending' ? (
              <div className="vc-approval-actions">
                <button
                  type="button"
                  className="vc-btn primary"
                  disabled={busy}
                  onClick={() => void handleApproval('approve', true)}
                >
                  <Icon name={busy ? 'loading' : 'check'} />
                  <span>{uiText('Approve & clean now')}</span>
                </button>
                <button
                  type="button"
                  className="vc-btn"
                  disabled={busy}
                  onClick={() => void handleApproval('approve', false)}
                >
                  <span>{uiText('Approve only')}</span>
                </button>
                <button
                  type="button"
                  className="vc-btn danger"
                  disabled={busy}
                  onClick={() => void handleApproval('deny', false)}
                >
                  <span>{uiText('Reject')}</span>
                </button>
              </div>
            ) : (
              <div className="vc-approval-result">
                <Icon name={approval.status === 'denied' ? 'close' : 'check'} />
                <span>
                  {approval.status === 'executed'
                    ? uiText('Cleaned {0} files · freed {1}', [
                        approval.removedFiles ?? approval.fileCount,
                        formatCardBytes(approval.freedBytes ?? approval.bytes),
                      ])
                    : approval.status === 'approved'
                      ? uiText('Approved by user')
                      : uiText('Rejected by user')}
                </span>
              </div>
            )}
            {error && (
              <p className="vc-error" role="alert">
                {error}
              </p>
            )}
          </div>
        )}

        {(card.jump || card.secondaryJump || card.tags?.length) && (
          <footer className="vc-footer">
            {!!card.tags?.length && (
              <div className="vc-tags">
                {card.tags.slice(0, 4).map((t, i) => (
                  <span key={i} className="vc-tag">
                    #{t}
                  </span>
                ))}
              </div>
            )}
            <div className="vc-footer-actions">
              {card.secondaryJump && (
                <button
                  type="button"
                  className="vc-jump-btn secondary"
                  onClick={() => void performCardJump(card.secondaryJump!, messenger)}
                >
                  <span>{card.secondaryJump.label || uiText('Open related view')}</span>
                </button>
              )}
              {card.jump && (
                <button
                  type="button"
                  className="vc-jump-btn primary"
                  onClick={() => void performCardJump(card.jump!, messenger)}
                >
                  <span>{card.jump.label || uiText('Open source')}</span>
                  <Icon name="arrow-right" />
                </button>
              )}
            </div>
          </footer>
        )}
      </div>
    </section>
  )
}
