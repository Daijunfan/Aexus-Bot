import { useCallback, useId, useRef, useState, type ReactNode } from 'react'
import { isImeComposing } from '../../utils/clientPlatform'
import { useDialogFocus } from '../../office/useDialogFocus'
import { Icon } from '../Icon'
import type { WebAiOutgoingMessage } from './WebAiTranscript'
import { formatLocalizedChatError, isErrorAutoRecovered } from './chatErrorUtils'

export type OutboxMessage = WebAiOutgoingMessage & { id: string; queuedAt: number; targets: string[]; groupRevision?: number }
export type Outbox = { messages: OutboxMessage[]; paused: boolean; error?: string }
const EMPTY_OUTBOX: Outbox = { messages: [], paused: false }

export function useWebAiOutbox(storageKey: string) {
  const [outboxes, setOutboxes] = useState<Record<string, Outbox>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}') as Record<string, Outbox>
      return Object.fromEntries(Object.entries(saved).filter(([, box]) => box.messages.length)
        .map(([key, box]) => [key, { ...box, paused: true }]))
    } catch {
      return {}
    }
  })
  const current = useRef(outboxes)
  const update = useCallback((key: string, change: (box: Outbox) => Outbox) => {
    const previous = current.current[key] ?? EMPTY_OUTBOX
    const box = change(previous)
    if (box === previous) return
    const next = { ...current.current }
    if (box.messages.length) next[key] = box
    else delete next[key]
    current.current = next
    setOutboxes(next)
    try {
      if (Object.keys(next).length) localStorage.setItem(storageKey, JSON.stringify(next))
      else localStorage.removeItem(storageKey)
    } catch {
      // Sending and draft recovery remain available for this window.
    }
  }, [storageKey])
  return { outboxes, current, update }
}

