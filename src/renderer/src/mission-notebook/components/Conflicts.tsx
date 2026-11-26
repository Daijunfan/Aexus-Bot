import { useEffect, useState } from 'react';
import { useWorkspace } from '../store';
import { Modal } from '../ui';
import { BlockPreview } from './BlockPreview';
import { interfaceLanguage, useI18n } from '../../i18n';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export function Conflicts() {
  useI18n();
  const { conflictId, resolveConflict, setModal, notify } = useWorkspace();
  const [items, setItems] = useState<any[]>([]);
  const [selected, setSelected] = useState<any>();
  const [busy, setBusy] = useState(false);
  const load = async () => {
    if (!window.native) {
      setItems([]);
      return;
    }
    const response = await window.native.api('conflict.list');
    if (response.error) throw new Error(response.error.message);
    setItems(response.result);
  };
  useEffect(() => {
    void load().catch((error) => notify(error.message));
  }, []);
  const select = async (id: string) => {
    if (!window.native) return;
    const response = await window.native.api('conflict.get', { id });
    if (response.error) notify(response.error.message);
    else setSelected(response.result);
  };
  const resolve = async (strategy: 'local' | 'remote') => {
    if (!window.native) return;
    setBusy(true);
    try {
      if (selected.id === conflictId) await resolveConflict(strategy);
      else {
        const response = await window.native.api('conflict.resolve', { id: selected.id, strategy });
        if (response.error) throw new Error(response.error.message);
      }
      setSelected(undefined);
      await load();
      notify(strategy === 'local' ? mt('Applied the kept draft', '已应用保留的草稿') : mt('Kept the current version', '已保留当前版本'));
    } catch (error) {
      notify(String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={mt('Concurrent edit drafts', '并发编辑草稿')} wide onClose={() => setModal(null)}>
      <div className="modal-body">
        <p className="muted">
          {mt('When two devices change the same content at once, both versions are kept. Choose the version to keep, then continue editing.', '当两端同时修改同一段内容时，两份内容都会保留。选择需要保留的版本后，继续编辑。')}
        </p>
        {!items.length && <p>{mt('No conflicts to resolve.', '没有待处理的冲突。')}</p>}
        <div className="conflict-list">
          {items.map((item) => (
            <button className="secondary-button" key={item.id} onClick={() => void select(item.id)}>
              {new Date(item.at).toLocaleString()} · {item.pageIds.length} {mt(item.pageIds.length === 1 ? 'page' : 'pages', '个页面')}
            </button>
          ))}
        </div>
        {selected && (
          <>
            <p>{selected.message}</p>
            {selected.patch.pages.map((change: any) => {
              const current = selected.current.pages.find((page: any) => page.id === change.id);
              return (
                <div className="conflict-comparison" key={change.id}>
                  <section>
                    <h3>{mt('Kept draft', '保留的草稿')} · {change.after?.title || mt('Deleted page', '已删除页面')}</h3>
                    {change.after && <BlockPreview blocks={change.after.blocks} />}
                  </section>
                  <section>
                    <h3>{mt('Version at the time of conflict', '发生冲突时的版本')} · {current?.title || mt('Deleted page', '已删除页面')}</h3>
                    {current && <BlockPreview blocks={current.blocks} />}
                  </section>
                </div>
              );
            })}
            <div className="modal-actions">
              <button className="secondary-button" disabled={busy} onClick={() => void resolve('remote')}>
                {mt('Keep current version', '保留当前版本')}
              </button>
              <button className="primary-button" disabled={busy} onClick={() => void resolve('local')}>
                {mt('Apply my draft', '应用我的草稿')}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
