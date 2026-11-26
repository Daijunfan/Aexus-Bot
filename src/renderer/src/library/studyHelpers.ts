import { api } from '../api';
import { alignUtf16Index, sliceUtf16Safe } from './mindmapLayout';

export { alignUtf16Index, sliceUtf16Safe };

export const MN_CORE_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;

export const MN_QUICK_COLORS = [
  'yellow',
  'green',
  'blue',
  'pink',
  'purple',
  'orange',
  'red',
  'teal',
] as const;

export type QuickExcerptColor = (typeof MN_QUICK_COLORS)[number];

export const MN_EXTENDED_COLORS = [
  'yellow',
  'green',
  'blue',
  'pink',
  'purple',
  'orange',
  'red',
  'teal',
  'cyan',
  'indigo',
  'lime',
  'rose',
  'amber',
  'slate',
] as const;

export const MN_SCHEMA_COLORS = [
  'yellow',
  'green',
  'blue',
  'pink',
  'purple',
  'orange',
  'red',
  'teal',
  'cyan',
  'indigo',
  'lime',
  'brown',
  'gray',
  'rose',
  'olive',
  'slate',
] as const;

export type StudyColorName = (typeof MN_SCHEMA_COLORS)[number];
export type AnnotationStyleKind = 'highlight' | 'underline' | 'strike' | 'box';
export type MindMapLayoutKind = 'mindmap' | 'org' | 'logic' | 'tree';

export const MN_COLOR_HEX: Record<string, string> = {
  yellow: '#f4c84b',
  green: '#58b985',
  blue: '#54a4ed',
  purple: '#aa86d9',
  pink: '#e689ac',
  orange: '#ec9b52',
  red: '#e35d6a',
  teal: '#36a6a1',
  cyan: '#54c0db',
  indigo: '#7272cc',
  lime: '#98b548',
  brown: '#af845f',
  gray: '#92969d',
  rose: '#cc6d83',
  olive: '#86965f',
  slate: '#6e8caa',
};

export const MN_COLOR_LABELS: Record<string, readonly [string, string]> = {
  yellow: ['Yellow', '明黄'],
  green: ['Green', '翠绿'],
  blue: ['Blue', '晴蓝'],
  pink: ['Pink', '樱粉'],
  purple: ['Purple', '薰紫'],
  orange: ['Orange', '暖橙'],
  red: ['Red', '绯红'],
  teal: ['Teal', '青碧'],
  cyan: ['Cyan', '冰青'],
  indigo: ['Indigo', '靛蓝'],
  lime: ['Lime', '青柠'],
  brown: ['Brown', '琥珀棕'],
  gray: ['Gray', '云灰'],
  rose: ['Rose', '玫红'],
  olive: ['Olive', '橄榄绿'],
  slate: ['Slate', '岩灰'],
};

export function localizedColorLabel(color: string, isZh: boolean): string {
  const pair = MN_COLOR_LABELS[color];
  if (!pair) return color;
  return isZh ? pair[1] : pair[0];
}

export function resolveStudyColorHex(color?: string | null, customMap?: Record<string, string>): string {
  if (!color) return MN_COLOR_HEX.yellow;
  if (customMap && customMap[color]) return customMap[color];
  if (MN_COLOR_HEX[color]) return MN_COLOR_HEX[color];
  if (color.startsWith('#')) return color;
  return MN_COLOR_HEX.yellow;
}

