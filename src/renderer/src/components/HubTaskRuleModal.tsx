import '../styles/plan-editor.css'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Temporal } from '@js-temporal/polyfill'
import type { ChannelRecord, ChannelSource } from '../../../shared/channels'
import type { ChatGroupView } from '../../../shared/chat-groups'
import type { Mission, MissionSpec } from '../../../shared/missions'
import { PLAN_PRIORITIES } from '../../../shared/plan'
import { rolePolicy } from '../../../shared/roles'
import {
  DEFAULT_CALENDAR_GRACE_SECONDS,
  DEFAULT_TIMER_GRACE_SECONDS,
  defaultGraceSeconds,
  type ScheduleEvent,
  type ScheduleRun,
  type ScheduledJob,
} from '../../../shared/scheduler'
import type { ScriptMonitor } from '../../../shared/script-monitors'
import type { Store, StoredSession } from '../../../shared/types'
import { api } from '../api'
import { useSurfaceMotion } from '../chat/surfaceMotion'
import { interfaceLocale, translate as uiText, useI18n } from '../i18n'
import { useDialogFocus } from '../office/useDialogFocus'
import { AppSelect } from './AppSelect'
import { EmployeePortrait } from './EmployeePortrait'
import { Icon } from './Icon'
import {
  NewsEventRuleBuilder,
  buildNewsEventRulePayload,
  pruneNewsDraftAccess,
  ruleToNewsDraft,
  type NewsEventRuleDraft,
} from './NewsEventRuleBuilder'
import { useBeforeUnloadGuard } from './useBeforeUnloadGuard'
export type HubTaskRuleEventPreset = {
  name?: string
  employeeId?: string
  prompt?: string
  eventType?: ScheduleEvent['type']
  channelId?: string
  cooldownSeconds?: number
  newsDraft?: NewsEventRuleDraft
}
export type HubTaskRuleMode = 'scheduled' | 'event' | 'mission'
export type HubScheduleKind = 'after' | 'once' | 'daily' | 'weekly' | 'monthly' | 'interval'
export type HubTaskRuleModalProps = {
  job?: ScheduledJob
  jobId?: string
  mission?: Mission
  missionId?: string
  store?: Store
  timezone?: string
  inline?: boolean
  initialMode?: HubTaskRuleMode
  initialScheduleKind?: HubScheduleKind
  initialOnceDate?: string
  initialEnabled?: boolean
  eventPreset?: HubTaskRuleEventPreset
  sourceTag?: string
  extraTags?: string[]
  promptTransform?: (prompt: string) => string
  onClose: () => void
  onSaved?: (job?: ScheduledJob) => void
  onMissionSaved?: (mission: Mission) => void
  onDeleted?: (kind: 'schedule' | 'mission', id: string) => void
  onReload?: (job: ScheduledJob) => void
  onConversation?: (employeeId: string) => void
  onDirtyChange?: (dirty: boolean) => void
  onSavingChange?: (busy: boolean) => void
}
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const UNITS = [['1', 'Seconds'], ['60', 'Minutes'], ['3600', 'Hours'], ['86400', 'Days']] as const
const toLocalDT = (iso: string, zone: string) => {
  try {
    return Temporal.Instant.from(iso).toZonedDateTimeISO(zone).toPlainDateTime().toString({ smallestUnit: 'minute' })
  } catch {
    return ''
  }
}
const toIso = (val: string, zone: string) => Temporal.PlainDateTime.from(val).toZonedDateTime(zone).toInstant().toString()
const unitForSeconds = (s: number) => (s % 86400 === 0 ? 86400 : s % 3600 === 0 ? 3600 : s % 60 === 0 ? 60 : 1)
const defaultGraceFor = (kind: string) =>
  ['daily', 'weekly', 'monthly'].includes(kind) ? String(DEFAULT_CALENDAR_GRACE_SECONDS) : String(DEFAULT_TIMER_GRACE_SECONDS)
