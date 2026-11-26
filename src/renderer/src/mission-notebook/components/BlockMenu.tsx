import { SideMenuExtension } from '@blocknote/core/extensions';
import {
  DragHandleMenu,
  TableRowHeaderItem,
  TableColumnHeaderItem,
  useBlockNoteEditor,
  useComponentsContext,
  useExtensionState,
} from '@blocknote/react';
import { useWorkspace } from '../store';
import { plainText, isInternalPage } from '../../../../shared/mission-notebook/model';
import { useState, useContext } from 'react';
import { Copy, ArrowRight, Type, MessageSquare, RefreshCw, Link, Trash2, Palette, Sparkles } from 'lucide-react';
import { openMissionBotComposer } from './MissionBotBridge';
import type { NotebookAgentAction, NotebookAgentWriteBackTarget } from '../../../../shared/notebook-agent';
import { PageIcon } from '../ui';
import { pageLink } from '../../../../shared/mission-notebook/core/links';
import { iconColors } from '../../../../shared/mission-notebook/core/icons';
import { AppearanceTheme } from '../appearance';
import { EditorPageContext } from '../content/SyncedBlock';
import { ColorSwatch } from '../content/SelectionColors';
import { rememberColor } from '../content/shortcuts';
import { selectedBlocks } from '../../../../shared/mission-notebook/core/blocks';
import { interfaceLanguage, useI18n } from '../../i18n';

const mt = (en: string, zh: string) => (interfaceLanguage() === 'zh-CN' ? zh : en);
const colorNames: Record<string, string> = {
  default: 'Default',
  gray: 'Gray',
  brown: 'Brown',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
  pink: 'Pink',
  red: 'Red',
};

