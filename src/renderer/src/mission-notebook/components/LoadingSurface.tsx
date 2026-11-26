import { mt, useI18n } from '../i18nCatalog';

/** Reserve content space while optional UI code loads; navigation stays usable. */
export function LoadingSurface({ label, compact = false }: { label?: string; compact?: boolean }) {
  useI18n();
  return <div className={`loading-surface ${compact ? 'compact' : ''}`} role="status" aria-live="polite" aria-busy="true">
    <span className="loading-surface-label">{label || mt('Opening page…', '正在打开页面…')}</span>
    <div className="loading-surface-line" /><div className="loading-surface-line" /><div className="loading-surface-line short" />
  </div>;
}
