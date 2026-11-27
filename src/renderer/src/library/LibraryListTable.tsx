import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { AssetNode } from '../../../shared/asset-schema';
import type { ChatGroupView } from '../../../shared/chat-groups';
import type { CloudHost } from '../../../shared/remote';
import type { Store } from '../../../shared/types';
import { RootFolderRowItem, SubfolderEntryRowItem } from './LibraryShelfItems';
import { lt, useI18n } from './libraryText';
import type { FolderSort, FolderSortDir, ShowToastFn } from './libraryTypes';
import { resolveSubfolderEmployee, type ShelfFolderCard, type StudySetSummary } from './libraryViewModel';
import { useLibraryWindow } from './useLibraryWindow';

type StoredSession = Store['sessions'][number];

export type LibraryListTableHandle = {
  scrollToEntryId: (id: string) => void;
};

export type LibraryListTableProps =
  | {
      mode: 'root';
      displayedRootCards: ShelfFolderCard[];
      employeesById: Map<string, StoredSession>;
      selectedId: string | null;
      onSelectId: (id: string) => void;
      onOpenShelfCard: (card: ShelfFolderCard) => void;
      onAskBotCard?: (card: ShelfFolderCard, anchorRect: DOMRect) => void;
      onEditHost: (host: CloudHost) => void;
      onHostPermissions: (host: CloudHost) => void;
      onRenameStudySet: (set: StudySetSummary) => void;
      onExportStudySet: (set: StudySetSummary) => void;
      onStudySetPermissions: (set: StudySetSummary) => void;
      onTrashStudySet: (set: StudySetSummary) => void;
    }
  | {
      mode: 'subfolder';
      folderEntries: AssetNode[];
      folderLoading: boolean;
      folderSort: FolderSort;
      folderSortDir: FolderSortDir;
      selectedId: string | null;
      activeEmployeeInFolder: StoredSession | null;
      activeGroupInFolder?: ChatGroupView | null;
      employeesById: Map<string, StoredSession>;
      listScrollRef: React.RefObject<HTMLDivElement | null>;
      lastFolderNavAtRef: React.MutableRefObject<number>;
      onHeaderSort: (sort: FolderSort) => void;
      onSelectId: (id: string) => void;
      onOpenEntry: (entry: AssetNode) => void;
      onAskBotEntry?: (entry: AssetNode, anchorRect: DOMRect) => void;
      onPushToMissionEntry?: (entry: AssetNode) => void;
      onQuickLookEntry: (entry: AssetNode) => void;
      onAddBookToStudy: (entry: AssetNode) => void;
      onRenameEntry: (entry: AssetNode) => void;
      onTrashEntry: (entry: AssetNode) => void;
      showToast: ShowToastFn;
    };