export function WebAiOutbox({ box, isZh, offline, recipientName, onPause, onResume, onEdit, onMove, onRemove }: {
  box: Outbox
  isZh: boolean
  offline: boolean
  recipientName?: (id: string) => string
  onPause: () => void
  onResume: () => void
  onEdit: (message: OutboxMessage) => void
  onMove: (id: string, direction: -1 | 1) => void
  onRemove: (id: string) => void
}) {
  const count = box.messages.length
  const [expanded, setExpanded] = useState(true)
  const listId = useId()
  const disclosureLabel = isZh
    ? `${expanded ? '收起' : '展开'} ${count} 条待发送消息`
    : `${expanded ? 'Hide' : 'Show'} queued messages (${count})`
  return (
    <section className="chats-outbox" aria-label={isZh ? '待发送消息' : 'Outbox'}>
      <header className="chats-outbox-header">
        <button type="button" className="chats-outbox-disclosure" aria-label={disclosureLabel} aria-expanded={expanded} aria-controls={listId}
          onClick={() => setExpanded(!expanded)}>
          <Icon name={expanded ? 'chevron-down' : 'chevron-right'} />
          <strong role="status">{isZh ? `${count} 条待发送` : `${count} queued`}</strong>
        </button>
        {(box.paused || offline) && <span>{offline ? (isZh ? '等待连接' : 'Waiting for connection') :
          (isZh ? '已暂停' : 'Paused')}</span>}
        {box.paused ? <button type="button" className="chats-outbox-control" disabled={offline} onClick={onResume}>
          <Icon name="play" />{isZh ? '继续发送' : 'Resume'}
        </button> : <button type="button" className="chats-outbox-control" onClick={onPause}>
          <Icon name="debug-pause" />{isZh ? '暂停队列' : 'Pause queue'}
        </button>}
      </header>
      {box.error &&
        !isErrorAutoRecovered({
          rawError: box.error,
          hasBody: false,
          connected: !offline,
          hasLaterDone: false,
        }) && (
          <p className="chats-outbox-error" role="alert">
            {formatLocalizedChatError(box.error, isZh)}
          </p>
        )}
      <ol className="chats-outbox-list" id={listId} hidden={!expanded}>
        {box.messages.map((message, index) => (
          <li key={message.id}>
            <span className="chats-outbox-position" aria-hidden="true">{index + 1}</span>
            <div className="chats-outbox-copy">
              <span className="chats-outbox-preview" title={message.prompt || message.attachments.map((file) => file.name).join(', ')}>
                {message.prompt || message.attachments.map((file) => file.name).join(', ')}
              </span>
              {recipientName && <small title={message.targets.map(recipientName).join(', ')}>
                {message.targets.map(recipientName).join(' · ')}
              </small>}
            </div>
            {message.prompt && message.attachments.length > 0 &&
              <span className="chats-outbox-files" aria-label={isZh ? `${message.attachments.length} 个附件` : `${message.attachments.length} attachments`}>
                <Icon name="attach" />{message.attachments.length}
              </span>}
            <div className="chats-outbox-row-actions">
              {count > 1 && <>
                <button type="button" className="chats-icon-btn" disabled={index === 0}
                  title={isZh ? '提前一位' : 'Move earlier'}
                  aria-label={isZh ? `提前第 ${index + 1} 条` : `Move message ${index + 1} earlier`}
                  onClick={() => onMove(message.id, -1)}><Icon name="arrow-up" /></button>
                <button type="button" className="chats-icon-btn" disabled={index === count - 1}
                  title={isZh ? '推后一位' : 'Move later'}
                  aria-label={isZh ? `推后第 ${index + 1} 条` : `Move message ${index + 1} later`}
                  onClick={() => onMove(message.id, 1)}><Icon name="arrow-down" /></button>
              </>}
              <button type="button" className="chats-icon-btn" onClick={() => onEdit(message)}
                title={isZh ? '编辑待发送消息' : 'Edit queued message'}
                aria-label={isZh ? `编辑第 ${index + 1} 条` : `Edit queued message ${index + 1}`}><Icon name="edit" /></button>
              <button type="button" className="chats-icon-btn" onClick={() => onRemove(message.id)}
                title={isZh ? '取消发送' : 'Cancel send'}
                aria-label={isZh ? `取消第 ${index + 1} 条` : `Cancel message ${index + 1}`}><Icon name="close" /></button>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}

export type BatchDraft = { rows: string[]; list: string }
export const EMPTY_BATCH_DRAFT: BatchDraft = { rows: ['', ''], list: '' }

export function MessageDialog({ title, subtitle, icon, closeLabel, closeOnBackdrop, onClose, onSubmit, children, footer }: {
  title: string
  subtitle: string
  icon: 'list-ordered' | 'edit' | 'organization' | 'plug'
  closeLabel: string
  closeOnBackdrop?: boolean
  onClose: () => void
  onSubmit: () => void
  children: ReactNode
  footer: ReactNode
}) {
  const titleId = useId()
  useDialogFocus('[data-chats-message-dialog]', true, undefined, 'textarea, input[type="text"]')
  return (
    <div className="chats-modal-backdrop" onClick={closeOnBackdrop ? onClose : undefined}>
      <form className="chats-modal-card chats-batch-dialog" data-chats-message-dialog role="dialog" aria-modal="true"
        aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent)) return
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onClose()
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) onSubmit()
          }
        }}
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit()
        }}>
        <header>
          <span className="chats-message-dialog-icon"><Icon name={icon} /></span>
          <div>
            <h3 id={titleId}>{title}</h3>
            <p title={subtitle}>{subtitle}</p>
          </div>
          <button type="button" className="chats-icon-btn" aria-label={closeLabel} onClick={onClose}><Icon name="close" /></button>
        </header>
        {children}
        <footer>{footer}</footer>
      </form>
    </div>
  )
}