export function withHexAlpha(colorHex: string, alpha = 0.16): string {
  const clean = colorHex.trim();
  const m3 = /^#([0-9a-f]{3})$/i.exec(clean);
  if (m3) {
    const [r, g, b] = m3[1].split('').map((c) => Number.parseInt(c + c, 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const m6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(clean);
  if (m6) {
    const r = Number.parseInt(m6[1].slice(0, 2), 16);
    const g = Number.parseInt(m6[1].slice(2, 4), 16);
    const b = Number.parseInt(m6[1].slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return clean;
}

export function buildReaderAssetUrl(
  workspace: string | undefined,
  assetPath: string,
  cacheBust?: string | number,
): string {
  const encoded = assetPath
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
  const params = new URLSearchParams();
  if (workspace) params.set('workspace', workspace);
  if (cacheBust !== undefined && cacheBust !== '') params.set('v', String(cacheBust));
  const qs = params.toString();
  const suffix = qs ? `${encoded}?${qs}` : encoded;
  return api.mode === 'web' ? `./api/reader-asset/${suffix}` : `agents-media://reader/${suffix}`;
}

export type ClozeToken = {
  start: number;
  end: number;
  group: string;
  answer: string;
  hint: string;
};

export type ParsedCloze = {
  raw: string;
  hasCloze: boolean;
  groups: string[];
  tokens: ClozeToken[];
  plain: string;
};

const CLOZE_RE = /\{\{(?:c([1-9]\d{0,2})::)?([^{}]+)\}\}/g;

export function parseClozeText(raw: string | undefined | null): ParsedCloze {
  const text = typeof raw === 'string' ? raw : '';
  if (!text) return { raw: '', hasCloze: false, groups: [], tokens: [], plain: '' };
  const tokens: ClozeToken[] = [];
  for (const m of text.matchAll(CLOZE_RE)) {
    const [answer, ...hintParts] = m[2].split('::');
    if (!answer?.trim()) continue;
    tokens.push({
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
      group: m[1] ? `c${m[1]}` : 'c1',
      answer,
      hint: hintParts.join('::'),
    });
  }
  if (!tokens.length) {
    return { raw: text, hasCloze: false, groups: [], tokens: [], plain: text };
  }
  const groups = Array.from(new Set(tokens.map((t) => t.group)));
  let plain = '';
  let end = 0;
  for (const tok of tokens) {
    plain += text.slice(end, tok.start) + tok.answer;
    end = tok.end;
  }
  plain += text.slice(end);
  return { raw: text, hasCloze: true, groups, tokens, plain };
}

export type ClozeSegment =
  | { kind: 'text'; text: string }
  | { kind: 'blank'; group: string; answer: string; hint: string; revealed: boolean };

export function buildClozeSegments(
  parsed: ParsedCloze,
  options: { activeGroup?: string | null; revealedGroups?: Set<string>; revealAll?: boolean } = {},
): ClozeSegment[] {
  if (!parsed.hasCloze) return parsed.raw ? [{ kind: 'text', text: parsed.raw }] : [];
  const segments: ClozeSegment[] = [];
  let cursor = 0;
  for (const tok of parsed.tokens) {
    if (tok.start > cursor) {
      segments.push({ kind: 'text', text: parsed.raw.slice(cursor, tok.start) });
    }
    const nonTarget = Boolean(options.activeGroup && tok.group !== options.activeGroup);
    const isRevealed =
      Boolean(options.revealAll) ||
      nonTarget ||
      Boolean(options.revealedGroups && options.revealedGroups.has(tok.group));
    segments.push({
      kind: 'blank',
      group: tok.group,
      answer: tok.answer,
      hint: tok.hint,
      revealed: isRevealed,
    });
    cursor = tok.end;
  }
  if (cursor < parsed.raw.length) {
    segments.push({ kind: 'text', text: parsed.raw.slice(cursor) });
  }
  return segments;
}

export function wrapSelectionWithCloze(
  source: string,
  selectionStart: number,
  selectionEnd: number,
  sameGroup = false,
): { next: string; group: string } | null {
  const start = Math.max(0, Math.min(selectionStart, selectionEnd));
  const end = Math.min(source.length, Math.max(selectionStart, selectionEnd));
  const selected = source.slice(start, end).trim();
  if (!selected || /[{}]/.test(selected)) return null;
  const trimLead = source.slice(start, end).indexOf(selected);
  const realStart = start + Math.max(0, trimLead);
  const realEnd = realStart + selected.length;

  let maxNum = 0;
  for (const m of source.matchAll(/\{\{c([1-9]\d{0,2})::/g)) {
    const n = Number.parseInt(m[1], 10);
    if (Number.isFinite(n) && n > maxNum) maxNum = n;
  }
  const nextNum = sameGroup ? Math.max(1, maxNum) : Math.min(999, maxNum + 1);
  const group = `c${nextNum}`;
  const wrapped = `{{${group}::${selected}}}`;
  return {
    next: `${source.slice(0, realStart)}${wrapped}${source.slice(realEnd)}`,
    group,
  };
}

export function sanitizeExportStem(title: string): string {
  const cleaned = sliceUtf16Safe(
    title
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim(),
    80,
  );
  return cleaned || 'Study-Notes';
}

export function buildAnkiTsv(studySet: any): string {
  const cards: any[] = Array.isArray(studySet?.cards) ? studySet.cards : [];
  const lines: string[] = ['#separator:tab', '#html:true', '#tags column:3'];
  const escapeHtmlText = (val: string) =>
    val
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const esc = (val: string) =>
    val
      .replace(/\t+/g, ' ')
      .replace(/\r?\n/g, '<br>')
      .trim();

  for (const card of cards) {
    const clozeRaw = typeof card?.review?.cloze === 'string' && card.review.cloze ? card.review.cloze : '';
    const rawBody = typeof card?.editedText === 'string' ? card.editedText : typeof card?.text === 'string' ? card.text : '';
    const candidateCloze = parseClozeText(clozeRaw || rawBody);
    const frontRaw = candidateCloze.hasCloze
      ? buildClozeSegments(candidateCloze, { revealAll: false })
          .map((seg) => (seg.kind === 'text' ? seg.text : `[${seg.hint || '…'}]`))
          .join('')
      : String(card?.review?.front || card?.title || rawBody || '').trim();
    const front = escapeHtmlText(frontRaw);
    const backBody = escapeHtmlText(candidateCloze.hasCloze ? candidateCloze.plain : rawBody);
    const backParts = [
      backBody,
      typeof card?.note === 'string' && card.note.trim() ? `<blockquote>${escapeHtmlText(card.note.trim())}</blockquote>` : '',
      card?.source?.locator?.page ? `<small>(P.${card.source.locator.page})</small>` : '',
    ].filter(Boolean);
    const back = backParts.join('<br>') || front;
    if (!front) continue;
    const tags = Array.isArray(card?.tags)
      ? card.tags.map((t: unknown) => String(t).replace(/\s+/g, '_')).join(' ')
      : '';
    lines.push(`${esc(front)}\t${esc(back)}\t${tags}`);
  }
  return lines.join('\n') + '\n';
}

export function buildStudyMarkdownOutline(studySet: any): string {
  const title = typeof studySet?.title === 'string' && studySet.title.trim() ? studySet.title.trim() : 'Study Notes';
  const cards: any[] = Array.isArray(studySet?.cards) ? studySet.cards : [];
  const byParent = new Map<string | null, any[]>();
  const byId = new Map<string, any>();
  for (const c of cards) {
    if (c?.id) byId.set(String(c.id), c);
  }
  for (const c of cards) {
    const pid = c?.parentId && byId.has(String(c.parentId)) ? String(c.parentId) : null;
    const list = byParent.get(pid) ?? [];
    list.push(c);
    byParent.set(pid, list);
  }

  const out: string[] = [`# ${title}`];
  if (typeof studySet?.description === 'string' && studySet.description.trim()) {
    out.push('', `> ${studySet.description.trim()}`);
  }
  out.push('');

  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    for (const card of byParent.get(parentId) ?? []) {
      const id = String(card.id);
      if (visited.has(id)) continue;
      visited.add(id);
      const pageNum =
        typeof card?.source?.locator?.page === 'number'
          ? card.source.locator.page
          : typeof card?.trace?.page === 'number'
            ? card.trace.page
            : null;
      const pageBadge = pageNum !== null ? ` *(P.${pageNum})*` : '';
      const channelBadge =
        card?.trace?.channelPostId
          ? ` *(${card.trace.author ? `${card.trace.author} · ` : ''}${card.trace.channelName || 'Channel'})*`
          : '';
      const tagBadge =
        Array.isArray(card?.tags) && card.tags.length > 0
          ? ` ${card.tags.map((t: string) => `\`#${t}\``).join(' ')}`
          : '';
      const headingText = (card.title || 'Untitled').trim();
      if (depth === 0) {
        out.push(`## ${headingText}${pageBadge}${channelBadge}${tagBadge}`);
      } else {
        const indent = '  '.repeat(Math.max(0, depth - 1));
        out.push(`${indent}- **${headingText}**${pageBadge}${channelBadge}${tagBadge}`);
      }
      const body = (typeof card.editedText === 'string' ? card.editedText : card.text || '').trim();
      const indentBody = depth === 0 ? '' : '  '.repeat(depth);
      if (body && body !== headingText) {
        out.push(`${indentBody}> ${body.replace(/\n+/g, `\n${indentBody}> `)}`);
      }
      if (typeof card.note === 'string' && card.note.trim()) {
        out.push(`${indentBody}${card.note.trim()}`);
      }
      const activeComments = Array.isArray(card.comments)
        ? card.comments.filter((cm: any) => cm && !cm.deletedAt && typeof cm.text === 'string' && cm.text.trim())
        : [];
      for (const cm of activeComments.slice(-2)) {
        const cleanComment = sliceUtf16Safe(String(cm.text).trim(), 1200);
        if (cleanComment && (!card.note || !card.note.includes(sliceUtf16Safe(cleanComment, 40)))) {
          out.push(`${indentBody}${cleanComment}`);
        }
      }
      out.push('');
      walk(id, depth + 1);
    }
  };
  walk(null, 0);
  return out.join('\n').trim() + '\n';
}

/** Collect selected card IDs together with all of their descendant subtrees in stable tree order. */
export function collectSubtreeCardIds(cards: readonly any[], seedIds: readonly string[]): string[] {
  const byParent = new Map<string, string[]>();
  const validIds = new Set<string>();
  for (const c of cards) {
    if (!c?.id) continue;
    const id = String(c.id);
    validIds.add(id);
    if (c.parentId) {
      const pid = String(c.parentId);
      const list = byParent.get(pid);
      if (list) list.push(id);
      else byParent.set(pid, [id]);
    }
  }
  const result: string[] = [];
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id) || !validIds.has(id)) return;
    visited.add(id);
    result.push(id);
    for (const childId of byParent.get(id) ?? []) visit(childId);
  };
  for (const id of seedIds) visit(String(id));
  return result;
}

