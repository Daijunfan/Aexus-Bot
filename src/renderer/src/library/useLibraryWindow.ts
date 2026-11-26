import { useCallback, useEffect, useRef, useState } from 'react';
import type { LibraryViewMode } from './libraryTypes';

export const LIBRARY_VIRTUALIZE_THRESHOLD = 120;
const GRID_CARD_MIN_WIDTH = 184;
const GRID_GAP = 12;
const GRID_ROW_HEIGHT = 260;
const GRID_ROW_PITCH = GRID_ROW_HEIGHT + GRID_GAP;
const GRID_OVERSCAN_ROWS = 5;

const LIST_ROW_HEIGHT_FALLBACK = 39;
const LIST_HEADER_HEIGHT = 33;
const LIST_OVERSCAN_ROWS = 10;
const HYSTERESIS_ROWS = 2;

export type LibraryWindowState = {
  virtualized: boolean;
  columns: number;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  ensureIndexVisible: (index: number) => void;
};

export function useLibraryWindow({
  enabled,
  itemCount,
  viewMode,
  scrollContainerRef,
  gridRef,
  listTableRef,
}: {
  enabled: boolean;
  itemCount: number;
  viewMode: LibraryViewMode;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  gridRef: React.RefObject<HTMLDivElement | null>;
  listTableRef: React.RefObject<HTMLTableElement | null>;
}): LibraryWindowState {
  const virtualized = enabled && itemCount > LIBRARY_VIRTUALIZE_THRESHOLD;

  const metricsRef = useRef({
    columns: 4,
    viewportHeight: 600,
    gridOffsetTop: 88,
    listRowHeight: LIST_ROW_HEIGHT_FALLBACK,
    scrollTop: 0,
  });

  const computeWindowRange = useCallback(
    (
      prev: {
        virtualized: boolean;
        viewMode: LibraryViewMode;
        columns: number;
        itemCount: number;
        startRow: number;
        endRow: number;
      } | null,
      forceReslice = false,
    ) => {
      const m = metricsRef.current;
      const cols = viewMode === 'grid' ? Math.max(1, m.columns) : 1;
      if (!virtualized) {
        return {
          virtualized: false,
          viewMode,
          columns: cols,
          itemCount,
          startRow: 0,
          endRow: itemCount,
        };
      }
      const totalRows = viewMode === 'grid' ? Math.ceil(itemCount / cols) : itemCount;
      const overscan = viewMode === 'grid' ? GRID_OVERSCAN_ROWS : LIST_OVERSCAN_ROWS;
      let visStartRow = 0;
      let visEndRow = totalRows;
      if (viewMode === 'grid') {
        const relTop = Math.max(0, m.scrollTop - m.gridOffsetTop);
        const relBottom = Math.max(0, m.scrollTop + m.viewportHeight - m.gridOffsetTop);
        visStartRow = Math.max(0, Math.floor(relTop / GRID_ROW_PITCH));
        visEndRow = Math.min(totalRows, Math.ceil(relBottom / GRID_ROW_PITCH));
      } else {
        visStartRow = Math.max(
          0,
          Math.floor(Math.max(0, m.scrollTop - LIST_HEADER_HEIGHT) / m.listRowHeight),
        );
        visEndRow = Math.min(
          totalRows,
          Math.ceil((m.scrollTop + m.viewportHeight) / m.listRowHeight),
        );
      }

      if (
        !forceReslice &&
        prev &&
        prev.virtualized &&
        prev.viewMode === viewMode &&
        prev.columns === cols &&
        prev.itemCount === itemCount
      ) {
        const nearTop = visStartRow < prev.startRow + HYSTERESIS_ROWS && prev.startRow > 0;
        const nearBottom = visEndRow > prev.endRow - HYSTERESIS_ROWS && prev.endRow < totalRows;
        if (!nearTop && !nearBottom && visStartRow >= prev.startRow && visEndRow <= prev.endRow) {
          return prev;
        }
      }

      const startRow = Math.max(0, visStartRow - overscan);
      const endRow = Math.min(totalRows, visEndRow + overscan);
      if (
        prev &&
        prev.virtualized === virtualized &&
        prev.viewMode === viewMode &&
        prev.columns === cols &&
        prev.itemCount === itemCount &&
        prev.startRow === startRow &&
        prev.endRow === endRow
      ) {
        return prev;
      }
      return { virtualized, viewMode, columns: cols, itemCount, startRow, endRow };
    },
    [itemCount, viewMode, virtualized],
  );

  const [windowRange, setWindowRange] = useState(() => computeWindowRange(null, true));

  const syncWindowRange = useCallback(
    (forceReslice = false) => {
      setWindowRange((prev) => computeWindowRange(prev, forceReslice));
    },
    [computeWindowRange],
  );

  useEffect(() => {
    syncWindowRange(true);
  }, [syncWindowRange]);

  const measureGeometry = useCallback(() => {
    const scrollEl = scrollContainerRef.current;
    if (!scrollEl) return;
    const cur = metricsRef.current;
    const viewportHeight = scrollEl.clientHeight || 600;
    let columns = cur.columns;
    let gridOffsetTop = cur.gridOffsetTop;
    let listRowHeight = cur.listRowHeight;

    if (viewMode === 'grid' && gridRef.current) {
      const gridEl = gridRef.current;
      const width = gridEl.clientWidth;
      if (width > 0) {
        columns = Math.max(1, Math.floor((width + GRID_GAP) / (GRID_CARD_MIN_WIDTH + GRID_GAP)));
      }
      gridOffsetTop = gridEl.offsetTop;
    } else if (viewMode === 'list' && listTableRef.current) {
      const firstRow = listTableRef.current.querySelector<HTMLTableRowElement>(
        'tbody tr:not(.library-list-spacer)',
      );
      if (firstRow) {
        const h = Math.round(firstRow.getBoundingClientRect().height);
        if (h >= 24 && h <= 80) listRowHeight = h;
      }
    }

    const scrollTop = scrollEl.scrollTop;
    if (
      cur.columns === columns &&
      cur.viewportHeight === viewportHeight &&
      cur.gridOffsetTop === gridOffsetTop &&
      cur.listRowHeight === listRowHeight &&
      cur.scrollTop === scrollTop
    ) {
      return;
    }
    metricsRef.current = { columns, viewportHeight, gridOffsetTop, listRowHeight, scrollTop };
    syncWindowRange(false);
  }, [gridRef, listTableRef, scrollContainerRef, syncWindowRange, viewMode]);

  useEffect(() => {
    if (!virtualized) return;
    measureGeometry();

    const scrollEl = scrollContainerRef.current;
    if (!scrollEl) return;

    let rafId = 0;
    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const nextTop = scrollEl.scrollTop;
        if (metricsRef.current.scrollTop !== nextTop) {
          metricsRef.current = { ...metricsRef.current, scrollTop: nextTop };
          syncWindowRange(false);
        }
      });
    };

    scrollEl.addEventListener('scroll', onScroll, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        measureGeometry();
      });
      resizeObserver.observe(scrollEl);
      if (viewMode === 'grid' && gridRef.current) {
        resizeObserver.observe(gridRef.current);
      }
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      scrollEl.removeEventListener('scroll', onScroll);
      resizeObserver?.disconnect();
    };
  }, [gridRef, measureGeometry, scrollContainerRef, syncWindowRange, viewMode, virtualized]);

  const ensureIndexVisible = useCallback(
    (index: number) => {
      const scrollEl = scrollContainerRef.current;
      if (!scrollEl || !virtualized) return;
      const cur = metricsRef.current;
      const clamped = Math.max(0, Math.min(itemCount - 1, index));

      let itemTop = 0;
      let itemBottom = 0;
      if (viewMode === 'grid') {
        const cols = Math.max(1, cur.columns);
        const row = Math.floor(clamped / cols);
        itemTop = cur.gridOffsetTop + row * GRID_ROW_PITCH;
        itemBottom = itemTop + GRID_ROW_HEIGHT;
      } else {
        itemTop = LIST_HEADER_HEIGHT + clamped * cur.listRowHeight;
        itemBottom = itemTop + cur.listRowHeight;
      }

      const viewTop = scrollEl.scrollTop;
      const viewBottom = viewTop + scrollEl.clientHeight;
      let nextTop: number | null = null;
      if (itemTop < viewTop + (viewMode === 'list' ? LIST_HEADER_HEIGHT : 8)) {
        nextTop = Math.max(0, itemTop - (viewMode === 'list' ? LIST_HEADER_HEIGHT : 8));
      } else if (itemBottom > viewBottom - 8) {
        nextTop = Math.max(0, itemBottom - scrollEl.clientHeight + 8);
      }

      if (nextTop !== null && nextTop !== viewTop) {
        scrollEl.scrollTop = nextTop;
        metricsRef.current = { ...cur, scrollTop: nextTop };
        syncWindowRange(false);
      }
    },
    [itemCount, scrollContainerRef, syncWindowRange, viewMode, virtualized],
  );

  if (!virtualized) {
    return {
      virtualized: false,
      columns: metricsRef.current.columns,
      startIndex: 0,
      endIndex: itemCount,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      ensureIndexVisible,
    };
  }

  const effectiveRange =
    windowRange.virtualized === virtualized &&
    windowRange.viewMode === viewMode &&
    windowRange.itemCount === itemCount
      ? windowRange
      : computeWindowRange(null, true);

  if (viewMode === 'grid') {
    const columns = Math.max(1, effectiveRange.columns);
    const totalRows = Math.ceil(itemCount / columns);
    const startRow = Math.min(totalRows, Math.max(0, effectiveRange.startRow));
    const endRow = Math.min(totalRows, Math.max(startRow, effectiveRange.endRow));
    const startIndex = Math.min(itemCount, startRow * columns);
    const endIndex = Math.min(itemCount, endRow * columns);
    const topSpacerPx = startRow > 0 ? startRow * GRID_ROW_PITCH - GRID_GAP : 0;
    const bottomSpacerPx = endRow < totalRows ? (totalRows - endRow) * GRID_ROW_PITCH - GRID_GAP : 0;

    return {
      virtualized: true,
      columns,
      startIndex,
      endIndex,
      topSpacerPx,
      bottomSpacerPx,
      ensureIndexVisible,
    };
  }

  const rowHeight = metricsRef.current.listRowHeight;
  const startRow = Math.min(itemCount, Math.max(0, effectiveRange.startRow));
  const endRow = Math.min(itemCount, Math.max(startRow, effectiveRange.endRow));
  const topSpacerPx = startRow * rowHeight;
  const bottomSpacerPx = Math.max(0, (itemCount - endRow) * rowHeight);

  return {
    virtualized: true,
    columns: 1,
    startIndex: startRow,
    endIndex: endRow,
    topSpacerPx,
    bottomSpacerPx,
    ensureIndexVisible,
  };
}
