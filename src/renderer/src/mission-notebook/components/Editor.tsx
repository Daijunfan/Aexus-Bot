import '@blocknote/mantine/style.css';
import 'katex/dist/katex.min.css';
import { codeLanguages, codeLanguageAliases, normalizeCodeLanguage } from '../../../../shared/mission-notebook/core/codeLanguages';
import { saveAsset } from '../../../../shared/mission-notebook/content/assets';
import { ButtonBlock } from '../actions/ButtonBlock';
import { MousePointer2, ListTodo, Zap } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useContext, createContext } from 'react';
import { EmojiPicker } from './LazyPickers';
import { CustomEmojiSpec } from '../content/CustomEmoji';
import { AllSelection } from '@tiptap/pm/state';
import {
  BlockNoteEditor,
  BlockNoteSchema,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
  createStyleSpecFromTipTapMark,
  defaultProps,
  isTableCellSelection,
  formatKeyboardShortcut,
  wrapInBlockStructure,
} from '@blocknote/core';
import { createCodeBlockSpec, createToggleWrapper } from '@blocknote/core/blocks';
import { toggleState } from '../content/toggleState';
import { zh, en } from '@blocknote/core/locales';
import {
  insertOrUpdateBlockForSlashMenu,
  SyntaxHighlightingExtension,
  ShowSelectionExtension,
  FormattingToolbarExtension,
} from '@blocknote/core/extensions';
import {
  withMultiColumn,
  multiColumnDropCursor,
  getMultiColumnSlashMenuItems,
  locales as columnLocales,
} from '@blocknote/xl-multi-column';
import {
  createReactBlockSpec,
  createReactInlineContentSpec,
  getDefaultReactSlashMenuItems,
  SuggestionMenuController,
  useCreateBlockNote,
  FormattingToolbar,
  FormattingToolbarController,
  type FormattingToolbarProps,
  getFormattingToolbarItems,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
  useEditorDOMElement,
  useExtension,
  useExtensionState,
  useDictionary,
  SideMenu,
  SideMenuController,
} from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import {
  FilePlus2,
  Lightbulb,
  ArrowUpRight,
  ListTree,
  Database as DatabaseIcon,
  Link2,
  Unlink2,
  MessageSquare,
  Bot,
  RefreshCw,
  Upload,
  MoreHorizontal,
  Code2,
  Strikethrough,
  AlignLeft,
  AlignCenter,
  AlignRight,
  IndentIncrease,
  IndentDecrease,
  RemoveFormatting,
  GitBranch,
  WrapText,
  Check,
  FilePlus,
} from 'lucide-react';
import { useWorkspace } from '../store';
import { onPluginFlush } from '../../plugins';
import { emitAmbientFeedback } from '../../chat/ambientFeedback';
import { PageIcon } from '../ui';
import { ancestors, plainText, defaultDatabase, isInternalPage } from '../../../../shared/mission-notebook/model';
import { MermaidBlock } from '../content/MermaidSpec';
import { blockSource } from '../content/blockCache';
import { InlineDatabaseSpec } from '../database/InlineDatabase';
import { createAgentTaskDatabase } from '../planning/taskDatabase';
import type { Page, JsonBlock } from '../../../../shared/mission-notebook/types';
import { EditorPageContext, syncedBlockSpec } from '../content/SyncedBlock';
import { BlockMenu } from './BlockMenu';
import { revealContent } from '../../../../shared/mission-notebook/content/navigation';
import { NotionShortcuts, rememberColor } from '../content/shortcuts';
import { isEmptyRootParagraph, isFullDocumentClipboard, unwrapEmptyPasteParents } from '../../../../shared/mission-notebook/content/clipboardBlocks';
import { flattenBlocks, normalizeBlocks } from '../../../../shared/mission-notebook/core/blocks';
import { isSupportedMissionLink, pageReference } from '../../../../shared/mission-notebook/core/links';
import { hubEntityDomain, parseHubEntityUri } from '../../../../shared/hub-entity';
import { openHubEntity } from '../../navigation/hubRouter';
import { mergeChanges } from '../../../../shared/mission-notebook/core/patch';
import { Bookmark, Breadcrumb } from '../content/ReferenceBlocks';
import { Equation, InlineMath } from '../content/Math';
import { Sigma, Copy, Trash2 } from 'lucide-react';
import { iconColors } from '../../../../shared/mission-notebook/core/icons';
import { ColorSwatch } from '../content/SelectionColors';
import { CategorizedSlashMenu } from '../content/SlashCategories';
import { SelectionAssistant, type SelectionAIRequest } from '../content/SelectionAssistant';
import { isZh, mt, useI18n } from '../i18nCatalog';

// Stable component identities keep the open block menu mounted during editor/store updates.
function EditorBlockMenu() {
  const { pageId } = useContext(EditorPageContext)!;
  return <BlockMenu pageId={pageId} />;
}
function EditorSideMenu() {
  return <SideMenu dragHandleMenu={EditorBlockMenu} />;
}

