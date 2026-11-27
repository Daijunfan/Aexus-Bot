import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Braces,
  Check,
  CheckSquare,
  Eye,
  EyeOff,
  Highlighter,
  Layers,
  Link2,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  NotebookText,
  Pencil,
  Radio,
  Plus,
  Scissors,
  Slash,
  Sparkles,
  Square,
  Strikethrough,
  Trash2,
  Underline,
  X,
} from 'lucide-react';
import type { LibraryAgentAction } from '../../../shared/library-agent';
import { pushEntityToMission } from '../chat/saveToMission';
import { useSurfaceMotion } from '../chat/surfaceMotion';
import { EmployeePortrait } from '../components/EmployeePortrait';
import { Icon } from '../components/Icon';
import {
  type BotEmployee,
  pickDefaultBotId,
  saveLastBotId,
  sortReadyEmployees,
} from './LibraryBotBridge';
import { lt, useI18n } from './libraryText';
import { useStudyFlashcardsEnabled } from './studyFlashcardsContext';
import {
  cardHasDocumentLocator,
  cardTraceChannel,
  cardTraceConversation,
  cardTraceMission,
  type JumpSourceDomain,
} from './mindmapLayout';
import {
  MN_CARD_SHAPES,
  MN_CARD_STATUSES,
  MN_SCHEMA_COLORS,
  MN_TOPIC_SYMBOLS,
  NOTION_SLASH_COMMANDS,
  type AnnotationStyleKind,
  buildReaderAssetUrl,
  localizedColorLabel,
  parseClozeText,
  parseNotionNote,
  resolveStudyColorHex,
  sliceUtf16Safe,
  toggleNoteChecklistLine,
  topicSymbolEmoji,
  wrapSelectionWithCloze,
} from './studyHelpers';

type OcclusionRect = { x: number; y: number; width: number; height: number };

const ANNOTATION_STYLES: Array<{
  id: AnnotationStyleKind;
  en: string;
  zh: string;
  icon: typeof Highlighter;
}> = [
  { id: 'highlight', en: 'Highlight', zh: '荧光', icon: Highlighter },
  { id: 'underline', en: 'Underline', zh: '下划线', icon: Underline },
  { id: 'strike', en: 'Strike', zh: '删除线', icon: Strikethrough },
  { id: 'box', en: 'Box', zh: '边框', icon: Square },
];

export function buildInspectorExcerptPartCard(card: any, partId: string): any | null {
  const parts = Array.isArray(card?.excerptParts) ? card.excerptParts : [];
  const part = parts.find((p: any) => String(p?.id ?? '') === String(partId));
  if (!part) return null;
  const cleanText = typeof part.text === 'string' && part.text.trim() ? part.text : undefined;
  return {
    ...card,
    ...(part.source ? { source: part.source } : {}),
    ...(cleanText
      ? {
          text: cleanText,
          editedText: cleanText,
          trace: {
            ...(card?.trace && typeof card.trace === 'object' ? card.trace : {}),
            quote: cleanText,
            ...(typeof part.source?.locator?.page === 'number'
              ? { page: part.source.locator.page }
              : {}),
            ...(typeof part.source?.locator?.section === 'number'
              ? { section: part.source.locator.section }
              : {}),
          },
        }
      : {}),
  };
}