/** Deterministically build a high-recall FSRS Cloze string from any MindMap card for instant 1-click flashcard conversion. */
export function buildInstantFsrsCloze(card: any): { cloze: string; front?: string; back?: string } {
  const sanitize = (s: string) => s.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  const title = sanitize(String(card?.title || ''));
  const body = sanitize(String(card?.editedText ?? card?.text ?? ''));
  const note = sanitize(String(card?.note || ''));
  const existing = typeof card?.review?.cloze === 'string' ? card.review.cloze.trim() : '';
  if (existing && /\{\{(?:c\d+::)?[^{}]+\}\}/.test(existing)) {
    return { cloze: existing };
  }
  const sourceText = body || note || title;
  if (!sourceText) return { cloze: '{{c1::Concept}}' };

  if (title && body && body !== title && !body.startsWith(title)) {
    const snippet = sliceUtf16Safe(body, 320);
    return {
      cloze: `${title}：{{c1::${snippet}}}`,
      front: title,
      back: sliceUtf16Safe(
        [String(card?.editedText ?? card?.text ?? '').trim(), String(card?.note || '').trim()]
          .filter(Boolean)
          .join('\n\n'),
        4000,
      ),
    };
  }
  let idx = 0;
  const fromBold = sourceText.replace(/\*\*([^*\n]{2,80})\*\*/g, (_m, inner: string) => {
    idx += 1;
    return `{{c${Math.min(idx, 4)}::${inner.trim()}}}`;
  });
  if (idx > 0) return { cloze: sliceUtf16Safe(fromBold, 4000) };

  const words = sourceText.split(' ');
  if (words.length >= 6) {
    const start = Math.max(1, Math.floor(words.length * 0.3));
    const span = Math.min(4, Math.max(2, Math.floor(words.length * 0.3)));
    return {
      cloze: sliceUtf16Safe(
        `${words.slice(0, start).join(' ')} {{c1::${words.slice(start, start + span).join(' ')}}} ${words.slice(start + span).join(' ')}`.trim(),
        4000,
      ),
    };
  }
  if (sourceText.length >= 10) {
    const cutStart = alignUtf16Index(sourceText, Math.floor(sourceText.length * 0.3));
    const cutEnd = alignUtf16Index(
      sourceText,
      Math.min(sourceText.length, cutStart + Math.max(4, Math.floor(sourceText.length * 0.42))),
      true,
    );
    return {
      cloze: sliceUtf16Safe(
        `${sourceText.slice(0, cutStart)}{{c1::${sourceText.slice(cutStart, cutEnd)}}}${sourceText.slice(cutEnd)}`,
        4000,
      ),
    };
  }
  return { cloze: `{{c1::${sourceText}}}` };
}

