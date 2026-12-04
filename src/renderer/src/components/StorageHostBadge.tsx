import { memo, type ReactNode } from 'react'
import type { CloudHost } from '../../../shared/remote'
import type { EmployeeKind } from '../../../shared/types'
import { interfaceLanguage, translate as uiText, useI18n } from '../i18n'
import { TeamOSIcon } from '../office/TeamOSIcon'
import { Icon } from './Icon'
import '../styles/storage-migration.css'

export type StorageHostBadgeProps = {
  location: 'local' | 'remote'
  hostName?: string
  hostId?: string
  os?: CloudHost['os']
  distribution?: string
  executionKind?: EmployeeKind
  path?: string
  compact?: boolean
  className?: string
}

/** Compact, theme-aware pill displaying whether storage lives on Local Mac or a Cloud Host. */
export const StorageHostBadge = memo(function StorageHostBadge({
  location,
  hostName,
  hostId,
  os,
  distribution,
  executionKind,
  path,
  compact = false,
  className = '',
}: StorageHostBadgeProps) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const remote = location === 'remote'
  const localLabel = isZh ? '本机' : 'This device'
  const cloudLabel = isZh ? '云端' : 'Cloud'
  const label = remote ? hostName || hostId || cloudLabel : localLabel
  const modeLabel = remote && executionKind ? cloudLabel : undefined
  const titleParts = [
    remote ? cloudLabel : localLabel,
    remote ? hostName || hostId : undefined,
    path,
  ].filter(Boolean)

  return (
    <span
      className={`storage-host-badge ${remote ? 'is-remote' : 'is-local'}${compact ? ' is-compact' : ''}${className ? ' ' + className : ''}`}
      data-storage-location={location}
      data-host-id={hostId}
      title={titleParts.join(' · ')}
    >
      {remote && os ? (
        <TeamOSIcon os={os} distribution={distribution} />
      ) : (
        <Icon name={remote ? 'server' : 'device-desktop'} />
      )}
      <span className="storage-host-badge-label">{label}</span>
      {modeLabel && !compact && <em className="storage-host-badge-mode">· {modeLabel}</em>}
    </span>
  )
})

export type StorageSummaryCardProps = {
  title?: string
  location: 'local' | 'remote'
  hostName?: string
  hostId?: string
  os?: CloudHost['os']
  distribution?: string
  executionKind?: EmployeeKind
  directory?: string
  meta?: ReactNode
  canMigrate?: boolean
  migrateDisabled?: boolean
  migrateDisabledReason?: string
  migrateLabel?: string
  onMigrate?: () => void
  className?: string
}

/** Unified read-only storage card with host pill, normalized path, footprint summary, and Migrate CTA. */
export const StorageSummaryCard = memo(function StorageSummaryCard({
  title,
  location,
  hostName,
  hostId,
  os,
  distribution,
  executionKind,
  directory,
  meta,
  canMigrate = true,
  migrateDisabled = false,
  migrateDisabledReason,
  migrateLabel,
  onMigrate,
  className = '',
}: StorageSummaryCardProps) {
  useI18n()
  return (
    <div className={`storage-summary-card${className ? ' ' + className : ''}`} data-storage-summary-card="true">
      <div className="storage-summary-head">
        <span className="storage-summary-title">
          <Icon name={location === 'remote' ? 'server' : 'folder-opened'} />
          <span>{title ?? uiText('Storage location')}</span>
        </span>
        <StorageHostBadge
          location={location}
          hostName={hostName}
          hostId={hostId}
          os={os}
          distribution={distribution}
          executionKind={executionKind}
          path={directory}
        />
      </div>
      {directory && (
        <code className="storage-summary-path" title={directory}>
          {directory}
        </code>
      )}
      {(meta || (canMigrate && onMigrate)) && (
        <div className="storage-summary-foot">
          <span className="storage-summary-meta">{meta}</span>
          {canMigrate && onMigrate && (
            <button
              type="button"
              className="storage-migrate-trigger"
              data-storage-migrate-trigger="true"
              disabled={migrateDisabled}
              title={migrateDisabled && migrateDisabledReason ? migrateDisabledReason : migrateLabel ?? uiText('Migrate storage…')}
              onClick={onMigrate}
            >
              <Icon name="arrow-swap" />
              <span>{migrateLabel ?? uiText('Migrate storage…')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  )
})
