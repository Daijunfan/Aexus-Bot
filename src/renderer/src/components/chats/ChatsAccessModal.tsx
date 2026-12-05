import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatAccessLevel } from '../../../../shared/chats'
import { api } from '../../api'
import { useI18n } from '../../i18n'
import { Icon } from '../Icon'

type EmployeeRow = {
  id: string
  title: string
  managementRole?: string
  profession?: string
  deleting?: boolean
}

type AccessResponse = {
  id: string
  revision: number
  grants: { employeeId: string; level: ChatAccessLevel }[]
}

export type ChatsAccessModalProps = {
  mode: 'chat' | 'board'
  targetId: string
  targetName: string
  onClose: () => void
  onSaved?: (grantCount: number) => void
}

type DraftLevel = 'none' | ChatAccessLevel

export function ChatsAccessModal({ mode, targetId, targetName, onClose, onSaved }: ChatsAccessModalProps) {
  const { language } = useI18n()
  const isZh = language === 'zh-CN'
  const rpcCommand = mode === 'board' ? 'chats.board-access' : 'chats.access'

  const [employees, setEmployees] = useState<EmployeeRow[]>([])
  const [revision, setRevision] = useState<number>(0)
  const [draft, setDraft] = useState<Record<string, DraftLevel>>({})
  const [initial, setInitial] = useState<Record<string, DraftLevel>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedNotice, setSavedNotice] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    setSavedNotice(false)
    void Promise.all([
      api.call<AccessResponse>(rpcCommand, { id: targetId }),
      api.call<{ sessions?: EmployeeRow[] }>('session.list').catch(() => ({ sessions: [] })),
    ])
      .then(([acl, store]) => {
        if (!alive) return
        const activeEmps = (store?.sessions ?? []).filter((e) => !e.deleting)
        setEmployees(activeEmps)
        setRevision(acl.revision ?? 0)
        const map: Record<string, DraftLevel> = {}
        for (const emp of activeEmps) {
          if (emp.managementRole === 'secretary') continue
          map[emp.id] = 'none'
        }
        for (const g of acl.grants ?? []) {
          map[g.employeeId] = g.level
        }
        setDraft(map)
        setInitial(map)
      })
      .catch((cause) => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [rpcCommand, targetId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  const regularEmployees = useMemo(
    () => employees.filter((e) => e.managementRole !== 'secretary'),
    [employees],
  )

  const dirty = useMemo(() => {
    const keys = new Set([...Object.keys(draft), ...Object.keys(initial)])
    for (const k of keys) {
      if ((draft[k] ?? 'none') !== (initial[k] ?? 'none')) return true
    }
    return false
  }, [draft, initial])

  const grantedCount = useMemo(
    () => regularEmployees.filter((e) => draft[e.id] === 'read' || draft[e.id] === 'send').length,
    [draft, regularEmployees],
  )

  const roleLabel = (role?: string) => {
    if (role === 'manager') return isZh ? 'Manager 主管' : 'Manager'
    if (role === 'governor') return isZh ? 'Governor 总管' : 'Governor'
    return isZh ? 'Employee 员工' : 'Employee'
  }

  const handleSave = async () => {
    if (saving || loading) return
    setSaving(true)
    setError('')
    setSavedNotice(false)
    try {
      const grants: { employeeId: string; level: ChatAccessLevel }[] = []
      for (const emp of regularEmployees) {
        const level = draft[emp.id]
        if (level === 'read' || level === 'send') {
          grants.push({ employeeId: emp.id, level })
        }
      }
      const res = await api.call<AccessResponse>(rpcCommand, {
        id: targetId,
        grants,
        expectedRevision: revision,
      })
      setRevision(res.revision)
      const nextMap: Record<string, DraftLevel> = {}
      for (const emp of regularEmployees) nextMap[emp.id] = 'none'
      for (const g of res.grants) nextMap[g.employeeId] = g.level
      setDraft(nextMap)
      setInitial(nextMap)
      setSavedNotice(true)
      onSaved?.(res.grants.length)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  return createPortal(
    <div
      className="chats-modal-backdrop"
      data-chats-access-dialog={mode}
      onClick={() => {
        if (!saving) onClose()
      }}
    >
      <div
        className="chats-modal-card chats-access-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={
          mode === 'board'
            ? isZh ? `Board 员工授权：${targetName}` : `Board Employee Access: ${targetName}`
            : isZh ? `会话员工授权：${targetName}` : `Conversation Employee Access: ${targetName}`
        }
        onClick={(e) => e.stopPropagation()}
      >
        <div className="chats-create-modal-head">
          <div className="chats-access-modal-title">
            <Icon name="shield" />
            <div>
              <h3>
                {mode === 'board'
                  ? isZh ? 'Board 独立员工授权' : 'Board Employee Access'
                  : isZh ? '会话员工授权' : 'Conversation Employee Access'}
              </h3>
              <small title={targetName}>{targetName}</small>
            </div>
          </div>
          <button
            type="button"
            className="chats-create-modal-close"
            disabled={saving}
            title={isZh ? '关闭' : 'Close'}
            aria-label={isZh ? '关闭' : 'Close'}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </div>

        <div className="chats-access-isolation-note" role="note">
          <Icon name="info" />
          <span>
            {mode === 'board'
              ? isZh
                ? 'Board 授权与单个网页端会话、私有员工完全隔离：获权员工仅可操作此 Board，不会获得其中单个会话或私有员工的访问权；即使员工已获各成员单聊授权，也须在此单独授予 Board 权限。'
                : 'Board grants are strictly isolated: employees authorized here can only access this Board and gain NO access to individual 1:1 sessions or private employees; conversely, 1:1 session grants never grant Board access.'
              : isZh
                ? '单聊授权仅限当前 Web AI 会话：授予此会话权限不会自动授予包含它的任何 Board 权限；Board 需在对应 Board 中单独授权。'
                : 'Per-session grant only: authorizing this 1:1 Web AI conversation does NOT grant access to any Multi-AI Board containing it. Boards must be authorized separately.'}
          </span>
        </div>

        <div className="chats-access-list">
          <div className="chats-access-row is-automatic">
            <div className="chats-access-emp">
              <strong>{isZh ? 'Secretary（秘书）' : 'Secretary'}</strong>
              <small>{isZh ? '全局应用管理者 · 无需单独授权' : 'App administrator · always authorized'}</small>
            </div>
            <span className="chats-access-auto-pill">{isZh ? '完整管理权' : 'Full access'}</span>
          </div>

          {loading ? (
            <div className="chats-access-empty">
              <span>{isZh ? '正在读取员工与授权清单…' : 'Loading employees and grants…'}</span>
            </div>
          ) : regularEmployees.length === 0 ? (
            <div className="chats-access-empty">
              <span>{isZh ? '暂无可授权的员工。请先在 Bots 中创建员工。' : 'No employees available to authorize yet.'}</span>
            </div>
          ) : (
            regularEmployees.map((emp) => {
              const current = draft[emp.id] ?? 'none'
              return (
                <div className="chats-access-row" key={emp.id} data-access-employee-id={emp.id}>
                  <div className="chats-access-emp">
                    <strong title={emp.title}>{emp.title}</strong>
                    <small>{emp.profession ? `${emp.profession} · ${roleLabel(emp.managementRole)}` : roleLabel(emp.managementRole)}</small>
                  </div>
                  <div className="chats-access-level-seg" role="radiogroup" aria-label={emp.title}>
                    {(['none', 'read', 'send'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        role="radio"
                        aria-checked={current === lvl}
                        data-access-level={lvl}
                        disabled={saving}
                        className={`chats-access-level-btn${current === lvl ? ' is-active' : ''}${lvl === 'send' && current === lvl ? ' is-send' : ''}`}
                        onClick={() => {
                          setSavedNotice(false)
                          setDraft((prev) => ({ ...prev, [emp.id]: lvl }))
                        }}
                      >
                        {lvl === 'none'
                          ? isZh ? '无权限' : 'None'
                          : lvl === 'read'
                            ? isZh ? '只读' : 'Read'
                            : isZh ? '读写发送' : 'Read & Send'}
                      </button>
                    ))}
                  </div>
                </div>
              )
            })
          )}
        </div>

        {error && (
          <div className="chats-import-error-banner" role="alert">
            <Icon name="warning" />
            <span>{error}</span>
          </div>
        )}

        <div className="chats-access-modal-foot">
          <span className="chats-access-foot-meta">
            {savedNotice
              ? isZh ? '已保存授权设置' : 'Access saved'
              : isZh
                ? `已授权 ${grantedCount} 名员工`
                : `${grantedCount} ${grantedCount === 1 ? 'employee' : 'employees'} authorized`}
          </span>
          <div className="chats-access-foot-actions">
            <button type="button" className="chats-toolbar-btn" disabled={saving} onClick={onClose}>
              {isZh ? '关闭' : 'Close'}
            </button>
            <button
              type="button"
              className="chats-new-btn"
              data-chats-access-save="true"
              disabled={saving || loading || !dirty}
              onClick={() => void handleSave()}
            >
              <Icon name="check" />
              <span>{saving ? (isZh ? '保存中…' : 'Saving…') : isZh ? '保存授权' : 'Save Access'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