export function triggerBrowserTextDownload(filename: string, content: string, mimeType = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ---------------------------------------------------------------------------
// XMind × Notion MindMap Catalogs & Rich Note Block Helpers
// ---------------------------------------------------------------------------

export const MN_TOPIC_SYMBOLS = [
  { id: 'idea', emoji: '💡', en: 'Idea', zh: '灵感' },
  { id: 'star', emoji: '⭐', en: 'Key Point', zh: '重点' },
  { id: 'question', emoji: '❓', en: 'Question', zh: '疑问' },
  { id: 'warning', emoji: '⚠️', en: 'Caution', zh: '注意' },
  { id: 'check', emoji: '✅', en: 'Verified', zh: '已完成' },
  { id: 'target', emoji: '🎯', en: 'Goal', zh: '目标' },
  { id: 'book', emoji: '📖', en: 'Reference', zh: '资料' },
  { id: 'pin', emoji: '📌', en: 'Pinned', zh: '置顶' },
  { id: 'clock', emoji: '⏱️', en: 'Schedule', zh: '时间' },
  { id: 'heart', emoji: '❤️', en: 'Favorite', zh: '收藏' },
  { id: 'link', emoji: '🔗', en: 'Link', zh: '关联' },
  { id: 'cross', emoji: '❌', en: 'Rejected', zh: '排除' },
] as const;

export type TopicSymbolId = (typeof MN_TOPIC_SYMBOLS)[number]['id'];

export function topicSymbolEmoji(symbol?: string | null): string {
  if (!symbol) return '';
  return MN_TOPIC_SYMBOLS.find((s) => s.id === symbol)?.emoji ?? '';
}

export const MN_CARD_STATUSES = [
  { id: 'none', en: 'None', zh: '无状态', color: '' },
  { id: 'todo', en: 'To Do', zh: '待办', color: '#64748b' },
  { id: 'doing', en: 'In Progress', zh: '进行中', color: '#3b82f6' },
  { id: 'done', en: 'Done', zh: '已完成', color: '#16a34a' },
  { id: 'blocked', en: 'Blocked', zh: '受阻', color: '#e11d48' },
] as const;

export type CardStatusKind = (typeof MN_CARD_STATUSES)[number]['id'];

export const MN_CARD_SHAPES = [
  { id: 'rounded', en: 'Rounded', zh: '圆角卡片' },
  { id: 'pill', en: 'Capsule', zh: '胶囊' },
  { id: 'rectangle', en: 'Sharp', zh: '方框' },
  { id: 'underline', en: 'Minimal', zh: '极简下划线' },
  { id: 'cloud', en: 'Cloud', zh: '云朵' },
] as const;

export const MN_MAP_THEMES = [
  {
    id: 'radiance',
    en: 'Radiance Rainbow',
    zh: '晴空彩虹',
    palette: ['#5978E6', '#EB9570', '#55AB96', '#B888D5', '#D9AC47', '#E07491'],
  },
  {
    id: 'business',
    en: 'Executive Slate',
    zh: '商务蓝灰',
    palette: ['#345579', '#5C879B', '#B7956B', '#819277', '#887998', '#AE7772'],
  },
  {
    id: 'forest',
    en: 'Botanical',
    zh: '林间自然',
    palette: ['#347B66', '#82A75E', '#BF974F', '#609D9B', '#936E58', '#7E799D'],
  },
  {
    id: 'petal',
    en: 'Soft Pastel',
    zh: '柔彩手账',
    palette: ['#E689AC', '#AA86D9', '#58B985', '#EC9B52', '#54A4ED', '#CC6D83'],
  },
  {
    id: 'midnight',
    en: 'Neon Aurora',
    zh: '暗夜极光',
    palette: ['#86A5FF', '#F2AA83', '#72CFBC', '#C3A3E4', '#EBC572', '#ED94B1'],
  },
  {
    id: 'mono',
    en: 'Minimal Ink',
    zh: '极简墨线',
    palette: ['#525A66', '#64748B', '#475569', '#6B7280', '#525A66', '#64748B'],
  },
] as const;

export type MapThemeId = (typeof MN_MAP_THEMES)[number]['id'];

export function getMapThemePalette(themeId?: string | null): readonly string[] {
  return (MN_MAP_THEMES.find((t) => t.id === themeId) ?? MN_MAP_THEMES[0]).palette;
}

export const MN_MAP_TEMPLATES = [
  { id: 'brainstorm', en: 'Brainstorm', zh: '头脑风暴', descEn: 'Problem · Options · Action', descZh: '问题 · 方案 · 行动' },
  { id: 'knowledge', en: 'Knowledge System', zh: '知识体系', descEn: 'Basics · Practice · Reflection', descZh: '基础 · 应用 · 反思' },
  { id: 'cause', en: 'Fishbone Analysis', zh: '鱼骨因果分析', descEn: 'People · Method · Tools · Env', descZh: '人员 · 方法 · 工具 · 环境' },
  { id: 'project', en: 'Project Plan', zh: '项目规划', descEn: 'Goals · Execution · Delivery', descZh: '目标 · 执行 · 交付' },
  { id: 'organization', en: 'Org Breakdown', zh: '组织分工', descEn: 'R&D · Ops · Quality', descZh: '研发 · 运营 · 保障' },
  { id: 'decision', en: 'Decision Tree', zh: '决策拆解', descEn: 'Scope · Tradeoffs · Verify', descZh: '拆解 · 评估 · 验证' },
] as const;

export type NotionNoteBlock =
  | { kind: 'todo'; lineIndex: number; checked: boolean; text: string }
  | { kind: 'callout'; lineIndex: number; text: string }
  | { kind: 'heading'; lineIndex: number; level: number; text: string }
  | { kind: 'divider'; lineIndex: number }
  | { kind: 'text'; lineIndex: number; text: string };

export interface ParsedNotionNote {
  blocks: NotionNoteBlock[];
  todos: Array<{ lineIndex: number; checked: boolean; text: string }>;
  doneTodos: number;
  totalTodos: number;
  firstCallout: string;
  plainPreview: string;
}

export function parseNotionNote(note?: string | null): ParsedNotionNote {
  if (typeof note !== 'string' || !note.trim()) {
    return { blocks: [], todos: [], doneTodos: 0, totalTodos: 0, firstCallout: '', plainPreview: '' };
  }
  const lines = note.split(/\r?\n/);
  const blocks: NotionNoteBlock[] = [];
  const todos: Array<{ lineIndex: number; checked: boolean; text: string }> = [];
  let doneTodos = 0;
  let firstCallout = '';
  const plainParts: string[] = [];

  lines.forEach((rawLine, lineIndex) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return;
    const todoMatch = /^[-*]\s+\[([ xX])\]\s*(.*)$/.exec(trimmed);
    if (todoMatch) {
      const checked = todoMatch[1].toLowerCase() === 'x';
      const text = todoMatch[2].trim();
      if (checked) doneTodos += 1;
      todos.push({ lineIndex, checked, text });
      blocks.push({ kind: 'todo', lineIndex, checked, text });
      return;
    }
    if (/^---+$/.test(trimmed)) {
      blocks.push({ kind: 'divider', lineIndex });
      return;
    }
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({ kind: 'heading', lineIndex, level: headingMatch[1].length, text: headingMatch[2].trim() });
      plainParts.push(headingMatch[2].trim());
      return;
    }
    if (trimmed.startsWith('>')) {
      const text = trimmed.replace(/^>\s*/, '').trim();
      if (text) {
        if (!firstCallout) firstCallout = text;
        blocks.push({ kind: 'callout', lineIndex, text });
      }
      return;
    }
    blocks.push({ kind: 'text', lineIndex, text: trimmed });
    plainParts.push(trimmed);
  });

  return {
    blocks,
    todos,
    doneTodos,
    totalTodos: todos.length,
    firstCallout,
    plainPreview: plainParts.join(' · '),
  };
}

