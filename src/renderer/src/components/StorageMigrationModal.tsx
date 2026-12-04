import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChannelStorageInfo } from '../../../shared/channels'
import type { CloudHost } from '../../../shared/remote'
import {
  STORAGE_MIGRATION_EVENT,
  type MigrationEntityKind,
  type MigrationStage,
  type StorageLocationSummary,
  type StorageMigrationPlan,
  type StorageMigrationProgress,
} from '../../../shared/storage-migration'
import type { EmployeeKind, StoredSession } from '../../../shared/types'
import { attachmentSize } from '../../../shared/message-attachments'
import { api } from '../api'
import { emitAmbientFeedback } from '../chat/ambientFeedback'
import { translate as uiText, useI18n } from '../i18n'
import { reportHubActivities, type HubLiveActivity } from '../navigation/hubActivityStore'
import { Icon } from './Icon'
import { MessageWorkspace } from './MessageWorkspace'
import { StorageHostBadge } from './StorageHostBadge'
import {
  StorageLocationPicker,
  type StorageLocationValidation,
  type StorageLocationValue,
} from './StorageLocationPicker'
import { useBeforeUnloadGuard } from './useBeforeUnloadGuard'
import { useCatalog } from './useCatalog'
import '../styles/storage-migration.css'

export const OPEN_STORAGE_MIGRATION_EVENT = 'aexus:open-storage-migration'
export const CHANNEL_MEDIA_INVALIDATE_EVENT = 'aexus:channel-media-invalidate'

const MIGRATION_HUB_SOURCE = 'storage-migrations'
const LARGE_MIGRATION_BYTES = 100 * 1024 * 1024 // 100 MiB
const LARGE_MIGRATION_FILES = 500

// --- Module-level live migration tracker (survives modal close / "Run in background") ---
const trackedJobs = new Map<string, StorageMigrationProgress>()
const notifiedTerminalJobs = new Set<string>()
const jobListeners = new Set<() => void>()

function notifyJobListeners() {
  for (const listener of jobListeners) listener()
}

function migrationDomain(kind: MigrationEntityKind): 'bots' | 'news' {
  return kind === 'channel' || kind === 'bot-channel' ? 'news' : 'bots'
}

export function migrationStageLabel(stage: MigrationStage): string {
  switch (stage) {
    case 'queued':
    case 'preflight':
    case 'quiescing':
      return uiText('Checking target host & permissions')
    case 'scanning':
      return uiText('Scanning files & media')
    case 'transferring':
      return uiText('Transferring files')
    case 'verifying':
      return uiText('Verifying checksums')
    case 'switching':
    case 'cleaning':
      return uiText('Switching storage pointer')
    case 'completed':
      return uiText('Migration complete')
    case 'cancelled':
      return uiText('Migration cancelled')
    case 'failed':
    case 'interrupted':
      return uiText('Migration failed')
  }
}

function computeProgressPercent(job: StorageMigrationProgress): number | null {
  if (job.stage === 'completed') return 100
  if (job.bytesTotal > 0) {
    return Math.max(0, Math.min(99, Math.round((job.bytesDone / job.bytesTotal) * 100)))
  }
  if (job.filesTotal > 0) {
    return Math.max(0, Math.min(99, Math.round((job.filesDone / job.filesTotal) * 100)))
  }
  return null
}

function syncHubActivities() {
  const active: HubLiveActivity[] = []
  for (const job of trackedJobs.values()) {
    if (job.status !== 'running') continue
    const pct = computeProgressPercent(job)
    const stageText = migrationStageLabel(job.stage)
    active.push({
      id: `migration:${job.jobId}`,
      domain: migrationDomain(job.entityKind),
      title: uiText('Migrating {0}', [job.entityName]),
      subtitle: pct !== null ? `${pct}% · ${stageText}` : stageText,
      status: 'running',
      updatedAt: job.updatedAt || Date.now(),
    })
  }
  reportHubActivities(MIGRATION_HUB_SOURCE, active)
}

function recordMigrationProgress(progress: StorageMigrationProgress, emitToast = true) {
  if (!progress?.jobId) return
  trackedJobs.set(progress.jobId, progress)
  syncHubActivities()
  notifyJobListeners()

  if (progress.status !== 'running' && !notifiedTerminalJobs.has(progress.jobId)) {
    notifiedTerminalJobs.add(progress.jobId)
    if (progress.status === 'completed') {
      if (progress.entityKind === 'channel' || progress.entityKind === 'bot-channel') {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent(CHANNEL_MEDIA_INVALIDATE_EVENT, {
              detail: { entityKind: progress.entityKind, entityId: progress.entityId },
            }),
          )
        }
      }
      if (emitToast) {
        emitAmbientFeedback({
          source: 'conversation',
          tone: 'success',
          icon: 'pass-filled',
          label: uiText('Migrated {0} to {1}', [
            progress.entityName,
            progress.to.kind === 'remote'
              ? progress.to.hostName || progress.to.hostId || uiText('Cloud host')
              : uiText('This device'),
          ]),
          durationMs: 4800,
        })
      }
    } else if (emitToast && (progress.status === 'failed' || progress.status === 'interrupted')) {
      emitAmbientFeedback({
        source: 'error',
        tone: 'error',
        icon: 'warning',
        label: uiText('Migration failed for {0}', [progress.entityName]),
        durationMs: 6000,
      })
    }
  }
}