export function WebAiBatchDialog({ names, draft, isZh, disabled, onChange, onClose, onSend }: {
  names: string[]
  draft: BatchDraft
  isZh: boolean
  disabled: boolean
  onChange: (draft: BatchDraft) => void
  onClose: () => void
  onSend: (messages: string[]) => void
}) {
  const [listOpen, setListOpen] = useState(Boolean(draft.list))
  const inputs = useRef<HTMLDivElement>(null)
  const listInput = useRef<HTMLTextAreaElement>(null)
  const { rows, list } = draft
  const messages = rows.map((row) => row.trim()).filter(Boolean)
  const listMessages = list.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const allMessages = [...messages, ...listMessages]
  const totalCount = allMessages.length
  const showList = listOpen || Boolean(listMessages.length)
  const focusRow = (index: number) =>
    requestAnimationFrame(() => inputs.current?.querySelectorAll('textarea')[index]?.focus())
  const submit = () => {
    if (!disabled && allMessages.length) onSend(allMessages)
  }

  return (
    <MessageDialog title={isZh ? '批量发送消息' : 'Send multiple messages'} subtitle={names.join(' · ')}
      icon="list-ordered" closeLabel={isZh ? '关闭' : 'Close'} closeOnBackdrop={!totalCount}
      onClose={onClose} onSubmit={submit}
      footer={<>
        <span>{isZh ? '逐条发送，上一条回复后再发下一条。' : 'Sent in order, one reply at a time.'}</span>
        <button type="submit" className="chats-new-btn chats-primary-btn" data-chats-batch-submit="true" disabled={disabled || !totalCount}>
          <Icon name="send" />
          {totalCount
            ? (isZh ? `发送 ${totalCount} 条` : `Send ${totalCount} ${totalCount === 1 ? 'message' : 'messages'}`)
            : (isZh ? '发送' : 'Send')}
        </button>
      </>}>
      <div className="chats-batch-fields">
        <div ref={inputs} className="chats-batch-message-list">
          {rows.map((row, index) => (
            <div key={index} className="chats-batch-entry">
              <label>
                <span>{isZh ? `消息 ${index + 1}` : `Message ${index + 1}`}</span>
                <textarea rows={2} value={row} placeholder={isZh ? '输入一条消息…' : 'Write a message…'}
                  onChange={(event) => {
                    const value = event.target.value
                    onChange({ ...draft, rows: rows.map((text, i) => i === index ? value : text) })
                  }} />
              </label>
              {rows.length > 1 && <button type="button" className="chats-icon-btn"
                aria-label={isZh ? `移除消息 ${index + 1}` : `Remove draft message ${index + 1}`}
                title={isZh ? '移除这条' : 'Remove message'} onClick={() => {
                  onChange({ ...draft, rows: rows.filter((_, i) => i !== index) })
                  focusRow(Math.min(index, rows.length - 2))
                }}><Icon name="close" /></button>}
            </div>
          ))}
        </div>
        <div className="chats-batch-tools">
          <button type="button" className="chats-toolbar-btn" onClick={() => {
            onChange({ ...draft, rows: [...rows, ''] })
            focusRow(rows.length)
          }}><Icon name="add" />{isZh ? '添加一条' : 'Add a message'}</button>
          <button type="button" className="chats-toolbar-btn" aria-expanded={showList} onClick={() => {
            if (listMessages.length || !showList) {
              setListOpen(true)
              requestAnimationFrame(() => listInput.current?.focus())
            } else setListOpen(false)
          }}><Icon name="list-unordered" />{isZh ? '按行粘贴' : 'Paste a list'}</button>
        </div>
        {showList && <div className="chats-batch-list-import">
          <label className="chats-batch-entry">
            <span>{isZh ? '每行一条消息' : 'One message per line'}</span>
            <textarea ref={listInput} rows={3} value={list}
              placeholder={isZh ? '把清单粘贴到这里…' : 'Paste your list here…'}
              onChange={(event) => onChange({ ...draft, list: event.target.value })} />
          </label>
          <div className="chats-batch-tools">
            {listMessages.length > 0 && (
              <span className="chats-batch-list-hint">
                {isZh ? '直接点击发送也会自动包含这些行' : 'Included automatically when you click Send'}
              </span>
            )}
            {list && <button type="button" className="chats-toolbar-btn"
              onClick={() => onChange({ ...draft, list: '' })}>{isZh ? '清空清单' : 'Clear list'}</button>}
            <button type="button" className="chats-toolbar-btn" disabled={!listMessages.length} onClick={() => {
              onChange({ rows: [...messages, ...listMessages], list: '' })
              setListOpen(false)
              focusRow(messages.length)
            }}>{listMessages.length ? (isZh ? `拆分加入 ${listMessages.length} 条` : `Add ${listMessages.length} to list`) :
              (isZh ? '加入消息' : 'Add messages')}</button>
          </div>
        </div>}
      </div>
    </MessageDialog>
  )
}

export function WebAiEditQueuedDialog({ message, isZh, onClose, onSave }: {
  message: OutboxMessage; isZh: boolean; onClose: () => void; onSave: (prompt: string) => void
}) {
  const [prompt, setPrompt] = useState(message.prompt)
  const canSave = Boolean(prompt.trim() || message.attachments.length)
  return (
    <MessageDialog title={isZh ? '编辑待发送消息' : 'Edit queued message'}
      subtitle={isZh ? '队列已暂停' : 'Queue paused'} icon="edit"
      closeLabel={isZh ? '关闭' : 'Close'} onClose={onClose}
      onSubmit={() => { if (canSave) onSave(prompt.trim()) }}
      footer={<>
        <button type="button" className="chats-toolbar-btn" onClick={onClose}>{isZh ? '取消' : 'Cancel'}</button>
        <button type="submit" className="chats-new-btn" disabled={!canSave}>{isZh ? '保存修改' : 'Save changes'}</button>
      </>}>
      <div className="chats-batch-fields">
        <label className="chats-batch-entry">
          <span>{isZh ? '消息' : 'Message'}</span>
          <textarea rows={5} value={prompt} onChange={(event) => setPrompt(event.target.value)} />
        </label>
        {message.attachments.length > 0 && <ul className="chats-queued-attachments">
          {message.attachments.map((file) => <li key={file.id}><Icon name="attach" />{file.name}</li>)}
        </ul>}
      </div>
    </MessageDialog>
  )
}