const EditorToolbarContext = createContext<{
  commentSelection: () => void;
  sendSelectionToAgent: (anchor: HTMLElement, quote: string) => void;
} | null>(null);
const SelectionLinkContext = createContext<{
  open: boolean;
  setOpen: (open: boolean) => void;
  url: string;
  setUrl: (url: string) => void;
  selection: { from: number; to: number; url: string } | undefined;
} | null>(null);
function EditorFormattingToolbarController() {
  const editor = useBlockNoteEditor();
  const element = useEditorDOMElement();
  const toolbar = useExtension(FormattingToolbarExtension);
  const show = useExtensionState(FormattingToolbarExtension);
  const { showSelection } = useExtension(ShowSelectionExtension);
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const selection = useEditorState({ editor, selector: ({ editor }) => {
    if (!editor.isEditable || isTableCellSelection(editor.prosemirrorState.selection) || !editor.getSelectedText()) return undefined;
    const selected = editor.prosemirrorState.selection;
    let plainContent = false;
    selected.content().content.descendants(node => {
      if (node.type.spec.content === 'text*') plainContent = true;
      return !plainContent;
    });
    if (plainContent) return undefined;
    const { from, to } = selected;
    let url = '';
    editor.prosemirrorState.doc.nodesBetween(from, to, node => {
      if (url) return false;
      const link = node.marks.find(mark => mark.type.name === 'link');
      if (link) url = link.attrs.href;
    });
    return { from, to, url };
  } });
  useEffect(() => { setOpen(false); }, [selection]);
  useEffect(() => { if (!show) setOpen(false); }, [show]);
  useEffect(() => {
    showSelection(open, 'selectionLink');
    return () => showSelection(false, 'selectionLink');
  }, [open, showSelection]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      // Native selection collapse can precede ProseMirror's selectionchange transaction.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && selection && element?.ownerDocument.getSelection()?.isCollapsed === false) {
        event.preventDefault();
        toolbar.store.setState(true);
        setUrl(selection.url);
        setOpen(true);
      }
    };
    element?.addEventListener('keydown', keydown);
    return () => element?.removeEventListener('keydown', keydown);
  }, [element, selection, toolbar]);
  return <SelectionLinkContext.Provider value={{ open, setOpen, url, setUrl, selection }}>
    <FormattingToolbarController formattingToolbar={EditorFormattingToolbar} />
  </SelectionLinkContext.Provider>;
}
function SelectionLinkButton() {
  useI18n();
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext()!;
  const dict = useDictionary();
  const { open, setOpen, url, setUrl, selection } = useContext(SelectionLinkContext)!;
  if (!selection) return null;
  const unlink = () => {
    editor.transact(tr => {
      tr.removeMark(selection.from, selection.to, editor.pmSchema.marks.link).setMeta('preventAutolink', true);
    });
    setOpen(false);
    editor.focus();
  };
  const apply = () => {
    const value = url.trim();
    if (!value) {
      if (selection.url) unlink();
      return;
    }
    const href = isSupportedMissionLink(value) ? value : `https://${value}`;
    editor.createLink(href);
    setOpen(false);
    editor.focus();
  };
  return <Components.Generic.Popover.Root open={open} onOpenChange={setOpen}>
    <Components.Generic.Popover.Trigger>
      <Components.FormattingToolbar.Button className="bn-button" data-test="createLink"
        label={dict.formatting_toolbar.link.tooltip} mainTooltip={dict.formatting_toolbar.link.tooltip}
        secondaryTooltip={formatKeyboardShortcut(dict.formatting_toolbar.link.secondary_tooltip, dict.generic.ctrl_shortcut)}
        icon={<Link2 size={17} />} onClick={() => { setUrl(selection.url); setOpen(!open); }} />
    </Components.Generic.Popover.Trigger>
    <Components.Generic.Popover.Content className="bn-popover-content bn-form-popover" variant="form-popover">
      <Components.Generic.Form.Root>
        <Components.Generic.Form.TextInput className="bn-text-input" name="url" label={mt('Link URL', '链接地址')} icon={<Link2 size={16} />}
          autoFocus placeholder={dict.link_toolbar.form.url_placeholder} value={url}
          onChange={event => setUrl(event.currentTarget.value)} onSubmit={apply}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); apply(); }
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault(); event.stopPropagation(); setOpen(false); editor.focus();
            }
          }} />
        {selection.url && <button className="selection-link-remove" type="button" onClick={unlink}>
          <Unlink2 size={15} />{mt('Remove link', '移除链接')}
        </button>}
      </Components.Generic.Form.Root>
    </Components.Generic.Popover.Content>
  </Components.Generic.Popover.Root>;
}
function EditorFormattingToolbar(props: FormattingToolbarProps) {
  useI18n();
  const toolbarRef = useRef<HTMLDivElement>(null);
  const quoteRef = useRef('');
  const handlers = useContext(EditorToolbarContext)!;
  const editor = useBlockNoteEditor();
  const Components = useComponentsContext()!;
  const state = useEditorState({ editor, selector: ({ editor }) => {
    const blocks = editor.getSelection()?.blocks || [editor.getTextCursorPosition().block];
    return {
      inline: blocks.some(block => block.content !== undefined),
      alignment: 'textAlignment' in blocks[0].props ? blocks[0].props.textAlignment : undefined,
      canNest: editor.canNestBlock(),
      canUnnest: editor.canUnnestBlock(),
    };
  } });
  const align = (textAlignment: 'left' | 'center' | 'right') => {
    editor.focus();
    editor.transact(() => {
      for (const block of editor.getSelection()?.blocks || [editor.getTextCursorPosition().block]) {
        if ('textAlignment' in block.props) editor.updateBlock(block, { props: { textAlignment } });
      }
    });
  };
  const secondary = new Set(['textAlignLeftButton', 'textAlignCenterButton', 'textAlignRightButton', 'nestBlockButton', 'unnestBlockButton', 'strikeStyleButton']);
  return (
    <div ref={toolbarRef} className="selection-toolbar" onMouseDownCapture={event => {
      if ((event.target as Element).closest('[aria-haspopup]'))
        quoteRef.current = window.getSelection()?.toString() || editor.getSelectedText();
      if ((event.target as Element).closest('.bn-button:not([aria-haspopup])')) event.preventDefault();
    }}>
      <FormattingToolbar {...props}>
        {getFormattingToolbarItems(props.blockTypeSelectItems)
          .filter(item => !secondary.has(String(item.key)) || (state.alignment === undefined && String(item.key).startsWith('textAlign')))
          .map(item => item.key === 'createLinkButton' ? <SelectionLinkButton key="createLinkButton" /> : item)}
        {state.inline && <>
          <span className="selection-toolbar-divider" role="separator" />
          <button className="block-comment-button" title={mt('Comment on selection · ⌘⇧M', '评论所选内容 · ⌘⇧M')} aria-label={mt('Comment on selection', '评论所选内容')}
            onMouseDown={event => event.preventDefault()} onClick={handlers.commentSelection}>
            <MessageSquare size={16} />
          </button>
          <Components.Generic.Menu.Root>
            <Components.Generic.Menu.Trigger>
              <Components.FormattingToolbar.Button className="bn-button" label={mt('More text actions', '更多文本操作')} mainTooltip={mt('More text actions', '更多文本操作')} icon={<MoreHorizontal size={17} />} />
            </Components.Generic.Menu.Trigger>
            <Components.Generic.Menu.Dropdown className="bn-menu-dropdown selection-more-menu">
              <Components.Generic.Menu.Label>{mt('More text styles', '更多文字样式')}</Components.Generic.Menu.Label>
              <Components.Generic.Menu.Item checked={!!editor.getActiveStyles().strike} icon={<Strikethrough size={16} />}
                onClick={() => { editor.focus(); editor.toggleStyles({ strike: true }); }}>{mt('Strikethrough', '删除线')}</Components.Generic.Menu.Item>
              <Components.Generic.Menu.Item checked={!!editor.getActiveStyles().code} icon={<Code2 size={16} />}
                onClick={() => { editor.focus(); editor.toggleStyles({ code: true }); }}>{mt('Inline code', '行内代码')}</Components.Generic.Menu.Item>
              <Components.Generic.Menu.Divider />
              <Components.Generic.Menu.Item icon={<Bot size={16} />}
                onClick={() => handlers.sendSelectionToAgent(toolbarRef.current!, quoteRef.current)}>{mt('Send selection to Agent', '发送选区给 Agent')}</Components.Generic.Menu.Item>
              <Components.Generic.Menu.Divider />
              {state.alignment !== undefined && <>
                <Components.Generic.Menu.Label>{mt('Alignment', '对齐方式')}</Components.Generic.Menu.Label>
                {([['left', mt('Align left', '左对齐'), AlignLeft], ['center', mt('Align center', '居中对齐'), AlignCenter], ['right', mt('Align right', '右对齐'), AlignRight]] as const).map(([value, label, Icon]) =>
                  <Components.Generic.Menu.Item key={value} checked={state.alignment === value} icon={<Icon size={16} />} onClick={() => align(value)}>{label}</Components.Generic.Menu.Item>)}
                <Components.Generic.Menu.Divider />
              </>}
              {state.canNest && <Components.Generic.Menu.Item icon={<IndentIncrease size={16} />} onClick={() => { editor.focus(); editor.nestBlock(); }}>{mt('Increase indent', '增加缩进')}</Components.Generic.Menu.Item>}
              {state.canUnnest && <Components.Generic.Menu.Item icon={<IndentDecrease size={16} />} onClick={() => { editor.focus(); editor.unnestBlock(); }}>{mt('Decrease indent', '减少缩进')}</Components.Generic.Menu.Item>}
              <Components.Generic.Menu.Item icon={<RemoveFormatting size={16} />} onClick={() => { editor.focus(); editor.removeStyles({ bold: true, italic: true, underline: true, strike: true, code: true, textColor: 'default', backgroundColor: 'default' }); }}>{mt('Clear text formatting', '清除文字格式')}</Components.Generic.Menu.Item>
            </Components.Generic.Menu.Dropdown>
          </Components.Generic.Menu.Root>
        </>}
      </FormattingToolbar>
    </div>
  );
}

const CALLOUT_TONES = ['default', 'blue', 'green', 'yellow', 'red', 'purple'] as const;

const Callout = createReactBlockSpec(
  { type: 'callout', propSchema: { ...defaultProps, emoji: { default: '💡' } }, content: 'inline' },
  {
    render: ({ block, contentRef, editor }) => {
      useI18n();
      const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
      return <div className={`callout-block ${block.props.emoji ? '' : 'without-icon'}`}
        style={block.props.backgroundColor !== 'default' ? { background: 'transparent' } : undefined}>
        <button className={`callout-emoji ${block.props.emoji ? '' : 'empty'}`} contentEditable={false}
          disabled={!editor.isEditable} aria-label={mt('Change callout icon', '切换提示图标')} onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect(); setPicker({ x: rect.left, y: rect.bottom + 4 });
          }}>
          {block.props.emoji ? <PageIcon icon={block.props.emoji} size={21} /> : <Lightbulb size={16} />}
        </button>
        <div ref={contentRef} className="callout-content" />
        {editor.isEditable && (
          <div className="callout-tone-dots" role="group" contentEditable={false} aria-label={mt('Callout color', '提示框背景色')}>
            {CALLOUT_TONES.map((tone) => (
              <button
                key={tone}
                type="button"
                className={`callout-tone-dot tone-${tone} ${block.props.backgroundColor === tone ? 'is-active' : ''}`}
                aria-label={mt(`Callout ${tone}`, `切换为 ${tone} 色`)}
                onClick={() => editor.updateBlock(block, { props: { backgroundColor: tone } })}
              />
            ))}
          </div>
        )}
        {picker && <EmojiPicker {...picker} value={block.props.emoji} onClose={() => setPicker(null)}
          onChange={emoji => editor.updateBlock(block, { props: { emoji } })} />}
      </div>;
    },
    toExternalHTML: ({ block, contentRef }) => (
      <aside>
        {block.props.emoji && <PageIcon icon={block.props.emoji} size={21} />}
        <div ref={contentRef} />
      </aside>
    ),
  },
);

const PageLink = createReactBlockSpec(
  { type: 'pageLink', propSchema: { ...defaultProps, pageId: { default: '' }, title: { default: mt('Page', '页面') } }, content: 'none' },
  {
    render: ({ block }) => {
      useI18n();
      const { workspace, navigate } = useWorkspace();
      const page = workspace?.pages.find((p) => p.id === block.props.pageId && !p.trashedAt);
      return (
        <button
          contentEditable={false}
          className={`page-link-block ${!page ? 'missing-link' : ''}`}
          onClick={event => page && navigate(page.id, undefined, event.metaKey || event.ctrlKey ? 'new' : undefined)}
        >
          <PageIcon icon={page?.icon} />
          <span>{page ? page.title || mt('Untitled', '无标题') : mt('Page deleted', '页面已删除')}</span>
          <ArrowUpRight size={14} />
        </button>
      );
    },
    toExternalHTML: ({ block }) => (
      <p>
        <a href={`mission://page/${block.props.pageId}`}>{block.props.title}</a>
      </p>
    ),
  },
);

const Mention = createReactInlineContentSpec(
  {
    type: 'pageMention',
    propSchema: { pageId: { default: '' }, title: { default: mt('Page', '页面') } },
    content: 'none',
  },
  {
    render: ({ inlineContent }) => {
      useI18n();
      const { workspace, navigate } = useWorkspace();
      const page = workspace?.pages.find((p) => p.id === inlineContent.props.pageId && !p.trashedAt);
      return (
        <span
          className="page-mention"
          contentEditable={false}
          role="link"
          tabIndex={0}
          onClick={event => page && navigate(page.id, undefined, event.metaKey || event.ctrlKey ? 'new' : undefined)}
          onKeyDown={event => {
            if ((event.key === 'Enter' || event.key === ' ') && page) {
              event.preventDefault();
              navigate(page.id, undefined, event.metaKey || event.ctrlKey ? 'new' : undefined);
            }
          }}
        >
          <PageIcon icon={page?.icon} size={14} />
          {page ? page.title || mt('Untitled', '无标题') : mt('Deleted page', '已删除页面')}
        </span>
      );
    },
    toExternalHTML: ({ inlineContent }) => (
      <a href={`mission://page/${inlineContent.props.pageId}`}>{inlineContent.props.title}</a>
    ),
  },
);