export function getActiveMigrationForEntity(
  entityKind: MigrationEntityKind,
  entityId: string,
): StorageMigrationProgress | undefined {
  let latest: StorageMigrationProgress | undefined
  for (const job of trackedJobs.values()) {
    if (job.entityKind === entityKind && job.entityId === entityId && job.status === 'running') {
      if (!latest || job.updatedAt > latest.updatedAt) latest = job
    }
  }
  return latest
}

export function openBackgroundMigrationModal(jobId: string) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_STORAGE_MIGRATION_EVENT, { detail: { jobId } }))
  }
}

function commandNamesFor(entityKind: MigrationEntityKind): { migrate: string; status: string } {
  if (entityKind === 'employee') return { migrate: 'card.migrate', status: 'card.migrate-status' }
  if (entityKind === 'channel') return { migrate: 'channel.migrate', status: 'channel.migrate-status' }
  return { migrate: 'chat.migrate', status: 'chat.migrate-status' }
}

const normalizePath = (value?: string) => (value ?? '').trim().replace(/[\\/]+$/, '')

function formatDuration(startedAt: number, finishedAt?: number): string {
  const sec = Math.max(0, Math.round(((finishedAt ?? Date.now()) - startedAt) / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return `${min}m ${rem}s`
}

const STEPPER_STAGES = [
  { id: 'preflight', label: 'Checking target host & permissions', matches: ['queued', 'preflight', 'quiescing'] },
  { id: 'scanning', label: 'Scanning files & media', matches: ['scanning'] },
  { id: 'transferring', label: 'Transferring files', matches: ['transferring'] },
  { id: 'verifying', label: 'Verifying checksums', matches: ['verifying'] },
  { id: 'switching', label: 'Switching storage pointer', matches: ['switching', 'cleaning', 'completed'] },
] as const

function stepperIndexFor(stage: MigrationStage): number {
  const idx = STEPPER_STAGES.findIndex((s) => (s.matches as readonly string[]).includes(stage))
  return idx >= 0 ? idx : 0
}

export type StorageMigrationModalProps = {
  entityKind: MigrationEntityKind
  entityId: string
  entityName: string
  current: StorageLocationSummary
  employee?: StoredSession
  expectedRevision?: number
  /** Optional busy guard (e.g. active employee turn) preventing migration start. */
  busyReason?: string
  /** Optional initial running jobId when reopening from GlobalActivityPill. */
  initialJobId?: string
  onClose: () => void
  onMigrated?: (progress: StorageMigrationProgress) => void
}

export function StorageMigrationModal({
  entityKind,
  entityId,
  entityName,
  current,
  employee,
  expectedRevision,
  busyReason,
  initialJobId,
  onClose,
  onMigrated,
}: StorageMigrationModalProps) {
  const { language } = useI18n()

  const { value: hosts, ready: hostsReady } = useCatalog<CloudHost>(
    'host.list',
    true,
    (event) => event.channel === 'store:changed' || event.channel === 'hosts:changed',
  )

  const existingRunning = initialJobId
    ? trackedJobs.get(initialJobId)
    : getActiveMigrationForEntity(entityKind, entityId)

  const [job, setJob] = useState<StorageMigrationProgress | null>(existingRunning ?? null)
  const [resolvedCurrent, setResolvedCurrent] = useState<StorageLocationSummary>(current)
  const [channelInfoStats, setChannelInfoStats] = useState<{
    postCount?: number
    mediaCount?: number
    fileCount?: number
    totalBytes?: number
  } | null>(null)

  // Default target flips location when possible (Local -> first Cloud Host; Cloud -> Local) so one click makes sense.
  const [target, setTarget] = useState<StorageLocationValue>(() => {
    const isSecretary = entityKind === 'employee' && employee?.managementRole === 'secretary'
    const preferRemote = current.kind === 'local' && !isSecretary
    return {
      location: preferRemote ? 'remote' : 'local',
      hostId: preferRemote ? undefined : undefined,
      directory: undefined,
      folderMode: 'auto',
      folderName: '',
      executionKind:
        entityKind === 'employee'
          ? employee?.engine === 'codex' || employee?.engine === 'claude'
            ? 'cloud-native-worker'
            : 'worker'
          : undefined,
    }
  })

  const [validation, setValidation] = useState<StorageLocationValidation>({
    valid: false,
    previewPath: '',
    slug: '',
    error: '',
    engineCheckState: 'ready',
    engineCheckMessage: '',
  })
  const [keepSource, setKeepSource] = useState(false)
  const [preserveContext, setPreserveContext] = useState(true)
  const [plan, setPlan] = useState<StorageMigrationPlan | null>(null)
  const [planLoading, setPlanLoading] = useState(false)
  const [planError, setPlanError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  const requestIdRef = useRef({ signature: '', id: crypto.randomUUID() })
  const notifiedCompletedRef = useRef(false)
  const onMigratedRef = useRef(onMigrated)
  onMigratedRef.current = onMigrated

  // Hydrate missing hostName / directory for current storage card.
  useEffect(() => {
    const matchedHost = current.hostId ? hosts.find((h) => h.id === current.hostId) : undefined
    setResolvedCurrent((prev) => ({
      ...prev,
      ...current,
      directory: current.directory || prev.directory,
      hostName: current.hostName || matchedHost?.name || prev.hostName,
      os: current.os || matchedHost?.os || prev.os,
    }))
  }, [current, hosts])

  // Load initial storage footprint for News Channels or Groups/Bot Channels when opening Configure view.
  useEffect(() => {
    if (job) return
    let alive = true
    if (entityKind === 'channel') {
      void api
        .call<ChannelStorageInfo>('channel.storage-info', { id: entityId })
        .then((info) => {
          if (!alive || !info) return
          if (info.storage) {
            setResolvedCurrent((prev) => ({
              ...prev,
              kind: info.storage.kind,
              hostId: info.storage.hostId,
              hostName: info.storage.hostName || prev.hostName,
              directory: info.storage.directory || prev.directory,
              managed: info.storage.managed ?? prev.managed,
            }))
          }
          if (info.activeMigration && info.activeMigration.status === 'running') {
            recordMigrationProgress(info.activeMigration)
            setJob(info.activeMigration)
          }
          const totalBytes =
            (info.workspaceBytes ?? 0) +
            (info.mediaBytes ?? 0) +
            (info.documentBytes ?? 0) +
            (info.legacyLocalBytes ?? 0)
          const fileCount = (info.workspaceFiles ?? 0) + (info.documentCount ?? 0) + (info.avatarCount ?? 0)
          setChannelInfoStats({
            mediaCount: info.mediaCount,
            fileCount,
            totalBytes,
          })
        })
        .catch(() => {})
    } else if ((entityKind === 'group' || entityKind === 'bot-channel') && !current.directory) {
      void api
        .call<{ root?: string; storage?: { kind: 'local' | 'remote'; hostId?: string; hostName?: string; directory: string } }>(
          'conversation.workspace',
          { conversation: `group:${entityId}` },
        )
        .then((ws) => {
          if (!alive || !ws) return
          setResolvedCurrent((prev) => ({
            ...prev,
            kind: ws.storage?.kind ?? prev.kind,
            hostId: ws.storage?.hostId ?? prev.hostId,
            hostName: ws.storage?.hostName ?? prev.hostName,
            directory: ws.storage?.directory ?? ws.root ?? prev.directory,
          }))
        })
        .catch(() => {})
    }
    return () => {
      alive = false
    }
  }, [entityKind, entityId, current.directory, Boolean(job)])

  // If current is local and no cloud hosts exist at all, default target back to local (re-organize / normalize folder).
  useEffect(() => {
    if (target.location === 'remote' && !target.hostId && hosts.length === 0) {
      // Wait briefly; if user has no cloud hosts, they can still switch to Local or click Manage hosts.
    }
  }, [target.location, target.hostId, hosts.length])

  const buildMigratePayload = useCallback(
    (opts: { dryRun?: boolean; wait?: boolean; clientRequestId?: string }) => {
      const targetHostId = target.location === 'remote' ? (target.hostId ?? '') : null
      const selectedTargetHost = target.location === 'remote' && target.hostId ? hosts.find((h) => h.id === target.hostId) : undefined
      const omitDefaultRemoteDir =
        target.location === 'remote' &&
        target.folderMode !== 'bind' &&
        Boolean(selectedTargetHost?.defaultDirectory) &&
        normalizePath(target.directory) === normalizePath(selectedTargetHost?.defaultDirectory)
      const effectiveTargetDir = omitDefaultRemoteDir ? undefined : target.directory?.trim() || undefined
      const customFolder = target.folderMode === 'custom' ? (target.folderName ?? '').trim() : undefined
      if (entityKind === 'employee') {
        const execKind: EmployeeKind =
          target.location === 'remote' ? (target.executionKind ?? 'cloud-native-worker') : 'worker'
        return {
          id: entityId,
          hostId: targetHostId,
          kind: execKind,
          directoryMode: target.folderMode === 'bind' ? 'bind' : 'default',
          ...(target.location === 'remote' && effectiveTargetDir ? { remoteDir: effectiveTargetDir } : {}),
          ...(target.location === 'local' && target.folderMode === 'bind' && target.directory?.trim()
            ? { cwd: target.directory.trim() }
            : {}),
          ...(customFolder ? { folderName: customFolder } : {}),
          keepSource,
          preserveContext,
          ...(opts.dryRun ? { dryRun: true } : {}),
          ...(opts.wait !== undefined ? { wait: opts.wait } : {}),
          ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
        }
      }
      if (entityKind === 'channel') {
        return {
          id: entityId,
          hostId: targetHostId,
          mode: target.folderMode === 'bind' ? 'bind' : 'create',
          ...(effectiveTargetDir ? { directory: effectiveTargetDir } : {}),
          ...(customFolder ? { folderName: customFolder } : {}),
          keepSource,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          ...(opts.dryRun ? { dryRun: true } : {}),
          ...(opts.wait !== undefined ? { wait: opts.wait } : {}),
          ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
        }
      }
      return {
        id: entityId,
        hostId: targetHostId,
        mode: target.folderMode === 'bind' ? 'bind' : 'create',
        ...(effectiveTargetDir ? { storageDir: effectiveTargetDir } : {}),
        ...(customFolder ? { folderName: customFolder } : {}),
        keepSource,
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(opts.dryRun ? { dryRun: true } : {}),
        ...(opts.wait !== undefined ? { wait: opts.wait } : {}),
        ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
      }
    },
    [entityKind, entityId, target, hosts, keepSource, preserveContext, expectedRevision],
  )

  const sameAsCurrent = useMemo(() => {
    const sameHost =
      target.location === resolvedCurrent.kind &&
      (target.location === 'local' || (target.hostId ?? '') === (resolvedCurrent.hostId ?? ''))
    const sameExec =
      entityKind !== 'employee' ||
      target.location === 'local' ||
      (target.executionKind ?? 'cloud-native-worker') === (resolvedCurrent.executionKind ?? 'worker')
    const sameDir =
      Boolean(validation.previewPath) &&
      Boolean(resolvedCurrent.directory) &&
      normalizePath(validation.previewPath) === normalizePath(resolvedCurrent.directory)
    return sameHost && sameExec && sameDir
  }, [target.location, target.hostId, target.executionKind, resolvedCurrent, entityKind, validation.previewPath])

  // Debounced dry-run preflight estimate when configuration is valid.
  useEffect(() => {
    if (job) return
    if (!validation.valid || sameAsCurrent) {
      setPlan(null)
      setPlanError('')
      setPlanLoading(false)
      return
    }
    let alive = true
    setPlanLoading(true)
    setPlanError('')
    const timer = setTimeout(() => {
      const { migrate } = commandNamesFor(entityKind)
      void api
        .call<StorageMigrationPlan>(migrate, buildMigratePayload({ dryRun: true }))
        .then((nextPlan) => {
          if (!alive) return
          if (nextPlan && typeof nextPlan === 'object') {
            setPlan(nextPlan)
            if (nextPlan.from?.directory) {
              setResolvedCurrent((prev) => ({ ...prev, ...nextPlan.from }))
            }
          }
          setPlanError('')
        })
        .catch((cause) => {
          if (!alive) return
          setPlan(null)
          setPlanError((cause as Error).message)
        })
        .finally(() => {
          if (alive) setPlanLoading(false)
        })
    }, 260)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [job, validation.valid, sameAsCurrent, entityKind, buildMigratePayload])

  // Subscribe to live `storage:migration` progress updates + reconnect/poll safety net.
  useEffect(() => {
    if (!job?.jobId) return
    const activeJobId = job.jobId
    const syncFromStore = () => {
      const latest = trackedJobs.get(activeJobId)
      if (latest) setJob(latest)
    }
    jobListeners.add(syncFromStore)

    const { status: statusCmd } = commandNamesFor(job.entityKind)
    const pollOnce = () => {
      void api
        .call<StorageMigrationProgress | { job?: StorageMigrationProgress }>(statusCmd, { jobId: activeJobId })
        .then((res) => {
          const next = res && 'job' in res && res.job ? res.job : (res as StorageMigrationProgress | undefined)
          if (next?.jobId) recordMigrationProgress(next, false)
        })
        .catch(() => {})
    }

    const off = api.onEvent((event) => {
      if (event.channel === STORAGE_MIGRATION_EVENT && event.payload?.jobId === activeJobId) {
        recordMigrationProgress(event.payload as StorageMigrationProgress, false)
      } else if (event.channel === 'client:connected') {
        pollOnce()
      }
    })

    let pollTimer: ReturnType<typeof setInterval> | undefined
    if (job.status === 'running') {
      pollTimer = setInterval(pollOnce, 1500)
    }
    return () => {
      jobListeners.delete(syncFromStore)
      off()
      if (pollTimer) clearInterval(pollTimer)
    }
  }, [job?.jobId, job?.entityKind, job?.status])

  // Notify caller once when job reaches completed.
  useEffect(() => {
    if (job?.status === 'completed' && !notifiedCompletedRef.current) {
      notifiedCompletedRef.current = true
      onMigratedRef.current?.(job)
    }
  }, [job])

  const isRunning = job?.status === 'running'
  useBeforeUnloadGuard(() => isRunning || submitting)

  const startMigration = async () => {
    if (submitting || isRunning || !validation.valid || sameAsCurrent || busyReason) return
    setSubmitting(true)
    setSubmitError('')
    notifiedCompletedRef.current = false
    try {
      const { migrate } = commandNamesFor(entityKind)
      const basePayload = buildMigratePayload({ wait: false })
      const signature = JSON.stringify(basePayload)
      if (requestIdRef.current.signature !== signature) {
        requestIdRef.current = { signature, id: crypto.randomUUID() }
      }
      const res = await api.call<StorageMigrationProgress | { job: StorageMigrationProgress }>(migrate, {
        ...basePayload,
        clientRequestId: requestIdRef.current.id,
      })
      const started = res && 'job' in res && res.job ? res.job : (res as StorageMigrationProgress)
      if (started?.jobId) {
        recordMigrationProgress(started, false)
        setJob(started)
      }
    } catch (cause) {
      setSubmitError((cause as Error).message)
    } finally {
      setSubmitting(false)
    }
  }

  const cancelMigration = async () => {
    if (!job || cancelling) return
    setCancelling(true)
    setSubmitError('')
    try {
      const { status: statusCmd } = commandNamesFor(job.entityKind)
      const res = await api.call<StorageMigrationProgress | { job?: StorageMigrationProgress }>(statusCmd, {
        jobId: job.jobId,
        cancel: true,
      })
      const updated = res && 'job' in res && res.job ? res.job : (res as StorageMigrationProgress | undefined)
      if (updated?.jobId) {
        recordMigrationProgress(updated, false)
        setJob(updated)
      }
      setConfirmCancel(false)
    } catch (cause) {
      setSubmitError((cause as Error).message)
    } finally {
      setCancelling(false)
    }
  }

  const modalTitle = uiText(
    entityKind === 'employee'
      ? 'Migrate employee'
      : entityKind === 'group'
        ? 'Migrate group'
        : 'Migrate channel',
  )

  const estimatedBytes = plan?.estimatedBytes ?? channelInfoStats?.totalBytes
  const estimatedFiles = plan?.estimatedFiles ?? channelInfoStats?.fileCount
  const postCount = plan?.postCount ?? channelInfoStats?.postCount
  const mediaCount = plan?.mediaCount ?? channelInfoStats?.mediaCount
  const isCrossHost = target.location !== resolvedCurrent.kind || (target.hostId ?? '') !== (resolvedCurrent.hostId ?? '')
  const isHeavy =
    isCrossHost ||
    (estimatedBytes ?? 0) >= LARGE_MIGRATION_BYTES ||
    (estimatedFiles ?? 0) >= LARGE_MIGRATION_FILES

  const footprintLabel = useMemo(() => {
    if (planLoading) return uiText('Calculating storage size…')
    if (entityKind === 'channel' && (postCount !== undefined || mediaCount !== undefined)) {
      return uiText('{0} posts · {1} media · {2}', [
        postCount ?? 0,
        mediaCount ?? 0,
        attachmentSize(estimatedBytes ?? 0),
      ])
    }
    if (estimatedFiles !== undefined || estimatedBytes !== undefined) {
      return uiText('{0} files · {1}', [estimatedFiles ?? 0, attachmentSize(estimatedBytes ?? 0)])
    }
    return undefined
  }, [planLoading, entityKind, postCount, mediaCount, estimatedFiles, estimatedBytes, language])

  const noCloudHosts = hostsReady && hosts.length === 0 && target.location === 'remote'
  const progressPct = job ? computeProgressPercent(job) : null
  const currentStepIdx = job ? stepperIndexFor(job.stage) : 0
  const startDisabled =
    submitting ||
    noCloudHosts ||
    !validation.valid ||
    sameAsCurrent ||
    Boolean(busyReason) ||
    Boolean(planError)

  const footer = !job ? (
    <div className="storage-migration-footer-actions">
      <button type="button" disabled={submitting} onClick={onClose}>
        {uiText('Cancel')}
      </button>
      <button
        type="button"
        className="primary"
        data-storage-migration-start="true"
        disabled={startDisabled}
        onClick={() => void startMigration()}
      >
        <Icon name={submitting ? 'loading' : 'arrow-swap'} />
        <span>{uiText(submitting ? 'Migrating…' : 'Start migration')}</span>
      </button>
    </div>
  ) : job.status === 'running' ? (
    <div className="storage-migration-footer-actions">
      <button
        type="button"
        className="storage-migration-footer-spacer"
        data-storage-migration-background="true"
        onClick={onClose}
      >
        <Icon name="arrow-up-right" />
        <span>{uiText('Run in background')}</span>
      </button>
      <button
        type="button"
        className="danger"
        disabled={cancelling || confirmCancel}
        onClick={() => setConfirmCancel(true)}
      >
        {uiText('Cancel migration')}
      </button>
    </div>
  ) : job.status === 'completed' ? (
    <div className="storage-migration-footer-actions">
      <button type="button" className="primary" onClick={onClose}>
        {uiText('Done')}
      </button>
    </div>
  ) : (
    <div className="storage-migration-footer-actions">
      <button type="button" onClick={onClose}>
        {uiText('Close')}
      </button>
      <button
        type="button"
        className="primary"
        onClick={() => {
          setJob(null)
          setSubmitError('')
          setConfirmCancel(false)
        }}
      >
        <Icon name="refresh" />
        <span>{uiText('Retry migration')}</span>
      </button>
    </div>
  )

  return (
    <MessageWorkspace
      className="storage-migration-modal"
      size="md"
      title={modalTitle}
      subtitle={entityName}
      icon="arrow-swap"
      label={modalTitle}
      closeLabel={uiText('Close')}
      busy={isRunning || submitting}
      onClose={onClose}
      footer={footer}
    >
      <div className="storage-migration-body" data-migration-phase={job ? job.status : 'configure'}>
        {/* 1. Configure & Preflight State */}
        {!job && (
          <>
            <section className="storage-migration-source" aria-label={uiText('Current storage')}>
              <div className="storage-migration-source-head">
                <span className="storage-migration-eyebrow">{uiText('Current storage')}</span>
                {footprintLabel && (
                  <span className="storage-migration-stats" data-migration-footprint="true">
                    <Icon name={planLoading ? 'loading' : 'package'} />
                    <span>{footprintLabel}</span>
                  </span>
                )}
              </div>
              <div className="storage-migration-source-row">
                <strong>{entityName}</strong>
                <StorageHostBadge
                  location={resolvedCurrent.kind}
                  hostName={resolvedCurrent.hostName}
                  hostId={resolvedCurrent.hostId}
                  os={resolvedCurrent.os}
                  executionKind={resolvedCurrent.executionKind}
                  path={resolvedCurrent.directory}
                />
              </div>
              {resolvedCurrent.directory && (
                <code className="storage-summary-path" title={resolvedCurrent.directory}>
                  {resolvedCurrent.directory}
                </code>
              )}
            </section>

            {noCloudHosts ? (
              <section className="storage-summary-card storage-migration-empty-hosts" aria-label={uiText('Target storage')}>
                <div className="directory-mode-options" role="group" aria-label={uiText('Target storage')}>
                  <button
                    type="button"
                    aria-pressed={false}
                    onClick={() => {
                      setTarget((prev) => ({ ...prev, location: 'local', hostId: undefined, directory: undefined }))
                      setSubmitError('')
                    }}
                  >
                    <Icon name="device-desktop" />
                    {uiText('This device')}
                  </button>
                  <button type="button" aria-pressed={true} className="selected">
                    <Icon name="server" />
                    {uiText('Cloud host')}
                  </button>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 8, padding: '8px 4px 4px' }}>
                  <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                    <Icon name="server" />
                    {uiText('No cloud hosts configured yet')}
                  </strong>
                  <p style={{ margin: 0, fontSize: 12, color: 'var(--fg-dim)', lineHeight: 1.55 }}>
                    {uiText('Add a cloud host in Library to migrate workspaces to a remote server, or switch target storage to this device.')}
                  </p>
                  <button
                    type="button"
                    className="btn primary"
                    style={{ marginTop: 4 }}
                    onClick={() => {
                      onClose()
                      void api.call('view.open', { kind: 'library', librarySection: 'hosts' })
                    }}
                  >
                    <Icon name="add" />
                    <span>{uiText('Add Cloud Host')}</span>
                  </button>
                </div>
              </section>
            ) : (
              <StorageLocationPicker
                entityKind={entityKind}
                entityId={entityId}
                entityName={entityName}
                value={target}
                onChange={(next) => {
                  setTarget(next)
                  setSubmitError('')
                }}
                engine={employee?.engine}
                managementRole={employee?.managementRole}
                disabled={submitting}
                onValidationChange={setValidation}
              />
            )}

            <div className="storage-migration-options">
              {entityKind === 'employee' && (
                <label className="storage-migration-checkbox">
                  <input
                    type="checkbox"
                    checked={preserveContext}
                    disabled={submitting}
                    onChange={(event) => setPreserveContext(event.target.checked)}
                  />
                  <span>
                    <strong>{uiText('Carry over conversation memory (Portable Context)')}</strong>
                    <small>
                      {uiText('Packages recent conversation context for seamless Turn-1 handoff on the target host.')}
                    </small>
                  </span>
                </label>
              )}
              <label className="storage-migration-checkbox">
                <input
                  type="checkbox"
                  checked={keepSource}
                  disabled={submitting}
                  onChange={(event) => setKeepSource(event.target.checked)}
                />
                <span>
                  <strong>{uiText('Keep a backup copy in the old folder')}</strong>
                  <small>
                    {uiText(
                      'When unchecked, verified old files are reclaimed automatically after the atomic switch completes.',
                    )}
                  </small>
                </span>
              </label>
            </div>

            <div className={`storage-migration-notice${isHeavy ? ' is-heavy' : ''}`} role="note">
              {isHeavy && (
                <div className="storage-migration-notice-row is-warn">
                  <Icon name="clock" />
                  <div>
                    <strong>{uiText('Migration notice')}</strong>
                    <p>
                      {uiText(
                        'Large cross-host migrations may take several minutes. Keep Aexus Bot running until the transfer finishes.',
                      )}
                    </p>
                  </div>
                </div>
              )}
              <div className="storage-migration-notice-row is-safe">
                <Icon name="shield" />
                <div>
                  <strong>{uiText('Safe atomic switch')}</strong>
                  <p>
                    {uiText(
                      'Preserves ID, schedules, memberships and history. Atomic switch with automatic rollback on failure.',
                    )}
                  </p>
                </div>
              </div>
              {plan?.warning && (
                <div className="storage-migration-notice-row is-warn">
                  <Icon name="warning" />
                  <div>
                    <p>{uiText(plan.warning)}</p>
                  </div>
                </div>
              )}
            </div>

            {busyReason && (
              <p className="storage-picker-note is-warning" role="alert">
                <Icon name="warning" />
                <span>{uiText(busyReason)}</span>
              </p>
            )}
            {sameAsCurrent && validation.valid && (
              <p className="storage-picker-note is-warning" role="status">
                <Icon name="info" />
                <span>{uiText('Target host and folder are identical to current storage.')}</span>
              </p>
            )}
            {!noCloudHosts && (planError || submitError) && (
              <p className="storage-picker-note is-error" role="alert">
                <Icon name="warning" />
                <span>{uiText(submitError || planError)}</span>
              </p>
            )}
          </>
        )}

        {/* 2. Live Progress / Completed / Failed Route Header */}
        {job && (
          <div className="storage-migration-route" aria-label={uiText('Migration route')}>
            <div className="storage-migration-endpoint">
              <small>{uiText('Current storage')}</small>
              <StorageHostBadge
                location={job.from.kind}
                hostName={job.from.hostName}
                hostId={job.from.hostId}
                os={job.from.os}
                executionKind={job.from.executionKind}
                path={job.from.directory}
                compact
              />
              <code title={job.from.directory}>{job.from.directory}</code>
            </div>
            <span
              className={`storage-migration-arrow${job.status === 'running' ? ' is-active' : ''}`}
              aria-hidden="true"
            >
              <Icon name="arrow-right" />
            </span>
            <div className="storage-migration-endpoint">
              <small>{uiText('Target storage')}</small>
              <StorageHostBadge
                location={job.to.kind}
                hostName={job.to.hostName}
                hostId={job.to.hostId}
                os={job.to.os}
                executionKind={job.to.executionKind}
                path={job.to.directory}
                compact
              />
              <code title={job.to.directory}>{job.to.directory}</code>
            </div>
          </div>
        )}

        {/* 2a. Running Progress Panel */}
        {job && job.status === 'running' && (
          <>
            <div className="storage-migration-progress-card" role="status" aria-live="polite">
              <div className="storage-migration-progress-head">
                <strong>{migrationStageLabel(job.stage)}</strong>
                <span className="storage-migration-percent">
                  {progressPct !== null ? `${progressPct}%` : uiText('Working…')}
                </span>
              </div>
              <div
                className="storage-migration-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPct ?? undefined}
                aria-label={migrationStageLabel(job.stage)}
              >
                <div
                  className={`storage-migration-bar-fill${progressPct === null ? ' is-indeterminate' : ''}`}
                  style={progressPct !== null ? { width: `${progressPct}%` } : undefined}
                />
              </div>
              <div className="storage-migration-metrics">
                <span>
                  {uiText('{0} / {1} files · {2} / {3}', [
                    job.filesDone,
                    job.filesTotal,
                    attachmentSize(job.bytesDone),
                    attachmentSize(job.bytesTotal),
                  ])}
                </span>
                <span>
                  {job.speedBytesPerSec && job.speedBytesPerSec > 0
                    ? `${attachmentSize(job.speedBytesPerSec)}/s · ${formatDuration(job.startedAt)}`
                    : formatDuration(job.startedAt)}
                </span>
              </div>
              {job.currentFile && (
                <p className="storage-migration-current-file" title={job.currentFile}>
                  {job.currentFile}
                </p>
              )}
            </div>

            <ol className="storage-migration-stepper" aria-label={uiText('Migration stages')}>
              {STEPPER_STAGES.map((step, index) => {
                const state = index < currentStepIdx ? 'done' : index === currentStepIdx ? 'active' : 'pending'
                return (
                  <li key={step.id} className="storage-migration-step" data-state={state}>
                    <Icon
                      name={state === 'done' ? 'pass-filled' : state === 'active' ? 'loading' : 'circle-outline'}
                    />
                    <span>{uiText(step.label)}</span>
                  </li>
                )
              })}
            </ol>

            {confirmCancel && (
              <div className="storage-migration-confirm-cancel" role="alert">
                <p>{uiText('Cancel this migration? Target staging files will be rolled back safely.')}</p>
                <div>
                  <button type="button" disabled={cancelling} onClick={() => setConfirmCancel(false)}>
                    {uiText('Keep migrating')}
                  </button>
                  <button type="button" className="danger" disabled={cancelling} onClick={() => void cancelMigration()}>
                    {uiText(cancelling ? 'Cancelling…' : 'Confirm cancel')}
                  </button>
                </div>
              </div>
            )}

            {submitError && (
              <p className="storage-picker-note is-error" role="alert">
                <Icon name="warning" />
                <span>{uiText(submitError)}</span>
              </p>
            )}
          </>
        )}

        {/* 2b. Completed Result */}
        {job && job.status === 'completed' && (
          <div className="storage-migration-result is-success" role="status">
            <div className="storage-migration-result-head">
              <Icon name="pass-filled" />
              <strong>{uiText('Migration complete')}</strong>
            </div>
            <p>
              {uiText('{0} files · {1} transferred in {2}.', [
                job.filesTotal || job.filesDone,
                attachmentSize(job.bytesTotal || job.bytesDone),
                formatDuration(job.startedAt, job.completedAt),
              ])}
              {typeof job.reclaimedSourceBytes === 'number' && job.reclaimedSourceBytes > 0
                ? ' ' + uiText('Freed {0} from old storage.', [attachmentSize(job.reclaimedSourceBytes)])
                : ''}
            </p>
            <code className="storage-summary-path" title={job.to.directory}>
              {job.to.directory}
            </code>
            {job.warning && (
              <p className="storage-picker-note is-warning">
                <Icon name="warning" />
                <span>{uiText(job.warning)}</span>
              </p>
            )}
          </div>
        )}

        {/* 2c. Failed / Cancelled / Interrupted Result */}
        {job && ['failed', 'cancelled', 'interrupted'].includes(job.status) && (
          <div className="storage-migration-result is-error" role="alert">
            <div className="storage-migration-result-head">
              <Icon name="warning" />
              <strong>{uiText(job.status === 'cancelled' ? 'Migration cancelled' : 'Migration failed')}</strong>
            </div>
            {job.error && <p>{uiText(job.error)}</p>}
            {job.rolledBack !== false && (
              <span className="storage-migration-rollback-pill">
                <Icon name="shield" />
                <span>
                  {uiText('Rolled back safely — original data on {0} is untouched.', [
                    job.from.kind === 'remote'
                      ? job.from.hostName || job.from.hostId || uiText('Cloud host')
                      : uiText('This device'),
                  ])}
                </span>
              </span>
            )}
          </div>
        )}
      </div>
    </MessageWorkspace>
  )
}

/**
 * Mounted once inside App.tsx to track `storage:migration` events globally, drive GlobalActivityPill
 * when a user minimizes a migration to the background, and reopen the modal when clicked.
 */
export function GlobalStorageMigrationMonitor({ onMigrated }: { onMigrated?: () => void }) {
  const [reopenedJobId, setReopenedJobId] = useState<string | null>(null)
  const onMigratedRef = useRef(onMigrated)
  onMigratedRef.current = onMigrated

  useEffect(() => {
    const off = api.onEvent((event) => {
      if (event.channel !== STORAGE_MIGRATION_EVENT || !event.payload?.jobId) return
      const payload = event.payload as StorageMigrationProgress
      const prevStatus = trackedJobs.get(payload.jobId)?.status
      recordMigrationProgress(payload, true)
      if (payload.status === 'completed' && prevStatus !== 'completed') {
        onMigratedRef.current?.()
      }
    })
    const onOpenRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ jobId?: string }>).detail
      if (detail?.jobId && trackedJobs.has(detail.jobId)) {
        setReopenedJobId(detail.jobId)
      }
    }
    window.addEventListener(OPEN_STORAGE_MIGRATION_EVENT, onOpenRequest)
    return () => {
      off()
      window.removeEventListener(OPEN_STORAGE_MIGRATION_EVENT, onOpenRequest)
    }
  }, [])

  const reopenedJob = reopenedJobId ? trackedJobs.get(reopenedJobId) : undefined
  if (!reopenedJob) return null

  return (
    <StorageMigrationModal
      entityKind={reopenedJob.entityKind}
      entityId={reopenedJob.entityId}
      entityName={reopenedJob.entityName}
      current={reopenedJob.from}
      initialJobId={reopenedJob.jobId}
      onClose={() => setReopenedJobId(null)}
      onMigrated={() => onMigratedRef.current?.()}
    />
  )
}