export const LibraryListTable = memo(
  forwardRef<LibraryListTableHandle, LibraryListTableProps>(function LibraryListTable(props, ref) {
    useI18n();
    const tableRef = useRef<HTMLTableElement | null>(null);
    const dummyScrollRef = useRef<HTMLDivElement | null>(null);
    const dummyGridRef = useRef<HTMLDivElement | null>(null);
    const pendingFocusIdRef = useRef<string | null>(null);

    const isSubfolder = props.mode === 'subfolder';
    const itemCount = isSubfolder ? props.folderEntries.length : props.displayedRootCards.length;
    const sessionStore = useMemo(
      () => ({ sessions: Array.from(props.employeesById.values()) }),
      [props.employeesById],
    );

    const windowState = useLibraryWindow({
      enabled: isSubfolder,
      itemCount,
      viewMode: 'list',
      scrollContainerRef: isSubfolder ? props.listScrollRef : dummyScrollRef,
      gridRef: dummyGridRef,
      listTableRef: tableRef,
    });

    const subfolderEntries = isSubfolder ? props.folderEntries : [];

    useEffect(() => {
      const targetId = pendingFocusIdRef.current;
      if (!targetId || !tableRef.current) return;
      const el = tableRef.current.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(targetId)}"]`);
      if (el) {
        pendingFocusIdRef.current = null;
        el.focus({ preventScroll: true });
      }
    }, [subfolderEntries, windowState.startIndex, windowState.endIndex, props.selectedId]);

    useImperativeHandle(
      ref,
      () => ({
        scrollToEntryId(id: string) {
          if (!isSubfolder) {
            const el = tableRef.current?.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(id)}"]`);
            el?.scrollIntoView({ block: 'nearest' });
            el?.focus({ preventScroll: true });
            return;
          }
          const idx = props.folderEntries.findIndex((entry) => entry.id === id);
          if (idx < 0) return;
          pendingFocusIdRef.current = id;
          windowState.ensureIndexVisible(idx);
          window.requestAnimationFrame(() => {
            const el = tableRef.current?.querySelector<HTMLElement>(`[data-nav-id="${CSS.escape(id)}"]`);
            if (el) {
              pendingFocusIdRef.current = null;
              el.focus({ preventScroll: true });
            }
          });
        },
      }),
      [isSubfolder, props, windowState],
    );

    const handleRootRowKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLTableRowElement>, card: ShelfFolderCard) => {
        if (props.mode !== 'root' || e.target !== e.currentTarget) return;
        const key = e.key;
        if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
          const cards = props.displayedRootCards;
          const idx = cards.findIndex((c) => c.id === card.id);
          if (idx < 0 || !cards.length) return;
          const nextIdx =
            key === 'Home'
              ? 0
              : key === 'End'
                ? cards.length - 1
                : key === 'ArrowDown'
                  ? Math.min(cards.length - 1, idx + 1)
                  : Math.max(0, idx - 1);
          e.preventDefault();
          const target = cards[nextIdx];
          if (target && target.id !== card.id) {
            const el = tableRef.current?.querySelector<HTMLElement>(
              `[data-nav-id="${CSS.escape(target.id)}"]`,
            );
            el?.focus();
            el?.scrollIntoView({ block: 'nearest' });
            props.onSelectId(target.id);
          }
          return;
        }
        if (key === 'Enter' || key === ' ') {
          e.preventDefault();
          props.onOpenShelfCard(card);
        }
      },
      [props],
    );

    const handleSubfolderRowKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLTableRowElement>, entry: AssetNode, index: number) => {
        if (props.mode !== 'subfolder' || e.target !== e.currentTarget) return;
        const key = e.key;
        if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
          const total = props.folderEntries.length;
          if (!total) return;
          const nextIdx =
            key === 'Home'
              ? 0
              : key === 'End'
                ? total - 1
                : key === 'ArrowDown'
                  ? Math.min(total - 1, index + 1)
                  : Math.max(0, index - 1);
          e.preventDefault();
          const target = props.folderEntries[nextIdx];
          if (target && target.id !== entry.id) {
            props.onSelectId(target.id);
            if (windowState.virtualized) {
              windowState.ensureIndexVisible(nextIdx);
              const el = tableRef.current?.querySelector<HTMLElement>(
                `[data-nav-id="${CSS.escape(target.id)}"]`,
              );
              if (el) {
                pendingFocusIdRef.current = null;
                el.focus({ preventScroll: true });
              } else {
                pendingFocusIdRef.current = target.id;
              }
            } else {
              const el = tableRef.current?.querySelector<HTMLElement>(
                `[data-nav-id="${CSS.escape(target.id)}"]`,
              );
              el?.focus();
              el?.scrollIntoView({ block: 'nearest' });
            }
          }
          return;
        }
        if (key === ' ' && !entry.directory) {
          e.preventDefault();
          props.onQuickLookEntry(entry);
          return;
        }
        if (key === 'Enter' || key === ' ') {
          e.preventDefault();
          props.onOpenEntry(entry);
        }
      },
      [props, windowState],
    );

    if (props.mode === 'root') {
      return (
        <div className="library-list-scroll" style={{ padding: 0 }}>
          <table ref={tableRef} className="library-list-table">
            <thead>
              <tr>
                <th>{lt('Name', '名称')}</th>
                <th>{lt('Kind', '类别')}</th>
                <th>{lt('Details', '详情')}</th>
                <th className="is-numeric">{lt('Items', '数量')}</th>
                <th className="is-numeric">{lt('Actions', '操作')}</th>
              </tr>
            </thead>
            <tbody>
              {props.displayedRootCards.map((card) => (
                <RootFolderRowItem
                  key={card.id}
                  card={card}
                  employee={card.employeeId ? props.employeesById.get(card.employeeId) : undefined}
                  sessionStore={sessionStore}
                  isSelected={props.selectedId === card.id}
                  onSelect={props.onSelectId}
                  onOpen={props.onOpenShelfCard}
                  onKeyDown={handleRootRowKeyDown}
                  onAskBotCard={props.onAskBotCard}
                  onEditHost={props.onEditHost}
                  onHostPermissions={props.onHostPermissions}
                  onRenameStudySet={props.onRenameStudySet}
                  onExportStudySet={props.onExportStudySet}
                  onStudySetPermissions={props.onStudySetPermissions}
                  onTrashStudySet={props.onTrashStudySet}
                />
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    const visibleEntries = windowState.virtualized
      ? props.folderEntries.slice(windowState.startIndex, windowState.endIndex)
      : props.folderEntries;

    return (
      <div
        ref={props.listScrollRef}
        className="library-list-scroll"
        aria-busy={props.folderLoading || undefined}
        style={{
          padding: 0,
          ...(props.folderLoading && props.folderEntries.length > 0
            ? { opacity: 0.58, transition: 'opacity 120ms ease' }
            : {}),
        }}
      >
        <table ref={tableRef} className="library-list-table">
          <thead>
            <tr>
              <th
                aria-sort={
                  props.folderSort === 'name'
                    ? props.folderSortDir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none'
                }
              >
                <button
                  type="button"
                  className={`library-sort-th${props.folderSort === 'name' ? ' is-active' : ''}`}
                  data-sort-dir={props.folderSort === 'name' ? props.folderSortDir : undefined}
                  onClick={() => props.onHeaderSort('name')}
                >
                  <span>{lt('Name', '名称')}</span>
                  {props.folderSort === 'name' &&
                    (props.folderSortDir === 'asc' ? (
                      <ChevronUp size={12} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={12} aria-hidden="true" />
                    ))}
                </button>
              </th>
              <th>{lt('Kind', '类型')}</th>
              <th
                className="is-numeric"
                aria-sort={
                  props.folderSort === 'size'
                    ? props.folderSortDir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none'
                }
              >
                <button
                  type="button"
                  className={`library-sort-th${props.folderSort === 'size' ? ' is-active' : ''}`}
                  data-sort-dir={props.folderSort === 'size' ? props.folderSortDir : undefined}
                  onClick={() => props.onHeaderSort('size')}
                >
                  <span>{lt('Size', '大小')}</span>
                  {props.folderSort === 'size' &&
                    (props.folderSortDir === 'asc' ? (
                      <ChevronUp size={12} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={12} aria-hidden="true" />
                    ))}
                </button>
              </th>
              <th
                className="is-numeric"
                aria-sort={
                  props.folderSort === 'modified'
                    ? props.folderSortDir === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none'
                }
              >
                <button
                  type="button"
                  className={`library-sort-th${props.folderSort === 'modified' ? ' is-active' : ''}`}
                  data-sort-dir={props.folderSort === 'modified' ? props.folderSortDir : undefined}
                  onClick={() => props.onHeaderSort('modified')}
                >
                  <span>{lt('Modified', '修改时间')}</span>
                  {props.folderSort === 'modified' &&
                    (props.folderSortDir === 'asc' ? (
                      <ChevronUp size={12} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={12} aria-hidden="true" />
                    ))}
                </button>
              </th>
              <th className="is-numeric">{lt('Actions', '操作')}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              className="library-list-spacer"
              hidden={windowState.topSpacerPx <= 0}
              style={windowState.topSpacerPx > 0 ? undefined : { display: 'none' }}
              aria-hidden="true"
            >
              <td colSpan={5} style={{ height: windowState.topSpacerPx }} />
            </tr>
            {visibleEntries.map((entry, offset) => {
              const index = windowState.startIndex + offset;
              const resolved = resolveSubfolderEmployee(
                entry,
                props.employeesById,
                props.activeEmployeeInFolder,
                props.activeGroupInFolder,
              );
              return (
                <SubfolderEntryRowItem
                  key={entry.id}
                  entry={entry}
                  index={index}
                  isSelected={props.selectedId === entry.id}
                  ownerEmp={resolved.employee}
                  isMemberSubfolder={resolved.isMemberSubfolder}
                  lastFolderNavAtRef={props.lastFolderNavAtRef}
                  onSelect={props.onSelectId}
                  onOpenEntry={props.onOpenEntry}
                  onQuickLookEntry={props.onQuickLookEntry}
                  onKeyDown={handleSubfolderRowKeyDown}
                  onAskBotEntry={props.onAskBotEntry}
                  onPushToMissionEntry={props.onPushToMissionEntry}
                  onAddBookToStudy={props.onAddBookToStudy}
                  onRenameEntry={props.onRenameEntry}
                  onTrashEntry={props.onTrashEntry}
                  showToast={props.showToast}
                />
              );
            })}
            <tr
              className="library-list-spacer"
              hidden={windowState.bottomSpacerPx <= 0}
              style={windowState.bottomSpacerPx > 0 ? undefined : { display: 'none' }}
              aria-hidden="true"
            >
              <td colSpan={5} style={{ height: windowState.bottomSpacerPx }} />
            </tr>
          </tbody>
        </table>
      </div>
    );
  }),
);
