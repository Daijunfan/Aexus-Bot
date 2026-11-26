import { useEffect, useState } from 'react';
import { LockKeyhole, ShieldCheck, Folder, Database, FileText } from 'lucide-react';
import { Modal } from '../ui';
import { AppSelect } from './AppSelect';
import { interfaceLanguage, useI18n } from '../../i18n';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

type NotebookResource = {
  id: string;
  title: string;
  kind: string;
  parentId?: string;
  capabilities?: ('read' | 'write' | 'create')[];
};

type AccessEmployee = {
  id: string;
  title: string;
  team?: string;
  role: string;
};

type Grant = {
  employeeId: string;
  resourceId: string;
  read: boolean;
  write: boolean;
  create: boolean;
};

type Rights = { read: boolean; write: boolean; create: boolean };

const NO_RIGHTS: Rights = { read: false, write: false, create: false };

export function NotebookAccessDialog({
  initialPageId,
  onClose,
}: {
  initialPageId?: string;
  onClose: () => void;
}) {
  useI18n();
  const [resources, setResources] = useState<NotebookResource[]>([]);
  const [employees, setEmployees] = useState<AccessEmployee[]>([]);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [revision, setRevision] = useState(0);
  const [selectedId, setSelectedId] = useState(initialPageId || '@root');
  // Uncommitted edits live per resource so switching resources never discards them.
  const [drafts, setDrafts] = useState<Record<string, Record<string, Rights>>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');

  const loadData = async () => {
    if (!window.native?.hostCall) {
      setError(mt('Page permission management is not supported in this environment', '当前环境不支持页面权限管理'));
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [resList, access] = await Promise.all([
        window.native.hostCall('notebook.resources'),
        window.native.hostCall('notebook.access'),
      ]);
      const rawItems: NotebookResource[] = Array.isArray(resList?.resources) ? resList.resources : [];
      // Show @root, hierarchy pages, and top-level databases; inline databases & rows inherit from their host page.
      const items = rawItems.filter(
        (r) =>
          r.id === '@root' ||
          (r.kind !== 'record' && !(r.kind === 'database' && r.parentId && r.parentId !== '@root')),
      );
      setResources(items);
      setEmployees(Array.isArray(access?.employees) ? access.employees : []);
      setGrants(Array.isArray(access?.grants) ? access.grants : []);
      setRevision(Number(access?.revision ?? 0));
      setSelectedId((prev) => (items.some((r) => r.id === prev) ? prev : items[0]?.id || '@root'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const currentResource = resources.find((r) => r.id === selectedId);
  const capabilities = currentResource?.capabilities ?? ['read', 'write', 'create'];
  const supportsRead = capabilities.includes('read');
  const supportsWrite = capabilities.includes('write');
  const supportsCreate = capabilities.includes('create');

  const savedRights = (resourceId: string, employeeId: string): Rights => {
    const grant = grants.find((item) => item.employeeId === employeeId && item.resourceId === resourceId);
    return grant
      ? { read: !!grant.read, write: !!grant.write, create: !!grant.create }
      : NO_RIGHTS;
  };
  const rightsFor = (resourceId: string, employeeId: string): Rights =>
    drafts[resourceId]?.[employeeId] ?? savedRights(resourceId, employeeId);
  const capabilitiesFor = (resourceId: string) =>
    resources.find((r) => r.id === resourceId)?.capabilities ?? ['read', 'write', 'create'];

  const toggle = (empId: string, right: 'read' | 'write' | 'create', checked: boolean) => {
    setSavedNotice('');
    setDrafts((prev) => {
      const updated = { ...(prev[selectedId]?.[empId] ?? savedRights(selectedId, empId)) };
      updated[right] = checked;
      if ((updated.write || updated.create) && supportsRead) updated.read = true;
      if (right === 'read' && !checked) {
        updated.write = false;
        updated.create = false;
      }
      return { ...prev, [selectedId]: { ...prev[selectedId], [empId]: updated } };
    });
  };

  const save = async () => {
    if (!window.native?.hostCall) return;
    setSaving(true);
    setError('');
    setSavedNotice('');
    try {
      const resourceIds = [...new Set([...Object.keys(drafts), selectedId])].filter((id) =>
        resources.some((resource) => resource.id === id),
      );
      if (!resourceIds.length) throw new Error(mt('Choose a resource to grant access to', '请选择要授权的资源'));
      // Save every modified resource in one atomic revision check.
      const updates = resourceIds.flatMap((resourceId) => {
        const caps = capabilitiesFor(resourceId);
        return employees
          .filter((emp) => emp.role !== 'secretary')
          .map((emp) => {
            const rights = rightsFor(resourceId, emp.id);
            return {
              resourceId,
              employeeId: emp.id,
              read: caps.includes('read') && Boolean(rights.read),
              write: caps.includes('write') && Boolean(rights.write),
              create: caps.includes('create') && Boolean(rights.create),
            };
          });
      });
      if (!updates.length) throw new Error(mt('Create an AI employee before granting permissions', '请先创建 AI 员工再设置授权'));
      const updated = await window.native.hostCall('notebook.access', {
        updates,
        expectedRevision: revision,
      });
      setGrants(Array.isArray(updated?.grants) ? updated.grants : []);
      setRevision(Number(updated?.revision ?? revision + 1));
      setDrafts({});
      setSavedNotice(mt('Page permissions saved atomically', '页面授权已原子保存'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={mt('Mission Notebook page permissions', 'Mission 笔记本页面授权')} onClose={onClose} wide className="notebook-access-modal">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 2px' }}>
        <p className="muted" style={{ margin: 0, lineHeight: 1.5 }}>
          {mt(
            'Grant AI employees read, write, and create-subpage permissions per page or database. The Secretary always has full access by default.',
            '按页面或数据库单独授予 AI 员工阅读（read）、编辑（write）与新建子页（create）权限；Secretary（秘书）默认拥有全量访问权限。',
          )}
        </p>
        <label className="field-label">
          {mt('Choose a resource to grant access to (root / page / database)', '选择要授权的资源（根目录 / 页面 / 数据库）')}
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {selectedId === '@root' ? (
              <Folder size={15} aria-hidden="true" />
            ) : currentResource?.kind === 'database' ? (
              <Database size={15} aria-hidden="true" />
            ) : (
              <FileText size={15} aria-hidden="true" />
            )}
            <AppSelect
              aria-label={mt('Choose a resource to grant access to', '选择要授权的资源')}
              value={selectedId}
              onChange={(e) => {
                setSavedNotice('');
                setSelectedId(e.target.value);
              }}
            >
              {resources.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id === '@root'
                    ? mt('@root · top-level workspace root', '@root · 顶层工作区根目录')
                    : `${item.title} · ${item.kind === 'database' ? mt('Database', '数据库') : mt('Page', '页面')}`}
                </option>
              ))}
            </AppSelect>
          </span>
        </label>

        {loading ? (
          <p className="muted">{mt('Loading permission list…', '正在加载授权列表…')}</p>
        ) : employees.length === 0 ? (
          <p className="muted">{mt('No AI employees yet. Create one in Message, then configure permissions here.', '当前还没有创建 AI 员工。可在「Message」中新建员工后再设置授权。')}</p>
        ) : (
          <div
            style={{
              maxHeight: 320,
              overflowY: 'auto',
              border: '1px solid var(--line)',
              borderRadius: 8,
              background: 'var(--bg)',
            }}
          >
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--line)', background: 'var(--sidebar)' }}>
                  <th style={{ textAlign: 'left', padding: '8px 12px' }}>{mt('Employee', '员工')}</th>
                  <th style={{ textAlign: 'center', padding: '8px 10px' }}>{mt('Read (read)', '阅读 (read)')}</th>
                  <th style={{ textAlign: 'center', padding: '8px 10px' }}>{mt('Write (write)', '编辑 (write)')}</th>
                  <th style={{ textAlign: 'center', padding: '8px 10px' }}>{mt('Create subpage (create)', '新建子页 (create)')}</th>
                </tr>
              </thead>
              <tbody>
                {employees.map((emp) => {
                  const isSecretary = emp.role === 'secretary';
                  const rights = rightsFor(selectedId, emp.id);
                  return (
                    <tr key={emp.id} style={{ borderBottom: '1px solid var(--line)' }}>
                      <td style={{ padding: '8px 12px' }}>
                        <div style={{ fontWeight: 500 }}>{emp.title}</div>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {emp.team ? `${emp.team} · ` : ''}
                          {emp.role}
                        </div>
                      </td>
                      {isSecretary ? (
                        <td colSpan={3} style={{ textAlign: 'center', padding: '8px 10px', color: 'var(--muted)' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <ShieldCheck size={14} /> {mt('Secretary automatically has full permissions', 'Secretary 自动拥有全部权限')}
                          </span>
                        </td>
                      ) : (
                        <>
                          <td style={{ textAlign: 'center', padding: '8px 10px' }}>
                            <input
                              type="checkbox"
                              aria-label={`${emp.title} read`}
                              disabled={!supportsRead}
                              checked={supportsRead && rights.read}
                              onChange={(e) => toggle(emp.id, 'read', e.target.checked)}
                            />
                          </td>
                          <td style={{ textAlign: 'center', padding: '8px 10px' }}>
                            <input
                              type="checkbox"
                              aria-label={`${emp.title} write`}
                              disabled={!supportsWrite}
                              checked={supportsWrite && rights.write}
                              onChange={(e) => toggle(emp.id, 'write', e.target.checked)}
                            />
                          </td>
                          <td style={{ textAlign: 'center', padding: '8px 10px' }}>
                            <input
                              type="checkbox"
                              aria-label={`${emp.title} create`}
                              disabled={!supportsCreate}
                              checked={supportsCreate && rights.create}
                              onChange={(e) => toggle(emp.id, 'create', e.target.checked)}
                            />
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {error && (
          <p role="alert" style={{ color: 'var(--danger, #c93b37)', margin: 0, fontSize: 13 }}>
            {error}
          </p>
        )}
        {savedNotice && (
          <p role="status" style={{ color: 'var(--success, #1e8f5b)', margin: 0, fontSize: 13 }}>
            {savedNotice}
          </p>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="text-button" onClick={onClose}>
            {mt('Close', '关闭')}
          </button>
          <button type="button" className="primary-button" disabled={loading || saving || !employees.some((emp) => emp.role !== 'secretary')} onClick={() => void save()}>
            <LockKeyhole size={14} />
            {saving ? mt('Saving…', '保存中…') : mt('Save permissions', '保存授权')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