function resolveScheduleKind(job?: ScheduledJob, fallback?: HubScheduleKind, onceDate?: string): HubScheduleKind {
  const r = job?.rule
  if (r?.kind === 'weekly') return r.days.length === 7 ? 'daily' : 'weekly'
  if (r?.kind === 'monthly' || r?.kind === 'interval' || r?.kind === 'once') return r.kind
  return fallback ?? (onceDate ? 'once' : 'daily')
}
export function HubTaskRuleModal({
  job: propJob, jobId, mission: propMission, missionId, store, timezone: propTimezone,
  inline = false, initialMode, initialScheduleKind, initialOnceDate, initialEnabled,
  eventPreset, sourceTag, extraTags, promptTransform,
  onClose, onSaved, onMissionSaved, onDeleted, onReload, onConversation, onDirtyChange, onSavingChange,
}: HubTaskRuleModalProps) {
  useI18n()
  const hostZone = propTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const sheetMotion = useSurfaceMotion<HTMLElement>('panel')
  useDialogFocus('.plan-editor-overlay > .plan-editor', !inline, undefined, '[name=plan-name]')
  const [loadedJob, setLoadedJob] = useState<ScheduledJob | undefined>(propJob)
  const [loadedMission, setLoadedMission] = useState<Mission | undefined>(propMission)
  const [sessions, setSessions] = useState<StoredSession[]>(() => store?.sessions ?? [])
  const [loadingRecord, setLoadingRecord] = useState(Boolean((jobId && !propJob) || (missionId && !propMission)))
  useEffect(() => { if (store?.sessions) setSessions(store.sessions) }, [store?.sessions])
  const activeJob = propJob ?? loadedJob
  const activeMission = propMission ?? loadedMission
  const isEditing = Boolean(activeJob || activeMission)
  const initRule = activeJob?.rule
  const initZone = initRule && (initRule.kind === 'weekly' || initRule.kind === 'monthly') ? initRule.timezone : hostZone
  const initInterval = initRule?.kind === 'interval' ? initRule.everySeconds : 1800
  const initUnit = unitForSeconds(initInterval)
  const initRemUnit = unitForSeconds(activeMission?.reminderSeconds ?? 1800)
  const [mode, setMode] = useState<HubTaskRuleMode>(() =>
    activeMission || missionId ? 'mission' : activeJob?.rule.kind === 'event' || eventPreset ? 'event' : activeJob ? 'scheduled' : (initialMode ?? 'scheduled'),
  )
  const [name, setName] = useState(activeJob?.name ?? activeMission?.name ?? eventPreset?.name ?? '')
  const [employee, setEmployee] = useState(activeJob?.action.employeeId ?? eventPreset?.employeeId ?? '')
  const [prompt, setPrompt] = useState(activeJob?.action.prompt ?? activeMission?.prompt ?? eventPreset?.prompt ?? '')
  const [schedKind, setSchedKind] = useState<HubScheduleKind>(() => resolveScheduleKind(activeJob, initialScheduleKind, initialOnceDate))
  const [zone, setZone] = useState(initZone)
  const [at, setAt] = useState(() =>
    initRule?.kind === 'once' ? toLocalDT(initRule.at, initZone)
      : initialOnceDate ? (initialOnceDate.includes('T') ? initialOnceDate.slice(0, 16) : `${initialOnceDate.slice(0, 10)}T09:00`)
      : toLocalDT(new Date(Date.now() + 3600_000).toISOString(), hostZone),
  )
  const [amount, setAmount] = useState(initRule?.kind === 'interval' ? String(initRule.everySeconds / initUnit) : '30')
  const [unit, setUnit] = useState(String(initRule?.kind === 'interval' ? initUnit : 60))
  const [time, setTime] = useState(initRule?.kind === 'weekly' || initRule?.kind === 'monthly' ? initRule.time : '09:00')
  const [weekdays, setWeekdays] = useState<number[]>(initRule?.kind === 'weekly' ? initRule.days : [1, 2, 3, 4, 5])
  const [monthDay, setMonthDay] = useState(initRule?.kind === 'monthly' ? String(initRule.day) : 'last')
  const evRule = initRule?.kind === 'event' ? initRule : undefined
  const [eventType, setEventType] = useState<ScheduleEvent['type']>(evRule?.event ?? eventPreset?.eventType ?? 'news.arrived')
  const [eventChannel, setEventChannel] = useState(evRule?.channelId ?? eventPreset?.channelId ?? '')
  const [eventConversation, setEventConversation] = useState(evRule?.conversation ?? '')
  const [eventEmployee, setEventEmployee] = useState(evRule?.employeeId ?? '')
  const [eventMonitor, setEventMonitor] = useState(evRule?.monitorId ?? '')
  const [cooldown, setCooldown] = useState(
    evRule ? String(evRule.cooldownSeconds) : eventPreset?.cooldownSeconds !== undefined ? String(eventPreset.cooldownSeconds) : '60',
  )
  const [newsDraft, setNewsDraft] = useState<NewsEventRuleDraft>(() => eventPreset?.newsDraft ?? ruleToNewsDraft(initRule))
  const people = useMemo(() => sessions.filter((s) => !s.deleting), [sessions])
  const secretaries = useMemo(() => people.filter((p) => p.managementRole === 'secretary'), [people])
  const [missionEmployees, setMissionEmployees] = useState<string[]>(activeMission?.employeeIds ?? [])
  const [missionType, setMissionType] = useState<MissionSpec['type']>(activeMission?.type ?? (secretaries.length ? 'supervised' : 'independent'))
  const [missionSecretary, setMissionSecretary] = useState(activeMission?.secretaryId ?? secretaries[0]?.id ?? '')
  const [reminderAmount, setReminderAmount] = useState(String((activeMission?.reminderSeconds ?? 1800) / initRemUnit))
  const [reminderUnit, setReminderUnit] = useState(String(initRemUnit))
  const [enabled, setEnabled] = useState(activeJob?.enabled ?? initialEnabled ?? true)
  const [priority, setPriority] = useState<'low' | 'normal' | 'high' | 'urgent'>(activeJob?.plan?.priority ?? activeMission?.plan?.priority ?? 'normal')
  const [tags, setTags] = useState((activeJob?.plan?.tags ?? activeMission?.plan?.tags ?? []).filter((t) => !t.startsWith('page:')).join(', '))
  const [notes, setNotes] = useState(activeJob?.plan?.notes ?? activeMission?.plan?.notes ?? '')
  const [timeoutSec, setTimeoutSec] = useState(String(activeJob?.timeoutSeconds ?? 1800))
  const [graceSec, setGraceSec] = useState(String(activeJob?.graceSeconds ?? (initRule ? defaultGraceSeconds(initRule) : Number(defaultGraceFor(schedKind)))))
  const [maxOccurrences, setMaxOccurrences] = useState(activeJob?.maxOccurrences ? String(activeJob.maxOccurrences) : '')
  const [channels, setChannels] = useState<ChannelRecord[]>([])
  const [channelSources, setChannelSources] = useState<ChannelSource[]>([])
  const [groups, setGroups] = useState<ChatGroupView[]>([])
  const [monitors, setMonitors] = useState<ScriptMonitor[]>([])
  const [history, setHistory] = useState<ScheduleRun[]>([])
  const [preview, setPreview] = useState<string[]>([])
  const [previewed, setPreviewed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<'delete' | 'run' | 'discard' | null>(null)
  const guardRef = useRef(false)
  const reqKeyRef = useRef(crypto.randomUUID())
  const lastSigRef = useRef('')
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        if (!store?.sessions?.length) {
          const res = await api.call<{ sessions?: StoredSession[] }>('session.list').catch(() => ({ sessions: [] }))
          if (!alive) return
          const activeList = (res.sessions ?? []).filter((s) => !s.deleting)
          setSessions(activeList)
          if (!employee && !jobId && activeList[0]) setEmployee(activeList[0].id)
          if (!missionEmployees.length && !missionId && activeList[0]) setMissionEmployees([activeList[0].id])
          const firstSec = activeList.find((s) => s.managementRole === 'secretary')
          if (!missionSecretary && firstSec) setMissionSecretary(firstSec.id)
        }
        if (jobId && !propJob) {
          const fetched = await api.call<ScheduledJob>('schedule.get', { id: jobId })
          if (!alive) return
          setLoadedJob(fetched)
          setName(fetched.name); setEmployee(fetched.action.employeeId); setPrompt(fetched.action.prompt)
          setEnabled(fetched.enabled); setPriority(fetched.plan?.priority ?? 'normal')
          setTags((fetched.plan?.tags ?? []).filter((t) => !t.startsWith('page:')).join(', '))
          setNotes(fetched.plan?.notes ?? ''); setTimeoutSec(String(fetched.timeoutSeconds ?? 1800))
          setGraceSec(String(fetched.graceSeconds ?? defaultGraceSeconds(fetched.rule)))
          setMaxOccurrences(fetched.maxOccurrences ? String(fetched.maxOccurrences) : '')
          const r = fetched.rule
          if (r.kind === 'event') {
            setMode('event'); setEventType(r.event); setEventChannel(r.channelId ?? '')
            setEventConversation(r.conversation ?? ''); setEventEmployee(r.employeeId ?? '')
            setEventMonitor(r.monitorId ?? ''); setCooldown(String(r.cooldownSeconds ?? 60)); setNewsDraft(ruleToNewsDraft(r))
          } else {
            setMode('scheduled'); setSchedKind(resolveScheduleKind(fetched))
            if (r.kind === 'once') setAt(toLocalDT(r.at, hostZone))
            else if (r.kind === 'interval') { const u = unitForSeconds(r.everySeconds); setAmount(String(r.everySeconds / u)); setUnit(String(u)) }
            else if (r.kind === 'weekly') { setTime(r.time); setWeekdays(r.days); setZone(r.timezone || hostZone) }
            else if (r.kind === 'monthly') { setTime(r.time); setMonthDay(String(r.day)); setZone(r.timezone || hostZone) }
          }
        } else if (missionId && !propMission) {
          const fetched = await api.call<Mission>('mission.get', { id: missionId })
          if (!alive) return
          setLoadedMission(fetched); setMode('mission'); setName(fetched.name); setPrompt(fetched.prompt)
          setMissionEmployees(fetched.employeeIds); setMissionType(fetched.type); setMissionSecretary(fetched.secretaryId ?? '')
          const u = unitForSeconds(fetched.reminderSeconds); setReminderAmount(String(fetched.reminderSeconds / u)); setReminderUnit(String(u))
          setPriority(fetched.plan?.priority ?? 'normal')
          setTags((fetched.plan?.tags ?? []).filter((t) => !t.startsWith('page:')).join(', '))
          setNotes(fetched.plan?.notes ?? '')
        }
      } catch (err) {
        if (alive) setError((err as Error).message)
      } finally {
        if (alive) setLoadingRecord(false)
      }
    }
    void load()
    return () => { alive = false }
  }, [jobId, missionId])
  useEffect(() => {
    if (mode !== 'event') return
    let alive = true
    const loadSources = () =>
      void Promise.all([
        api.call<ChannelRecord[]>('channel.list').catch(() => []),
        api.call<ChannelSource[]>('channel.sources', { includeDisabled: true }).catch(() => []),
      ]).then(([ch, src]) => { if (alive) { setChannels(ch); setChannelSources(src) } })
    loadSources()
    const off = api.onEvent((e) => { if (e.channel === 'channel:changed') loadSources() })
    return () => { alive = false; off() }
  }, [mode])
  useEffect(() => {
    if (mode !== 'event' || eventType !== 'message.received') return
    let alive = true
    void api.call<ChatGroupView[]>('chat.list').then((v) => { if (alive) setGroups(v) }).catch(() => {})
    return () => { alive = false }
  }, [mode, eventType])
  useEffect(() => {
    if (mode !== 'event' || !eventType.startsWith('monitor.')) return
    let alive = true
    void api.call<ScriptMonitor[]>('monitor.list').then((v) => { if (alive) setMonitors(v) }).catch(() => {})
    return () => { alive = false }
  }, [mode, eventType])
  useEffect(() => {
    if (!activeJob) return
    let alive = true
    const loadHistory = () => void api.call<ScheduleRun[]>('schedule.history', { id: activeJob.id, limit: 20 }).then((r) => { if (alive) setHistory(r) }).catch(() => {})
    loadHistory()
    const off = api.onEvent((e) => { if (e.channel === 'schedule:run') loadHistory() })
    return () => { alive = false; off() }
  }, [activeJob?.id])
  const target = people.find((p) => p.id === employee)
  const targetPolicy = rolePolicy(target?.managementRole)
  const allowedChannels = useMemo(
    () => channels.filter((c) => !employee || target?.managementRole === 'secretary' || (c.readerIds ?? c.adminIds).includes(employee)),
    [channels, employee, target?.managementRole],
  )
  const allowedSources = useMemo(
    () => channelSources.filter((s) => allowedChannels.some((c) => c.id === s.channelId)),
    [channelSources, allowedChannels],
  )
  const sourceEmployees = useMemo(
    () => people.filter((p) => Boolean(target) && (p.id === employee || targetPolicy.appAdministrator || targetPolicy.controls.includes(p.managementRole ?? 'employee'))),
    [people, target, employee, targetPolicy],
  )
  const sourceGroups = useMemo(() => groups.filter((g) => targetPolicy.appAdministrator || g.memberIds.includes(employee)), [groups, targetPolicy.appAdministrator, employee])
  const sourceMonitors = useMemo(() => monitors.filter((m) => targetPolicy.appAdministrator || m.employee === employee), [monitors, targetPolicy.appAdministrator, employee])
  const draftSig = JSON.stringify([mode, name, employee, prompt, schedKind, zone, at, amount, unit, time, weekdays, monthDay, eventType, eventChannel, eventConversation, eventEmployee, eventMonitor, cooldown, newsDraft, missionEmployees, missionType, missionSecretary, reminderAmount, reminderUnit, enabled, priority, tags, notes, timeoutSec, graceSec, maxOccurrences])
  const initialSigRef = useRef(draftSig)
  const dirty = !loadingRecord && draftSig !== initialSigRef.current
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  useEffect(() => { onSavingChange?.(busy); return () => onSavingChange?.(false) }, [busy, onSavingChange])
  useBeforeUnloadGuard(dirty || busy)
  const working = history.some((r) => r.status === 'running')
  const reminderSeconds = Math.round(Number(reminderAmount) * Number(reminderUnit))
  const missionValid =
    missionEmployees.length > 0 &&
    (missionType === 'independent' || secretaries.some((s) => s.id === missionSecretary)) &&
    Number.isSafeInteger(reminderSeconds) && reminderSeconds >= 10 && reminderSeconds <= 31536000
  const canSubmit = !busy && !loadingRecord && !working && Boolean(name.trim() && prompt.trim() && (mode === 'mission' ? missionValid : employee))
  const chooseEmployee = (id: string) => {
    setEmployee(id)
    if (channels.length) {
      const nextTarget = people.find((p) => p.id === id)
      const allowedCh = new Set(channels.filter((c) => !id || nextTarget?.managementRole === 'secretary' || (c.readerIds ?? c.adminIds).includes(id)).map((c) => c.id))
      const allowedSrc = new Set(channelSources.filter((s) => allowedCh.has(s.channelId)).map((s) => s.id))
      setNewsDraft((prev) => pruneNewsDraftAccess(prev, allowedCh, allowedSrc))
    }
  }
  const parsedTags = () => Array.from(new Set([...tags.split(/[,，]/).map((t) => t.trim()).filter(Boolean), ...(extraTags ?? [])]))
  const buildSchedulePayload = () => {
    const cleanPrompt = promptTransform ? promptTransform(prompt.trim()) : prompt.trim()
    const secs = Math.round(Number(amount) * Number(unit))
    const cd = cooldown.trim() === '' ? NaN : Number(cooldown)
    const recurrence =
      mode === 'event'
        ? {
            rule:
              eventType === 'news.arrived' || eventType === 'channel.posted'
                ? buildNewsEventRulePayload(eventType, newsDraft, cd, eventChannel)
                : {
                    kind: 'event' as const,
                    event: eventType,
                    ...(eventType === 'message.received' ? { conversation: eventConversation } : {}),
                    ...(eventType === 'session.completed' ? { employeeId: eventEmployee } : {}),
                    ...(eventType.startsWith('monitor.') ? { monitorId: eventMonitor } : {}),
                    cooldownSeconds: cd,
                  },
          }
        : schedKind === 'after' ? { afterSeconds: secs }
        : schedKind === 'once' ? { rule: { kind: 'once' as const, at: toIso(at, zone) } }
        : schedKind === 'interval' ? { rule: { kind: 'interval' as const, everySeconds: secs, ...(activeJob?.rule.kind === 'interval' ? { anchor: activeJob.rule.anchor } : {}) } }
        : schedKind === 'monthly' ? { rule: { kind: 'monthly' as const, day: monthDay === 'last' ? ('last' as const) : Number(monthDay), time, timezone: zone } }
        : { rule: { kind: 'weekly' as const, time, days: schedKind === 'daily' ? [1, 2, 3, 4, 5, 6, 7] : weekdays, timezone: zone } }
    return {
      name: name.trim(),
      action: {
        type: 'agent' as const,
        employeeId: employee,
        prompt: cleanPrompt,
        ...(activeJob?.action.channelId ? { channelId: activeJob.action.channelId } : {}),
        ...(activeJob?.action.engine ? { engine: target?.engine } : {}),
      },
      ...recurrence,
      enabled,
      plan: { priority, tags: parsedTags(), notes },
      timeoutSeconds: Math.max(1, Number(timeoutSec) || 1800),
      graceSeconds: Math.max(1, Number(graceSec) || Number(defaultGraceFor(schedKind))),
      maxOccurrences: maxOccurrences ? Number(maxOccurrences) : null,
      ...(sourceTag ? { source: sourceTag } : activeJob?.source ? { source: activeJob.source } : {}),
    }
  }
  const runAction = async (work: () => Promise<unknown>, closeOnSuccess = false) => {
    if (guardRef.current) return
    guardRef.current = true; setBusy(true); setError('')
    try {
      const result = await work()
      if (closeOnSuccess) {
        if (result && typeof result === 'object' && 'employeeIds' in result) onMissionSaved?.(result as Mission)
        else onSaved?.(result && typeof result === 'object' && 'rule' in result ? (result as ScheduledJob) : undefined)
      }
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      guardRef.current = false; setBusy(false)
    }
  }
  const save = () =>
    runAction(() => {
      const cleanPrompt = promptTransform ? promptTransform(prompt.trim()) : prompt.trim()
      const payload =
        mode === 'mission'
          ? {
              name: name.trim(), prompt: cleanPrompt, employeeIds: missionEmployees, type: missionType, reminderSeconds,
              ...(missionType === 'supervised' ? { secretaryId: missionSecretary } : {}),
              plan: { priority, tags: parsedTags(), notes },
            }
          : buildSchedulePayload()
      const sig = JSON.stringify([mode, payload])
      if (sig !== lastSigRef.current) { reqKeyRef.current = crypto.randomUUID(); lastSigRef.current = sig }
      if (mode === 'mission') {
        return activeMission
          ? api.call('mission.update', { id: activeMission.id, patch: payload, expectedRevision: activeMission.revision ?? 0 })
          : api.call('mission.create', { spec: payload, clientRequestId: reqKeyRef.current })
      }
      return activeJob
        ? api.call('schedule.update', { id: activeJob.id, patch: payload, expectedRevision: activeJob.revision ?? 0 })
        : api.call('schedule.create', { spec: payload, clientRequestId: reqKeyRef.current })
    }, true)
  const requestClose = () => { if (!guardRef.current) { if (dirty) setConfirm('discard'); else onClose() } }
  useLayoutEffect(() => {
    if (inline) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      if (e.key === 'Escape') { e.preventDefault(); if (confirm) setConfirm(null); else if (!busy) requestClose() }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !confirm && canSubmit) { e.preventDefault(); void save() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [inline, confirm, busy, canSubmit, dirty])
  const heading = activeJob?.name ?? activeMission?.name ?? uiText(mode === 'event' ? 'New real-time trigger' : mode === 'mission' ? 'New ongoing goal' : 'New scheduled task')
  const body = (
    <div
      className={inline ? 'plan-inline-form' : 'plan-editor-overlay mission-drawer-overlay'}
      data-hub-task-rule-modal="true"
      onKeyDown={(e) => {
        if (!inline && e.key !== 'Tab') e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); if (confirm) setConfirm(null); else if (!busy) requestClose() }
      }}
    >
      {!inline && <div className="plan-editor-backdrop" onClick={(e) => { if (!busy && e.detail < 2) requestClose() }} />}
      <section ref={(n) => { if (!inline) sheetMotion.current = n }} className="plan-editor mission-task-sheet" aria-busy={busy || loadingRecord} role={inline ? 'region' : 'dialog'} aria-modal={inline ? undefined : true} aria-label={heading}>
        <header>
          <span className="plan-editor-mark"><Icon name={mode === 'event' ? 'radio-tower' : mode === 'mission' ? 'target' : 'calendar'} /></span>
          <div><h2>{heading}</h2>{dirty && <small className="plan-editor-save-state">{uiText('Unsaved changes')}</small>}</div>
          {!inline && <button type="button" aria-label={uiText('Close')} disabled={busy || Boolean(confirm)} onClick={requestClose}><Icon name="close" /></button>}
        </header>
        <div className="plan-editor-scroll" inert={busy || Boolean(confirm)}>
          {!isEditing && (
            <div className="plan-weekdays" role="tablist" aria-label={uiText('Rule type')}>
              {([['event', 'radio-tower', 'Real-time trigger'], ['scheduled', 'calendar', 'Scheduled patrol'], ['mission', 'target', 'Ongoing goal']] as const).map(([id, icon, label]) => (
                <button key={id} type="button" role="tab" aria-selected={mode === id} aria-pressed={mode === id} data-rule-mode={id} onClick={() => { setMode(id); setPreview([]); setPreviewed(false) }}>
                  <Icon name={icon} /> {uiText(label)}
                </button>
              ))}
            </div>
          )}
          <section className="plan-editor-section" data-plan-section="task">
            <label data-required>{uiText('Task name')}<input name="plan-name" autoFocus={inline} value={name} maxLength={160} onChange={(e) => setName(e.target.value)} placeholder={uiText('e.g. Daily intelligence patrol')} /></label>
            {mode !== 'mission' && (
              <label data-required>
                {uiText('Assigned employee')}
                <div className="plan-assignee">
                  {target && <EmployeePortrait employeeId={target.id} avatar={target.avatar ?? 'robot'} color={target.color} />}
                  <AppSelect name="plan-employee" aria-label={uiText('Assigned employee')} value={employee} onChange={(e) => chooseEmployee(e.target.value)}>
                    <option value="">{uiText('Choose an employee')}</option>
                    {employee && !people.some((p) => p.id === employee) && <option value={employee}>{uiText('Removed employee')}</option>}
                    {people.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </AppSelect>
                </div>
              </label>
            )}
            <label data-required>{uiText(mode === 'mission' ? 'Goal and acceptance criteria' : 'Prompt')}<textarea name="plan-prompt" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={uiText('What should this employee do?')} /></label>
          </section>
          {mode === 'scheduled' && (
            <section className="plan-editor-section" data-plan-section="timing">
              <div className="plan-field-row">
                <label>{uiText('Schedule')}
                  <AppSelect name="plan-mode" aria-label={uiText('Schedule')} value={schedKind} onChange={(e) => { const n = e.target.value as HubScheduleKind; if (!activeJob && graceSec === defaultGraceFor(schedKind)) setGraceSec(defaultGraceFor(n)); setSchedKind(n); setPreview([]) }}>
                    <option value="daily">{uiText('Every day')}</option><option value="weekly">{uiText('Every week')}</option>
                    <option value="monthly">{uiText('Every month')}</option><option value="interval">{uiText('At a fixed interval')}</option>
                    <option value="once">{uiText('Once at a date & time')}</option><option value="after">{uiText('After a delay')}</option>
                  </AppSelect>
                </label>
                <label>{uiText('Time zone')}
                  <AppSelect name="plan-timezone" aria-label={uiText('Time zone')} value={zone} onChange={(e) => setZone(e.target.value)}>
                    {[...new Set([zone, hostZone, 'UTC', 'Asia/Shanghai', 'America/New_York', 'Europe/London', 'Asia/Tokyo'])].map((z) => <option key={z} value={z}>{z}</option>)}
                  </AppSelect>
                </label>
              </div>
              {(schedKind === 'after' || schedKind === 'interval') && (
                <div className="plan-field-row">
                  <label>{uiText(schedKind === 'after' ? 'Start after' : 'Repeat every')}<input name="plan-amount" type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
                  <label>{uiText('Unit')}<AppSelect name="plan-unit" aria-label={uiText('Unit')} value={unit} onChange={(e) => setUnit(e.target.value)}>{UNITS.map(([v, l]) => <option key={v} value={v}>{uiText(l)}</option>)}</AppSelect></label>
                </div>
              )}
              {schedKind === 'once' && <label>{uiText('Date and time')}<input name="plan-at" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>}
              {['daily', 'weekly', 'monthly'].includes(schedKind) && <label>{uiText('Time')}<input name="plan-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} /></label>}
              {schedKind === 'weekly' && (
                <div className="plan-weekdays" role="group" aria-label={uiText('Repeat on weekdays')}>
                  {DAYS.map((day, i) => <button type="button" key={day} aria-pressed={weekdays.includes(i + 1)} onClick={() => setWeekdays((p) => (p.includes(i + 1) ? p.filter((d) => d !== i + 1) : [...p, i + 1]))}>{uiText(day)}</button>)}
                </div>
              )}
              {schedKind === 'monthly' && (
                <label>{uiText('Day of month')}
                  <AppSelect name="plan-month-day" value={monthDay} onChange={(e) => setMonthDay(e.target.value)}>
                    <option value="last">{uiText('Last day of the month')}</option>
                    {Array.from({ length: 31 }, (_, i) => <option key={i + 1} value={String(i + 1)}>{i + 1}</option>)}
                  </AppSelect>
                </label>
              )}
              <div className="plan-preview">
                <button type="button" disabled={!canSubmit} onClick={() => void runAction(async () => { const res = await api.call<{ times: string[] }>('schedule.preview', { ...(activeJob ? { id: activeJob.id, patch: buildSchedulePayload() } : { spec: buildSchedulePayload() }), count: 5 }); setPreview(res.times); setPreviewed(true) })}>
                  <Icon name="calendar" /> {uiText('Preview next runs')}
                </button>
                {preview.length > 0 && <ol>{preview.map((t) => <li key={t}>{new Date(t).toLocaleString(interfaceLocale(), { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' })}</li>)}</ol>}
                {previewed && !preview.length && <p className="plan-preview-empty" role="status">{uiText('No upcoming runs match these settings.')}</p>}
              </div>
            </section>
          )}
          {mode === 'event' && (
            <section className="plan-editor-section" data-plan-section="timing">
              <div className="plan-field-row">
                <label>{uiText('Event source')}
                  <AppSelect name="plan-event" aria-label={uiText('Event source')} value={eventType} onChange={(e) => setEventType(e.target.value as ScheduleEvent['type'])}>
                    <option value="news.arrived">{uiText('Real-time news event')}</option><option value="channel.posted">{uiText('Channel post')}</option>
                    <option value="message.received">{uiText('Message received')}</option><option value="session.completed">{uiText('Session completed')}</option>
                    <option value="monitor.output">{uiText('Monitor output')}</option><option value="monitor.exited">{uiText('Monitor exit')}</option>
                    <option value="signal">{uiText('API signal')}</option>
                  </AppSelect>
                </label>
                <label>{uiText('Event cooldown (seconds)')}<input name="plan-cooldown" type="number" min="0" max="86400" value={cooldown} onChange={(e) => setCooldown(e.target.value)} /></label>
              </div>
              {eventType === 'news.arrived' && <NewsEventRuleBuilder eventType="news.arrived" draft={newsDraft} onChange={setNewsDraft} onSuggestCooldown={setCooldown} channels={allowedChannels} sources={allowedSources} job={activeJob} />}
              {eventType === 'channel.posted' && (
                <>
                  <label>{uiText('Source channel')}<AppSelect name="plan-event-channel" value={eventChannel} onChange={(e) => setEventChannel(e.target.value)}><option value="">{uiText('Choose a channel')}</option>{allowedChannels.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</AppSelect></label>
                  <details className="plan-advanced"><summary><Icon name="filter" /><span>{uiText('Optional batch count & keyword filters')}</span><Icon name="chevron-down" /></summary><NewsEventRuleBuilder eventType="channel.posted" draft={newsDraft} onChange={setNewsDraft} onSuggestCooldown={setCooldown} channels={allowedChannels} sources={allowedSources} singleChannelId={eventChannel || undefined} job={activeJob} /></details>
                </>
              )}
              {eventType === 'message.received' && <label>{uiText('Source conversation')}<AppSelect name="plan-event-conversation" value={eventConversation} onChange={(e) => setEventConversation(e.target.value)}><option value="">{uiText('Choose a conversation')}</option>{sourceGroups.map((g) => <option key={g.id} value={`group:${g.id}`}>{g.name}</option>)}{sourceEmployees.map((p) => <option key={p.id} value={`employee:${p.id}`}>{p.title}</option>)}</AppSelect></label>}
              {eventType === 'session.completed' && <label>{uiText('Source employee')}<AppSelect name="plan-event-employee" value={eventEmployee} onChange={(e) => setEventEmployee(e.target.value)}><option value="">{uiText('Choose an employee')}</option>{sourceEmployees.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</AppSelect></label>}
              {eventType.startsWith('monitor.') && <label>{uiText('Source monitor')}<AppSelect name="plan-event-monitor" value={eventMonitor} onChange={(e) => setEventMonitor(e.target.value)}><option value="">{uiText('Choose a monitor')}</option>{sourceMonitors.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</AppSelect></label>}
            </section>
          )}
          {mode === 'mission' && (
            <section className="plan-editor-section" data-plan-section="mission-routing">
              <div className="plan-field-row">
                <label>{uiText('Responsibility')}<AppSelect value={missionType} onChange={(e) => setMissionType(e.target.value as MissionSpec['type'])}><option value="supervised">{uiText('Secretary supervised')}</option><option value="independent">{uiText('Independent completion')}</option></AppSelect></label>
                <label>{uiText('Reminder interval')}<div className="mission-reminder-control"><input type="number" min={reminderUnit === '1' ? 10 : 1} value={reminderAmount} onChange={(e) => setReminderAmount(e.target.value)} /><AppSelect value={reminderUnit} onChange={(e) => setReminderUnit(e.target.value)}>{UNITS.map(([v, l]) => <option key={v} value={v}>{uiText(l)}</option>)}</AppSelect></div></label>
              </div>
              {missionType === 'supervised' && <label>{uiText('Supervising Secretary')}<AppSelect value={missionSecretary} onChange={(e) => setMissionSecretary(e.target.value)}><option value="">{uiText('Choose a Secretary')}</option>{secretaries.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</AppSelect></label>}
              <div className="mission-assignees">
                <div><strong>{uiText('Assigned employees')}</strong><span>{missionEmployees.length}</span></div>
                <div className="mission-assignee-list">
                  {people.map((p) => (
                    <label key={p.id} data-selected={missionEmployees.includes(p.id)}>
                      <input type="checkbox" checked={missionEmployees.includes(p.id)} onChange={() => setMissionEmployees((prev) => (prev.includes(p.id) ? prev.filter((id) => id !== p.id) : [...prev, p.id]))} />
                      <EmployeePortrait employeeId={p.id} avatar={p.avatar} color={p.color} /><span><strong>{p.title}</strong></span>
                    </label>
                  ))}
                </div>
              </div>
            </section>
          )}
          <details className="plan-advanced">
            <summary><Icon name="settings-gear" /><span>{uiText('Priority, tags & limits')}</span><Icon name="chevron-down" /></summary>
            <div className="plan-field-row">
              <label>{uiText('Priority')}<AppSelect value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>{PLAN_PRIORITIES.map((p) => <option key={p} value={p}>{uiText(p[0].toUpperCase() + p.slice(1))}</option>)}</AppSelect></label>
              <label>{uiText('Tags')}<input value={tags} onChange={(e) => setTags(e.target.value)} placeholder={uiText('radar, digest')} /></label>
            </div>
            <label>{uiText('Notes')}<textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
            {mode !== 'mission' && (
              <div className="plan-field-row">
                <label>{uiText('Run timeout (seconds)')}<input type="number" min="1" max="86400" value={timeoutSec} onChange={(e) => setTimeoutSec(e.target.value)} /></label>
                <label>{uiText('End after occurrences')}<input type="number" min="1" value={maxOccurrences} onChange={(e) => setMaxOccurrences(e.target.value)} placeholder={uiText('No limit')} /></label>
              </div>
            )}
          </details>
          {mode !== 'mission' && (
            <label className="plan-enabled"><input name="plan-enabled" type="checkbox" role="switch" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /><span>{uiText('Enable automatic scheduling')}</span></label>
          )}
          {activeJob && (
            <section className="plan-run-history">
              <header><h3>{uiText('Run history')}</h3>{onConversation && <button type="button" onClick={() => onConversation(activeJob.action.employeeId)}>{uiText('Open conversation ↗')}</button>}</header>
              {!history.length ? <p>{uiText('No runs yet.')}</p> : history.slice(0, 8).map((run) => (
                <article key={run.id}>
                  <i data-state={run.status} />
                  <div><strong>{uiText(run.status.replaceAll('_', ' '))}</strong><time>{new Date(run.startedAt).toLocaleString(interfaceLocale())}</time>{run.triggerSummary && <p>{run.triggerSummary}</p>}{run.message && <p>{run.message}</p>}</div>
                  {run.status === 'running' && <button type="button" disabled={busy} onClick={() => void runAction(() => api.call('schedule.cancel', { id: run.id }))}>{uiText('Cancel run')}</button>}
                </article>
              ))}
            </section>
          )}
        </div>
        {error && (
          <div className="plan-error" role="alert">
            {uiText(error)}
            {activeJob && onReload && error.includes('Schedule changed') && <button type="button" disabled={busy} onClick={() => void runAction(async () => onReload(await api.call<ScheduledJob>('schedule.get', { id: activeJob.id })))}>{uiText('Load latest')}</button>}
          </div>
        )}
        {confirm && (
          <div className={`plan-confirm confirm-${confirm}`} role="alert">
            <strong>{uiText(confirm === 'discard' ? 'Discard unsaved changes?' : confirm === 'run' ? 'Run this schedule now?' : 'Delete this task?')}</strong>
            <div>
              <button type="button" disabled={busy} onClick={() => setConfirm(null)}>{uiText('Cancel')}</button>
              <button type="button" className={confirm === 'delete' ? 'danger' : 'primary'} disabled={busy} onClick={() => {
                if (confirm === 'discard') { onClose(); return }
                if (confirm === 'run' && activeJob) { void runAction(() => api.call('schedule.run', { id: activeJob.id }), false).then(() => setConfirm(null)); return }
                if (confirm === 'delete') {
                  if (activeJob) void runAction(async () => { await api.call('schedule.delete', { id: activeJob.id }); onDeleted?.('schedule', activeJob.id) }, true)
                  else if (activeMission) void runAction(async () => { await api.call('mission.delete', { id: activeMission.id }); onDeleted?.('mission', activeMission.id) }, true)
                }
              }}>{uiText(confirm === 'discard' ? 'Discard' : confirm === 'run' ? 'Run now' : 'Delete')}</button>
            </div>
          </div>
        )}
        <footer>
          {activeJob && <><button type="button" className="danger" disabled={busy} onClick={() => setConfirm('delete')}>{uiText('Delete')}</button><button type="button" disabled={busy} onClick={() => setConfirm('run')}>{uiText('Run now')}</button></>}
          {activeMission && <button type="button" className="danger" disabled={busy} onClick={() => setConfirm('delete')}>{uiText('Delete')}</button>}
          <span style={{ flex: 1 }} />
          <button type="button" disabled={busy} onClick={requestClose}>{uiText('Cancel')}</button>
          <button type="button" className="primary" disabled={!canSubmit} onClick={() => void save()}><Icon name={busy ? 'loading' : 'check'} />{uiText(isEditing ? 'Save changes' : 'Create')}</button>
        </footer>
      </section>
    </div>
  )
  return inline ? body : createPortal(body, document.body)
}