type TocHeadingItem = { id: string; level: number; text: string };
const tocStateCache = new WeakMap<object, { pmDoc: unknown; list: TocHeadingItem[] }>();

const TableOfContents = createReactBlockSpec(
  { type: 'tableOfContents', propSchema: { ...defaultProps }, content: 'none' },
  {
    render: ({ editor }) => {
      useI18n();
      const headings = useEditorState({
        editor,
        selector: ({ editor: ed }) => {
          const pmDoc = (ed as any).prosemirrorView?.state?.doc;
          const prev = tocStateCache.get(ed);
          if (prev && pmDoc && prev.pmDoc === pmDoc) {
            return prev.list;
          }
          const found: TocHeadingItem[] = [];
          if (pmDoc && typeof pmDoc.descendants === 'function') {
            pmDoc.descendants((node: any, _pos: number, parent: any) => {
              if (node?.type?.name === 'heading') {
                const blockId = typeof parent?.attrs?.id === 'string' ? parent.attrs.id : '';
                found.push({
                  id: blockId,
                  level: Number(node.attrs?.level || 1),
                  text: String(node.textContent || ''),
                });
                return false;
              }
              return true;
            });
          } else {
            const collect = (blocks: JsonBlock[]) =>
              blocks.forEach((block) => {
                if (block.type === 'heading') {
                  found.push({
                    id: block.id || '',
                    level: Number(block.props?.level || 1),
                    text: plainText(block.content),
                  });
                }
                if (block.children) collect(block.children);
              });
            collect(ed.document as JsonBlock[]);
          }
          if (
            prev &&
            prev.list.length === found.length &&
            prev.list.every(
              (item, idx) =>
                item.id === found[idx].id &&
                item.level === found[idx].level &&
                item.text === found[idx].text,
            )
          ) {
            tocStateCache.set(ed, { pmDoc, list: prev.list });
            return prev.list;
          }
          tocStateCache.set(ed, { pmDoc, list: found });
          return found;
        },
      });
      return (
        <div className="table-of-contents" contentEditable={false}>
          {headings.length ? (
            headings.map((b) => (
              <button
                key={b.id}
                style={{ paddingLeft: (b.level - 1) * 16 }}
                onClick={(e) => {
                  const scope = e.currentTarget.closest('.page-scroll') || document;
                  scope
                    .querySelector(`[data-id="${CSS.escape(b.id)}"]`)
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              >
                {b.text || mt('Untitled', '无标题')}
              </button>
            ))
          ) : (
            <span>{mt('Add headings and the table of contents appears here.', '添加标题后，目录将显示在这里。')}</span>
          )}
        </div>
      );
    },
    toExternalHTML: () => <p>{mt('Table of contents', '目录')}</p>,
  },
);

const codeBlock = createCodeBlockSpec({
  defaultLanguage: 'text',
  indentLineWithTab: true,
  supportedLanguages: Object.fromEntries(
    [...codeLanguages, ...Object.keys(codeLanguageAliases)].map(language => [language, {
      name: language === 'text' ? mt('Plain text', '纯文本') : language === 'shellscript' ? 'Shell' : language,
    }]),
  ),
});
// Old documents and pasted fences may have aliases or unsupported language IDs.
// Render them without throwing; Core normalizes aliases and preserves the source label.
codeBlock.config = { ...codeBlock.config, propSchema: { ...codeBlock.config.propSchema, originalLanguage: { default: '' } } } as typeof codeBlock.config;
const renderCodeBlock = codeBlock.implementation.render;
codeBlock.implementation.render = function (block, editor) { return renderCodeBlock.call(this, { ...block, props: { ...block.props, language: normalizeCodeLanguage(block.props.language) } }, editor); };
codeBlock.implementation.meta = { ...codeBlock.implementation.meta, highlight: block => normalizeCodeLanguage(block.props.language) };
// BlockNote 0.54.2 render shells: blocks/ListItem/toggleListItem/block.ts and
// blocks/Heading/block.ts (MPL-2.0; see THIRD_PARTY_NOTICES.md). Keep its parsing,
// export and shortcuts; inject only the public createToggleWrapper UI-state adapter.
// Keep createSpec.ts's wrapInBlockStructure decoration for content DOM and fold CSS.
const toggleListItem: typeof defaultBlockSpecs.toggleListItem = {
  ...defaultBlockSpecs.toggleListItem,
  implementation: { ...defaultBlockSpecs.toggleListItem.implementation, render(block, editor) {
    const contentDOM = document.createElement('p');
    return wrapInBlockStructure({ ...createToggleWrapper(block, editor, contentDOM, toggleState), contentDOM }, block.type, block.props, defaultBlockSpecs.toggleListItem.config.propSchema, false, this.blockContentDOMAttributes);
  } },
};
const heading: typeof defaultBlockSpecs.heading = {
  ...defaultBlockSpecs.heading,
  implementation: { ...defaultBlockSpecs.heading.implementation, render(block, editor) {
    const contentDOM = document.createElement(`h${block.props.level}`);
    return wrapInBlockStructure({ ...createToggleWrapper(block, editor, contentDOM, toggleState), contentDOM }, block.type, block.props, defaultBlockSpecs.heading.config.propSchema, false, this.blockContentDOMAttributes);
  } },
};
export const schema = withMultiColumn(
  BlockNoteSchema.create({
    blockSpecs: {
      ...defaultBlockSpecs,
      toggleListItem,
      heading,
      codeBlock,
      mermaid: MermaidBlock(),
      equation: Equation(),
      bookmark: Bookmark(),
      breadcrumb: Breadcrumb(),
      button: ButtonBlock(),
      callout: Callout(),
      pageLink: PageLink(),
      tableOfContents: TableOfContents(),
      databaseView: InlineDatabaseSpec(),
      syncedBlock: syncedBlockSpec((page, theme, readOnly, blockId, hostPageId) => (
        <Editor
          key={`${hostPageId || 'root'}:${blockId || 'sync'}:${page.id}`}
          page={page}
          theme={theme}
          readOnly={readOnly}
        />
      )),
    },
    inlineContentSpecs: { ...defaultInlineContentSpecs, pageMention: Mention, inlineMath: InlineMath, customEmoji: CustomEmojiSpec },
    styleSpecs: {
      ...defaultStyleSpecs,
      code: createStyleSpecFromTipTapMark(defaultStyleSpecs.code.implementation.mark.extend({ excludes: '' }), 'boolean'),
    },
  }),
);
export function editorDictionary() {
  const base = isZh() ? zh : en;
  return {
    ...base,
    multi_column: isZh() ? columnLocales.zh : columnLocales.en,
    placeholders: {
      ...base.placeholders,
      default: mt("Enter text, or type '/' for commands", "输入文字，或按 '/' 选择块类型"),
      emptyDocument: mt("Enter text, or type '/' for commands", "输入文字，或按 '/' 选择块类型"),
    },
  };
}
export function createExportEditor() {
  return BlockNoteEditor.create({
    schema,
    dictionary: editorDictionary(),
    links: { isValidLink: isSupportedMissionLink },
  });
}

export { saveAsset } from '../../../../shared/mission-notebook/content/assets';

const normalizedSourceCache = new WeakMap<JsonBlock[], string>();
function normalizedBlockSource(blocks: JsonBlock[]): string {
  let cached = normalizedSourceCache.get(blocks);
  if (cached === undefined) {
    cached = blockSource(normalizeBlocks(blocks));
    normalizedSourceCache.set(blocks, cached);
  }
  return cached;
}

export function Editor({
  page,
  theme,
  autoFocus = false,
  readOnly = false,
}: {
  page: Page;
  theme: 'light' | 'dark';
  autoFocus?: boolean;
  readOnly?: boolean;
}) {
  const { language } = useI18n();
  const { patch, workspace, create, navigate, notify, getCurrentPage, setCommentPanel, setModal, runCommand, blockTarget } =
    useWorkspace();
  const editorContainer = useRef<HTMLDivElement>(null);
  const [selectionAI, setSelectionAI] = useState<SelectionAIRequest | null>(null);
  const [emojiUpload, setEmojiUpload] = useState<{ x: number; y: number } | null>(null);
  const [wrappedCodeBlockIds, setWrappedCodeBlockIds] = useState<Set<string>>(() => new Set());
  const [hoveredCodeBlock, setHoveredCodeBlock] = useState<{ el: HTMLElement; blockId: string; top: number; right: number } | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const codeCopyTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    setCodeCopied(false);
    if (codeCopyTimerRef.current !== undefined) {
      window.clearTimeout(codeCopyTimerRef.current);
      codeCopyTimerRef.current = undefined;
    }
  }, [hoveredCodeBlock?.blockId]);
  useEffect(() => {
    setWrappedCodeBlockIds(new Set());
    setHoveredCodeBlock(null);
  }, [page.id]);
  useEffect(() => () => {
    if (codeCopyTimerRef.current !== undefined) window.clearTimeout(codeCopyTimerRef.current);
  }, []);
  const lastLinkActionRef = useRef<{ url: string; at: number } | null>(null);
  const activateEditorLinkRef = useRef<(url: string, metaOrCtrl: boolean) => void>(() => {});
  const editor = useCreateBlockNote({
    schema,
    dropCursor: multiColumnDropCursor,
    extensions: [
      NotionShortcuts(),
      SyntaxHighlightingExtension({
        createHighlighter: () => import('../highlight').then((module) => module.highlighter),
      }),
    ],
    dictionary: editorDictionary(),
    initialContent: page.blocks.length ? (page.blocks as any) : undefined,
    pasteHandler: ({ event, editor: activeEditor, defaultPasteHandler }) => {
      const html = event.clipboardData?.getData('text/html');
      const sourceId = html
        ? new DOMParser()
            .parseFromString(html, 'text/html')
            .querySelector('[data-mini-notion-sync]')
            ?.getAttribute('data-mini-notion-sync')
        : undefined;
      const source = sourceId ? getCurrentPage(sourceId) : undefined;
      if (!source?.syncedSource || source.trashedAt) {
        // BlockNote inserts a closed, full-document blockGroup as children of
        // a blank destination paragraph. That creates an extra indent guide on
        // every cut/paste cycle. Replace that empty top-level placeholder with
        // actual sibling blocks, preserving rich formatting and genuine nests.
        const internal = event.clipboardData?.getData('blocknote/html') || '';
        if (isFullDocumentClipboard(internal) && activeEditor.prosemirrorView.state.selection.empty) {
          const target = activeEditor.getTextCursorPosition().block;
          if (activeEditor.document.some(block => block.id === target.id) && isEmptyRootParagraph(target)) {
            try {
              const pasted = unwrapEmptyPasteParents(activeEditor.tryParseHTMLToBlocks(internal));
              if (pasted.length) {
                activeEditor.replaceBlocks([target], normalizeBlocks(pasted, true) as any);
                return true;
              }
            } catch { /* Leave unknown clipboard formats to BlockNote's fallback. */ }
          }
        }
        return defaultPasteHandler();
      }
      event.preventDefault();
      const block = activeEditor.getTextCursorPosition().block;
      const targetPageId = committedPageIdRef.current;
      void (async () => {
        try {
          cancelScheduledFlush();
          flushPendingRef.current(targetPageId);
          await runCommand('sync.link', {
            sourceId,
            pageId: targetPageId,
            afterId: block.id,
            replaceEmptyId: block.id,
          });
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error));
        }
      })();
      return true;
    },
    uploadFile: async (file) => {
      try {
        return await saveAsset(file);
      } catch (error) {
        notify(mt('Attachment save failed. Please try again.', '附件保存失败，请重试'));
        throw error;
      }
    },
    links: {
      isValidLink: isSupportedMissionLink,
      onClick: (event) => {
        const url = (event.target as HTMLElement).closest('a')?.getAttribute('href');
        if (!url) return;
        activateEditorLinkRef.current(url, Boolean(event.metaKey || event.ctrlKey));
      },
    },
  });

  const syncedBlocks = useRef({
    blocks: page.blocks,
    source: '',
  });
  // Keystrokes only mark the document dirty. A 380ms trailing debounce + idle slice
  // serializes the BlockNote tree once typing settles, while page switch / unmount / blur / save flush synchronously.
  const dirtyRef = useRef(false);
  const dirtyEpochRef = useRef(0);
  const markDirty = () => {
    dirtyRef.current = true;
    dirtyEpochRef.current += 1;
  };
  const timerRef = useRef<number | undefined>(undefined);
  const idleFlushRef = useRef<number | undefined>(undefined);
  const idleFlushKindRef = useRef<'idle' | 'timeout' | null>(null);
  const lastSentJsonRef = useRef('');
  const cancelScheduledFlush = () => {
    if (timerRef.current !== undefined) {
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    if (idleFlushRef.current !== undefined) {
      const idleApi = window as unknown as { cancelIdleCallback?: (id: number) => void };
      if (idleFlushKindRef.current === 'idle' && idleApi.cancelIdleCallback) {
        idleApi.cancelIdleCallback(idleFlushRef.current);
      } else {
        window.clearTimeout(idleFlushRef.current);
      }
      idleFlushRef.current = undefined;
      idleFlushKindRef.current = null;
    }
  };
  useEffect(() => {
    if (dirtyRef.current || lastSentJsonRef.current) return;
    let cancelled = false;
    const populate = () => {
      if (cancelled || dirtyRef.current || lastSentJsonRef.current) return;
      lastSentJsonRef.current = JSON.stringify(editor.document);
    };
    const idleApi = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (idleApi.requestIdleCallback) {
      const id = idleApi.requestIdleCallback(populate, { timeout: 300 });
      return () => {
        cancelled = true;
        idleApi.cancelIdleCallback?.(id);
      };
    }
    const id = window.setTimeout(populate, 48);
    return () => {
      cancelled = true;
      window.clearTimeout(id);
    };
  }, [editor, page.id]);
  const applyingExternal = useRef(false);
  const composingRef = useRef(false);
  const [compositionEpoch, setCompositionEpoch] = useState(0);
  const replaceContent = (blocks: JsonBlock[]) => {
    const nextSource = normalizedBlockSource(blocks);
    syncedBlocks.current.blocks = blocks;
    syncedBlocks.current.source = nextSource;
    applyingExternal.current = true;
    try {
      if (nextSource !== normalizedBlockSource(editor.document as JsonBlock[]))
        editor.replaceBlocks(editor.document, blocks as any);
      // BlockNote fills in default props. Rendering those defaults is not an edit.
      lastSentJsonRef.current = JSON.stringify(editor.document);
      dirtyRef.current = false;
      cancelScheduledFlush();
    } finally {
      applyingExternal.current = false;
    }
  };
  const committedPageIdRef = useRef(page.id);
  activateEditorLinkRef.current = (rawUrl: string, metaOrCtrl: boolean) => {
    const url = rawUrl.trim();
    if (!url) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (
      lastLinkActionRef.current &&
      lastLinkActionRef.current.url === url &&
      now - lastLinkActionRef.current.at < 120
    ) {
      return;
    }
    lastLinkActionRef.current = { url, at: now };

    if (/^(?:mission|mininotion):\/\/page\//i.test(url)) {
      const ref = pageReference(url);
      navigate(ref.pageId, ref.blockId, metaOrCtrl ? 'new' : undefined);
      return;
    }
    const parsedHub = parseHubEntityUri(url);
    if (parsedHub) {
      if (parsedHub.kind === 'mission' && parsedHub.pageId) {
        navigate(parsedHub.pageId, parsedHub.blockId, metaOrCtrl ? 'new' : undefined);
        return;
      }
      const hostPageId = committedPageIdRef.current;
      const originLabel =
        getCurrentPage(hostPageId)?.title?.trim() || page.title?.trim() || mt('Records', 'Records 议题');
      void openHubEntity(parsedHub, {
        mode: metaOrCtrl ? 'jump' : 'peek',
        origin: {
          label: originLabel,
          onReturn: () => {
            void openHubEntity({ kind: 'mission', pageId: hostPageId, title: originLabel });
          },
        },
      });
      return;
    }
    if (window.native) void window.native.openExternal(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  const decorateProvenanceRafRef = useRef(0);
  const scheduleDecorateProvenanceLinks = () => {
    if (decorateProvenanceRafRef.current) return;
    decorateProvenanceRafRef.current = requestAnimationFrame(() => {
      decorateProvenanceRafRef.current = 0;
      const root = editorContainer.current;
      if (!root) return;
      const anchors = root.querySelectorAll<HTMLAnchorElement>('a[href^="aexus://"]');
      anchors.forEach((anchor) => {
        const href = anchor.getAttribute('href') || '';
        if (anchor.dataset.aexusUri === href) return;
        const parsed = parseHubEntityUri(href);
        if (!parsed) return;
        const domain = hubEntityDomain(parsed);
        anchor.classList.add('aexus-provenance-link', 'hub-provenance-pill');
        anchor.dataset.aexusUri = href;
        anchor.dataset.sourceView = domain;
        if (!anchor.title) {
          anchor.title = mt(
            'Click for Quick Peek · ⌘+Click to Jump to Source',
            '单击侧滑速览 · ⌘+单击直达原处',
          );
        }
      });
    });
  };
  useEffect(() => {
    scheduleDecorateProvenanceLinks();
    return () => {
      if (decorateProvenanceRafRef.current) {
        cancelAnimationFrame(decorateProvenanceRafRef.current);
        decorateProvenanceRafRef.current = 0;
      }
    };
  }, [page.id, page.blocks, language]);
  const onChangeRef = useRef<(blocks: JsonBlock[], pageId?: string) => boolean>(() => true);
  onChangeRef.current = (blocks, targetPageId = committedPageIdRef.current) => {
    if (!patch(targetPageId, { blocks })) {
      if (targetPageId === committedPageIdRef.current) {
        const saved = getCurrentPage(targetPageId)?.blocks;
        if (saved) replaceContent(saved);
      }
      return false;
    }
    return true;
  };
  // Synchronous flush used by page switch, blur, unmount, explicit save, host navigation and Command+Q.
  // Bound to committedPageIdRef so a page prop switch never leaks edits into the next page.
  const flushPendingRef = useRef<(pageId?: string) => void>(() => {});
  flushPendingRef.current = (targetPageId = committedPageIdRef.current) => {
    cancelScheduledFlush();
    if (!dirtyRef.current) return;
    const flushEpoch = dirtyEpochRef.current;
    const blocks = editor.document as JsonBlock[];
    const serialized = JSON.stringify(blocks);
    if (serialized === lastSentJsonRef.current) {
      if (dirtyEpochRef.current === flushEpoch) dirtyRef.current = false;
      return;
    }
    lastSentJsonRef.current = serialized;
    syncedBlocks.current = { blocks, source: normalizedBlockSource(blocks) };
    onChangeRef.current(blocks, targetPageId);
    if (dirtyEpochRef.current === flushEpoch) {
      dirtyRef.current = false;
    }
  };
  useLayoutEffect(() => {
    const activeId = page.id;
    committedPageIdRef.current = activeId;
    return () => {
      flushPendingRef.current(activeId);
      lastSentJsonRef.current = '';
    };
  }, [editor, page.id]);
  const scheduleFlush = () => {
    cancelScheduledFlush();
    const scheduledPageId = committedPageIdRef.current;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      if (composingRef.current) return;
      const idleApi = window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (idleApi.requestIdleCallback) {
        idleFlushKindRef.current = 'idle';
        idleFlushRef.current = idleApi.requestIdleCallback(
          () => {
            idleFlushRef.current = undefined;
            idleFlushKindRef.current = null;
            if (composingRef.current) return;
            flushPendingRef.current(scheduledPageId);
          },
          { timeout: 220 },
        );
      } else {
        idleFlushKindRef.current = 'timeout';
        idleFlushRef.current = window.setTimeout(() => {
          idleFlushRef.current = undefined;
          idleFlushKindRef.current = null;
          if (composingRef.current) return;
          flushPendingRef.current(scheduledPageId);
        }, 16);
      }
    }, 380);
  };
  const commentSelection = () => {
    const block = editor.getSelection()?.blocks[0] || editor.getTextCursorPosition().block;
    setCommentPanel({
      pageId: page.id,
      blockId: block.id,
      quote: window.getSelection()?.toString() || plainText(block.content),
    });
  };
  const sendSelectionToAgent = (anchor: HTMLElement, quote: string) => {
    const block = editor.getSelection()?.blocks[0] || editor.getTextCursorPosition().block;
    const rect = anchor.getBoundingClientRect();
    setSelectionAI({ context: { pageId: page.id, title: page.title, blockId: block.id,
      quote: quote || editor.getSelectedText() || window.getSelection()?.toString() || plainText(block.content) },
      x: Math.max(8, Math.min(rect.left, window.innerWidth - 388)),
      y: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 420)), id: Date.now() });
  };
  useEffect(() => {
    const element = editorContainer.current;
    if (!element) return;
    const selectDocument = () => {
      editor.transact((tr) => tr.setSelection(new AllSelection(tr.doc)));
      editor.focus();
    };
    const selectAll = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'j') {
        event.preventDefault();
        event.stopPropagation();
        nativeSelectionAgent();
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 'a' &&
        (event.target as HTMLElement).closest('[data-editor-page]') === element &&
        !(event.target as HTMLElement).closest('.inline-database')
      ) {
        event.preventDefault();
        event.stopPropagation();
        selectDocument();
      }
    };
    const nativeSelectAll = () => {
      const active = document.activeElement;
      if (active?.closest('[data-editor-page]') === element && !active.closest('.inline-database')) selectDocument();
    };
    const nativeComment = () => {
      if (document.activeElement?.closest('[data-editor-page]') === element) commentSelection();
    };
    const nativeSelectionAgent = () => {
      if (document.activeElement?.closest('[data-editor-page]') !== element) return;
      const quote = editor.getSelectedText() || window.getSelection()?.toString();
      if (quote) sendSelectionToAgent(element.querySelector<HTMLElement>('.selection-toolbar') || element, quote);
    };
    const handleQuickInsert = (event: Event) => {
      const detail = (event as CustomEvent<{ pageId?: string; kind?: string }>).detail;
      if (!detail || detail.pageId !== page.id || !detail.kind || !editor.isEditable) return;
      const docs = editor.document;
      let anchor = docs[docs.length - 1];
      try {
        const cur = editor.getTextCursorPosition()?.block;
        if (cur) anchor = cur;
      } catch {
        /* fallback to last block */
      }
      if (!anchor) return;

      let spec: any = null;
      if (detail.kind === 'heading') {
        spec = { type: 'heading', props: { level: 2 }, content: '' };
      } else if (detail.kind === 'todo') {
        spec = { type: 'checkListItem', props: { checked: false }, content: '' };
      } else if (detail.kind === 'callout') {
        spec = { type: 'callout', props: { emoji: 'icon:Lightbulb:yellow', backgroundColor: 'yellow' }, content: '' };
      } else if (detail.kind === 'toggle') {
        spec = { type: 'toggleListItem', content: '' };
      } else if (detail.kind === 'table') {
        spec = {
          type: 'table',
          content: {
            type: 'tableContent',
            rows: [
              { cells: [mt('Item', '事项'), mt('Owner', '负责人'), mt('Status', '状态')] },
              { cells: ['', '', ''] },
            ],
          },
        };
      } else if (detail.kind === 'code') {
        spec = { type: 'codeBlock', props: { language: 'typescript' }, content: '' };
      } else if (detail.kind === 'mermaid') {
        spec = {
          type: 'mermaid',
          props: {
            code: 'flowchart LR\n  Idea["Idea"] --> Plan["Plan"] --> Ship["Ship"]',
          },
        };
      } else if (detail.kind === 'taskdb') {
        const title = getCurrentPage(page.id)?.title;
        const source = create(
          {
            parentId: page.id,
            title: mt(`${title || 'Page'} · Agent Task Board`, `${title || '页面'} · Agent 任务看板`),
            icon: 'icon:ListTodo:blue',
            database: createAgentTaskDatabase('board'),
            fullWidth: true,
          },
          false,
        );
        spec = {
          type: 'databaseView',
          props: { databaseId: source.id, title: source.title },
        };
      }
      if (!spec) return;

      const anchorIsEmptyParagraph =
        anchor.type === 'paragraph' &&
        (!anchor.content || (Array.isArray(anchor.content) && anchor.content.length === 0));
      let inserted: any = null;
      if (anchorIsEmptyParagraph && spec.type !== 'table' && spec.type !== 'mermaid' && spec.type !== 'databaseView') {
        inserted = editor.updateBlock(anchor, spec);
      } else {
        const list = editor.insertBlocks([spec], anchor, 'after');
        inserted = list[0];
      }
      markDirty();
      scheduleFlush();
      editor.focus();
      if (inserted && spec.type !== 'table' && spec.type !== 'mermaid' && spec.type !== 'databaseView') {
        try {
          editor.setTextCursorPosition(inserted, 'end');
        } catch {
          /* block may not accept text cursor */
        }
      }
    };
    element.addEventListener('keydown', selectAll);
    window.addEventListener('mini:select-all', nativeSelectAll);
    window.addEventListener('mini:comment-selection', nativeComment);
    window.addEventListener('mini:selection-agent', nativeSelectionAgent);
    window.addEventListener('mini:insert-block', handleQuickInsert);
    return () => {
      element.removeEventListener('keydown', selectAll);
      window.removeEventListener('mini:select-all', nativeSelectAll);
      window.removeEventListener('mini:comment-selection', nativeComment);
      window.removeEventListener('mini:selection-agent', nativeSelectionAgent);
      window.removeEventListener('mini:insert-block', handleQuickInsert);
    };
  }, [editor, page.id]);
  useEffect(() => {
    if (autoFocus) {
      editor.focus();
      editor.setTextCursorPosition(editor.document[0], 'start');
    }
  }, [editor, autoFocus]);
  useEffect(() => {
    const currentPageId = page.id;
    return () => flushPendingRef.current(currentPageId);
  }, [editor, page.id]);
  useEffect(() => {
    // When window.native.onFlush is present, hostAdapter already bridges onPluginFlush -> onFlush
    // in reverse registration order so leaf editors flush before WorkspaceProvider.
    const flushActive = () => flushPendingRef.current(committedPageIdRef.current);
    const stopNativeFlush = window.native?.onFlush?.(async () => flushActive());
    const stopPluginFlush = stopNativeFlush ? undefined : onPluginFlush(async () => flushActive());
    const onCaptureSaveKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
        flushActive();
      }
    };
    const onVisibility = () => {
      if (document.hidden) flushActive();
    };
    const onSurfaceInactive = () => {
      flushActive();
      setEmojiUpload(null);
      setSelectionAI(null);
      setHoveredCodeBlock(null);
    };
    window.addEventListener('keydown', onCaptureSaveKey, true);
    window.addEventListener('beforeunload', flushActive);
    window.addEventListener('pagehide', flushActive);
    window.addEventListener('mini:flush', flushActive);
    window.addEventListener('mini:surface-inactive', onSurfaceInactive);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onCaptureSaveKey, true);
      window.removeEventListener('beforeunload', flushActive);
      window.removeEventListener('pagehide', flushActive);
      window.removeEventListener('mini:flush', flushActive);
      window.removeEventListener('mini:surface-inactive', onSurfaceInactive);
      document.removeEventListener('visibilitychange', onVisibility);
      stopPluginFlush?.();
      stopNativeFlush?.();
    };
  }, []);
  useEffect(() => {
    // Defer external block reconciliation while CJK IME composition is active;
    // compositionEpoch triggers a clean merge pass immediately on onCompositionEnd.
    if (composingRef.current) return;
    // A delayed React effect must not replace text typed after that render.
    if (page.id !== committedPageIdRef.current) return;
    if (page.blocks !== getCurrentPage(committedPageIdRef.current)?.blocks) return;
    if (page.blocks === syncedBlocks.current.blocks) return;
    const sourceJson =
      syncedBlocks.current.source || (syncedBlocks.current.source = normalizedBlockSource(syncedBlocks.current.blocks));
    if (normalizedBlockSource(page.blocks) === sourceJson) {
      syncedBlocks.current.blocks = page.blocks;
      return;
    }
    // Local keystrokes may not be debounced yet. Merge them with the incoming
    // remote blocks (for example a button appended through the Core API) so
    // neither side loses content; fall back to the last local document if the
    // same block was edited on both sides.
    if (dirtyRef.current) {
      let merged: JsonBlock[] | undefined;
      try {
        merged = mergeChanges(
          syncedBlocks.current.blocks,
          editor.document as JsonBlock[],
          page.blocks,
          'page.blocks',
        ) as JsonBlock[];
      } catch {
        merged = undefined;
      }
      if (merged) {
        replaceContent(merged);
        const normalizedMerged = editor.document as JsonBlock[];
        lastSentJsonRef.current = JSON.stringify(normalizedMerged);
        syncedBlocks.current = {
          blocks: normalizedMerged,
          source: normalizedBlockSource(normalizedMerged),
        };
        onChangeRef.current(normalizedMerged, committedPageIdRef.current);
      } else flushPendingRef.current(committedPageIdRef.current);
      return;
    }
    replaceContent(page.blocks);
  }, [editor, page.blocks, compositionEpoch]);

  useEffect(() => {
    if (!blockTarget || blockTarget.pageId !== page.id) return;
    const frame = requestAnimationFrame(() => {
      const element = document.querySelector<HTMLElement>(`[data-editor-page="${CSS.escape(page.id)}"] [data-id="${CSS.escape(blockTarget.blockId)}"]`);
      if (element) revealContent(element);
    });
    return () => cancelAnimationFrame(frame);

  }, [editor, blockTarget, page.id, page.blocks]);


  useEffect(() => {
    const focus = (e: Event) => {
      if ((e as CustomEvent).detail === committedPageIdRef.current) {
        editor.focus();
        editor.setTextCursorPosition(editor.document[0], 'start');
      }
    };
    const restore = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string; blocks?: JsonBlock[] }>).detail;
      const targetId = committedPageIdRef.current;
      if (!detail || detail.id !== targetId || !Array.isArray(detail.blocks)) return;
      composingRef.current = false;
      if (dirtyRef.current) {
        flushPendingRef.current(targetId);
      }
      dirtyEpochRef.current += 1;
      replaceContent(detail.blocks);
    };
    window.addEventListener('mini:focus', focus);
    window.addEventListener('mini:restore', restore);
    return () => {
      window.removeEventListener('mini:focus', focus);
      window.removeEventListener('mini:restore', restore);
    };
  }, [editor, page.id]);

  useEffect(() => {
    const root = editorContainer.current;
    if (!root) return;
    let moveRaf = 0;
    let scrollRaf = 0;
    let pendingTarget: EventTarget | null = null;
    const resolveCodeEl = (blockId: string, fallbackEl: HTMLElement | null) => {
      if (fallbackEl && root.contains(fallbackEl)) return fallbackEl;
      if (!blockId) return null;
      return root.querySelector<HTMLElement>(`[data-id="${CSS.escape(blockId)}"] [data-content-type="codeBlock"]`);
    };
    const syncOverlay = (target: EventTarget | null) => {
      const node = target instanceof Element ? target : null;
      if (node?.closest('.code-block-actions')) return;
      const codeEl = node?.closest<HTMLElement>('[data-content-type="codeBlock"]');
      if (!codeEl || !root.contains(codeEl)) {
        setHoveredCodeBlock((prev) => (prev === null ? prev : null));
        return;
      }
      const blockId = codeEl.closest<HTMLElement>('[data-id]')?.getAttribute('data-id') || '';
      const rootRect = root.getBoundingClientRect();
      const rect = codeEl.getBoundingClientRect();
      const top = Math.max(4, rect.top - rootRect.top + 6);
      const right = Math.max(8, rootRect.right - rect.right + 8);
      setHoveredCodeBlock((prev) =>
        prev &&
        prev.el === codeEl &&
        prev.blockId === blockId &&
        Math.abs(prev.top - top) < 0.5 &&
        Math.abs(prev.right - right) < 0.5
          ? prev
          : { el: codeEl, blockId, top, right },
      );
    };
    const onMove = (e: PointerEvent) => {
      pendingTarget = e.target;
      if (moveRaf) return;
      moveRaf = requestAnimationFrame(() => {
        moveRaf = 0;
        syncOverlay(pendingTarget);
      });
    };
    const onFocus = (e: FocusEvent) => syncOverlay(e.target);
    const onLeave = () => {
      if (moveRaf) {
        cancelAnimationFrame(moveRaf);
        moveRaf = 0;
      }
      setHoveredCodeBlock((prev) => (prev === null ? prev : null));
    };
    // Keep the floating code actions anchored (or hide them) while any pane scrolls.
    const onScroll = () => {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        setHoveredCodeBlock((prev) => {
          if (!prev) return prev;
          const liveEl = resolveCodeEl(prev.blockId, prev.el);
          if (!liveEl) return null;
          const rect = liveEl.getBoundingClientRect();
          if (rect.bottom < 0 || rect.top > window.innerHeight) return null;
          const rootRect = root.getBoundingClientRect();
          const top = Math.max(4, rect.top - rootRect.top + 6);
          const right = Math.max(8, rootRect.right - rect.right + 8);
          if (prev.el === liveEl && Math.abs(prev.top - top) < 0.5 && Math.abs(prev.right - right) < 0.5) return prev;
          return { ...prev, el: liveEl, top, right };
        });
      });
    };
    root.addEventListener('pointermove', onMove, { passive: true });
    root.addEventListener('focusin', onFocus);
    root.addEventListener('pointerleave', onLeave);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      if (moveRaf) cancelAnimationFrame(moveRaf);
      if (scrollRaf) cancelAnimationFrame(scrollRaf);
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('focusin', onFocus);
      root.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, []);

  const buildPageMentionSuggestions = (rawQuery: string) => {
    const q = rawQuery.trim().toLocaleLowerCase();
    const candidates = workspace!.pages
      .filter((p) => !p.trashedAt && !isInternalPage(p, workspace!.pages) && p.id !== page.id)
      .filter((p) => !q || p.title.toLocaleLowerCase().includes(q))
      .sort((a, b) => {
        const at = a.title.toLocaleLowerCase();
        const bt = b.title.toLocaleLowerCase();
        if (q) {
          const aExact = at === q ? 0 : at.startsWith(q) ? 1 : 2;
          const bExact = bt === q ? 0 : bt.startsWith(q) ? 1 : 2;
          if (aExact !== bExact) return aExact - bExact;
        }
        return b.updatedAt - a.updatedAt;
      })
      .slice(0, 30);

    const items = candidates.map((p) => {
      const trail = ancestors(workspace!.pages, p.id)
        .map((anc) => anc.title || mt('Untitled', '无标题'))
        .join(' / ');
      return {
        title: p.title || mt('Untitled', '无标题'),
        subtext: trail || undefined,
        icon: <PageIcon icon={p.icon} />,
        onItemClick: () =>
          editor.insertInlineContent([
            { type: 'pageMention', props: { pageId: p.id, title: p.title || mt('Untitled', '无标题') } },
            ' ',
          ]),
      };
    });

    const trimmed = rawQuery.trim();
    if (trimmed && !candidates.some((p) => p.title.trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase())) {
      items.push({
        title: mt(`Create "${trimmed}" and link`, `新建子页面「${trimmed}」并引用`),
        subtext: mt('Creates a new subpage under this page', '在当前页面下创建新子页面并插入行内链接'),
        icon: <FilePlus size={16} />,
        onItemClick: () => {
          const child = create({ parentId: page.id, title: trimmed, icon: 'icon:FileText:blue' }, false);
          editor.insertInlineContent([
            { type: 'pageMention', props: { pageId: child.id, title: trimmed } },
            ' ',
          ]);
        },
      });
    }
    return items;
  };

  const slashMenuItems = useMemo(
    () => [
      ...getDefaultReactSlashMenuItems(editor),
      ...Object.entries(iconColors).flatMap(([color, tone]) => {
        const colorName = isZh() ? tone.name : color.charAt(0).toUpperCase() + color.slice(1);
        return (['textColor', 'backgroundColor'] as const).map((field) => {
          const background = field === 'backgroundColor';
          return {
            title: background ? mt(`${colorName} background`, `${tone.name}背景`) : mt(`${colorName} text`, `${tone.name}文字`),
            subtext: background ? mt('Change the background color of the current block', '更改当前块的背景色') : mt('Change the text color of the current block', '更改当前块的文字颜色'),
            aliases: [
              color + (background ? ' background' : ''),
              tone.name + (background ? '背景' : '文字'),
              colorName + (background ? ' background' : ' text'),
            ],
            group: mt('Colors', '颜色'),
            icon: <ColorSwatch color={color} background={background} />,
            onItemClick: () => {
              const block = editor.getTextCursorPosition().block;
              if (!Object.hasOwn(editor.schema.blockSchema[block.type].propSchema, field)) return;
              rememberColor(field, color);
              editor.updateBlock(block, { props: { [field]: color } });
            },
          };
        });
      }),
      {
        title: mt('Duplicate block', '复制块'),
        aliases: ['duplicate', 'duplicate block', '复制'],
        group: mt('Actions', '操作'),
        icon: <Copy size={20} />,
        onItemClick: async () => {
          try {
            const targetPageId = committedPageIdRef.current;
            const block = editor.getTextCursorPosition().block;
            cancelScheduledFlush();
            const currentBlocks = getCurrentPage(targetPageId)?.blocks || [];
            const hasBlock = flattenBlocks(currentBlocks).some((item) => item.block.id === block.id);
            // Flush both unflushed (<60ms) new blocks and cleared "/duplicate" query text before cloning.
            if (!hasBlock || dirtyRef.current) {
              flushPendingRef.current(targetPageId);
            }
            await runCommand('block.duplicate', { pageId: targetPageId, blockId: block.id });
          } catch (err) {
            notify(String(err));
          }
        },
      },
      {
        title: mt('Delete block', '删除块'),
        aliases: ['delete', 'remove', 'delete block', '删除'],
        group: mt('Actions', '操作'),
        icon: <Trash2 size={20} />,
        onItemClick: async () => {
          try {
            const targetPageId = committedPageIdRef.current;
            const block = editor.getTextCursorPosition().block;
            cancelScheduledFlush();
            const currentBlocks = getCurrentPage(targetPageId)?.blocks || [];
            const hasBlock = flattenBlocks(currentBlocks).some((item) => item.block.id === block.id);
            if (!hasBlock || dirtyRef.current) {
              flushPendingRef.current(targetPageId);
            }
            await runCommand('block.delete', { pageId: targetPageId, ids: [block.id] });
          } catch (err) {
            notify(String(err));
          }
        },
      },
      {
        title: mt('Deploy Agent task', '布置 Agent 任务'),
        subtext: mt('Add a scheduled, recurring, event-driven or supervised task for this page', '为当前页面添加定时、重复、事件驱动或督办任务'),
        aliases: ['task', 'schedule', 'mission', '任务', '定时', '重复', '督办'],
        group: mt('Actions', '操作'),
        icon: <ListTodo size={20} />,
        onItemClick: () => setModal({ type: 'page-task-composer', pageId: committedPageIdRef.current }),
      },
      {
        title: mt('Button', '按钮'),
        subtext: mt('Run multi-step actions with one click', '一键执行多步操作'),
        aliases: ['button', '按钮'],
        group: mt('Advanced', '高级块'),
        icon: <MousePointer2 size={20} />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'button' }),
      },
      {
        title: mt('Run workflow', '运行工作流'),
        subtext: mt('Dispatch an AI employee, create a persistent goal or schedule a workflow', '一键派发 AI 员工、创建督办目标或定时工作流'),
        aliases: ['workflow', '工作流', 'agent', 'ai'],
        group: mt('Advanced', '高级块'),
        icon: <Zap size={18} />,
        onItemClick: () =>
          insertOrUpdateBlockForSlashMenu(editor, {
            type: 'button',
            props: {
              label: mt('Run workflow', '运行工作流'),
              actions: JSON.stringify([
                {
                  id: crypto.randomUUID(),
                  type: 'agent',
                  target: 'current',
                  deliveryMode: 'direct',
                  grantPageAccess: 'read',
                  prompt: mt(
                    'Read the current page "{{title}}" (pageId={{pageId}}) and follow up on the workflow as instructed.',
                    '请阅读当前页面「{{title}}」（pageId={{pageId}}），并按要求执行后续工作流。',
                  ),
                },
              ]),
            },
          }),
      },
      ...getMultiColumnSlashMenuItems(editor).map((item) => ({ ...item, group: mt('Advanced', '高级块') })),
      {
        title: mt('Synced block', '同步块'),
        subtext: mt('Edit the same content in multiple places', '同一份内容，在多处同步编辑'),
        aliases: ['synced', 'sync', '同步'],
        group: mt('Advanced', '高级块'),
        icon: <RefreshCw size={20} />,
        onItemClick: async () => {
          try {
            const targetPageId = committedPageIdRef.current;
            const block = editor.getTextCursorPosition().block;
            cancelScheduledFlush();
            const currentBlocks = getCurrentPage(targetPageId)?.blocks || [];
            const hasBlock = flattenBlocks(currentBlocks).some((item) => item.block.id === block.id);
            if (!hasBlock || dirtyRef.current) {
              flushPendingRef.current(targetPageId);
            }
            await runCommand('sync.create', {
              pageId: targetPageId,
              blockIds: [block.id],
              blocks: [{ type: 'paragraph', content: '' }],
            });
          } catch (err) {
            notify(String(err));
          }
        },
      },
      {
        title: mt('Reference synced content', '引用同步内容'),
        subtext: mt('Choose existing shared content', '选择已有的共享内容'),
        aliases: ['link synced', '引用同步'],
        group: mt('Advanced', '高级块'),
        icon: <Link2 size={20} />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'syncedBlock' }),
      },
      {
        title: mt('Agent task database', 'Agent 任务数据库'),
        subtext: mt('Create a multi-view task database on this page (table, board, calendar, timeline, plan)', '在当前页面创建多视图任务数据库（表格、看板、日历、时间线、日程）'),
        aliases: ['task database', 'taskdb', 'agent db', '任务数据库', '定时任务表'],
        group: mt('Database', '数据库'),
        icon: <ListTodo size={20} />,
        onItemClick: () => {
          const targetPageId = committedPageIdRef.current;
          const title = getCurrentPage(targetPageId)?.title;
          const source = create(
            {
              parentId: targetPageId,
              title: mt(`${title || 'Page'} · Agent Task Database`, `${title || '页面'} · Agent 任务库`),
              icon: 'icon:ListTodo:blue',
              database: createAgentTaskDatabase('table'),
              fullWidth: true,
            },
            false,
          );
          insertOrUpdateBlockForSlashMenu(editor, {
            type: 'databaseView',
            props: { databaseId: source.id, title: source.title },
          });
          markDirty();
          scheduleFlush();
        },
      },
      {
        title: mt('Database · Inline', '数据库 · 内联'),
        subtext: mt('Embed a multi-view database inside this page', '在当前页面内嵌入多视图数据库元素'),
        aliases: ['database', 'db', 'inline database', '内联数据库', '数据库'],
        group: mt('Database', '数据库'),
        icon: <DatabaseIcon size={20} />,
        onItemClick: () => {
          const targetPageId = committedPageIdRef.current;
          const source = create(
            {
              parentId: targetPageId,
              title: mt('Untitled database', '无标题数据库'),
              icon: 'icon:Database:blue',
              database: defaultDatabase(),
              fullWidth: true,
            },
            false,
          );
          insertOrUpdateBlockForSlashMenu(editor, {
            type: 'databaseView',
            props: { databaseId: source.id, title: source.title },
          });
          markDirty();
          scheduleFlush();
        },
      },
      {
        title: mt('Linked database view', '关联数据库视图'),
        subtext: mt('Reference existing data with its own views and filters', '引用现有数据，单独设置视图与筛选'),
        aliases: ['linked database', 'data source', '关联数据库', '数据源'],
        group: mt('Database', '数据库'),
        icon: <Link2 size={20} />,
        onItemClick: () =>
          insertOrUpdateBlockForSlashMenu(editor, {
            type: 'databaseView',
            props: { linked: true },
          }),
      },
      {
        title: mt('Web bookmark', '网页书签'),
        subtext: mt('Save a link, title and description', '保存链接、标题和说明'),
        aliases: ['bookmark', '书签'],
        group: mt('Media', '媒体'),
        icon: <Link2 size={20} />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'bookmark' }),
      },
      {
        title: mt('Breadcrumb', '面包屑导航'),
        subtext: mt('Show where the current page is located', '显示当前页面所在位置'),
        aliases: ['breadcrumb', 'breadcrumbs', '面包屑', '路径'],
        group: mt('Advanced', '高级块'),
        icon: <ListTree size={20} />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'breadcrumb' }),
      },
      {
        title: mt('Block equation', '块公式'),
        subtext: mt('Write a math formula with LaTeX', '使用 LaTeX 编写数学公式'),
        aliases: ['equation', 'math', 'latex', '公式'],
        group: mt('Advanced', '高级块'),
        icon: <Sigma size={20} />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'equation', props: { expression: '' } }),
      },
      {
        title: mt('Inline equation', '行内公式'),
        subtext: mt('Insert a math formula in text', '在文字中插入数学公式'),
        aliases: ['inline equation', 'inline math', '行内公式'],
        group: mt('Inline', '行内'),
        icon: <Sigma size={20} />,
        onItemClick: () => editor.insertInlineContent([{ type: 'inlineMath', props: { expression: '' } }, ' ']),
      },
      {
        title: mt('Callout', '提示'),
        subtext: mt('Make a passage stand out', '让一段文字更醒目'),
        aliases: ['callout', 'tip', '提示'],
        group: mt('Basic blocks', '基本块'),
        icon: <Lightbulb size={20} />,
        onItemClick: () =>
          insertOrUpdateBlockForSlashMenu(editor, { type: 'callout', props: { emoji: '💡' } }),
      },
      {
        title: mt('Page', '页面'),
        subtext: mt('Create a subpage inside this page', '在当前页面中创建子页面'),
        aliases: ['page', 'subpage', '页面', '子页面'],
        group: mt('Basic blocks', '基本块'),
        icon: <FilePlus2 size={20} />,
        onItemClick: () => {
          const targetPageId = committedPageIdRef.current;
          const child = create({ parentId: targetPageId }, false);
          insertOrUpdateBlockForSlashMenu(editor, {
            type: 'pageLink',
            props: { pageId: child.id },
          });
          markDirty();
          flushPendingRef.current(targetPageId);
          navigate(child.id);
        },
      },
      {
        title: mt('Mermaid diagram', 'Mermaid 图表'),
        subtext: mt('Live flowchart, sequence, state & pie diagram with SVG export', '支持流程图、时序图、状态机与饼图实时预览及 SVG 导出'),
        aliases: ['mermaid', 'diagram', 'flowchart', 'sequence', 'state', 'pie', '流程图', '时序图', '图表'],
        group: mt('Advanced', '高级块'),
        icon: <GitBranch size={20} />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'mermaid' } as any),
      },
      {
        title: mt('Table of contents', '目录'),
        subtext: mt('Jump to each heading on the page', '跳转到页面中的各个标题'),
        aliases: ['toc', 'contents', '目录'],
        group: mt('Advanced', '高级块'),
        icon: <ListTree size={20} />,
        onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: 'tableOfContents' }),
      },
    ],
    [editor, page.id, language, runCommand, setModal, notify, create, navigate, getCurrentPage],
  );

  return (
    <EditorPageContext.Provider value={{ pageId: page.id, theme, readOnly: readOnly || page.locked, flushEditor: () => flushPendingRef.current(committedPageIdRef.current) }}>
      <EditorToolbarContext.Provider value={{ commentSelection, sendSelectionToAgent }}>
      {/* Align blur/context flushes to committedPageIdRef.current rather than closure flushPendingRef.current(page.id) */}
      <div ref={editorContainer} className="note-editor" data-editor-page={page.id} data-block-target={blockTarget?.pageId === page.id ? blockTarget.blockId : undefined} spellCheck={workspace!.settings.spellcheck}
        onClickCapture={(event) => {
          if (event.button !== 0) return;
          const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
          if (!anchor) return;
          const href = anchor.getAttribute('href')?.trim() || '';
          if (!href) return;
          const isInternalOrHub = /^(?:aexus:\/\/|(?:mission|mininotion):\/\/page\/)/i.test(href);
          if (!isInternalOrHub && !(event.metaKey || event.ctrlKey)) return;
          const domSel = anchor.ownerDocument?.getSelection?.();
          if (domSel && !domSel.isCollapsed) return;
          event.preventDefault();
          event.stopPropagation();
          activateEditorLinkRef.current(href, Boolean(event.metaKey || event.ctrlKey));
        }}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={() => {
          composingRef.current = false;
          setCompositionEpoch((n) => n + 1);
          if (dirtyRef.current) scheduleFlush();
        }}
        onBlurCapture={() => { composingRef.current = false; flushPendingRef.current(committedPageIdRef.current); }}>
        {blockTarget?.pageId === page.id && <style>{`
          @keyframes block-anchor-${blockTarget.request} { from { background-color: var(--selected); } to { background-color: transparent; } }
          [data-editor-page="${CSS.escape(page.id)}"] [data-id="${CSS.escape(blockTarget.blockId)}"] > .bn-block > .bn-block-content {
            animation: block-anchor-${blockTarget.request} 2.2s ease-out;
          }
        `}</style>}
        {wrappedCodeBlockIds.size > 0 && (
          <style>{Array.from(wrappedCodeBlockIds).map(
            (id) =>
              `[data-editor-page="${CSS.escape(page.id)}"] [data-id="${CSS.escape(id)}"] [data-content-type="codeBlock"] pre, ` +
              `[data-editor-page="${CSS.escape(page.id)}"] [data-id="${CSS.escape(id)}"] [data-content-type="codeBlock"] code { ` +
              `white-space: pre-wrap !important; overflow-wrap: anywhere; overflow-x: hidden; }`,
          ).join('\n')}</style>
        )}
        <BlockNoteView
          editor={editor}
          theme={theme}
          editable={!page.locked && !readOnly}
          slashMenu={false}
          emojiPicker={false}
          sideMenu={false}
          formattingToolbar={false}
          onChange={() => {
            if (applyingExternal.current) return;
            markDirty();
            scheduleFlush();
            scheduleDecorateProvenanceLinks();
          }}
        >
          <SideMenuController sideMenu={EditorSideMenu} />
          <EditorFormattingToolbarController />
          <CategorizedSlashMenu items={slashMenuItems} />
          <SuggestionMenuController
            triggerCharacter=":"
            minQueryLength={1}
            getItems={async query => {
              const { loadEmojis, searchEmojis, searchCustomEmojis } = await import('../../../../shared/mission-notebook/core/iconSearch');
              await loadEmojis();
              const items = [...searchCustomEmojis(workspace!.settings.customEmojis || [], query).map(item => ({
              title: item.name, icon: <PageIcon icon={item.url} />,
              onItemClick: () => editor.insertInlineContent([{ type: 'customEmoji', props: { id: item.id, name: item.name, url: item.url } }, ' ']),
            })), ...searchEmojis(query).slice(0, 40).map(item => ({
              title: item.name, icon: <PageIcon icon={item.emoji} />,
              onItemClick: () => editor.insertInlineContent(item.emoji + ' '),
            }))].slice(0, 39);
              return [...items, { title: mt('Upload custom emoji', '上传自定义表情'), icon: <Upload size={18} />,
              onItemClick: () => { const selection = window.getSelection();
                const rect = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : editorContainer.current?.getBoundingClientRect();
                setEmojiUpload({ x: rect?.left || 100, y: rect?.bottom || 100 });
              } }];
            }}
          />
          <SuggestionMenuController
            triggerCharacter="@"
            getItems={async (query) => buildPageMentionSuggestions(query)}
          />
          <SuggestionMenuController
            triggerCharacter="[["
            getItems={async (query) => buildPageMentionSuggestions(query.replace(/\]+$/, ''))}
          />
        </BlockNoteView>
        {hoveredCodeBlock && (
          <div
            className="code-block-actions"
            style={{ top: hoveredCodeBlock.top, right: hoveredCodeBlock.right }}
          >
            <button
              type="button"
              className="code-action-btn"
              data-code-wrap-toggle="true"
              aria-pressed={hoveredCodeBlock.blockId ? wrappedCodeBlockIds.has(hoveredCodeBlock.blockId) : false}
              onClick={() => {
                const root = editorContainer.current;
                const liveEl =
                  (root?.contains(hoveredCodeBlock.el) ? hoveredCodeBlock.el : null) ||
                  (hoveredCodeBlock.blockId && root
                    ? root.querySelector<HTMLElement>(
                        `[data-id="${CSS.escape(hoveredCodeBlock.blockId)}"] [data-content-type="codeBlock"]`,
                      )
                    : null);
                const blockId =
                  hoveredCodeBlock.blockId ||
                  liveEl?.closest<HTMLElement>('[data-id]')?.getAttribute('data-id') ||
                  '';
                if (!blockId) return;
                setWrappedCodeBlockIds((prev) => {
                  const next = new Set(prev);
                  if (next.has(blockId)) next.delete(blockId);
                  else next.add(blockId);
                  return next;
                });
                if (liveEl && liveEl !== hoveredCodeBlock.el) {
                  setHoveredCodeBlock((prev) => (prev ? { ...prev, el: liveEl, blockId } : prev));
                }
              }}
            >
              <WrapText size={12} />
              <span>{mt('Wrap', '换行')}</span>
            </button>
            <button
              type="button"
              className="code-action-btn"
              data-code-copy="true"
              data-copied={codeCopied ? 'true' : undefined}
              onClick={() => {
                const root = editorContainer.current;
                const liveEl =
                  (root?.contains(hoveredCodeBlock.el) ? hoveredCodeBlock.el : null) ||
                  (hoveredCodeBlock.blockId && root
                    ? root.querySelector<HTMLElement>(
                        `[data-id="${CSS.escape(hoveredCodeBlock.blockId)}"] [data-content-type="codeBlock"]`,
                      )
                    : null);
                const codeText = liveEl?.querySelector('code')?.textContent || '';
                void navigator.clipboard
                  ?.writeText(codeText)
                  .then(() => {
                    setCodeCopied(true);
                    emitAmbientFeedback({
                      icon: 'check',
                      tone: 'success',
                      label: mt('Copied code', '已复制代码'),
                    });
                    if (codeCopyTimerRef.current !== undefined) window.clearTimeout(codeCopyTimerRef.current);
                    codeCopyTimerRef.current = window.setTimeout(() => {
                      codeCopyTimerRef.current = undefined;
                      setCodeCopied(false);
                    }, 1500);
                  })
                  .catch(() => notify(mt('Could not write to the clipboard', '无法写入剪贴板')));
              }}
            >
              {codeCopied ? <Check size={12} /> : <Copy size={12} />}
              <span>{codeCopied ? mt('Copied', '已复制') : mt('Copy', '复制')}</span>
            </button>
          </div>
        )}
        <SelectionAssistant request={selectionAI} pageId={page.id} />
        {emojiUpload && <EmojiPicker {...emojiUpload} value="" emojiOnly initialTab="upload" onClose={() => setEmojiUpload(null)}
          onChange={(value, item) => {
            editor.focus();
            if (item) editor.insertInlineContent([{ type: 'customEmoji', props: { id: item.id, name: item.name, url: item.url } }, ' ']);
            else if (value) editor.insertInlineContent(value + ' ');
          }} />}
      </div>
      </EditorToolbarContext.Provider>
    </EditorPageContext.Provider>
  );
}
