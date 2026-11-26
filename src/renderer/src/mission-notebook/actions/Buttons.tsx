import { AppSelect } from '../components/AppSelect';
import { lazy, Suspense, useEffect, useState, type ComponentProps } from 'react';
import { LoadingSurface } from '../components/LoadingSurface';
import { Play, Settings2 } from 'lucide-react';
import { useWorkspace } from '../store';
import { Modal } from '../ui';
import type { ButtonConfig } from '../../../../shared/mission-notebook/actions/types';
import { missionLocale, mt, useI18n } from '../i18nCatalog';
import { validateActions } from '../../../../shared/mission-notebook/actions/engine';

export { ButtonControl } from './ButtonControl';

const DeferredEditor = lazy(() => import('./ActionEditor').then(module => ({ default: module.ActionEditor })));
const DeferredPreview = lazy(() => import('./ActionEditor').then(module => ({ default: module.ActionPreview })));
function ActionEditor(props: ComponentProps<typeof DeferredEditor>) {
  useI18n();
  return <Suspense fallback={<LoadingSurface compact label={mt('Loading action editor…', '正在加载动作编辑器…')} />}><DeferredEditor {...props} /></Suspense>;
}
function ActionPreview(props: ComponentProps<typeof DeferredPreview>) {
  useI18n();
  return <Suspense fallback={<LoadingSurface compact label={mt('Loading action preview…', '正在加载动作预览…')} />}><DeferredPreview {...props} /></Suspense>;
}
export function ButtonEditor() {
  useI18n();
  const { workspace, modal, setModal, api, retrySave, notify } = useWorkspace();
  const [pendingUploads, setPendingUploads] = useState(0);
  const [config, setConfig] = useState<ButtonConfig | null>(null),
    [ownerId, setOwnerId] = useState(''),
    [contextId, setContextId] = useState(modal?.pageId || ''),
    [preview, setPreview] = useState<any>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const location = { pageId: modal!.pageId!, propertyId: modal?.propertyId, blockId: modal?.blockId };
  useEffect(() => {
    void (async () => {
      try {
        if (!(await retrySave())) return;
        const result = await api('button.get', location);
        setConfig(result.config);
        setOwnerId(result.ownerId);
        if (location.propertyId && result.pageId === result.ownerId)
          setContextId(
            workspace!.pages.find(
              (page) => page.parentId === result.ownerId && !page.templateFor && !page.trashedAt,
            )?.id || '',
          );
      } catch (error) {
        setError(String(error));
      }
    })();
  }, []);
  const source = workspace!.pages.find((page) => page.id === contextId),
    owner = workspace!.pages.find((page) => page.id === ownerId);
  const databaseId = modal?.propertyId ? ownerId : source?.parentId || undefined;
  const validation = () => {
    try {
      if (config) validateActions(config.actions);
      return '';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  const save = async () => {
    if (!config) return;
    setBusy(true);
    try {
      await api('button.configure', { ...location, config });
      setModal(null);
      notify(mt('Button saved', '按钮已保存'));
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={mt('Configure button', '配置按钮')} onClose={() => setModal(null)} wide className="button-editor-dialog">
      <div className="modal-body">
        {config ? (
          <>
            <label className="field-label">
              {mt('Button label', '按钮文字')}
              <input
                aria-label={mt('Button label', '按钮文字')}
                value={config.label || ''}
                onChange={(event) => setConfig({ ...config, label: event.target.value })}
              />
            </label>
            <label className="schedule-checkbox">
              <input
                type="checkbox"
                aria-label={mt('Confirm before running the button', '按钮执行前确认')}
                checked={!!config.confirmation}
                onChange={(event) =>
                  setConfig({ ...config, confirmation: event.target.checked ? mt('Run these actions?', '确定执行这些动作？') : '' })
                }
              />
              {mt('Show a confirmation before running', '执行前显示确认')}
            </label>
            {config.confirmation && (
              <input
                className="button-confirmation-input"
                aria-label={mt('Button confirmation text', '按钮确认文字')}
                value={config.confirmation}
                onChange={(event) => setConfig({ ...config, confirmation: event.target.value })}
              />
            )}
            <ActionEditor
              onBusyChange={(busy) => setPendingUploads((count) => count + (busy ? 1 : -1))}
              steps={config.actions}
              onChange={(actions) => {
                setConfig({ ...config, actions });
                setPreview(null);
              }}
              pageId={contextId || location.pageId}
              databaseId={databaseId}
            />
            {location.propertyId && (
              <label className="field-label">
                {mt('Record used for preview', '预览使用的记录')}
                <AppSelect
                  aria-label={mt('Button preview record', '按钮预览记录')}
                  value={contextId}
                  onChange={(event) => setContextId(event.target.value)}
                >
                  <option value="">{mt('Choose a record…', '选择记录…')}</option>
                  {workspace!.pages
                    .filter((page) => page.parentId === ownerId && !page.templateFor && !page.trashedAt)
                    .map((page) => (
                      <option key={page.id} value={page.id}>
                        {page.title || mt('Untitled', '无标题')}
                      </option>
                    ))}
                </AppSelect>
              </label>
            )}
            {(error || validation()) && (
              <p role="alert" className="action-error">
                {error || validation()}
              </p>
            )}
            {preview && <ActionPreview preview={preview} />}
            <div className="modal-actions">
              <button
                type="button"
                className="text-button"
                onClick={() =>
                  setModal({
                    type: 'action-history',
                    pageId: location.propertyId ? undefined : location.pageId,
                    ownerId,
                  })
                }
              >
                {mt('Run history', '运行记录')}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={
                  busy || pendingUploads > 0 || !!validation() || !config.actions.length || !contextId
                }
                onClick={async () => {
                  setBusy(true);
                  try {
                    setPreview(await api('button.preview', { ...location, pageId: contextId, config }));
                    setError('');
                  } catch (error) {
                    setError(String(error));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <Play size={13} />
                {mt('Preview actions', '预览动作')}
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={busy || pendingUploads > 0 || !!validation()}
                onClick={() => void save()}
              >
                {mt('Save button', '保存按钮')}
              </button>
            </div>
          </>
        ) : (
          <p>{error || mt('Loading button…', '正在读取按钮…')}</p>
        )}
      </div>
    </Modal>
  );
}
export function ActionHistory() {
  useI18n();
  const { workspace, modal, setModal, navigate } = useWorkspace();
  const runs = (workspace!.actionRuns || [])
    .filter(
      (run) =>
        (!modal?.ownerId || run.ownerId === modal.ownerId) &&
        (!modal?.pageId || run.sourceId === modal.pageId),
    )
    .slice()
    .reverse();
  return (
    <Modal title={mt('Button and automation history', '按钮与自动化记录')} onClose={() => setModal(null)} wide>
      <div className="modal-body action-history">
        {runs.length ? (
          runs.map((run) => (
            <article key={run.id} className={`action-run ${run.status}`}>
              <Settings2 size={16} />
              <div>
                <strong>{run.name}</strong>
                <small>
                  {new Date(run.at).toLocaleString(missionLocale())} ·{' '}
                  {run.kind === 'button' ? mt('Button', '按钮') : mt('Automation', '自动化')} ·{' '}
                  {run.status === 'success' ? mt('Completed', '已完成') : mt('Failed', '失败')}
                </small>
                {run.error && <p>{run.error}</p>}
                <small>{mt(`${run.steps?.length || 0} action(s)`, `${run.steps?.length || 0} 个动作`)}</small>
              </div>
              <button
                className="text-button"
                disabled={!workspace!.pages.some((page) => page.id === run.sourceId && !page.trashedAt)}
                onClick={() => {
                  setModal(null);
                  navigate(run.sourceId);
                }}
              >
                {mt('Open page', '打开页面')}
              </button>
            </article>
          ))
        ) : (
          <div className="schedule-empty">{mt('No run history yet', '还没有运行记录')}</div>
        )}
      </div>
    </Modal>
  );
}