export function toggleNoteChecklistLine(note: string, lineIndex: number): string {
  const lines = note.split(/\r?\n/);
  if (lineIndex < 0 || lineIndex >= lines.length) return note;
  lines[lineIndex] = lines[lineIndex].replace(/^(\s*[-*]\s+\[)([ xX])(\])/, (_m, pre, mark, post) =>
    `${pre}${mark === ' ' ? 'x' : ' '}${post}`,
  );
  return lines.join('\n');
}

export const NOTION_SLASH_COMMANDS = [
  { id: 'todo', cmd: '/todo', en: 'To-do Checklist', zh: '待办勾选框', insert: '- [ ] ' },
  { id: 'callout', cmd: '/callout', en: 'Callout Box', zh: '高亮提示块', insert: '> 💡 ' },
  { id: 'heading', cmd: '/heading', en: 'Section Heading', zh: '小节标题', insert: '### ' },
  { id: 'quote', cmd: '/quote', en: 'Block Quote', zh: '引用段落', insert: '> ' },
  { id: 'code', cmd: '/code', en: 'Code / Formula', zh: '代码 / 公式块', insert: '```\n\n```' },
  { id: 'divider', cmd: '/divider', en: 'Divider', zh: '分割线', insert: '---\n' },
  { id: 'cloze', cmd: '/cloze', en: 'Cloze Blank', zh: '挖空填空', insert: '{{c1::关键词}}' },
] as const;

