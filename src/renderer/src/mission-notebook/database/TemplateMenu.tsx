import { RefreshCw, Play } from 'lucide-react';
import { repeatLabel } from '../../../../shared/mission-notebook/scheduling/recurrence';
import { useState } from 'react';
import { interfaceLanguage, useI18n } from '../../i18n';
import { ArrowLeft, Copy, FileText, MoreHorizontal, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useWorkspace } from '../store';
import { IconButton, MenuItem, PageIcon, Popover } from '../ui';
import { databaseTemplates, defaultTemplateId } from '../../../../shared/mission-notebook/database/templatesModel';
import type { DatabaseView, Page } from '../../../../shared/mission-notebook/types';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);
type RepeatRule = Parameters<typeof repeatLabel>[0];
const repeatText = (rule: RepeatRule) => {
  if (interfaceLanguage() === 'zh-CN') return repeatLabel(rule);
  const unit = {
    daily: ['day', 'days'],
    weekly: ['week', 'weeks'],
    monthly: ['month', 'months'],
    yearly: ['year', 'years'],
  }[rule.frequency];
  return `Every ${rule.interval === 1 ? unit[0] : `${rule.interval} ${unit[1]}`} at ${rule.time}${rule.enabled ? '' : ' · Paused'}`;
};

export function TemplateMenu({
  page,
  view,
  x,
  y,
  onClose,
  onNew,
  onViewDefault,
}: {
  page: Page;
  view: DatabaseView;
  x: number;
  y: number;
  onClose: () => void;
  onNew: (templateId: string | null) => void;
  onViewDefault: (templateId: string | null) => void;
}) {
  useI18n();
  const { workspace, runCommand, navigate, notify, setModal } = useWorkspace();
  const [managing, setManaging] = useState<string | null>(null);
  const templates = databaseTemplates(workspace!, page.id);
  const selected = templates.find((template) => template.id === managing);
  const defaultId = defaultTemplateId(page.database!, view);
  const action = async (callback: () => void | Promise<void>) => {
    try {
      await callback();
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };
  const edit = (id: string) => {
    onClose();
    navigate(id);
  };
  return (
    <Popover x={x} y={y} width={330} onClose={onClose}>
      {selected ? (
        <>
          <div className="template-menu-heading">
            <IconButton label={mt('Back to templates', '返回模板列表')} onClick={() => setManaging(null)}>
              <ArrowLeft size={14} />
            </IconButton>
            <strong>{selected.title || mt('Untitled template', '无标题模板')}</strong>
          </div>
          <MenuItem icon={<Pencil size={15} />} onClick={() => edit(selected.id)}>
            {mt('Edit template', '编辑模板')}
          </MenuItem>
          <MenuItem
            icon={<Copy size={15} />}
            onClick={() =>
              action(async () => {
                await runCommand('template.duplicate', { templateId: selected.id });
                setManaging(null);
              })
            }
          >
            {mt('Duplicate template', '复制模板')}
          </MenuItem>
          <MenuItem
            icon={<Star size={15} />}
            checked={view.defaultTemplateId === selected.id}
            onClick={() => {
              onViewDefault(selected.id);
              setManaging(null);
            }}
          >
            {mt('Set as default template for this view', '设为此视图的默认模板')}
          </MenuItem>
          <MenuItem
            icon={<Star size={15} />}
            checked={page.database!.defaultTemplateId === selected.id}
            onClick={() =>
              action(async () => {
                await runCommand('template.default', { databaseId: page.id, templateId: selected.id });
                setManaging(null);
              })
            }
          >
            {mt('Set as database default template', '设为数据库的默认模板')}
          </MenuItem>
          <MenuItem
            icon={<RefreshCw size={15} />}
            onClick={() => {
              onClose();
              setModal({ type: 'repeat', pageId: selected.id });
            }}
          >
            {mt('Repeat', '重复')}{selected.repeat ? ` · ${repeatText(selected.repeat)}` : mt(' · Off', ' · 关闭')}
          </MenuItem>
          {selected.repeat && (
            <MenuItem
              icon={<Play size={15} />}
              onClick={() =>
                action(async () => {
                  await runCommand('repeat.run', { templateId: selected.id });
                  notify(mt('Generated one page', '已生成一页'));
                  onClose();
                })
              }
            >
              {mt('Generate once now', '立即生成一次')}
            </MenuItem>
          )}
          <div className="menu-divider" />
          <MenuItem
            icon={<Trash2 size={15} />}
            danger
            onClick={() =>
              action(async () => {
                await runCommand('template.delete', { templateId: selected.id });
                setManaging(null);
              })
            }
          >
            {mt('Delete template', '删除模板')}
          </MenuItem>
        </>
      ) : (
        <>
          {view.type === 'board' && (
            <>
              <MenuItem icon={<Plus size={15} />} onClick={() => { onNew(defaultId); onClose(); }}>
                {mt('New record', '新建记录')}
              </MenuItem>
              <div className="menu-divider" />
            </>
          )}
          <div className="picker-heading">{mt('Choose a page template', '选择页面模板')}</div>
          <MenuItem
            icon={<FileText size={15} />}
            onClick={() => {
              onNew(null);
              onClose();
            }}
          >
            {mt('Blank page', '空白页面')}{!defaultId && <span className="template-default-label">{mt('Default', '默认')}</span>}
          </MenuItem>
          {templates.map((template) => (
            <div className="database-template-row" key={template.id}>
              <button
                onClick={() => {
                  onNew(template.id);
                  onClose();
                }}
              >
                <PageIcon icon={template.icon} size={16} />
                <span>{template.title || mt('Untitled template', '无标题模板')}</span>
                {defaultId === template.id && <small>{mt('Default', '默认')}</small>}
              </button>
              <IconButton
                label={mt(`Template actions for ${template.title || 'Untitled template'}`, `${template.title || '无标题模板'} 的模板操作`)}
                onClick={() => setManaging(template.id)}
              >
                <MoreHorizontal size={16} />
              </IconButton>
            </div>
          ))}
          {!templates.length && (
            <p className="template-menu-empty">{mt('Save reusable content and properties as templates to use when creating pages.', '把常用正文和属性保存为模板，创建页面时即可使用。')}</p>
          )}
          <div className="menu-divider" />
          <MenuItem
            icon={<Plus size={15} />}
            onClick={() =>
              void action(async () => {
                const template = await runCommand<Page>('template.create', { databaseId: page.id, color: page.color });
                if (template?.id) edit(template.id);
              })
            }
          >
            {mt('New template', '新建模板')}
          </MenuItem>
          {!!defaultId && <MenuItem onClick={() => onViewDefault(null)}>{mt('Use a blank page by default in this view', '此视图默认使用空白页面')}</MenuItem>}
        </>
      )}
    </Popover>
  );
}