export function BlockMenu({ pageId }: { pageId: string }) {
  useI18n();
  const editor = useBlockNoteEditor<any, any, any>();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (state) => state?.block });
  const Components = useComponentsContext()!;
  const { runCommand, setCommentPanel, notify, workspace } = useWorkspace();
  const { flushEditor } = useContext(EditorPageContext);
  const [query, setQuery] = useState('');
  const theme = useContext(AppearanceTheme);
  if (!block) return null;
  const selected = editor.getSelection()?.blocks;
  const ids = selected?.some((item) => item.id === block.id) ? selected.map((item) => item.id) : [block.id];
  const run = async (method: string, params: Record<string, unknown> = {}) => {
    try {
      flushEditor?.();
      return await runCommand(method, { pageId, blockId: block.id, ids, ...params });
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };
  const targets = workspace!.pages.filter(
    (page) =>
      page.id !== pageId &&
      !page.trashedAt &&
      !page.locked &&
      !page.sourceFile &&
      !isInternalPage(page, workspace!.pages) &&
      page.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  const colorFields = (['textColor', 'backgroundColor'] as const).filter(field => ids.every(id => { const item = editor.getBlock(id)!; return Object.hasOwn(editor.schema.blockSchema[item.type].propSchema, field); }));
  const Menu = Components.Generic.Menu;
  const pageTitle = workspace?.pages.find((p) => p.id === pageId)?.title || mt('Untitled', '无标题');
  const openBlockBot = (
    defaultAction: NotebookAgentAction,
    defaultTarget: NotebookAgentWriteBackTarget,
  ) => {
    flushEditor?.();
    const blockSnippet = plainText(selectedBlocks(editor.document, ids)).trim().slice(0, 4000);
    openMissionBotComposer({
      title: mt(
        ids.length > 1 ? `Dispatch ${ids.length} Blocks to Bot` : 'Dispatch Block to Bot',
        ids.length > 1 ? `派发所选 ${ids.length} 个块给 AI 员工` : '派发此内容块给 AI 员工',
      ),
      subtitle: pageTitle,
      source: {
        kind: 'block',
        pageId,
        pageTitle,
        blockId: block.id,
        blockIds: ids,
        ...(blockSnippet ? { selectedText: blockSnippet } : {}),
      },
      defaultAction,
      defaultTarget,
    });
  };
  return (
    <DragHandleMenu>
      <Menu.Root position="right" sub>
        <Menu.Trigger sub>
          <Menu.Item className="bn-menu-item" subTrigger icon={<Sparkles size={15} />}>
            {mt('Ask AI Bot', '派给 AI 员工')}
          </Menu.Item>
        </Menu.Trigger>
        <Menu.Dropdown sub className="bn-menu-dropdown">
          <Menu.Item className="bn-menu-item" onClick={() => openBlockBot('block.rewrite', 'block-replace')}>
            {mt('Polish & rewrite in place', '润色改写（替换原块）')}
          </Menu.Item>
          <Menu.Item className="bn-menu-item" onClick={() => openBlockBot('block.expand', 'block-insert-after')}>
            {mt('Expand details below', '扩写细化（插在下方）')}
          </Menu.Item>
          <Menu.Item className="bn-menu-item" onClick={() => openBlockBot('block.explain', 'block-insert-after')}>
            {mt('Deep explain', '深度解释')}
          </Menu.Item>
          <Menu.Item className="bn-menu-item" onClick={() => openBlockBot('block.to-checklist', 'block-insert-after')}>
            {mt('Convert to action checklist', '拆解为待办清单')}
          </Menu.Item>
          <Menu.Item className="bn-menu-item" onClick={() => openBlockBot('block.comment', 'page-comment')}>
            {mt('Write AI review comment', '写入块级审阅批注')}
          </Menu.Item>
          <Menu.Item className="bn-menu-item" onClick={() => openBlockBot('custom', 'block-insert-after')}>
            {mt('Custom instruction…', '自定义派发给指定员工…')}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu.Root>
      {[
        'codeBlock',
        'paragraph',
        'heading',
        'bulletListItem',
        'numberedListItem',
        'checkListItem',
        'toggleListItem',
        'quote',
        'callout',
      ].includes(block.type) && (
        <Menu.Root position="right" sub>
          <Menu.Trigger sub>
            <Menu.Item className="bn-menu-item" subTrigger icon={<Type size={15} />}>
              {mt('Convert to', '转换为')}
            </Menu.Item>
          </Menu.Trigger>
          <Menu.Dropdown sub className="bn-menu-dropdown">
            {(
              [
                ['paragraph', mt('Text', '文本'), undefined],
                ['heading', mt('Heading 1', '标题 1'), 1],
                ['heading', mt('Heading 2', '标题 2'), 2],
                ['heading', mt('Heading 3', '标题 3'), 3],
                ['bulletListItem', mt('Bulleted list', '无序列表'), undefined],
                ['numberedListItem', mt('Numbered list', '有序列表'), undefined],
                ['checkListItem', mt('To-do list', '待办列表'), undefined],
                ['toggleListItem', mt('Toggle list', '折叠列表'), undefined],
                ['quote', mt('Quote', '引用'), undefined],
                ['codeBlock', mt('Code', '代码'), undefined],
                ['callout', mt('Callout', '提示'), undefined],
              ] as const
            ).map(([type, label, level]) => (
              <Menu.Item
                key={label}
                className="bn-menu-item"
                onClick={() => run('block.update', { type, ...(level ? { props: { level } } : {}) })}
              >
                {label}
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu.Root>
      )}
      <Menu.Item className="bn-menu-item" icon={<Copy size={15} />} onClick={() => run('block.duplicate')}>
        {mt('Duplicate block', '复制块')}
      </Menu.Item>
      <Menu.Root position="right" sub>
        <Menu.Trigger sub>
          <Menu.Item className="bn-menu-item" subTrigger icon={<ArrowRight size={15} />}>
            {mt('Move to', '移动到')}
          </Menu.Item>
        </Menu.Trigger>
        <Menu.Dropdown sub className="bn-menu-dropdown block-move-menu">
          <input
            aria-label={mt('Search destination page', '搜索目标页面')}
            placeholder={mt('Search pages…', '搜索页面…')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
          />
          {targets.map((page) => (
            <Menu.Item
              key={page.id}
              className="bn-menu-item"
              onClick={() => run('block.move', { targetPageId: page.id })}
            >
              <PageIcon icon={page.icon} size={16} />
              {page.title || mt('Untitled', '无标题')}
            </Menu.Item>
          ))}
          {!targets.length && <p className="icon-picker-empty">{mt('No available pages', '没有可用的页面')}</p>}
        </Menu.Dropdown>
      </Menu.Root>
      <Components.Generic.Menu.Item
        className="bn-menu-item"
        icon={<MessageSquare size={15} />}
        onClick={() =>
          setCommentPanel({ pageId, blockId: block.id, quote: plainText(block.content).slice(0, 500) })
        }
      >
        {mt('Comment on this block', '评论此块')}
      </Components.Generic.Menu.Item>
      <Components.Generic.Menu.Item
        className="bn-menu-item"
        icon={<RefreshCw size={15} />}
        onClick={async () => {
          try {
            flushEditor?.();
            await runCommand('sync.create', { pageId, blockIds: ids });
          } catch (error) {
            notify(error instanceof Error ? error.message : String(error));
          }
        }}
      >
        {mt('Convert to synced block', '转为同步块')}
      </Components.Generic.Menu.Item>
      <Menu.Item
        className="bn-menu-item"
        icon={<Link size={15} />}
        onClick={() => {
          // Shared link helpers still emit the legacy scheme; copied links use Mission.
          void navigator.clipboard.writeText(pageLink(pageId, block.id).replace(/^mininotion:\/\//i, 'mission://')).then(
            () => notify(mt('Block link copied', '已复制块链接')),
            () => notify(mt('Could not write to the clipboard', '无法写入剪贴板')),
          );
        }}
      >
        {mt('Copy block link', '复制块链接')}
      </Menu.Item>
      {colorFields.length > 0 && <Menu.Root position="right" sub>
        <Menu.Trigger sub>
          <Menu.Item className="bn-menu-item" subTrigger icon={<Palette size={15} />}>
            {mt('Color', '颜色')}
          </Menu.Item>
        </Menu.Trigger>
        <Menu.Dropdown sub className="bn-menu-dropdown notion-color-menu">
          {colorFields.map((field) => (
            <div key={field}>
              <div className="block-menu-label">{field === 'textColor' ? mt('Text color', '文字颜色') : mt('Background color', '背景颜色')}</div>
              {Object.entries(iconColors).map(([color, tone]) => (
                <Menu.Item
                  key={color}
                  className="bn-menu-item"
                  icon={
                    <ColorSwatch color={color} background={field === 'backgroundColor'} />
                  }
                  checked={block.props[field] === color}
                  onClick={() => {
                    rememberColor(field, color);
                    run('block.update', { props: { [field]: color } });
                  }}
                >
                  {mt(colorNames[color] ?? tone.name, tone.name)}
                  {field === 'backgroundColor' && color !== 'default'
                    ? mt(' background', '背景')
                    : ''}
                </Menu.Item>
              ))}
            </div>
          ))}
        </Menu.Dropdown>
      </Menu.Root>}
      <Menu.Item className="bn-menu-item" icon={<Trash2 size={15} />} onClick={() => run('block.delete')}>
        {mt('Delete', '删除')}
      </Menu.Item>
      <div className="block-menu-label">
        {ids.length} {mt(ids.length === 1 ? 'block' : 'blocks', '个块')} · {[...plainText(selectedBlocks(editor.document, ids))].length} {mt('characters', '个字符')}
      </div>
      <TableRowHeaderItem>{mt('Header row', '标题行')}</TableRowHeaderItem>
      <TableColumnHeaderItem>{mt('Header column', '标题列')}</TableColumnHeaderItem>
    </DragHandleMenu>
  );
}
