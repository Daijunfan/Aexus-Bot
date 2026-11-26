import { useEffect, useState } from 'react';
import { FolderOpen, Copy } from 'lucide-react';
import { useWorkspace } from '../store';
import { interfaceLanguage, useI18n } from '../../i18n';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

type Location = { path: string; absoluteDirectory: string };
/** File details are fetched only inside the explicitly opened page menu. */
export function WorkspaceLocation({ pageId }: { pageId: string }) {
  useI18n();
  const { api, notify, retrySave } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [location, setLocation] = useState<Location | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    setLocation(null); setError('');
    void (async () => {
      try {
        await retrySave().catch(() => false);
        const value = await api('fs.path', { pageId });
        if (active) setLocation(value);
      } catch (failure: any) {
        if (active) setError(failure?.message || String(failure));
      }
    })();
    return () => { active = false; };
  }, [pageId, open, retrySave]);
  return <details className="folder-page-location" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><FolderOpen size={14} />{mt('File location', '文件位置')}</summary>
    {location ? <>
      <div><code>{location.path}</code></div>
      <div><code>{location.absoluteDirectory}</code></div>
      <button type="button" aria-label={mt('Copy employee-bound directory', '复制员工绑定目录')} onClick={() => {
        void navigator.clipboard.writeText(location.absoluteDirectory).then(() => notify(mt('Directory copied', '已复制目录'))).catch(() => notify(mt('Clipboard unavailable. Select and copy the directory text instead.', '无法访问剪贴板，请选择并复制目录文字')));
      }}><Copy size={13} />{mt('Copy folder path', '复制文件夹路径')}</button>
    </> : <small>{error || mt('Reading file location…', '读取文件位置…')}</small>}
  </details>;
}
