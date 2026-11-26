import type { JsonBlock, Page, Workspace, FileValue } from './types';
import { makePage, readProperty, isTemplatePage } from './model.ts';
import { materializeBlocks } from './content/references.ts';

export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (quoted || !value) quoted = !quoted;
      else value += char;
    } else if (char === ',' && !quoted) {
      row.push(value);
      value = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(value);
      rows.push(row);
      row = [];
      value = '';
    } else value += char;
  }
  if (quoted) throw new Error('CSV 引号没有闭合，请检查文件。');
  if (value || row.length) {
    row.push(value);
    rows.push(row);
  }
  return rows;
}

function inferCsvColumn(
  rawHeader: string,
  index: number,
  sampleCells: string[],
): {
  column: import('./types').Property;
  parseCell: (cell: string) => import('./types').Page['values'][string];
} {
  const id = `column-${index}`;
  const name = rawHeader.trim() || `Property ${index + 1}`;
  const nonEmpty = sampleCells.map((c) => c.trim()).filter(Boolean);
  if (!nonEmpty.length) {
    return { column: { id, name, type: 'text' }, parseCell: (c) => c };
  }
  const boolTrue = new Set(['true', 'yes', 'checked', '1', '✓', '☑']);
  const boolFalse = new Set(['false', 'no', 'unchecked', '0', '☐']);
  if (
    nonEmpty.every((v) => {
      const l = v.toLowerCase();
      return boolTrue.has(l) || boolFalse.has(l);
    }) &&
    !nonEmpty.every((v) => v === '0' || v === '1')
  ) {
    return {
      column: { id, name, type: 'checkbox' },
      parseCell: (c) => boolTrue.has(c.trim().toLowerCase()),
    };
  }
  if (nonEmpty.every((v) => /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(v))) {
    return {
      column: { id, name, type: 'date' },
      parseCell: (c) => {
        const trimmed = c.trim();
        return trimmed ? trimmed.replace(' ', 'T') : '';
      },
    };
  }
  if (nonEmpty.every((v) => /^https?:\/\/\S+$/i.test(v))) {
    return { column: { id, name, type: 'url' }, parseCell: (c) => c.trim() };
  }
  if (nonEmpty.every((v) => /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(v) && Number.isFinite(Number(v)))) {
    return {
      column: { id, name, type: 'number' },
      parseCell: (c) => {
        const trimmed = c.trim();
        return trimmed === '' ? '' : Number(trimmed);
      },
    };
  }
  const distinct = Array.from(new Set(nonEmpty));
  if (
    nonEmpty.length >= 2 &&
    distinct.length <= Math.min(12, Math.max(4, Math.ceil(nonEmpty.length * 0.6))) &&
    distinct.every((v) => v.length <= 32 && !v.includes('\n')) &&
    /(?:status|state|stage|priority|category|type|phase|team|dept|owner|状态|优先级|分类|类型|阶段|部门)/i.test(name)
  ) {
    return {
      column: { id, name, type: 'select', options: distinct },
      parseCell: (c) => c.trim(),
    };
  }
  return { column: { id, name, type: 'text' }, parseCell: (c) => c };
}

export function csvPages(name: string, text: string): Page[] {
  const rows = parseCSV(text);
  if (!rows.length) throw new Error('CSV file is empty / CSV 文件是空的。');
  const dataRows = rows.slice(1).filter((row) => row.some(Boolean));
  const inferred = rows[0]
    .slice(1)
    .map((header, i) =>
      inferCsvColumn(
        header,
        i,
        dataRows.map((r) => r[i + 1] ?? ''),
      ),
    );
  const columns = inferred.map((item) => item.column);
  const selectCol = columns.find((c) => c.type === 'select');
  const dateCol = columns.find((c) => c.type === 'date');
  const tableView: import('./types').DatabaseView = { id: 'table-1', name: 'Table', type: 'table' };
  const views: import('./types').DatabaseView[] = [
    tableView,
    ...(selectCol
      ? [{ id: 'board-1', name: 'Board', type: 'board' as const, groupBy: selectCol.id }]
      : []),
    ...(dateCol
      ? [{ id: 'calendar-1', name: 'Calendar', type: 'calendar' as const, calendarBy: dateCol.id }]
      : []),
  ];
  const database = makePage({
    title: name.replace(/\.csv$/i, ''),
    icon: 'icon:Database:blue',
    fullWidth: true,
    database: {
      columns,
      view: 'table',
      views,
      activeViewId: tableView.id,
    },
  });
  return [
    database,
    ...dataRows.map((row) =>
      makePage({
        parentId: database.id,
        title: row[0] || '',
        values: Object.fromEntries(
          inferred.map((entry, i) => [entry.column.id, entry.parseCell(row[i + 1] || '')]),
        ),
      }),
    ),
  ];
}

export function databaseCSV(page: Page, workspace: Workspace): string {
  const columns = page.database!.columns;
  const escape = (value: unknown) =>
    `"${String(Array.isArray(value) ? value.join(', ') : (value ?? '')).replaceAll('"', '""')}"`;
  return (
    '\uFEFF' +
    [
      ['名称', ...columns.map((c) => c.name)],
      ...workspace.pages
        .filter(
          (p) =>
            p.parentId === page.id &&
            !p.trashedAt &&
            !p.templateFor &&
            (!isTemplatePage(p, workspace.pages) || isTemplatePage(page, workspace.pages)),
        )
        .map((p) => [
          p.title,
          ...columns.map((c) =>
            c.type === 'files'
              ? ((p.values[c.id] || []) as FileValue[]).map((file) => file.url).join(', ')
              : readProperty(p, c, workspace.pages),
          ),
        ]),
    ]
      .map((row) => row.map(escape).join(','))
      .join('\r\n')
  );
}

export function portableBlocks(blocks: JsonBlock[], workspace: Workspace): JsonBlock[] {
  const transformInline = (value: any): any => {
    if (!Array.isArray(value)) return value;
    return value.map((item) =>
      item.type === 'pageMention'
        ? {
            type: 'link',
            href: `mininotion://page/${item.props.pageId}`,
            content: [
              {
                type: 'text',
                text:
                  workspace.pages.find((p) => p.id === item.props.pageId)?.title ||
                  item.props.title ||
                  '无标题',
                styles: {},
              },
            ],
          }
        : item,
    );
  };
  return materializeBlocks(blocks, workspace)
    .filter((b) => b.type !== 'tableOfContents')
    .map((b) => {
      if (b.type === 'mermaid') {
        return {
          type: 'codeBlock',
          props: { language: 'mermaid' },
          content: String(b.props?.code ?? ''),
        };
      }
      if (b.type === 'button') return { type: 'paragraph', content: `[按钮：${b.props?.label || '按钮'}]` };
      if (b.type === 'pageLink' || b.type === 'databaseView')
        return {
          type: 'paragraph',
          content: [
            {
              type: 'link',
              href: `mininotion://page/${b.props?.pageId || b.props?.databaseId}`,
              content: [
                {
                  type: 'text',
                  text:
                    workspace.pages.find((p) => p.id === (b.props?.pageId || b.props?.databaseId))?.title ||
                    '页面',
                  styles: {},
                },
              ],
            },
          ],
        };
      return {
        ...b,
        type: b.type === 'callout' ? 'quote' : b.type,
        content: transformInline(b.content),
        children: b.children ? portableBlocks(b.children, workspace) : undefined,
      };
    });
}