export function CardInspectorDrawer(props: {
  workspace?: string;
  studySet: any;
  card: any;
  allCards: any[];
  colorMap?: Record<string, string>;
  busy?: boolean;
  onClose: () => void;
  onSelectCard: (card: any) => void;
  onJumpToSource?: (card: any, preferredDomain?: JumpSourceDomain, excerptPartId?: string) => void;
  onMoveToRoot: (cardId: string) => void;
  onDeleteCard: () => void;
  onMutateStudy: (
    label: string,
    method: string,
    params: Record<string, unknown>,
    targetSetId?: string,
  ) => Promise<any>;
  employees?: BotEmployee[];
  onAskAgent?: (opts: {
    action: LibraryAgentAction;
    card: any;
    employeeId?: string;
    anchorRect?: DOMRect;
  }) => void;
}) {
  const {
    workspace,
    studySet,
    card,
    allCards,
    colorMap,
    busy,
    onClose,
    onSelectCard,
    onJumpToSource,
    onMoveToRoot,
    onDeleteCard,
    onMutateStudy,
    employees = [],
    onAskAgent,
  } = props;
  const readyEmployees = useMemo(() => sortReadyEmployees(employees), [employees]);
  const [aiBotId, setAiBotId] = useState<string>(() => pickDefaultBotId(readyEmployees));
  useEffect(() => {
    if (!aiBotId && readyEmployees.length) setAiBotId(pickDefaultBotId(readyEmployees));
  }, [aiBotId, readyEmployees]);
  const { language } = useI18n();
  const flashcardsEnabled = useStudyFlashcardsEnabled();
  const isZh = language === 'zh-CN';
  const drawerRef = useSurfaceMotion<HTMLElement>('panel');

  const originSetId = typeof studySet?.id === 'string' ? studySet.id : '';
  const cardId = String(card.id);
  const cardSessionKey = `${originSetId}:${cardId}`;
  const initializedKeyRef = useRef<string | null>(null);
  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const noteAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageStageRef = useRef<HTMLDivElement | null>(null);

  const [editTitle, setEditTitle] = useState('');
  const [editText, setEditText] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editColor, setEditColor] = useState<string>('yellow');
  const [clozeHint, setClozeHint] = useState('');
  const [symbolPickerOpen, setSymbolPickerOpen] = useState(false);
  const [notePreviewMode, setNotePreviewMode] = useState(false);
  const [slashMenuOpen, setSlashMenuOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState('');
  const [slashIdx, setSlashIdx] = useState(0);

  // Image occlusion drawing state
  const [occlusionMode, setOcclusionMode] = useState(false);
  const [occlusions, setOcclusions] = useState<OcclusionRect[]>([]);
  const [draftMask, setDraftMask] = useState<OcclusionRect | null>(null);
  const draftMaskRef = useRef<OcclusionRect | null>(null);
  const maskStartRef = useRef<{ x: number; y: number; pointerId: number } | null>(null);

  // Cross-link composer
  const [linkTargetId, setLinkTargetId] = useState('');
  const [linkLabel, setLinkLabel] = useState('');

  // Comment thread composer
  const [commentText, setCommentText] = useState('');
  const [commentSide, setCommentSide] = useState<'back' | 'front' | 'both'>('back');

  // Push to Mission state
  const [pushingMission, setPushingMission] = useState(false);
  const [pushedMission, setPushedMission] = useState(false);
  const pushedMissionTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setPushedMission(false);
    if (pushedMissionTimerRef.current !== null) {
      window.clearTimeout(pushedMissionTimerRef.current);
      pushedMissionTimerRef.current = null;
    }
  }, [cardSessionKey]);

  useEffect(
    () => () => {
      if (pushedMissionTimerRef.current !== null) {
        window.clearTimeout(pushedMissionTimerRef.current);
        pushedMissionTimerRef.current = null;
      }
    },
    [],
  );

  const serverInitialBody = useMemo(
    () =>
      typeof card?.review?.cloze === 'string' && card.review.cloze
        ? card.review.cloze
        : typeof card.editedText === 'string'
          ? card.editedText
          : typeof card.text === 'string'
            ? card.text
            : '',
    [card?.review?.cloze, card.editedText, card.text],
  );

  const serverInitialTags = useMemo(
    () =>
      Array.isArray(card.tags)
        ? card.tags.filter((t: unknown): t is string => typeof t === 'string').join(', ')
        : '',
    [card.tags],
  );

  const lastServerFieldsRef = useRef<{
    title: string;
    body: string;
    note: string;
    tags: string;
    color: string;
  } | null>(null);

  const latestDirtySaveRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    const srvTitle = typeof card.title === 'string' ? card.title : '';
    const srvNote = typeof card.note === 'string' ? card.note : '';
    const srvColor = typeof card.color === 'string' ? card.color : 'yellow';

    if (initializedKeyRef.current !== cardSessionKey) {
      if (initializedKeyRef.current && latestDirtySaveRef.current) {
        const flushPrev = latestDirtySaveRef.current;
        latestDirtySaveRef.current = null;
        void flushPrev();
      }
      initializedKeyRef.current = cardSessionKey;
      lastServerFieldsRef.current = {
        title: srvTitle,
        body: serverInitialBody,
        note: srvNote,
        tags: serverInitialTags,
        color: srvColor,
      };
      setEditTitle(srvTitle);
      setEditText(serverInitialBody);
      setEditNote(srvNote);
      setEditTags(serverInitialTags);
      setEditColor(srvColor);
      setOcclusions(Array.isArray(card?.review?.occlusions) ? card.review.occlusions : []);
      setOcclusionMode(false);
      draftMaskRef.current = null;
      setDraftMask(null);
      setClozeHint('');
      setLinkTargetId('');
      setLinkLabel('');
      setCommentText('');
      return;
    }

    // Sync external updates (e.g. canvas inline rename, undo/redo, or merged excerpt) when clean!
    const prev = lastServerFieldsRef.current;
    if (prev) {
      if (srvTitle !== prev.title) {
        setEditTitle((cur) => (cur === prev.title ? srvTitle : cur));
        prev.title = srvTitle;
      }
      if (serverInitialBody !== prev.body) {
        setEditText((cur) => (cur === prev.body ? serverInitialBody : cur));
        prev.body = serverInitialBody;
      }
      if (srvNote !== prev.note) {
        setEditNote((cur) => (cur === prev.note ? srvNote : cur));
        prev.note = srvNote;
      }
      if (serverInitialTags !== prev.tags) {
        setEditTags((cur) => (cur === prev.tags ? serverInitialTags : cur));
        prev.tags = serverInitialTags;
      }
      if (srvColor !== prev.color) {
        setEditColor((cur) => (cur === prev.color ? srvColor : cur));
        prev.color = srvColor;
      }
    }
  }, [cardSessionKey, card, serverInitialBody, serverInitialTags]);

  // Keep occlusions synced when updated from server
  useEffect(() => {
    if (Array.isArray(card?.review?.occlusions)) {
      setOcclusions(card.review.occlusions);
    }
  }, [card?.review?.occlusions]);

  const parsedCloze = useMemo(() => parseClozeText(editText), [editText]);
  const reviewEnabled = card?.review?.enabled !== false && Boolean(card?.review?.enabled);
  const annotationStyle: AnnotationStyleKind =
    (card?.annotation?.style as AnnotationStyleKind) || 'highlight';
  const annotationVisible = card?.annotation?.visible !== false;
  const pageNumber =
    typeof card?.source?.locator?.page === 'number' && Number.isFinite(card.source.locator.page)
      ? card.source.locator.page
      : typeof card?.trace?.page === 'number' && Number.isFinite(card.trace.page)
        ? card.trace.page
        : null;
  const sectionNumber =
    typeof card?.source?.locator?.section === 'number' && Number.isFinite(card.source.locator.section)
      ? card.source.locator.section
      : typeof card?.trace?.section === 'number' && Number.isFinite(card.trace.section)
        ? card.trace.section
        : null;
  const hasDocSource = useMemo(
    () => cardHasDocumentLocator(card) || Boolean(card?.source?.selection?.rects?.length),
    [card],
  );
  const channelTrace = useMemo(() => cardTraceChannel(card), [card]);
  const convTrace = useMemo(() => cardTraceConversation(card), [card]);
  const missionTrace = useMemo(() => cardTraceMission(card), [card]);
  const imageUrl =
    card?.image && typeof card?.imageAsset === 'string' && card.imageAsset
      ? buildReaderAssetUrl(workspace, card.imageAsset, card.updatedAt)
      : '';
  const isRealImageCapture = Boolean(
    imageUrl &&
      card?.image?.kind !== 'text-image' &&
      !String(card?.imageAsset || '').toLowerCase().endsWith('.svg'),
  );
  const excerptParts: any[] = Array.isArray(card?.excerptParts) ? card.excerptParts : [];
  const activeComments: any[] = useMemo(
    () => (Array.isArray(card?.comments) ? card.comments.filter((c: any) => !c?.deletedAt) : []),
    [card?.comments],
  );

  const isDirty = useMemo(() => {
    if (initializedKeyRef.current !== cardSessionKey) return false;
    const baseTitle = typeof card.title === 'string' ? card.title : '';
    const baseNote = typeof card.note === 'string' ? card.note : '';
    const baseColor = typeof card.color === 'string' ? card.color : 'yellow';
    return (
      editTitle !== baseTitle ||
      editText !== serverInitialBody ||
      editNote !== baseNote ||
      editTags !== serverInitialTags ||
      editColor !== baseColor
    );
  }, [
    cardSessionKey,
    card.color,
    card.note,
    card.title,
    editColor,
    editNote,
    editTags,
    editText,
    editTitle,
    serverInitialBody,
    serverInitialTags,
  ]);

  const cardLinks = useMemo(() => {
    const links: any[] = Array.isArray(studySet?.links) ? studySet.links : [];
    const byId = new Map(allCards.map((c) => [String(c.id), c]));
    return links
      .filter((l) => l?.from === cardId || l?.to === cardId)
      .map((l) => {
        const peerId = l.from === cardId ? String(l.to) : String(l.from);
        return {
          id: String(l.id),
          label: typeof l.label === 'string' ? l.label : '',
          direction: l.from === cardId ? 'out' : 'in',
          peer: byId.get(peerId) ?? null,
        };
      });
  }, [studySet?.links, allCards, cardId]);

  const linkableCards = useMemo(
    () => allCards.filter((c) => String(c.id) !== cardId),
    [allCards, cardId],
  );

  const handleSaveCard = async (opts?: { allowWhileBusy?: boolean }) => {
    if ((!opts?.allowWhileBusy && busy) || initializedKeyRef.current !== cardSessionKey || !originSetId) {
      return;
    }
    latestDirtySaveRef.current = null;
    const targetSetId = originSetId;
    const tags = editTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const resolvedTitle = editTitle.trim() || lt('Untitled', '未命名');
    if (!opts?.allowWhileBusy && resolvedTitle !== editTitle) setEditTitle(resolvedTitle);
    const params: Record<string, unknown> = {
      cardId,
      title: resolvedTitle,
      note: editNote,
      color: editColor,
      tags,
    };
    const plainCandidate = parsedCloze.hasCloze ? parsedCloze.plain : editText;
    const original = typeof card.editedText === 'string' ? card.editedText : (card.text ?? '');
    if (plainCandidate !== original) {
      if (card.source) params.editedText = plainCandidate;
      else params.text = plainCandidate;
    }
    await onMutateStudy(lt('Save card', '保存卡片'), 'study.card.update', params, targetSetId);

    const hadServerCloze = Boolean(typeof card?.review?.cloze === 'string' && card.review.cloze);
    if (parsedCloze.hasCloze) {
      await onMutateStudy(
        lt('Save Cloze flashcard', '保存挖空闪卡'),
        'study.review.configure',
        {
          cardId,
          enabled: true,
          cloze: editText,
          revealMode: parsedCloze.groups.length > 1 ? 'independent' : 'sequential',
          ...(occlusions.length > 0
            ? {
                occlusions,
                occlusionGroups: occlusions.map((_, idx) => idx + 1),
              }
            : {}),
        },
        targetSetId,
      );
    } else if (hadServerCloze) {
      await onMutateStudy(
        lt('Clear Cloze markup', '清除挖空标记'),
        'study.review.configure',
        {
          cardId,
          enabled: reviewEnabled,
          cloze: '',
        },
        targetSetId,
      );
    }
  };

  latestDirtySaveRef.current =
    initializedKeyRef.current === cardSessionKey && isDirty && Boolean(originSetId)
      ? () => handleSaveCard({ allowWhileBusy: true })
      : null;

  useLayoutEffect(
    () => () => {
      const flushOnUnmount = latestDirtySaveRef.current;
      latestDirtySaveRef.current = null;
      if (flushOnUnmount) void flushOnUnmount().catch(() => {});
    },
    [],
  );

  const applyClozeSelection = (sameGroup: boolean) => {
    const el = textAreaRef.current;
    if (!el) return;
    const wrapped = wrapSelectionWithCloze(
      editText,
      el.selectionStart ?? 0,
      el.selectionEnd ?? 0,
      sameGroup,
    );
    if (!wrapped) {
      setClozeHint(
        lt(
          'Highlight keywords inside the text box first, then click Cloze.',
          '请先在下方文本框中拖选要挖空的关键词，再点击挖空。',
        ),
      );
      el.focus();
      return;
    }
    setClozeHint('');
    setEditText(wrapped.next);
  };

  const persistOcclusions = async (nextMasks: OcclusionRect[]) => {
    if (!originSetId) return;
    setOcclusions(nextMasks);
    await onMutateStudy(
      lt('Update image occlusions', '保存图片遮挡区域'),
      'study.review.configure',
      {
        cardId,
        enabled: nextMasks.length > 0 ? true : reviewEnabled,
        occlusions: nextMasks,
        occlusionGroups: nextMasks.map((_, i) => i + 1),
        revealMode: nextMasks.length > 1 ? 'independent' : 'sequential',
        front: editTitle.trim() || card.title || lt('Identify masked region', '请回忆图中遮挡内容'),
        back: sliceUtf16Safe(
          editNote.trim() || editText.trim() || card.title || lt('Answer', '答案'),
          19000,
        ),
      },
      originSetId,
    );
  };

  const cancelOcclusionDrag = (e?: ReactPointerEvent<HTMLDivElement>) => {
    const start = maskStartRef.current;
    maskStartRef.current = null;
    if (e && start && e.currentTarget.hasPointerCapture(start.pointerId)) {
      e.currentTarget.releasePointerCapture(start.pointerId);
    }
    draftMaskRef.current = null;
    setDraftMask(null);
  };

  const onImagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!occlusionMode || e.button !== 0 || busy) return;
    const stage = imageStageRef.current ?? e.currentTarget;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    maskStartRef.current = { x, y, pointerId: e.pointerId };
    const zero: OcclusionRect = { x, y, width: 0, height: 0 };
    draftMaskRef.current = zero;
    setDraftMask(zero);
  };

  const onImagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = maskStartRef.current;
    const stage = imageStageRef.current ?? e.currentTarget;
    if (!start || start.pointerId !== e.pointerId || !stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const curX = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const curY = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const next: OcclusionRect = {
      x: Math.min(start.x, curX),
      y: Math.min(start.y, curY),
      width: Math.abs(curX - start.x),
      height: Math.abs(curY - start.y),
    };
    draftMaskRef.current = next;
    setDraftMask(next);
  };

  const onImagePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = maskStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    maskStartRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const mask = draftMaskRef.current;
    draftMaskRef.current = null;
    setDraftMask(null);
    if (mask && mask.width >= 0.02 && mask.height >= 0.02) {
      const clamped: OcclusionRect = {
        x: Math.max(0, Math.min(0.98, mask.x)),
        y: Math.max(0, Math.min(0.98, mask.y)),
        width: Math.min(1 - Math.max(0, mask.x), mask.width),
        height: Math.min(1 - Math.max(0, mask.y), mask.height),
      };
      void persistOcclusions([...occlusions, clamped]);
    }
  };

  const handleToggleReview = (enabled: boolean) => {
    if (!originSetId) return;
    const payload: Record<string, unknown> = { cardId, enabled };
    if (enabled && parsedCloze.hasCloze) {
      payload.cloze = editText;
      payload.revealMode = parsedCloze.groups.length > 1 ? 'independent' : 'sequential';
    }
    void onMutateStudy(
      lt('Configure review', '配置闪卡复习'),
      'study.review.configure',
      payload,
      originSetId,
    );
  };

  const handleSplitParagraphs = async () => {
    if (!originSetId) return;
    if (isDirty) {
      await handleSaveCard();
    }
    const rawBody = (parsedCloze.hasCloze ? parsedCloze.plain : editText) || (typeof card.editedText === 'string' ? card.editedText : (card.text ?? ''));
    if (!rawBody) return;
    const offsets: number[] = [];
    const re = /\n\s*\n|\n(?=[-•*\d])/g;
    for (const m of rawBody.matchAll(re)) {
      const idx = (m.index ?? 0) + m[0].length;
      if (idx > 0 && idx < rawBody.length) offsets.push(idx);
    }
    if (offsets.length === 0) {
      const nl = rawBody.indexOf('\n');
      if (nl > 0 && nl < rawBody.length - 1) offsets.push(nl + 1);
    }
    if (offsets.length === 0) return;
    void onMutateStudy(
      lt('Split card into subtopics', '拆分卡片为子卡片'),
      'study.card.split',
      {
        cardId,
        offsets: offsets.slice(0, 30),
      },
      originSetId,
    );
  };

  const handleAddCrossLink = async () => {
    if (!originSetId || !linkTargetId || linkTargetId === cardId) return;
    const res = await onMutateStudy(
      lt('Link cards', '添加跨卡片关联连线'),
      'study.link.add',
      {
        from: cardId,
        to: linkTargetId,
        label: linkLabel.trim(),
        bidirectional: true,
      },
      originSetId,
    );
    if (res) {
      setLinkTargetId('');
      setLinkLabel('');
    }
  };

  const handleAddComment = async () => {
    const text = commentText.trim();
    if (!originSetId || !text) return;
    const res = await onMutateStudy(
      lt('Add comment', '添加卡片批注'),
      'study.comment.add',
      {
        cardId,
        text,
        reviewSide: commentSide,
      },
      originSetId,
    );
    if (res) setCommentText('');
  };

  const closeWithAutoSave = () => {
    if (isDirty) {
      void handleSaveCard({ allowWhileBusy: true });
    }
    onClose();
  };

  const handleDrawerKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      void handleSaveCard();
      return;
    }
    if (e.key === 'Escape') {
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
      e.stopPropagation();
      if (maskStartRef.current) {
        cancelOcclusionDrag();
        return;
      }
      if (occlusionMode) {
        setOcclusionMode(false);
        return;
      }
      closeWithAutoSave();
    }
  };

  const canSplitBody = useMemo(() => {
    const b = editText || (typeof card.editedText === 'string' ? card.editedText : (card.text ?? ''));
    return typeof b === 'string' && b.trim().includes('\n');
  }, [editText, card.editedText, card.text]);

  const parsedNote = useMemo(() => parseNotionNote(editNote), [editNote]);
  const cardSymbol = typeof card?.mindmap?.symbol === 'string' ? card.mindmap.symbol : '';
  const cardStatus = typeof card?.mindmap?.status === 'string' ? card.mindmap.status : 'none';
  const cardPriority = typeof card?.mindmap?.priority === 'number' ? card.mindmap.priority : 0;
  const cardProgress = typeof card?.mindmap?.progress === 'number' ? card.mindmap.progress : 0;
  const cardShape = typeof card?.mindmap?.shape === 'string' ? card.mindmap.shape : 'rounded';

  const updateTopicMeta = (patch: Record<string, unknown>, label: string) => {
    if (!originSetId) return;
    void onMutateStudy(
      label,
      'study.mindmap.topics.update',
      {
        cardIds: [cardId],
        patch,
      },
      originSetId,
    );
  };

  const filteredSlashCommands = useMemo(() => {
    const q = slashQuery.trim().toLowerCase();
    if (!q) return NOTION_SLASH_COMMANDS;
    return NOTION_SLASH_COMMANDS.filter(
      (item) =>
        item.cmd.includes(q) ||
        item.en.toLowerCase().includes(q) ||
        item.zh.includes(q),
    );
  }, [slashQuery]);

  const applySlashCommand = (insertText: string) => {
    const el = noteAreaRef.current;
    setSlashMenuOpen(false);
    setSlashQuery('');
    setSlashIdx(0);
    if (!el) {
      setEditNote((prev) => (prev ? `${prev}\n${insertText}` : insertText));
      return;
    }
    const pos = el.selectionStart ?? editNote.length;
    const before = editNote.slice(0, pos);
    const after = editNote.slice(pos);
    const slashMatch = /(^|\n)\/[a-z]*$/i.exec(before);
    const cleanedBefore = slashMatch
      ? before.slice(0, slashMatch.index + slashMatch[1].length)
      : before && !before.endsWith('\n')
        ? `${before}\n`
        : before;
    const nextVal = `${cleanedBefore}${insertText}${after}`;
    setEditNote(nextVal);
    requestAnimationFrame(() => {
      el.focus();
      const caret = cleanedBefore.length + insertText.length;
      el.setSelectionRange(caret, caret);
    });
  };

  const handlePushCardToMission = async () => {
    if (pushingMission) return;
    setPushingMission(true);
    try {
      const resolvedTitle =
        editTitle.trim() ||
        (typeof card.title === 'string' && card.title.trim()) ||
        lt('Study Card', '知识卡片');
      const excerptBody = (parsedCloze.hasCloze ? parsedCloze.plain : editText).trim();
      const noteBody = editNote.trim();
      const combinedSnippet = [excerptBody, noteBody].filter(Boolean).join('\n\n') || resolvedTitle;
      const docId =
        typeof card?.source?.documentId === 'string' && card.source.documentId
          ? card.source.documentId
          : typeof card?.trace?.documentId === 'string' && card.trace.documentId
            ? card.trace.documentId
            : undefined;
      await pushEntityToMission({
        title: resolvedTitle,
        snippet: combinedSnippet,
        sourceRef: {
          kind: 'reader',
          ...(originSetId ? { studySetId: originSetId } : {}),
          ...(docId ? { documentId: docId } : {}),
          cardId: cardId,
          ...(pageNumber !== null ? { page: pageNumber } : {}),
          title: resolvedTitle,
        },
      });
      setPushedMission(true);
      if (pushedMissionTimerRef.current !== null) {
        window.clearTimeout(pushedMissionTimerRef.current);
      }
      pushedMissionTimerRef.current = window.setTimeout(() => {
        pushedMissionTimerRef.current = null;
        setPushedMission(false);
      }, 2400);
    } catch {
      /* pushEntityToMission emits ambient error toast */
    } finally {
      setPushingMission(false);
    }
  };

  return (
    <aside
      ref={drawerRef}
      className="mn-inspector"
      aria-label={lt('Card Inspector', '卡片检查器')}
      onKeyDown={handleDrawerKeyDown}
    >
      <header className="mn-inspector-head">
        <strong>
          {lt('Card Inspector', '卡片检查器')}
          {isDirty && (
            <span
              className="mn-inspector-dirty-dot"
              title={lt('Unsaved changes (⌘S)', '有未保存的修改 (⌘S)')}
            />
          )}
        </strong>
        <div className="mn-inspector-head-actions">
          <button
            type="button"
            className={`coread-mission-btn${pushedMission ? ' is-pushed' : ''}`}
            data-inspector-push-mission="true"
            disabled={pushingMission}
            title={lt('Push card excerpt & note to Records Today', '将卡片摘录与笔记一键推入 Records 今日情报手记')}
            onClick={() => void handlePushCardToMission()}
          >
            {pushingMission ? (
              <Loader2 size={11} className="lbb-spin" />
            ) : pushedMission ? (
              <Check size={11} />
            ) : (
              <NotebookText size={11} />
            )}
            <span>
              {pushedMission ? lt('Pushed', '已推入') : lt('Push to Records', '推入 Records')}
            </span>
          </button>
          <button
            type="button"
            className="mn-icon-btn"
            onClick={closeWithAutoSave}
            aria-label={lt('Close', '关闭')}
            title={lt('Close (Esc)', '关闭 (Esc)')}
          >
            <Icon name="close" />
          </button>
        </div>
      </header>

      {/* AI Team Collaborative Strip */}
      {onAskAgent && readyEmployees.length > 0 && (
        <div className="mn-inspector-ai-strip" data-inspector-ai-strip="true">
          <div className="mn-inspector-ai-head">
            <span className="mn-subhead-with-icon">
              <Sparkles size={12} />
              <span>{lt('AI Team Collaborate', 'AI 团队协同')}</span>
            </span>
            <div className="mn-ctx-ai-bots">
              {readyEmployees.slice(0, 4).map((emp) => (
                <button
                  key={emp.id}
                  type="button"
                  className={`mn-ctx-bot-dot${emp.id === aiBotId ? ' is-active' : ''}`}
                  title={emp.title}
                  onClick={() => {
                    setAiBotId(emp.id);
                    saveLastBotId(emp.id);
                  }}
                >
                  <EmployeePortrait employeeId={emp.id} avatar={emp.avatar} color={emp.color} />
                </button>
              ))}
            </div>
          </div>
          <div className="mn-inspector-ai-actions">
            {(
              [
                ['pdf.explain', lt('Deep Explain', '深度解释')],
                ['mindmap.expand', lt('Expand Subtree', '扩展子分支')],
                ['mindmap.cloze', lt('Cloze Card', '生成挖空卡')],
                ['mindmap.critique', lt('Critique', '批判审视')],
              ] as const
            ).map(([action, label]) => (
              <button
                key={action}
                type="button"
                className="mn-inspector-ai-btn"
                data-inspector-ai-action={action}
                onClick={(e) =>
                  onAskAgent({
                    action,
                    card,
                    employeeId: aiBotId || readyEmployees[0]?.id,
                    anchorRect: e.currentTarget.getBoundingClientRect(),
                  })
                }
              >
                <Sparkles size={10} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Captured Excerpt Image + Interactive Image Occlusion Mask Editor */}
      {isRealImageCapture && (
        <div className="mn-inspector-image-section">
          <div className="mn-inspector-subhead">
            <span>{lt('Snapshot & Occlusion', '截图与遮挡制卡')}</span>
            <button
              type="button"
              className={`mn-mini-pill${occlusionMode ? ' is-active' : ''}`}
              data-toggle-occlusion="true"
              aria-pressed={occlusionMode}
              onClick={() => setOcclusionMode((v) => !v)}
              title={lt(
                'Drag boxes over formulas/labels to create Image Occlusion flashcards',
                '在截图上拖拽框选公式或标注即可制作图片遮挡闪卡',
              )}
            >
              <EyeOff size={12} />
              <span>
                {occlusionMode
                  ? lt('Drawing…', '绘制遮挡…')
                  : `${lt('Occlusion', '图片遮挡')}${occlusions.length ? ` (${occlusions.length})` : ''}`}
              </span>
            </button>
          </div>
          <div
            className={`mn-inspector-image-wrap${occlusionMode ? ' is-drawing' : ''}`}
            onPointerDown={onImagePointerDown}
            onPointerMove={onImagePointerMove}
            onPointerUp={onImagePointerUp}
            onPointerCancel={cancelOcclusionDrag}
            onLostPointerCapture={cancelOcclusionDrag}
          >
            <div ref={imageStageRef} className="mn-inspector-image-stage">
              <img
                src={imageUrl}
                alt={card.title || lt('Excerpt snapshot', '摘录截图')}
                draggable={false}
              />
              {occlusions.map((m, idx) => (
                <div
                  key={idx}
                  className="mn-occlusion-box"
                  style={{
                    left: `${m.x * 100}%`,
                    top: `${m.y * 100}%`,
                    width: `${m.width * 100}%`,
                    height: `${m.height * 100}%`,
                  }}
                  onPointerDown={(e) => e.stopPropagation()}
                  title={lt('Click × to remove mask', '点击 × 移除该遮挡块')}
                >
                  <span className="mn-occlusion-index">#{idx + 1}</span>
                  <button
                    type="button"
                    aria-label={lt(`Remove mask ${idx + 1}`, `移除遮挡块 ${idx + 1}`)}
                    disabled={busy}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      void persistOcclusions(occlusions.filter((_, i) => i !== idx));
                    }}
                  >
                    <X size={10} />
                  </button>
                </div>
              ))}
              {draftMask && draftMask.width > 0 && (
                <div
                  className="mn-occlusion-draft"
                  style={{
                    left: `${draftMask.x * 100}%`,
                    top: `${draftMask.y * 100}%`,
                    width: `${draftMask.width * 100}%`,
                    height: `${draftMask.height * 100}%`,
                  }}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Merged Multi-Excerpt Parts List */}
      {excerptParts.length > 1 && (
        <div className="mn-inspector-parts">
          <div className="mn-inspector-subhead">
            <span className="mn-subhead-with-icon">
              <Layers size={12} />
              <span>
                {lt(
                  `Merged Excerpts (${excerptParts.length})`,
                  `合并摘录片段 (${excerptParts.length})`,
                )}
              </span>
            </span>
          </div>
          {excerptParts.map((part, idx) => (
            <div key={String(part.id ?? idx)} className="mn-part-chip">
              <button
                type="button"
                className="mn-part-jump"
                onClick={() => onJumpToSource?.(card, 'document', String(part.id))}
                title={part.text || part.source?.title || ''}
              >
                <strong>#{idx + 1}</strong>
                <span>
                  {sliceUtf16Safe(
                    part.text || part.source?.title || lt('Image excerpt', '框选区域'),
                    48,
                  )}
                </span>
                {part.source?.locator?.page ? <em>P.{part.source.locator.page}</em> : null}
              </button>
              <button
                type="button"
                className="mn-icon-btn"
                disabled={busy}
                aria-label={lt('Remove excerpt part', '移除该摘录片段')}
                title={lt('Remove excerpt part', '移除该摘录片段')}
                onClick={() =>
                  void onMutateStudy(
                    lt('Remove excerpt part', '移除摘录片段'),
                    'study.excerpt.remove',
                    {
                      cardId,
                      partId: part.id,
                    },
                  )
                }
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}

      <label className="mn-field">
        <span>{lt('Title', '标题')}</span>
        <input
          value={editTitle}
          placeholder={lt('Card title…', '输入卡片标题…')}
          onChange={(event) => setEditTitle(event.target.value)}
        />
      </label>

      {/* Notion × XMind Properties Strip (Symbol, Status, Priority, Progress, Shape) */}
      <div className="mn-notion-props" data-notion-properties="true">
        <div className="mn-notion-prop-row">
          <button
            type="button"
            data-notion-symbol-toggle="true"
            className={`mn-notion-prop-pill${cardSymbol ? ' is-filled' : ''}`}
            disabled={busy}
            title={lt('Node icon / marker', '节点图标 / 标记')}
            onClick={() => setSymbolPickerOpen((open) => !open)}
          >
            <span>{topicSymbolEmoji(cardSymbol) || '✨'}</span>
            <span>{cardSymbol ? lt('Icon', '图标') : lt('+ Icon', '+ 图标')}</span>
          </button>

          <select
            className="mn-notion-prop-select"
            data-notion-status="true"
            aria-label={lt('Status', '状态')}
            value={cardStatus}
            disabled={busy}
            onChange={(e) =>
              updateTopicMeta(
                { status: e.target.value },
                lt('Update status', '更新节点状态'),
              )
            }
          >
            {MN_CARD_STATUSES.map((st) => (
              <option key={st.id} value={st.id}>
                {lt(st.en, st.zh)}
              </option>
            ))}
          </select>

          <select
            className="mn-notion-prop-select"
            data-notion-shape="true"
            aria-label={lt('Node shape', '节点形状')}
            value={cardShape}
            disabled={busy}
            onChange={(e) =>
              updateTopicMeta(
                { shape: e.target.value },
                lt('Update node shape', '更新节点外观'),
              )
            }
          >
            {MN_CARD_SHAPES.map((sh) => (
              <option key={sh.id} value={sh.id}>
                {lt(sh.en, sh.zh)}
              </option>
            ))}
          </select>
        </div>

        {symbolPickerOpen && (
          <div className="mn-symbol-grid" data-notion-symbol-grid="true">
            {MN_TOPIC_SYMBOLS.map((sym) => (
              <button
                key={sym.id}
                type="button"
                data-symbol-pick={sym.id}
                className={`mn-symbol-btn${cardSymbol === sym.id ? ' is-active' : ''}`}
                title={lt(sym.en, sym.zh)}
                aria-label={lt(sym.en, sym.zh)}
                disabled={busy}
                onClick={() => {
                  setSymbolPickerOpen(false);
                  updateTopicMeta(
                    { symbol: cardSymbol === sym.id ? null : sym.id },
                    lt('Update node icon', '更新节点图标'),
                  );
                }}
              >
                {sym.emoji}
              </button>
            ))}
          </div>
        )}

        <div className="mn-notion-prop-row">
          <span className="mn-notion-prio-group" role="group" aria-label={lt('Priority', '优先级')}>
            {([1, 2, 3] as const).map((lvl) => {
              const active = cardPriority === lvl;
              return (
                <button
                  key={lvl}
                  type="button"
                  data-notion-priority={lvl}
                  aria-pressed={active}
                  disabled={busy}
                  className={`mn-notion-prio is-p${lvl}${active ? ' is-active' : ''}`}
                  title={lt(`Priority P${lvl}`, `优先级 P${lvl}`)}
                  onClick={() =>
                    updateTopicMeta(
                      { priority: active ? 0 : lvl },
                      lt('Update priority', '更新优先级'),
                    )
                  }
                >
                  P{lvl}
                </button>
              );
            })}
          </span>
          <div className="mn-notion-progress-pills" role="group" aria-label={lt('Progress', '完成度')}>
            {([0, 25, 50, 75, 100] as const).map((pct) => (
              <button
                key={pct}
                type="button"
                data-notion-progress={pct}
                aria-pressed={cardProgress === pct && pct > 0}
                disabled={busy}
                className={`mn-notion-pct-btn${cardProgress === pct && pct > 0 ? ' is-active' : ''}`}
                onClick={() =>
                  updateTopicMeta(
                    { progress: pct },
                    lt('Update progress', '更新进度'),
                  )
                }
              >
                {pct}%
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="mn-field">
        <div className="mn-inspector-subhead">
          <label htmlFor={`mn-card-text-${cardId}`}>
            {flashcardsEnabled ? lt('Text & Cloze', '正文与挖空') : lt('Excerpt Text', '摘录正文')}
          </label>
          {flashcardsEnabled && (
            <div className="mn-cloze-tools">
              <button
                type="button"
                className="mn-mini-pill"
                data-make-cloze="new"
                title={lt(
                  'Select text below, then click to wrap {{c1::answer}} for Cloze flashcards',
                  '选中下方正文中的关键词后点击，一键生成 {{c1::答案}} 挖空闪卡',
                )}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => applyClozeSelection(false)}
              >
                <Braces size={11} />
                <span>{lt('Cloze', '挖空')}</span>
              </button>
              {parsedCloze.hasCloze && (
                <button
                  type="button"
                  className="mn-mini-pill"
                  data-make-cloze="same"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => applyClozeSelection(true)}
                  title={lt('Add selection to latest Cloze group', '并入同一挖空题组')}
                >
                  <span>{lt('Same c#', '同组')}</span>
                </button>
              )}
            </div>
          )}
        </div>
        <textarea
          id={`mn-card-text-${cardId}`}
          ref={textAreaRef}
          rows={4}
          value={editText}
          placeholder={lt('Excerpt or flashcard front/cloze text…', '卡片摘录正文或挖空题干…')}
          onChange={(event) => {
            setEditText(event.target.value);
            if (clozeHint) setClozeHint('');
          }}
        />
        {clozeHint && <small className="mn-field-hint">{clozeHint}</small>}
        {parsedCloze.hasCloze && (
          <div className="mn-cloze-badges">
            {parsedCloze.tokens.map((tok, i) => (
              <span key={`${tok.group}-${i}`} className="mn-cloze-badge">
                <strong>{tok.group}</strong> {tok.answer}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mn-field mn-notion-note-field">
        <div className="mn-inspector-subhead">
          <label htmlFor={`mn-card-note-${cardId}`}>{lt('Rich Note & Blocks', '块级笔记')}</label>
          <div className="mn-cloze-tools">
            <button
              type="button"
              className={`mn-mini-pill${slashMenuOpen ? ' is-active' : ''}`}
              data-notion-slash-trigger="true"
              title={lt('Insert block (/todo, /callout, /heading…)', '插入内容块（也可输入 / 呼出）')}
              onClick={() => {
                setNotePreviewMode(false);
                setSlashMenuOpen((open) => !open);
                setSlashQuery('');
                setSlashIdx(0);
              }}
            >
              <Slash size={11} />
              <span>{lt('Block', '插入块')}</span>
            </button>
            <button
              type="button"
              className="mn-mini-pill"
              data-notion-add-todo="true"
              title={lt('Add checklist item', '添加待办勾选框')}
              onClick={() => {
                setNotePreviewMode(false);
                applySlashCommand('- [ ] ');
              }}
            >
              <CheckSquare size={11} />
              <span>{lt('Todo', '待办')}</span>
            </button>
            <button
              type="button"
              className={`mn-mini-pill${notePreviewMode ? ' is-active' : ''}`}
              data-notion-note-preview="true"
              title={notePreviewMode ? lt('Edit Markdown', '编辑原文') : lt('Preview blocks', '预览块效果')}
              onClick={() => setNotePreviewMode((v) => !v)}
            >
              {notePreviewMode ? <Pencil size={11} /> : <Eye size={11} />}
            </button>
          </div>
        </div>

        {notePreviewMode ? (
          <div className="mn-notion-preview" data-notion-preview="true">
            {parsedNote.blocks.length === 0 ? (
              <small className="mn-notion-empty">{lt('Empty note. Click Block or type / to start.', '暂无笔记，点击「插入块」或输入 / 开始记录。')}</small>
            ) : (
              parsedNote.blocks.map((blk, i) => {
                if (blk.kind === 'divider') return <hr key={i} className="mn-notion-divider" />;
                if (blk.kind === 'heading') {
                  return (
                    <strong key={i} className={`mn-notion-h mn-notion-h${blk.level}`}>
                      {blk.text}
                    </strong>
                  );
                }
                if (blk.kind === 'callout') {
                  return (
                    <div key={i} className="mn-notion-callout">
                      <Sparkles size={12} />
                      <span>{blk.text}</span>
                    </div>
                  );
                }
                if (blk.kind === 'todo') {
                  return (
                    <label key={i} className={`mn-notion-todo${blk.checked ? ' is-done' : ''}`}>
                      <input
                        type="checkbox"
                        checked={blk.checked}
                        onChange={() => {
                          const next = toggleNoteChecklistLine(editNote, blk.lineIndex);
                          setEditNote(next);
                        }}
                      />
                      <span>{blk.text || lt('Untitled task', '未命名待办')}</span>
                    </label>
                  );
                }
                return <p key={i} className="mn-notion-p">{blk.text}</p>;
              })
            )}
          </div>
        ) : (
          <div className="mn-notion-textarea-wrap">
            <textarea
              id={`mn-card-note-${cardId}`}
              ref={noteAreaRef}
              rows={4}
              value={editNote}
              placeholder={lt('Type / for checklist, callout, heading, quote or code…', '输入 / 插入待办、提示块、标题、引用或代码块…')}
              onChange={(event) => {
                const val = event.target.value;
                setEditNote(val);
                const pos = event.target.selectionStart ?? val.length;
                const before = val.slice(0, pos);
                const m = /(?:^|\n)\/([a-z]*)$/i.exec(before);
                if (m) {
                  setSlashMenuOpen(true);
                  setSlashQuery(m[1] || '');
                  setSlashIdx(0);
                } else if (slashMenuOpen) {
                  setSlashMenuOpen(false);
                }
              }}
              onKeyDown={(event) => {
                if (!slashMenuOpen || filteredSlashCommands.length === 0) return;
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setSlashIdx((i) => (i + 1) % filteredSlashCommands.length);
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setSlashIdx((i) => (i - 1 + filteredSlashCommands.length) % filteredSlashCommands.length);
                } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  applySlashCommand(filteredSlashCommands[slashIdx]?.insert ?? '- [ ] ');
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setSlashMenuOpen(false);
                }
              }}
            />
            {slashMenuOpen && filteredSlashCommands.length > 0 && (
              <div className="mn-slash-menu" data-notion-slash-menu="true" role="menu">
                {filteredSlashCommands.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    data-slash-cmd={item.id}
                    className={`mn-slash-item${idx === slashIdx ? ' is-active' : ''}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => applySlashCommand(item.insert)}
                  >
                    <code>{item.cmd}</code>
                    <span>{lt(item.en, item.zh)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <label className="mn-field">
        <span>{lt('Tags', '标签')}</span>
        <input
          value={editTags}
          placeholder={lt('tag, tag', '标签, 标签')}
          onChange={(event) => setEditTags(event.target.value)}
        />
      </label>

      {/* 16 MarginNote Color Swatches (8×2 Grid) */}
      <div className="mn-colors" role="group" aria-label={lt('Card color', '卡片颜色')}>
        <span>{lt('Color', '颜色')}</span>
        <div className="mn-swatches mn-swatches-grid">
          {MN_SCHEMA_COLORS.map((color) => {
            const selected = editColor === color;
            const label = localizedColorLabel(color, isZh);
            return (
              <button
                key={color}
                type="button"
                className={`mn-swatch${selected ? ' is-active' : ''}`}
                style={{ background: resolveStudyColorHex(color, colorMap) }}
                aria-label={label}
                aria-pressed={selected}
                title={label}
                onClick={() => setEditColor(color)}
              >
                {selected ? <Check size={11} className="mn-swatch-check" /> : null}
              </button>
            );
          })}
        </div>
      </div>

      {/* Document Annotation Style (Highlight / Underline / Strike / Box) */}
      {card.source && (
        <div className="mn-field">
          <div className="mn-inspector-subhead">
            <span>{lt('Mark Style', '标注样式')}</span>
            <label className="mn-inline-check">
              <input
                type="checkbox"
                checked={annotationVisible}
                disabled={busy}
                onChange={(e) =>
                  originSetId &&
                  void onMutateStudy(
                    lt('Toggle document mark', '切换原文标注可见性'),
                    'study.annotation.update',
                    { cardId, visible: e.target.checked },
                    originSetId,
                  )
                }
              />
              <span>{lt('Show in doc', '原文显示')}</span>
            </label>
          </div>
          <div
            className="mn-style-pills"
            role="group"
            aria-label={lt('Annotation style', '原文标注样式')}
          >
            {ANNOTATION_STYLES.map((st) => {
              const IconComp = st.icon;
              const active = annotationStyle === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  data-annotation-style={st.id}
                  aria-pressed={active}
                  className={`mn-style-pill${active ? ' is-active' : ''}`}
                  disabled={busy}
                  onClick={() =>
                    originSetId &&
                    void onMutateStudy(
                      lt('Update annotation style', '更新标注样式'),
                      'study.annotation.update',
                      { cardId, style: st.id },
                      originSetId,
                    )
                  }
                >
                  <IconComp size={12} />
                  <span>{lt(st.en, st.zh)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {flashcardsEnabled && (
        <label className="mn-toggle" data-fsrs-flashcard-toggle="true">
          <input
            type="checkbox"
            checked={reviewEnabled}
            disabled={busy}
            onChange={(event) => handleToggleReview(event.target.checked)}
          />
          <span>{lt('Include in FSRS Flashcard Deck', '加入 FSRS 闪卡复习')}</span>
        </label>
      )}

      <div className="mn-inspector-actions">
        <button
          type="button"
          className="mn-btn mn-primary"
          onClick={() => void handleSaveCard()}
          disabled={busy}
          title={lt('Save changes (⌘S)', '保存修改 (⌘S)')}
        >
          {lt('Save Card', '保存卡片')}
        </button>
        {card.parentId && (
          <button
            type="button"
            className="mn-btn mn-btn-ghost"
            onClick={() => onMoveToRoot(cardId)}
            disabled={busy}
          >
            <Icon name="layout" />
            <span>{lt('Move to root', '设为根节点')}</span>
          </button>
        )}
        {canSplitBody && (
          <button
            type="button"
            className="mn-btn mn-btn-ghost"
            disabled={busy}
            title={lt('Split multiline text into child cards', '按段落拆分为多张子卡片')}
            onClick={handleSplitParagraphs}
          >
            <Scissors size={13} />
            <span>{lt('Split', '拆分')}</span>
          </button>
        )}
        <button type="button" className="mn-btn mn-danger" onClick={onDeleteCard} disabled={busy}>
          <Icon name="trash" />
          <span>{lt('Delete', '删除')}</span>
        </button>
      </div>

      {(hasDocSource || channelTrace || convTrace || missionTrace) && (
        <div className="mn-inspector-jumps">
          {hasDocSource && (
            <button
              type="button"
              className="mn-jump"
              data-inspector-jump="document"
              onClick={() => onJumpToSource?.(card, 'document')}
            >
              <span>
                {pageNumber !== null
                  ? lt('Jump to source', '跳转到来源') + ' · P.' + pageNumber
                  : sectionNumber !== null
                    ? lt('Jump to source', '跳转到来源') + ' · §' + (sectionNumber + 1)
                    : lt('Jump to source', '跳转到来源')}
              </span>
              <ArrowUpRight size={13} />
            </button>
          )}
          {channelTrace && (
            <button
              type="button"
              className="mn-jump mn-jump-channel"
              data-inspector-jump="channel"
              onClick={() => onJumpToSource?.(card, 'channel')}
            >
              <Radio size={12} />
              <span>
                {channelTrace.channelName
                  ? lt('Open channel post', '查看频道原帖') + ' · ' + channelTrace.channelName
                  : lt('Open channel post', '查看频道原帖')}
              </span>
              <ArrowUpRight size={13} />
            </button>
          )}
          {convTrace && (
            <button
              type="button"
              className="mn-jump mn-jump-chat"
              data-inspector-jump="chat"
              onClick={() => onJumpToSource?.(card, 'chat')}
            >
              <MessageSquare size={12} />
              <span>
                {convTrace.conversationTitle
                  ? lt('Jump to chat message', '跳转到会话消息') + ' · ' + convTrace.conversationTitle
                  : lt('Jump to chat message', '跳转到会话消息')}
              </span>
              <ArrowUpRight size={13} />
            </button>
          )}
          {missionTrace && (
            <button
              type="button"
              className="mn-jump mn-jump-mission"
              data-inspector-jump="mission"
              onClick={() => onJumpToSource?.(card, 'mission')}
            >
              <NotebookText size={12} />
              <span>
                {missionTrace.missionPageTitle
                  ? lt('Jump to Records page', '跳转到 Records 页面') + ' · ' + missionTrace.missionPageTitle
                  : lt('Jump to Records page', '跳转到 Records 页面')}
              </span>
              <ArrowUpRight size={13} />
            </button>
          )}
        </div>
      )}

      {/* Cross-Link Reference Arrows & Backlinks */}
      {(linkableCards.length > 0 || cardLinks.length > 0) && (
        <div className="mn-inspector-section">
          <div className="mn-inspector-subhead">
            <span className="mn-subhead-with-icon">
              <Link2 size={12} />
              <span>{lt('Cross-Links & References', '双向关联连线')}</span>
            </span>
          </div>
          {cardLinks.length > 0 && (
            <div className="mn-link-list">
              {cardLinks.map((lnk) => (
                <div key={lnk.id} className="mn-link-chip">
                  <button
                    type="button"
                    className="mn-link-jump"
                    disabled={!lnk.peer}
                    onClick={() => lnk.peer && onSelectCard(lnk.peer)}
                    title={lnk.peer?.title || ''}
                  >
                    {lnk.direction === 'out' ? (
                      <ArrowUpRight size={12} />
                    ) : (
                      <ArrowDownLeft size={12} />
                    )}
                    <strong>{lnk.peer?.title || lt('Linked card', '关联卡片')}</strong>
                    {lnk.label ? <em>{lnk.label}</em> : null}
                  </button>
                  <button
                    type="button"
                    className="mn-icon-btn"
                    aria-label={lt('Remove link', '移除关联连线')}
                    title={lt('Remove link', '移除关联连线')}
                    disabled={busy}
                    onClick={() =>
                      originSetId &&
                      void onMutateStudy(
                        lt('Remove link', '移除关联连线'),
                        'study.link.remove',
                        {
                          linkId: lnk.id,
                        },
                        originSetId,
                      )
                    }
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {linkableCards.length > 0 && (
            <div className="mn-link-composer">
              <select
                value={linkTargetId}
                aria-label={lt('Choose target card to link', '选择要连线关联的目标卡片')}
                onChange={(e) => setLinkTargetId(e.target.value)}
              >
                <option value="">{lt('Connect to another card…', '连线到另一张卡片…')}</option>
                {linkableCards.map((c) => (
                  <option key={String(c.id)} value={String(c.id)}>
                    {sliceUtf16Safe(c.title || lt('Untitled', '未命名'), 46)}
                  </option>
                ))}
              </select>
              {linkTargetId && (
                <div className="mn-link-composer-row">
                  <input
                    value={linkLabel}
                    placeholder={lt('Relation label (optional)', '关系说明（可选）')}
                    onChange={(e) => setLinkLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleAddCrossLink();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="mn-btn mn-primary"
                    data-confirm-card-link="true"
                    disabled={busy}
                    onClick={() => void handleAddCrossLink()}
                  >
                    <Plus size={12} />
                    <span>{lt('Link', '关联')}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Margin Comment Thread */}
      <div className="mn-inspector-section">
        <div className="mn-inspector-subhead">
          <span className="mn-subhead-with-icon">
            <MessageSquarePlus size={12} />
            <span>
              {lt(
                `Margin Comments (${activeComments.length})`,
                `追记评论 (${activeComments.length})`,
              )}
            </span>
          </span>
        </div>
        {activeComments.length > 0 && (
          <div className="mn-comment-list">
            {activeComments.map((cm) => (
              <div key={String(cm.id)} className="mn-comment-item">
                <p>{cm.text}</p>
                <div className="mn-comment-meta">
                  <small>
                    {cm.reviewSide === 'front'
                      ? lt('Front', '正面')
                      : cm.reviewSide === 'both'
                        ? lt('Both', '双面')
                        : lt('Back', '背面')}
                  </small>
                  <button
                    type="button"
                    className="mn-icon-btn"
                    aria-label={lt('Delete comment', '删除批注评论')}
                    title={lt('Delete comment', '删除批注评论')}
                    disabled={busy}
                    onClick={() =>
                      originSetId &&
                      void onMutateStudy(
                        lt('Delete comment', '删除评论'),
                        'study.comment.update',
                        {
                          cardId,
                          commentId: cm.id,
                          deleted: true,
                        },
                        originSetId,
                      )
                    }
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="mn-comment-composer">
          <input
            value={commentText}
            placeholder={lt('Append a margin comment…', '追加一条页边阅读批注…')}
            onChange={(e) => setCommentText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleAddComment();
              }
            }}
          />
          <div className="mn-comment-composer-foot">
            <select
              value={commentSide}
              aria-label={lt('Comment flashcard side', '评论显示在闪卡哪一面')}
              onChange={(e) => setCommentSide(e.target.value as 'back' | 'front' | 'both')}
            >
              <option value="back">{lt('Back side', '闪卡背面')}</option>
              <option value="front">{lt('Front side', '闪卡正面')}</option>
              <option value="both">{lt('Both sides', '正反双面')}</option>
            </select>
            <button
              type="button"
              className="mn-btn"
              aria-label={lt('Add comment', '添加批注')}
              disabled={busy || !commentText.trim()}
              onClick={() => void handleAddComment()}
            >
              <Plus size={12} />
              <span>{lt('Add', '添加')}</span>
            </button>
          </div>
        </div>
      </div>

      <small className="mn-inspector-meta">
        {lt('Revision', '版本')} {studySet?.revision ?? 1}
      </small>
    </aside>
  );
}
