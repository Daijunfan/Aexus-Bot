import '../styles/co-reading-stage.css'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Loader2, Radio, Send, Sparkles, X } from 'lucide-react'
import type { LibraryAgentAction, LibraryAgentSource } from '../../../shared/library-agent'
import { api } from '../api'
import { EmployeePortrait } from '../components/EmployeePortrait'
import { interfaceLanguage } from '../i18n'
import {
  type BotEmployee,
  type LibraryBotDispatchInput,
  pickDefaultBotId,
  saveLastBotId,
  sortReadyEmployees,
} from './LibraryBotBridge'
import { lt, useI18n } from './libraryText'
import { isLibrarySurfaceActive, libraryPortalRoot, observeLibrarySurfaceDeactivation } from './studyHelpers'

type ChannelItem = {
  id: string
  name: string
  kind?: string
  postCount?: number
}

export function MindMapAiGeneratorPopover(props: {
  workspace?: string
  activeDocument?: any | null
  studySet?: any | null
  employees: BotEmployee[]
  busyEmployeeIds?: Set<string>
  initialTab?: 'document' | 'channel'
  onDispatch: (input: LibraryBotDispatchInput) => Promise<unknown>
  onClose: () => void
}) {
  const {
    workspace,
    activeDocument,
    studySet,
    employees,
    busyEmployeeIds,
    initialTab,
    onDispatch,
    onClose,
  } = props
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'

  const readyEmployees = useMemo(() => sortReadyEmployees(employees), [employees])
  const hasDoc = Boolean(activeDocument?.id)
  const [tab, setTab] = useState<'document' | 'channel'>(
    initialTab ?? (hasDoc ? 'document' : 'channel'),
  )
  const [selectedBotId, setSelectedBotId] = useState<string>(() => pickDefaultBotId(readyEmployees))
  const [channels, setChannels] = useState<ChannelItem[]>([])
  const [loadingChannels, setLoadingChannels] = useState(false)
  const [selectedChannelId, setSelectedChannelId] = useState('')
  const [channelLimit, setChannelLimit] = useState(30)
  const [channelQuery, setChannelQuery] = useState('')
  const [usePageRange, setUsePageRange] = useState(false)
  const [pageFrom, setPageFrom] = useState('1')
  const [pageTo, setPageTo] = useState('20')
  const [focusPrompt, setFocusPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!selectedBotId && readyEmployees.length > 0) {
      setSelectedBotId(pickDefaultBotId(readyEmployees))
    }
  }, [readyEmployees, selectedBotId])

  useEffect(() => {
    let alive = true
    setLoadingChannels(true)
    void api
      .call<ChannelItem[]>('channel.list', {})
      .then((list) => {
        if (!alive) return
        const items = Array.isArray(list) ? list : []
        setChannels(items)
        setSelectedChannelId((cur) => cur || items[0]?.id || '')
      })
      .catch(() => {
        if (alive) setChannels([])
      })
      .finally(() => {
        if (alive) setLoadingChannels(false)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isLibrarySurfaceActive()) return
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && !submitting) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, submitting])

  const selectedEmployee = readyEmployees.find((e) => e.id === selectedBotId) ?? readyEmployees[0]
  const selectedChannel = channels.find((c) => c.id === selectedChannelId) ?? channels[0]

  const canSubmit =
    !submitting &&
    Boolean(selectedEmployee) &&
    (tab === 'document' ? hasDoc : Boolean(selectedChannel))

  const handleSubmit = async () => {
    if (!canSubmit || !selectedEmployee) return
    setSubmitting(true)
    setError('')
    try {
      saveLastBotId(selectedEmployee.id)
      let action: LibraryAgentAction
      let source: LibraryAgentSource
      if (tab === 'document') {
        const fromNum = Math.max(1, Number(pageFrom) || 1)
        const toNum = Math.max(fromNum, Number(pageTo) || fromNum)
        action = usePageRange ? 'pdf.chapter-guide' : 'pdf.book-outline'
        source = {
          kind: 'reader-document',
          workspace: workspace || undefined,
          documentId: String(activeDocument.id),
          documentTitle: activeDocument.title ? String(activeDocument.title) : undefined,
          studySetId: studySet?.id ? String(studySet.id) : undefined,
          studySetTitle: studySet?.title ? String(studySet.title) : undefined,
          ...(usePageRange ? { page: fromNum, pageRange: { from: fromNum, to: toNum } } : {}),
        }
      } else {
        action = 'channel.mindmap'
        source = {
          kind: 'channel-feed',
          workspace: workspace || undefined,
          studySetId: studySet?.id ? String(studySet.id) : undefined,
          studySetTitle: studySet?.title ? String(studySet.title) : undefined,
          channelId: selectedChannel!.id,
          channelName: selectedChannel!.name,
          channelLimit,
          ...(channelQuery.trim() ? { channelQuery: channelQuery.trim() } : {}),
        }
      }

      await onDispatch({
        action,
        employeeId: selectedEmployee.id,
        ...(focusPrompt.trim() ? { prompt: focusPrompt.trim() } : {}),
        source,
        writeBack: {
          mode: 'auto',
          target: 'outline-skeleton',
          autoArrange: true,
        },
        grantAccess: true,
        postToDirect: true,
      })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSubmitting(false)
    }
  }

  const pageCount = Number(activeDocument?.pageCount ?? activeDocument?.pages ?? 0) || 0

  const dialog = (
    <div
      className="mmgen-backdrop"
      data-mmgen-backdrop="true"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose()
      }}
    >
      <div
        className="mmgen-popover"
        data-mmgen-popover="true"
        role="dialog"
        aria-modal="true"
        aria-label={lt('AI Traceable MindMap Generator', 'AI 动态溯源脑图生成器')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="mmgen-head">
          <div className="mmgen-head-title">
            <span className="coread-spark">
              <Sparkles size={13} />
            </span>
            <div>
              <strong>{lt('AI Traceable MindMap', 'AI 一键动态溯源建图')}</strong>
              <span>
                {lt(
                  'Synthesize long PDFs or dozens of channel intel posts with clickable source provenance',
                  '将百页长文档或数十条频道情报生成结构化溯源脑图，点击任一分支直达原文',
                )}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="coread-icon-btn"
            aria-label={lt('Close', '关闭')}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </header>

        {/* Source Type Tabs */}
        <div className="mmgen-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            data-mmgen-tab="document"
            aria-selected={tab === 'document'}
            className={`mmgen-tab${tab === 'document' ? ' is-active' : ''}`}
            onClick={() => setTab('document')}
          >
            <BookOpen size={13} />
            <span>{lt('Long Document (PDF)', '百页长文档建图')}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-mmgen-tab="channel"
            aria-selected={tab === 'channel'}
            className={`mmgen-tab${tab === 'channel' ? ' is-active' : ''}`}
            onClick={() => setTab('channel')}
          >
            <Radio size={13} />
            <span>{lt('Channel Intel Feed', '频道情报一键建图')}</span>
          </button>
        </div>

        <div className="mmgen-body">
          {tab === 'document' ? (
            hasDoc ? (
              <div className="mmgen-section">
                <div className="mmgen-doc-card">
                  <BookOpen size={15} />
                  <div>
                    <strong>{activeDocument.title || activeDocument.path}</strong>
                    <span>
                      {pageCount > 0
                        ? lt(
                            `${pageCount} pages · Stratified TOC + whole-book sampling with exact page & quote links`,
                            `共 ${pageCount} 页 · 全书目录 + 分层采样建图，每个分支自动挂载页码与原文句段锚点`,
                          )
                        : lt(
                            'Full-document synthesis with traceable source links',
                            '全篇拆解并自动挂载原文溯源锚点',
                          )}
                    </span>
                  </div>
                </div>
                {pageCount > 1 && (
                  <div className="mmgen-range-row">
                    <label className="mmgen-check">
                      <input
                        type="checkbox"
                        checked={usePageRange}
                        onChange={(e) => setUsePageRange(e.target.checked)}
                      />
                      <span>{lt('Focus on page range', '仅针对指定页码区间深度建图')}</span>
                    </label>
                    {usePageRange && (
                      <div className="mmgen-range-inputs">
                        <input
                          type="number"
                          min={1}
                          max={pageCount}
                          value={pageFrom}
                          onChange={(e) => setPageFrom(e.target.value)}
                          aria-label={lt('From page', '起始页')}
                        />
                        <span>–</span>
                        <input
                          type="number"
                          min={1}
                          max={pageCount}
                          value={pageTo}
                          onChange={(e) => setPageTo(e.target.value)}
                          aria-label={lt('To page', '结束页')}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="mmgen-empty">
                {lt(
                  'Open a PDF or document in Study Studio to build a whole-book MindMap, or switch to Channel Intel Feed.',
                  '请先在精读工作台打开一份 PDF 文档，或切换至「频道情报一键建图」。',
                )}
              </div>
            )
          ) : (
            <div className="mmgen-section">
              <label className="mmgen-field">
                <span>{lt('News / Intel Channel', '选择情报频道（Telegram / X / 知乎 / Reddit）')}</span>
                {loadingChannels ? (
                  <div className="mmgen-loading">
                    <Loader2 size={13} className="lbb-spin" />
                    <span>{lt('Loading channels…', '加载频道列表…')}</span>
                  </div>
                ) : channels.length === 0 ? (
                  <div className="mmgen-empty">
                    {lt('No subscribed channels found yet.', '暂未订阅任何资讯频道。')}
                  </div>
                ) : (
                  <select
                    data-mmgen-channel-select="true"
                    value={selectedChannelId}
                    onChange={(e) => setSelectedChannelId(e.target.value)}
                  >
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {`${ch.name}${ch.kind ? ` [${ch.kind}]` : ''}${ch.postCount ? ` · ${ch.postCount} ${isZh ? '条' : 'posts'}` : ''}`}
                      </option>
                    ))}
                  </select>
                )}
              </label>

              <div className="mmgen-channel-opts">
                <div className="mmgen-count-pills" role="group" aria-label={lt('Post count', '拉取条数')}>
                  {[10, 20, 30, 50].map((n) => (
                    <button
                      key={n}
                      type="button"
                      data-mmgen-limit={n}
                      className={`mmgen-pill${channelLimit === n ? ' is-active' : ''}`}
                      onClick={() => setChannelLimit(n)}
                    >
                      {isZh ? `最新 ${n} 条` : `Latest ${n}`}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  className="mmgen-query-input"
                  data-mmgen-channel-query="true"
                  value={channelQuery}
                  placeholder={lt('Optional keyword filter (e.g. Transformer, GPU)…', '可选关键词过滤（如：算力、财报、芯片）…')}
                  onChange={(e) => setChannelQuery(e.target.value)}
                />
              </div>
              <p className="mmgen-privacy-note">
                {lt(
                  'Uses RAM-only ephemeral snapshot grants — unsaved channel posts are never bookmarked or written to disk.',
                  '采用纯内存临时快照授权，不会把未收藏情报污染进收藏夹或写入本地磁盘。',
                )}
              </p>
            </div>
          )}

          {/* Employee Picker */}
          <div className="mmgen-section">
            <span className="coread-bar-label">{lt('Assign AI Employee', '选择建图员工')}</span>
            <div className="coread-bot-strip">
              {readyEmployees.map((emp) => {
                const selected = emp.id === selectedEmployee?.id
                const busy = Boolean(busyEmployeeIds?.has(emp.id))
                return (
                  <button
                    key={emp.id}
                    type="button"
                    data-mmgen-bot={emp.id}
                    className={`coread-bot-pill${selected ? ' is-selected' : ''}`}
                    onClick={() => {
                      setSelectedBotId(emp.id)
                      saveLastBotId(emp.id)
                    }}
                  >
                    <span className="coread-avatar">
                      <EmployeePortrait employeeId={emp.id} avatar={emp.avatar} color={emp.color} />
                      {busy && <i className="coread-busy-dot" />}
                    </span>
                    <span className="coread-bot-name">{emp.title || emp.id}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Optional Focus Prompt */}
          <label className="mmgen-field">
            <span>{lt('Synthesis Focus (Optional)', '建图视角 / 关注重点（可选）')}</span>
            <textarea
              rows={2}
              data-mmgen-prompt="true"
              value={focusPrompt}
              placeholder={
                tab === 'document'
                  ? lt(
                      'e.g. Emphasize core theorems, architecture tradeoffs, and experimental ablations…',
                      '例如：重点拆解核心公式推导、模型架构演进与消融实验结论…',
                    )
                  : lt(
                      'e.g. Group by competing hypotheses, key timelines, and actionable opportunities…',
                      '例如：按产业链环节、核心分歧观点与可落地机会聚类成脑图…',
                    )
              }
              onChange={(e) => setFocusPrompt(e.target.value)}
            />
          </label>

          {error && (
            <div className="coread-error" role="alert">
              <span>{error}</span>
            </div>
          )}
        </div>

        <footer className="mmgen-foot">
          <button type="button" className="coread-mini-btn" onClick={onClose} disabled={submitting}>
            {lt('Cancel', '取消')}
          </button>
          <button
            type="button"
            className="coread-repro-btn is-primary"
            data-mmgen-submit="true"
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {submitting ? <Loader2 size={13} className="lbb-spin" /> : <Send size={13} />}
            <span>
              {tab === 'document'
                ? lt('Generate Document MindMap', '一键生成长文档溯源脑图')
                : lt('Generate Channel Intel MindMap', '一键生成频道情报脑图')}
            </span>
          </button>
        </footer>
      </div>
    </div>
  )

  useEffect(() => observeLibrarySurfaceDeactivation(() => null, onClose), [onClose])

  if (typeof document === 'undefined') return null
  return createPortal(dialog, libraryPortalRoot())
}
