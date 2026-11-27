import '../styles/hub-bridge.css'
import { useEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from 'react'
import {
  hubEntityDomain,
  hubEntitySummaryLabel,
  parseHubEntityUri,
  type HubEntityRef,
} from '../../../shared/hub-entity'
import { interfaceLanguage, useI18n } from '../i18n'
import {
  openHubEntity,
  prefetchHubEntityPreview,
  type OpenHubEntityOptions,
} from '../navigation/hubRouter'
import { clientModSymbol, isPrimaryModEvent } from '../utils/clientPlatform'
import { Icon } from './Icon'

export type ProvenancePillProps = {
  entity?: HubEntityRef
  uri?: string
  label?: string
  origin?: OpenHubEntityOptions['origin']
  defaultMode?: 'peek' | 'jump'
  compact?: boolean
  className?: string
}

export function ProvenancePill({
  entity,
  uri,
  label,
  origin,
  defaultMode = 'peek',
  compact = false,
  className = '',
}: ProvenancePillProps) {
  useI18n()
  const isZh = interfaceLanguage() === 'zh-CN'
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const resolvedRef = useMemo<HubEntityRef | null>(() => {
    if (entity) return entity
    if (uri) return parseHubEntityUri(uri)
    return null
  }, [entity, uri])

  useEffect(
    () => () => {
      if (hoverTimerRef.current) {
        clearTimeout(hoverTimerRef.current)
        hoverTimerRef.current = null
      }
    },
    [resolvedRef],
  )

  if (!resolvedRef) return null

  const domain = hubEntityDomain(resolvedRef)
  const displayLabel = label?.trim() || hubEntitySummaryLabel(resolvedRef, isZh)
  const domainIcon =
    domain === 'bots' ? 'comment-discussion' : domain === 'library' ? 'book' : 'notebook'
  const viewName =
    domain === 'bots'
      ? 'Bots'
      : domain === 'library'
        ? 'Library'
        : 'Mission'
  const modSym = clientModSymbol()
  const tooltip =
    defaultMode === 'peek'
      ? isZh
        ? `单击原位速览 · ${modSym}单击在 ${viewName} 中打开`
        : `Click to Quick Peek · ${modSym}Click to open in ${viewName}`
      : isZh
        ? `在 ${viewName} 中打开：${displayLabel}`
        : `Open in ${viewName}: ${displayLabel}`

  const schedulePrefetch = () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current)
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null
      prefetchHubEntityPreview(resolvedRef)
    }, 120)
  }

  const cancelPrefetch = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    cancelPrefetch()
    const mode = isPrimaryModEvent(event) ? 'jump' : defaultMode
    void openHubEntity(resolvedRef, { mode, origin })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.defaultPrevented) return
    if ((event.key === 'Enter' || event.key === ' ') && isPrimaryModEvent(event)) {
      event.preventDefault()
      event.stopPropagation()
      cancelPrefetch()
      void openHubEntity(resolvedRef, { mode: 'jump', origin })
    }
  }

  return (
    <button
      type="button"
      className={`hub-provenance-pill aexus-provenance-link${compact ? ' is-compact' : ''}${className ? ` ${className}` : ''}`}
      data-source-view={domain}
      data-hub-provenance="true"
      title={tooltip}
      aria-label={displayLabel}
      onPointerEnter={schedulePrefetch}
      onPointerLeave={cancelPrefetch}
      onFocus={schedulePrefetch}
      onBlur={cancelPrefetch}
      onKeyDown={handleKeyDown}
      onClick={handleClick}
    >
      <span className="hub-provenance-pill-icon" aria-hidden="true">
        <Icon name={domainIcon} />
      </span>
      <span className="hub-provenance-pill-label">{displayLabel}</span>
      <span className="hub-provenance-pill-arrow" aria-hidden="true">
        ↗
      </span>
    </button>
  )
}

export default ProvenancePill