const HIDDEN_OVERLAY_ANCESTOR_SELECTOR = '[hidden], [inert], [data-view-frozen="true"], [aria-hidden="true"]';
const FROZEN_SURFACE_ANCESTOR_SELECTOR = '[hidden], [inert], [data-view-frozen="true"]';
const INLINE_DISPLAY_NONE_RE = /(?:^|;)\s*display\s*:\s*none(?:\s*!important)?\s*(?:;|$)/i;
const INLINE_VISIBILITY_HIDDEN_RE = /(?:^|;)\s*visibility\s*:\s*(?:hidden|collapse)(?:\s*!important)?\s*(?:;|$)/i;

function isInlineStyleHidden(cur: Element): boolean {
  const inlineStyle = (cur as HTMLElement).style;
  if (inlineStyle) {
    if (
      inlineStyle.display === 'none' ||
      inlineStyle.visibility === 'hidden' ||
      inlineStyle.visibility === 'collapse'
    ) {
      return true;
    }
  }
  if (typeof cur.getAttribute === 'function') {
    const rawStyle = cur.getAttribute('style');
    if (rawStyle) {
      if (!inlineStyle?.display && INLINE_DISPLAY_NONE_RE.test(rawStyle)) return true;
      if (!inlineStyle?.visibility && INLINE_VISIBILITY_HIDDEN_RE.test(rawStyle)) return true;
    }
  }
  return false;
}

export function isHiddenByComputedStyle(el: Element): boolean {
  const canCompute = typeof getComputedStyle === 'function';
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (isInlineStyleHidden(cur)) return true;
    if (canCompute) {
      const style = getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
        return true;
      }
    }
  }
  return false;
}

function isHiddenOrFrozenSurfaceNode(el: Element, includeAriaHidden = false): boolean {
  const selector = includeAriaHidden ? HIDDEN_OVERLAY_ANCESTOR_SELECTOR : FROZEN_SURFACE_ANCESTOR_SELECTOR;
  if (typeof el.closest === 'function' && el.closest(selector)) {
    return true;
  }
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const htmlEl = cur as HTMLElement & { inert?: boolean };
    if (Boolean(htmlEl.hidden) || htmlEl.inert === true) return true;
    if (typeof cur.hasAttribute === 'function' && (cur.hasAttribute('hidden') || cur.hasAttribute('inert'))) {
      return true;
    }
    if (htmlEl.dataset?.viewFrozen === 'true') return true;
    if (typeof cur.getAttribute === 'function') {
      if (cur.getAttribute('data-view-frozen') === 'true') return true;
      if (includeAriaHidden && cur.getAttribute('aria-hidden') === 'true') return true;
    }
  }
  return isHiddenByComputedStyle(el);
}

export function isVisibleOverlayElement(
  el: Element | null | undefined,
  exclude?: Element | null,
): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (exclude && (el === exclude || exclude.contains(el))) return false;
  if (typeof document !== 'undefined') {
    const pres = document.documentElement?.dataset?.presentation;
    if (pres && typeof el.closest === "function") {
      if (pres !== 'messages' && el.closest('.message-view')) return false;
      if (pres !== 'library' && el.closest('.library-view')) return false;
      if (
        pres !== 'plan' &&
        pres !== 'mission' &&
        (el.closest('.mission-workspace') || el.closest('#aexus-mission-portal'))
      ) {
        return false;
      }
    }
  }
  if (isHiddenOrFrozenSurfaceNode(el, true)) return false;
  return true;
}

