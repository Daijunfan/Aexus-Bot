import { lazy, Suspense, useState, type ComponentProps } from 'react';
import { MoreHorizontal, MousePointer2 } from 'lucide-react';
import { LoadingSurface } from '../components/LoadingSurface';
import { useWorkspace } from '../store';
import { IconButton, Modal } from '../ui';
import type { ButtonConfig } from '../../../../shared/mission-notebook/actions/types';
import { mt, useI18n } from '../i18nCatalog';

const DeferredPreview = lazy(() =>
  import('./ActionEditor').then((module) => ({ default: module.ActionPreview })),
);

function ActionPreview(props: ComponentProps<typeof DeferredPreview>) {
  useI18n();
  return (
    <Suspense fallback={<LoadingSurface compact label={mt('Loading action preview…', '正在加载动作预览…')} />}>
      <DeferredPreview {...props} />
    </Suspense>
  );
}

export function ButtonControl({
  pageId,
  blockId,
  propertyId,
  config,
  disabled = false,
}: {
  pageId: string;
  blockId?: string;
  propertyId?: string;
  config: ButtonConfig;
  disabled?: boolean;
}) {
  useI18n();
  const { setModal, api, retrySave, notify, navigate } = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<any>(null);
  const location = { pageId, blockId, propertyId };
  const configure = () => setModal({ type: 'button', ...location });
  const execute = async (confirm = false) => {
    setBusy(true);
    try {
      if (!(await retrySave())) return;
      const current = await api('button.get', location);
      if (!current.config.actions.length) {
        configure();
        return;
      }
      if (current.config.confirmation && !confirm) {
        setConfirmation(await api('button.preview', location));
        return;
      }
      const result = await api('button.run', {
        ...location,
        confirm,
        expectedConfig: confirmation?.config,
      });
      if (!window.native) for (const effect of result.effects || []) navigate(effect.pageId);
      setConfirmation(null);
      notify(mt('Button actions completed', '按钮动作已完成'));
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="note-action-button"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className="button-main"
        disabled={disabled || busy}
        aria-label={config.label || mt('Button', '按钮')}
        onClick={() => void execute()}
      >
        <MousePointer2 size={14} />
        <span>{config.label || mt('Button', '按钮')}</span>
      </button>
      <IconButton label={mt('Configure button', '配置按钮')} disabled={disabled} onClick={configure}>
        <MoreHorizontal size={14} />
      </IconButton>
      {confirmation && (
        <Modal title={mt('Confirm button action', '确认按钮动作')} onClose={() => setConfirmation(null)}>
          <div className="modal-body">
            <p>{confirmation.config.confirmation}</p>
            <ActionPreview preview={confirmation} />
            <div className="modal-actions">
              <button type="button" className="secondary-button" onClick={() => setConfirmation(null)}>
                {mt('Cancel', '取消')}
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={busy}
                onClick={() => void execute(true)}
              >
                {mt('Confirm and run', '确认执行')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
