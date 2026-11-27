import { WorkspaceLocation } from './WorkspaceLocation';
import {
  BookOpen,
  Copy,
  Network,
  Star,
  Trash2,
  ArrowRight,
  ArrowUpRight,
  FileOutput,
  History,
  Link,
  LockKeyhole,
  Pencil,
  Plus,
  Palette,
  Sparkles,
  Upload,
} from 'lucide-react';
import { formatHubEntityUri } from '../../../../shared/hub-entity';
import { emitAmbientFeedback } from '../../chat/ambientFeedback';
import { openHubEntity } from '../../navigation/hubRouter';
import { openMissionBotComposer } from './MissionBotBridge';
import { useWorkspace } from '../store';
import { MenuItem, Popover, formatDate } from '../ui';
import { plainText } from '../../../../shared/mission-notebook/model';
import { collectTaskRefsForPages } from '../../../../shared/mission-notebook/taskRefs';
import { interfaceLanguage, useI18n } from '../../i18n';
import { jumpToStudyMindMap, materializePageToStudyMindMap, sendMissionPageToStudyLibrary } from '../sendToStudyLibrary';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);

export function PageMenu() {
  useI18n();
  const {
    workspace,
    pageMenu,
    setPageMenu,
    peekId,
    patch,
    duplicate,
    trash,
    create,
    setModal,
    navigate,
    notify,
    runCommand,
  } = useWorkspace();
  const page = workspace!.pages.find((p) => p.id === pageMenu?.id);
  if (!page || !pageMenu) return null;
  const linkedTasks = collectTaskRefsForPages(workspace!.pages, [page.id], { includeTrashed: false });
  const close = () => setPageMenu(null);
  return (
    <Popover x={pageMenu.x} y={pageMenu.y} onClose={close} width={282}>
      <MenuItem icon={<ArrowUpRight size={16} />} onClick={() => { close(); navigate(page.id, undefined, 'new'); }}>{mt('Open in new tab', '在新标签页打开')}</MenuItem>
      <div className="menu-divider" />
      <div className="font-options">
        {(
          [
            { id: 'default', text: 'Ag', name: mt('Default', '默认') },
            { id: 'serif', text: 'Ag', name: mt('Serif', '衬线') },
            { id: 'mono', text: 'Ag', name: mt('Mono', '等宽') },
          ] as const
        ).map((font) => (
          <button
            key={font.id}
            className={`font-${font.id} ${page.font === font.id ? 'chosen' : ''}`}
            onClick={() => patch(page.id, { font: font.id })}
          >
            <strong>{font.text}</strong>
            <span>{font.name}</span>
          </button>
        ))}
      </div>
      <MenuItem checked={page.smallText} onClick={() => patch(page.id, { smallText: !page.smallText })}>
        {mt('Small text', '小号文本')}
      </MenuItem>
      {!page.templateFor && workspace!.pages.find((parent) => parent.id === page.parentId)?.database && (
        <MenuItem
          icon={<Plus size={16} />}
          disabled={page.locked}
          onClick={async () => {
            try {
              const child = await runCommand<{ id?: string }>('subitem.create', { pageId: page.id, color: page.color });
              close();
              if (child?.id) navigate(child.id);
            } catch (error) {
              notify(error instanceof Error ? error.message : String(error));
            }
          }}
        >
          {mt('Add sub-item', '添加子项目')}
        </MenuItem>
      )}
      {page.subItemOf && (
        <MenuItem
          icon={<ArrowRight size={16} />}
          onClick={async () => {
            try {
              await runCommand('subitem.set', { pageId: page.id, parentId: null });
              close();
            } catch (error) {
              notify(String(error));
            }
          }}
        >
          {mt('Remove from parent item', '移出父项目')}
        </MenuItem>
      )}
      <MenuItem checked={page.fullWidth} onClick={() => patch(page.id, { fullWidth: !page.fullWidth })}>
        {mt('Full width', '全宽')}
      </MenuItem>
      <div className="menu-divider" />
      <MenuItem icon={<Palette size={16} />} disabled={page.locked} onClick={() => { close(); setModal({ type: 'appearance', pageId: page.id }); }}>{mt('Page color', '页面颜色')}</MenuItem>
      <MenuItem
        icon={<Star size={16} />}
        onClick={() => {
          patch(page.id, { favorite: !page.favorite });
          close();
        }}
      >
        {page.favorite ? mt('Remove from favorites', '取消收藏') : mt('Add to favorites', '添加到收藏')}
      </MenuItem>
      <MenuItem
        icon={<LockKeyhole size={16} />}
        checked={page.locked}
        onClick={() => {
          patch(page.id, { locked: !page.locked });
          close();
        }}
      >
        {page.locked ? mt('Unlock page', '解锁页面') : mt('Lock page', '锁定页面')}
      </MenuItem>
      <MenuItem
        icon={<Pencil size={16} />}
        disabled={page.locked}
        onClick={() => {
          const isPeeked = peekId === page.id;
          close();
          if (!isPeeked) navigate(page.id);
          const focusTitle = (attempt = 0) => {
            const title = isPeeked
              ? document.querySelector<HTMLTextAreaElement>('.peek-panel .page-title') ??
                document.querySelector<HTMLTextAreaElement>('.main-pane .page-title')
              : document.querySelector<HTMLTextAreaElement>('.main-pane .page-title');
            if (title) {
              title.focus();
              title.select();
              return;
            }
            if (attempt < 30) requestAnimationFrame(() => focusTitle(attempt + 1));
          };
          requestAnimationFrame(() => focusTitle());
        }}
      >
        {mt('Rename', '重命名')}
      </MenuItem>
      <MenuItem
        icon={<Plus size={16} />}
        disabled={page.locked}
        onClick={() => {
          create({ parentId: page.id });
          close();
        }}
      >
        {mt('Add subpage', '添加子页面')}
      </MenuItem>
      <MenuItem
        icon={<Copy size={16} />}
        onClick={() => {
          duplicate(page.id);
          close();
        }}
      >
        {mt('Duplicate', '创建副本')}
      </MenuItem>
      {!page.templateFor && workspace!.pages.find((parent) => parent.id === page.parentId)?.database && (
        <MenuItem
          icon={<Copy size={16} />}
          onClick={async () => {
            try {
              const template = await runCommand<{ id?: string }>('template.create', { databaseId: page.parentId, fromPageId: page.id });
              close();
              if (template?.id) navigate(template.id);
            } catch (error) {
              notify(error instanceof Error ? error.message : String(error));
            }
          }}
        >
          {mt('Save as database template', '保存为数据库模板')}
        </MenuItem>
      )}
      <MenuItem
        icon={<ArrowRight size={16} />}
        onClick={() => {
          setModal({ type: 'move', pageId: page.id });
          close();
        }}
      >
        {mt('Move to…', '移动到')}
      </MenuItem>
      <MenuItem
        icon={<Link size={16} />}
        onClick={() => {
          const uri = formatHubEntityUri({
            kind: 'mission',
            pageId: page.id,
            title: page.title?.trim() || undefined,
          });
          void navigator.clipboard
            .writeText(uri)
            .then(() => notify(mt('Copied Hub provenance link', '已复制跨视图溯源链接')));
          close();
        }}
      >
        {mt('Copy provenance link', '复制跨视图溯源链接')}
      </MenuItem>
      <div className="menu-divider" />
      <MenuItem
        icon={<Sparkles size={16} />}
        onClick={() => {
          close();
          openMissionBotComposer({
            title: mt('Collaborate with AI Bot', '派给 AI 员工协作'),
            subtitle: page.title || mt('Untitled', '无标题'),
            source: page.database
              ? {
                  kind: 'database',
                  databaseId: page.id,
                  databaseTitle: page.title || mt('Untitled', '无标题'),
                  pageId: page.id,
                  pageTitle: page.title || mt('Untitled', '无标题'),
                }
              : {
                  kind: 'page',
                  pageId: page.id,
                  pageTitle: page.title || mt('Untitled', '无标题'),
                },
            defaultAction: page.database ? 'db.plan-rows' : 'page.summarize',
            defaultTarget: page.database ? 'database-rows' : 'page-append',
          });
        }}
      >
        {mt('Ask AI Bot to collaborate…', '派给 AI 员工协作…')}
      </MenuItem>
      <MenuItem
        icon={<BookOpen size={16} />}
        onClick={() => {
          close();
          void sendMissionPageToStudyLibrary(page, workspace!)
            .then(({ title, documentId }) => {
              emitAmbientFeedback({
                icon: 'check',
                tone: 'success',
                label: mt(`Archived "${title}" to Library`, `已将「${title}」归档沉淀至 Library`),
                action: {
                  label: mt('Open in Library', '在 Library 打开'),
                  onClick: () => {
                    if (documentId) {
                      void openHubEntity({ kind: 'reader', documentId, title });
                    } else {
                      void openHubEntity({ kind: 'library', section: 'files', query: title });
                    }
                  },
                },
              });
            })
            .catch((error) =>
              notify(
                mt(
                  `Failed to archive to Library: ${String(error)}`,
                  `归档至 Library 失败：${String(error)}`,
                ),
              ),
            );
        }}
      >
        {mt('Archive to Library Reader', '归档沉淀至 Library')}
      </MenuItem>
      {!page.database && (
        <MenuItem
          icon={<Network size={16} />}
          onClick={() => {
            close();
            void materializePageToStudyMindMap(page)
              .then(({ studySetId, rootCardId, title }) => {
                emitAmbientFeedback({
                  icon: 'sparkles',
                  tone: 'success',
                  label: mt(`Created Study MindMap "${title}"`, `已转化为思维导图「${title}」`),
                  action: {
                    label: mt('Open MindMap', '打开思维导图'),
                    onClick: () => void jumpToStudyMindMap(studySetId, rootCardId),
                  },
                });
              })
              .catch((error) => notify(error instanceof Error ? error.message : String(error)));
          }}
        >
          {mt('Materialize as Study MindMap', '转化为 Library 思维导图')}
        </MenuItem>
      )}
      <MenuItem
        icon={<Upload size={16} />}
        onClick={() => {
          setModal({ type: 'import', pageId: page.id });
          close();
        }}
      >
        {mt('Import files…', '导入文件…')}
      </MenuItem>
      <MenuItem
        icon={<FileOutput size={16} />}
        onClick={() => {
          setModal({ type: 'export', pageId: page.id });
          close();
        }}
      >
        {mt('Export', '导出')}
      </MenuItem>
      <MenuItem
        icon={<History size={16} />}
        onClick={() => {
          setModal({ type: 'history', pageId: page.id });
          close();
        }}
      >
        {mt('Page history', '页面历史')}
      </MenuItem>
      <MenuItem
        icon={<Trash2 size={16} />}
        danger
        onClick={() => trash(page.id)}
      >
        {mt('Move to Trash', '移到回收站')}
      </MenuItem>
      {linkedTasks.length > 0 && (
        <div className="menu-task-cascade-note" data-task-cascade-hint="true">
          {mt(
            `Also stops & deletes ${linkedTasks.length} linked Core ${linkedTasks.length === 1 ? 'task' : 'tasks'} (Undo or restore from Trash to re-enable).`,
            `将同步停止并删除 ${linkedTasks.length} 项关联 Core 真实任务（可撤销或从回收站恢复）。`,
          )}
        </div>
      )}
      <div className="menu-divider" />
      {window.native?.folderMode && <WorkspaceLocation pageId={page.id} />}
      <div className="menu-caption">
        {mt(`Last edited ${formatDate(page.updatedAt)}`, `最后编辑于 ${formatDate(page.updatedAt)}`)}
        <br />
        {page.blocks.length ? plainText(page.blocks).replace(/\s/g, '').length : (page._charCount ?? 0)} {mt('characters', '字')}
      </div>
    </Popover>
  );
}