export function queryVisibleOverlays(selector: string, exclude?: Element | null): HTMLElement[] {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return [];
  const out: HTMLElement[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    if (isVisibleOverlayElement(el, exclude)) out.push(el);
  }
  return out;
}

export function hasVisibleOverlay(selector: string, exclude?: Element | null): boolean {
  return queryVisibleOverlays(selector, exclude).length > 0;
}

export function isLibrarySurfaceActive(el?: Element | null, activeProp?: boolean): boolean {
  if (activeProp === false) return false;
  if (typeof document === 'undefined') return true;
  const pres = document.documentElement?.dataset?.presentation;
  if (pres && pres !== 'library') return false;
  if (el) {
    if (el.isConnected === false || isHiddenOrFrozenSurfaceNode(el)) return false;
    const scopedView = typeof el.closest === 'function' ? el.closest('.library-view') : null;
    if (scopedView) return true;
  }
  const views =
    typeof document.querySelectorAll === 'function'
      ? Array.from(document.querySelectorAll('.library-view'))
      : typeof document.querySelector === 'function'
        ? [document.querySelector('.library-view')].filter((v): v is Element => Boolean(v))
        : [];
  if (views.length > 0) {
    return views.some((view) => view.isConnected !== false && !isHiddenOrFrozenSurfaceNode(view));
  }
  return true;
}

export function libraryPortalRoot(anchor?: Element | null): HTMLElement {
  if (anchor && typeof anchor.closest === 'function') {
    const scoped = anchor.closest('.library-view') as HTMLElement | null;
    if (scoped) return scoped;
  }
  if (typeof document !== 'undefined') {
    const view =
      typeof document.querySelector === 'function'
        ? (document.querySelector('.library-view') as HTMLElement | null)
        : null;
    return view ?? document.body;
  }
  return null as unknown as HTMLElement;
}

export function observeLibrarySurfaceDeactivation(
  getAnchor: () => Element | null | undefined,
  onDeactivate: () => void,
  activeProp?: boolean,
): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver !== 'function') {
    return () => {};
  }
  const check = () => {
    if (!isLibrarySurfaceActive(getAnchor() ?? null, activeProp)) {
      onDeactivate();
    }
  };
  const observer = new MutationObserver(check);
  const observed = new Set<Element>();
  const observeNode = (node: Element | null | undefined, filter: string[]) => {
    if (!node || observed.has(node)) return;
    observed.add(node);
    observer.observe(node, { attributes: true, attributeFilter: filter });
  };
  if (document.documentElement) {
    observeNode(document.documentElement, [
      'data-presentation',
      'hidden',
      'inert',
      'data-view-frozen',
      'style',
      'class',
    ]);
  }
  const start = getAnchor() ?? libraryPortalRoot();
  for (let cur: Element | null = start; cur; cur = cur.parentElement) {
    observeNode(cur, ['hidden', 'inert', 'data-view-frozen', 'style', 'class']);
  }
  return () => observer.disconnect();
}

export function isStudyConflictError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  const message = err instanceof Error ? err.message : String(err);
  return code === 'CONFLICT' || /conflict|changed in another client/i.test(message);
}

export type StudySetCoordinatorOptions = {
  getActiveSetId: () => string;
  isDisposed?: () => boolean;
  callStudy: (method: string, params: Record<string, unknown>) => Promise<any>;
  refreshStudySet?: (setId: string) => Promise<any>;
  applyStudyResponse?: (res: any, expectedSetId?: string) => boolean;
  onStudySetChanged?: (updatedSet: any) => void;
  onActiveBusyChange?: (busy: boolean, setId: string) => void;
  onActiveError?: (label: string, message: string, setId: string) => void;
  onClearActiveError?: (setId: string) => void;
  revisionsBySet?: Map<string, number>;
  busyCountBySet?: Map<string, number>;
  queuesBySet?: Map<string, Promise<unknown>>;
};

export function createStudySetMutationCoordinator(opts: StudySetCoordinatorOptions) {
  const revisionsBySet = opts.revisionsBySet ?? new Map<string, number>();
  const busyCountBySet = opts.busyCountBySet ?? new Map<string, number>();
  const queuesBySet = opts.queuesBySet ?? new Map<string, Promise<unknown>>();
  const isDisposed = () => Boolean(opts.isDisposed?.());

  const recordRevision = (payload: any, fallbackSetId?: string): number | undefined => {
    const resolvedId = String(payload?.studySet?.id ?? payload?.id ?? fallbackSetId ?? '');
    const rev = payload?.studySet?.revision ?? payload?.revision;
    if (resolvedId && typeof rev === 'number' && Number.isFinite(rev)) {
      revisionsBySet.set(resolvedId, rev);
      return rev;
    }
    return undefined;
  };

  const syncPropRevision = (setId: string, revision: number): void => {
    if (!setId || !Number.isFinite(revision)) return;
    const inFlight = busyCountBySet.get(setId) ?? 0;
    const prev = revisionsBySet.get(setId);
    if (inFlight === 0 || prev === undefined || revision > prev) {
      revisionsBySet.set(setId, revision);
    }
  };

  const getExpectedRevision = (setId?: string): number => {
    const key = setId || opts.getActiveSetId();
    return key ? (revisionsBySet.get(key) ?? 0) : 0;
  };

  const defaultApplyStudyResponse = (res: any, expectedSetId?: string): boolean => {
    recordRevision(res, expectedSetId);
    const resolvedId = String(res?.studySet?.id ?? res?.id ?? expectedSetId ?? '');
    const activeId = opts.getActiveSetId();
    const matched = Boolean(resolvedId && activeId && resolvedId === String(activeId));
    if (!matched) {
      if (res && !isDisposed()) {
        const payload = res?.studySet && typeof res.studySet === 'object' ? res.studySet : res;
        opts.onStudySetChanged?.(
          payload?.id ? payload : expectedSetId ? { ...payload, id: expectedSetId } : res,
        );
      }
      return false;
    }
    if (!isDisposed()) {
      opts.onStudySetChanged?.(res?.studySet ?? res);
    }
    return true;
  };

  const applyResponse = (res: any, expectedSetId?: string): boolean =>
    opts.applyStudyResponse
      ? opts.applyStudyResponse(res, expectedSetId)
      : defaultApplyStudyResponse(res, expectedSetId);

  const refreshSet = async (overrideSetId?: string): Promise<any> => {
    const reqSetId = overrideSetId || opts.getActiveSetId();
    if (!reqSetId) return null;
    if (opts.refreshStudySet) {
      const full = await opts.refreshStudySet(reqSetId);
      if (full) recordRevision(full, reqSetId);
      return full;
    }
    const full = await opts.callStudy('study.get', { setId: reqSetId });
    if (full) {
      recordRevision(full, reqSetId);
      if (!isDisposed()) opts.onStudySetChanged?.(full);
    }
    return full;
  };

  const runQueued = (
    label: string,
    task: (reqSetId: string) => Promise<any>,
    explicitSetId?: string,
  ): Promise<any> => {
    const reqSetId = explicitSetId ?? opts.getActiveSetId();
    const queueKey = reqSetId || '__global__';
    const execute = async (): Promise<any> => {
      const prevCount = busyCountBySet.get(queueKey) ?? 0;
      busyCountBySet.set(queueKey, prevCount + 1);
      if (!isDisposed() && opts.getActiveSetId() === reqSetId) {
        opts.onActiveBusyChange?.(true, reqSetId);
        opts.onClearActiveError?.(reqSetId);
      }
      try {
        try {
          return await task(reqSetId);
        } catch (err) {
          if (!reqSetId || !isStudyConflictError(err)) throw err;
          // Refresh reqSetId's authoritative revision and retry once even if the UI already switched sets!
          if (isDisposed()) {
            const fresh = await opts.callStudy('study.get', { setId: reqSetId });
            if (fresh) recordRevision(fresh, reqSetId);
          } else {
            await refreshSet(reqSetId);
          }
          return await task(reqSetId);
        }
      } catch (err) {
        if (!isDisposed() && opts.getActiveSetId() === reqSetId) {
          const message = err instanceof Error ? err.message : String(err);
          opts.onActiveError?.(label, message, reqSetId);
        }
        return null;
      } finally {
        const rem = Math.max(0, (busyCountBySet.get(queueKey) ?? 1) - 1);
        if (rem === 0) busyCountBySet.delete(queueKey);
        else busyCountBySet.set(queueKey, rem);
        if (!isDisposed() && opts.getActiveSetId() === reqSetId) {
          opts.onActiveBusyChange?.(rem > 0, reqSetId);
        }
      }
    };
    const prevTail = queuesBySet.get(queueKey) ?? Promise.resolve();
    const result = prevTail.then(execute, execute);
    const nextTail = result.then(
      () => undefined,
      () => undefined,
    );
    queuesBySet.set(queueKey, nextTail);
    void nextTail.then(() => {
      if (queuesBySet.get(queueKey) === nextTail && !busyCountBySet.has(queueKey)) {
        queuesBySet.delete(queueKey);
      }
    });
    return result;
  };

  const mutateStudy = (
    label: string,
    method: string,
    params: Record<string, unknown>,
    targetSetId?: string,
  ): Promise<any> => {
    const reqSetId = targetSetId || opts.getActiveSetId();
    if (!reqSetId) return Promise.resolve(null);
    return runQueued(
      label,
      async (queuedSetId) => {
        const res = await opts.callStudy(method, {
          setId: queuedSetId,
          ...params,
          expectedRevision: getExpectedRevision(queuedSetId),
        });
        const applied = applyResponse(res, queuedSetId);
        return applied ? res : null;
      },
      reqSetId,
    );
  };

  return {
    revisionsBySet,
    busyCountBySet,
    queuesBySet,
    recordRevision,
    syncPropRevision,
    getExpectedRevision,
    applyResponse,
    refreshStudySet: refreshSet,
    runQueued,
    mutateStudy,
  };
}
