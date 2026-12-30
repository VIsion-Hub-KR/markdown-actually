import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { closeHistory } from '@milkdown/kit/prose/history';
import { Selection, TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  cellTextStart, columnCount, deleteColumn, deleteRow, insertColumn, insertRow, moveColumn, moveRow, rowCount, setColumnWidth, tableAt, type CellIndex,
} from '../commands';
import type { NotionBridge } from '../editor/bridge';
import { blockPosFromDOM } from '../editor/nodeViews';
import { cellRangeOf, rangeRect, setCellRange } from '../editor/tableRange';
import { contentOf, type TableCol } from '../schema';
import type { Box } from './drag/geometry';
import { runTableAction, TableMenu, type TableAction, type TableMenuRequest } from './TableMenu';
import { inBackTab } from './PinnedHead';
import {
  barDragCount, bottomBar, cellAtPoint, colPill, hoverAt, indicatorSegments, moveTarget, pressedButton, rangeBox, rangeHandle, resizeBar, resizedWidth,
  rightBar, rowPill, selectionBox, TABLE_UI, tableLayout, type Axis, type Bar, type TableLayout,
} from './tableGeometry';

// Controls Notion shows on a simple table while editing (REA 부록6D D1):
// - hover (D1-01): row pill on the hovered row's left edge, column pill on the hovered column's top edge, shown at once;
//   + bars below the last row / right of the last column (fade in), with a two-line tooltip under the bar.
// - + bar click / drag (D1-02~D1-04): add a row / column; dragging adds one per step and dragging back removes the ones
//   this drag added. The whole drag is one undo step.
// - pill press (D1-10~D1-13, D1-22, D1-23): the row / column gets a blue 2px box and the pill becomes a blue button; a
//   release without moving opens the row / column menu (TableMenu.tsx); moving 2px drags the row / column to another place.
// - column width (D1-09): a 3px bar on every cell's right border (cursor col-resize). Hover turns the column's bars blue
//   (150ms after 50ms); dragging moves the border 1:1 (at least 35px) with the whole column line blue, and the release saves
//   the width (`<col width>`) as one undo step. The live width during the drag is outside the history.
// - cell range (D1-15): press in a cell and drag into another cell. The range is editor/tableRange.ts state; drawn here as
//   one 2px box, a 6×12 handle on its right border and the pills of all its rows and columns. A press anywhere clears it.
// The width bars are the only controls on the cells; the range drag listens to presses on the cells themselves.

// Tables are kept by their block position, not their `.nb-block` element: ProseMirror may redraw the element while the
// document stays the same. A pick, a menu and a drag end when the document changes (bar drag previews and the 제목 행
// switches keep the table's position), so the position stays valid while they last.
type Hover = { block: HTMLElement; row: number | null; col: number | null; bar: Bar | null };
/** `doc` = the document when the row / column was picked: any other change drops the pick. */
type Pick = { pos: number; axis: Axis; index: number; doc: PMNode };
type Move = { pos: number; axis: Axis; index: number; point: { x: number; y: number }; target: number | null };
type Measured = { layout: TableLayout; table: HTMLTableElement };
/** A column of the table block at `pos`: whose width bars are hovered / dragged. */
type Column = { pos: number; col: number };

const cellIndex = (cell: HTMLTableCellElement): CellIndex => ({ row: (cell.parentElement as HTMLTableRowElement).rowIndex, col: cell.cellIndex });

/** Put the browser's selection back on the editor's caret (after the browser stretched it over the cells of a range drag). */
function caretToDOM(view: EditorView) {
  try {
    const { node, offset } = view.domAtPos(view.state.selection.head);
    view.dom.ownerDocument.getSelection()?.collapse(node, offset);
  } catch { /* no layout */ }
}

/** Rows and columns of the table in the `.nb-block` `block` from its cells' rectangles, or null when it is not a laid-out table. */
export function measureTable(block: HTMLElement): Measured | null {
  if (!block.isConnected || block.getAttribute('data-type') !== 'table') return null;
  const content = block.querySelector<HTMLElement>(':scope > .nb-content');
  const table = content?.querySelector<HTMLTableElement>(':scope > table');
  if (!content || !table || !table.rows.length || !table.rows[0].cells.length) return null;
  const rows = Array.from(table.rows, tr => { const rect = (tr.cells[0] ?? tr).getBoundingClientRect(); return { start: rect.top, end: rect.bottom }; });
  const cols = Array.from(table.rows[0].cells, cell => { const rect = cell.getBoundingClientRect(); return { start: rect.left, end: rect.right }; });
  const box = content.getBoundingClientRect();
  return { layout: tableLayout(rows, cols, { left: box.left, right: box.left + (content.clientWidth || box.width) }), table };
}

/**
 * `count` runs of `make` as one transaction (one undo step): each run's steps are appended in order and the caret of the
 * last state is kept. Null when nothing changed.
 */
export function repeated(state: EditorState, count: number, make: (state: EditorState, index: number) => Transaction | null): Transaction | null {
  const tr = state.tr;
  let current = state;
  for (let i = 0; i < count; i++) {
    const next = make(current, i);
    if (!next) break;
    for (const step of next.steps) tr.step(step);
    current = current.apply(next);
  }
  if (!tr.docChanged) return null;
  try { tr.setSelection(Selection.fromJSON(tr.doc, current.selection.toJSON())); } catch { /* keep the mapped selection */ }
  return tr;
}

/** Clones of `cells` at their places, inside one container that the drag shifts on one axis (opacity 0.9, D1-22). */
function makeGhost(cells: HTMLTableCellElement[], overlay: HTMLElement): HTMLElement {
  const origin = overlay.getBoundingClientRect();
  const ghost = document.createElement('div');
  ghost.className = 'nb-table-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  for (const cell of cells) {
    const rect = cell.getBoundingClientRect(), style = getComputedStyle(cell);
    const copy = document.createElement('div');
    copy.className = 'nb-table-ghost-cell';
    for (const child of Array.from(cell.childNodes)) copy.append(child.cloneNode(true));
    copy.querySelectorAll('[contenteditable]').forEach(el => el.removeAttribute('contenteditable'));
    const background = style.backgroundColor;
    Object.assign(copy.style, {
      left: `${rect.left - origin.left}px`, top: `${rect.top - origin.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
      color: style.color, fontWeight: style.fontWeight,
      // A cell without its own background shows the page color, so the copy does not mix with the text under it (inference).
      ...(background && background !== 'transparent' && background !== 'rgba(0, 0, 0, 0)' ? { background } : {}),
    });
    ghost.append(copy);
  }
  overlay.append(ghost);
  return ghost;
}

const TIP_DELAY = 75; // 부록6D D1-01: the tooltip shows 60~90ms after the pointer reaches the bar

export function TableControls({ bridge, frozen = false }: {
  bridge: NotionBridge;
  /** The block menu is open or a block drag runs: no hover controls. */
  frozen?: boolean;
}) {
  const [hover, setHover] = useState<Hover | null>(null);
  const [pick, setPick] = useState<Pick | null>(null);
  const [menu, setMenu] = useState<TableMenuRequest | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [barDrag, setBarDrag] = useState<{ pos: number; side: Bar } | null>(null);
  const [tip, setTip] = useState<Bar | null>(null);
  /** Width bars: the column being dragged, and the column whose bars the pointer is on. */
  const [resize, setResize] = useState<Column | null>(null);
  const [resizeHover, setResizeHover] = useState<Column | null>(null);
  const [, setFrame] = useState(0);
  const pointer = useRef<{ x: number; y: number; onControl: boolean; cell: HTMLTableCellElement | null } | null>(null);
  /** A pill press or a bar drag is running: hover stays as it is. */
  const busy = useRef(false);
  const menuRef = useRef(menu);
  menuRef.current = menu;
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  /** Our own 제목 행 switch changed the document: the row / column stays selected. */
  const ownChange = useRef(false);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const stopGesture = useRef<(() => void) | null>(null);
  const tipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** The table block element at `pos` now, or null. */
  const tableDom = useCallback((pos: number): HTMLElement | null => {
    const hit = bridge.blockAt(pos);
    return hit && contentOf(hit.node).type.name === 'table' ? hit.dom : null;
  }, [bridge]);

  const compute = useCallback(() => {
    if (busy.current || menuRef.current) return;
    const view = bridge.view, at = pointer.current;
    if (!view || !view.editable || !at || frozenRef.current) { setHover(null); return; }
    if (at.onControl) return; // on a pill or a bar: keep what shows
    let block = at.cell?.closest<HTMLElement>('.nb-block[data-type="table"]') ?? null;
    if (!block) {
      const hit = bridge.blockAtPoint(at.x, at.y); // the 8 + 16 below / right of the table are the table block's own padding area
      block = hit && contentOf(hit.node).type.name === 'table' ? hit.dom : null;
    }
    const measured = block && view.dom.contains(block) ? measureTable(block) : null;
    if (!block || !measured) { setHover(null); return; }
    const cell = at.cell && measured.table.contains(at.cell) ? { row: (at.cell.parentElement as HTMLTableRowElement).rowIndex, col: at.cell.cellIndex } : undefined;
    const next = hoverAt(measured.layout, at.x, at.y, cell);
    setHover(prev => {
      if (!next) return null;
      if (prev && prev.block === block && prev.row === next.row && prev.col === next.col && prev.bar === next.bar) return prev;
      return { block: block!, ...next };
    });
  }, [bridge]);

  useEffect(() => {
    const frame = bridge.frame(), view = bridge.view;
    if (!frame || !view) return;
    let raf = 0, relayout = false;
    const schedule = (layout: boolean) => {
      relayout ||= layout;
      if (!raf) raf = requestAnimationFrame(() => { raf = 0; compute(); if (relayout) { relayout = false; setFrame(n => n + 1); } });
    };
    const onMove = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.nb-sticky-table')) { onLeave(); return; } // the pinned header covers the row under the pointer
      pointer.current = { x: event.clientX, y: event.clientY, onControl: !!target?.closest('[data-nb-table-control]'), cell: target?.closest<HTMLTableCellElement>('td, th') ?? null };
      if (!target?.closest('.nb-table-resize')) setResizeHover(null);
      schedule(false);
    };
    const onLeave = () => { pointer.current = null; setResizeHover(null); schedule(false); };
    const onLayout = () => { if (!inBackTab(frame)) schedule(true); };
    frame.addEventListener('mousemove', onMove);
    frame.addEventListener('mouseleave', onLeave);
    window.addEventListener('scroll', onLayout, true); // the table's own horizontal scroll too
    window.addEventListener('resize', onLayout);
    const stop = bridge.subscribe(event => {
      if (event !== 'update') return;
      // A document change drops the pick: rows / columns may have moved (inference: Notion's state after an edit was not measured).
      const picked = pickRef.current;
      if (picked && !ownChange.current && bridge.view?.state.doc !== picked.doc) { pickRef.current = null; setPick(null); }
      schedule(true);
    });
    return () => {
      cancelAnimationFrame(raf);
      frame.removeEventListener('mousemove', onMove);
      frame.removeEventListener('mouseleave', onLeave);
      window.removeEventListener('scroll', onLayout, true);
      window.removeEventListener('resize', onLayout);
      stop();
    };
  }, [bridge, compute]);
  useEffect(() => { compute(); }, [frozen, compute]);
  useEffect(() => () => { clearTimeout(tipTimer.current); stopGesture.current?.(); }, []);

  // A press anywhere else drops the row / column selection (Esc keeps it, raw t_handlemenus afterEscOverlay).
  useEffect(() => {
    if (!pick) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-nb-table-control]')) return;
      pickRef.current = null;
      setPick(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [pick]);

  // ── cell range (D1-15) ──────────────────────────────────────────

  // A press anywhere (a cell, a pill, a menu, outside the editor) clears the range; a press in a cell may start a new one.
  // (inference: Notion measured only that clicking elsewhere ends it)
  useEffect(() => {
    const onDown = () => {
      const current = bridge.view;
      if (current && cellRangeOf(current.state)) current.dispatch(setCellRange(current.state.tr, null));
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [bridge]);

  // Press in a cell, move into another cell of the same table: the range from the press cell to the cell under the pointer.
  // Inside the press cell it stays the browser's text selection. Once the range runs, a pointer on a border or outside the
  // table counts as the nearest cell (inference). The caret goes to the start of the press cell (raw t_cellsel sel: offset 0).
  useEffect(() => {
    const view = bridge.view;
    if (!view) return;
    let stop: (() => void) | null = null;
    const onDown = (event: PointerEvent) => {
      stop?.();
      if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || (event.pointerType && event.pointerType !== 'mouse')) return;
      const current = bridge.view;
      const cell = event.target instanceof Element ? event.target.closest<HTMLTableCellElement>('td, th') : null;
      const block = cell?.closest<HTMLElement>('.nb-block[data-type="table"]') ?? null;
      if (!current?.editable || frozenRef.current || !cell || !block || !current.dom.contains(block)) return;
      const pos = blockPosFromDOM(block);
      if (pos == null || !tableAt(current.state, pos)) return;
      const anchor = cellIndex(cell);
      let started = false;
      const under = (e: PointerEvent): CellIndex | null => {
        const dom = tableDom(pos), table = dom?.querySelector<HTMLTableElement>(':scope > .nb-content > table');
        const el = e.target instanceof Element ? e.target.closest<HTMLTableCellElement>('td, th') : null;
        if (el && table?.contains(el)) return cellIndex(el);
        const measured = started && dom ? measureTable(dom) : null;
        return measured && cellAtPoint(measured.layout, e.clientX, e.clientY);
      };
      const end = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onUp, true);
        stop = null;
      };
      const onMove = (e: PointerEvent) => {
        const v = bridge.view, range = v && cellRangeOf(v.state);
        if (!v || (started && !range)) { end(); return; } // Esc or an edit ended it
        const head = under(e);
        if (!head || (!started && head.row === anchor.row && head.col === anchor.col)) return;
        if (range && range.head.row === head.row && range.head.col === head.col) return;
        const ref = tableAt(v.state, pos), caret = ref && cellTextStart(ref, anchor.row, anchor.col);
        if (!ref || caret == null) { end(); return; }
        const tr = v.state.tr;
        if (!started) tr.setSelection(TextSelection.create(tr.doc, caret));
        started = true;
        v.dispatch(setCellRange(tr, { pos: ref.pos, anchor, head, dragging: true }));
      };
      const onUp = () => {
        end();
        if (!started) return;
        // After the browser's own mouseup: its selection back on the caret first, then the range stops following the pointer.
        setTimeout(() => {
          const v = bridge.view, range = v && cellRangeOf(v.state);
          if (!v || v.isDestroyed || !range?.dragging) return;
          caretToDOM(v);
          v.dispatch(setCellRange(v.state.tr, { ...range, dragging: false }));
        });
      };
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onUp, true);
      stop = end;
    };
    view.dom.addEventListener('pointerdown', onDown);
    return () => { view.dom.removeEventListener('pointerdown', onDown); stop?.(); };
  }, [bridge, tableDom]);

  const hideTip = () => { clearTimeout(tipTimer.current); setTip(null); };

  // ── pill press: menu or row / column drag ──────────────────────

  const pressPill = (event: ReactPointerEvent<HTMLElement>, pos: number, axis: Axis, index: number) => {
    const view = bridge.view, overlay = bridge.overlay(), block = tableDom(pos);
    if (event.button !== 0 || !view?.editable || !overlay || !block) return;
    const measured = measureTable(block);
    const anchor = measured && (axis === 'row' ? rowPill(measured.layout, index) : colPill(measured.layout, index));
    if (!measured || !anchor) return;
    event.preventDefault(); // keeps the editor's caret (D1-12 "커서 이동 없음")
    event.currentTarget.setPointerCapture?.(event.pointerId);
    stopGesture.current?.();
    setMenu(null);
    hideTip();
    const picked = { pos, axis, index, doc: view.state.doc };
    pickRef.current = picked;
    setPick(picked);
    busy.current = true;
    const start = { x: event.clientX, y: event.clientY };
    let ghost: HTMLElement | null = null, target: number | null = null;
    const root = document.documentElement, cursor = root.style.cursor;

    const drag = (x: number, y: number) => {
      const dom = tableDom(pos), current = dom && measureTable(dom);
      if (!current) return;
      if (!ghost) {
        // 2px starts the drag (D1-22 "문턱 없음"); the original row / column stays in place.
        const cells = axis === 'row' ? Array.from(current.table.rows[index]?.cells ?? []) : Array.from(current.table.rows, tr => tr.cells[index]).filter((cell): cell is HTMLTableCellElement => !!cell);
        ghost = makeGhost(cells, overlay);
        root.style.cursor = 'grabbing';
      }
      ghost.style.transform = axis === 'row' ? `translateY(${y - start.y}px)` : `translateX(${x - start.x}px)`; // one axis only
      target = moveTarget(axis === 'row' ? current.layout.rows : current.layout.cols, index, axis === 'row' ? y : x);
      setMove({ pos, axis, index, point: { x, y }, target });
    };
    const end = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKey, true);
      ghost?.remove();
      if (ghost) root.style.cursor = cursor;
      busy.current = false;
      stopGesture.current = null;
      setMove(null);
    };
    const onMove = (e: PointerEvent) => {
      if (!ghost && Math.max(Math.abs(e.clientX - start.x), Math.abs(e.clientY - start.y)) < TABLE_UI.dragStart) return;
      drag(e.clientX, e.clientY);
    };
    const onUp = (e: PointerEvent) => {
      const dragged = !!ghost;
      if (dragged) drag(e.clientX, e.clientY);
      const to = target;
      end();
      const current = bridge.view;
      if (!current || current.state.doc !== picked.doc) return;
      if (!dragged) {
        setHover(null);
        setMenu({ pos, axis, index, anchor, doc: current.state.doc }); // click: the menu (D1-10, D1-11)
        return;
      }
      if (to != null) {
        const tr = (axis === 'row' ? moveRow : moveColumn)(current.state, pos, index, to); // the row / column ends at the target's index
        if (tr) current.dispatch(closeHistory(tr));
      }
    };
    const onCancel = () => end();
    // Esc cancels the drag: nothing moves, the row / column stays selected (inference).
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && ghost) { e.preventDefault(); e.stopPropagation(); end(); } };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKey, true);
    stopGesture.current = end;
  };

  // ── + bars: click adds one, drag adds / removes ─────────────────

  const pressBar = (event: ReactPointerEvent<HTMLElement>, pos: number, side: Bar) => {
    const view = bridge.view;
    const ref = view ? tableAt(view.state, pos) : null;
    if (event.button !== 0 || !view?.editable || !ref) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    stopGesture.current?.();
    hideTip();
    const rows = side === 'bottom';
    const add = rows ? insertRow : insertColumn, remove = rows ? deleteRow : deleteColumn;
    const base = rows ? rowCount(ref.node) : columnCount(ref.node);
    const step = rows ? TABLE_UI.rowStep : TABLE_UI.colStep;
    const start = rows ? event.clientY : event.clientX;
    let added = 0, dragged = false;
    busy.current = true;
    setBarDrag({ pos, side });
    const root = document.documentElement, cursor = root.style.cursor;
    root.style.cursor = rows ? 'row-resize' : 'col-resize';

    // Rows / columns are added inside the table: its position stays `pos` for the whole drag.
    /** Live rows while dragging, outside the history: the drop writes them again as one undo step. */
    const preview = (want: number) => {
      const current = bridge.view;
      if (!current) return;
      while (added !== want) {
        const grow = added < want;
        const tr = grow ? add(current.state, pos, base + added) : remove(current.state, pos, base + added - 1);
        if (!tr) break;
        current.dispatch(tr.setMeta('addToHistory', false));
        added += grow ? 1 : -1;
      }
    };
    const end = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      root.style.cursor = cursor;
      busy.current = false;
      stopGesture.current = null;
      setBarDrag(null);
    };
    const onMove = (e: PointerEvent) => {
      const want = barDragCount((rows ? e.clientY : e.clientX) - start, step);
      if (want > 0) dragged = true;
      preview(want);
    };
    const onUp = () => {
      end();
      const current = bridge.view;
      if (!current) return;
      if (!dragged) {
        // Click: one empty row at the end (35px) / one empty column at the end (120px); the caret stays (D1-02, D1-03).
        const tr = add(current.state, pos, base);
        if (tr) current.dispatch(closeHistory(tr));
        return;
      }
      const count = added;
      preview(0);
      const tr = repeated(current.state, count, (state, i) => add(state, pos, base + i));
      if (tr) current.dispatch(closeHistory(tr));
    };
    const onCancel = () => { preview(0); end(); };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    stopGesture.current = onCancel;
  };

  // ── column width bars (D1-09) ───────────────────────────────────

  const pressResize = (event: ReactPointerEvent<HTMLElement>, pos: number, col: number) => {
    const view = bridge.view, block = tableDom(pos);
    const ref = view ? tableAt(view.state, pos) : null;
    const span = block ? measureTable(block)?.layout.cols[col] : undefined;
    if (event.button !== 0 || !view?.editable || !ref || !span) return;
    event.preventDefault(); // keeps the caret
    event.currentTarget.setPointerCapture?.(event.pointerId);
    stopGesture.current?.();
    setMenu(null);
    hideTip();
    const original = ref.node.attrs.cols as TableCol[] | null;
    const start = original?.[col]?.width ?? span.end - span.start; // no width set: the drawn width (D1-09 35 → 215 from it)
    const startX = event.clientX;
    let width = start, previewed = false;
    busy.current = true;
    setResize({ pos, col });
    const root = document.documentElement, cursor = root.style.cursor;
    root.style.cursor = 'col-resize'; // inference, as the + bar drag: the pointer may leave the 3px bar while it catches up

    // The table keeps its position `pos` for the whole drag (only its attributes change).
    /** Live width while dragging, outside the history: the release writes it again as one undo step. */
    const preview = (next: number) => {
      const current = bridge.view, tr = current && setColumnWidth(current.state, pos, col, next);
      if (!current || !tr) return;
      current.dispatch(tr.setMeta('addToHistory', false));
      previewed = true;
    };
    /** Back to the colgroup of before the drag (also none), outside the history. */
    const restore = () => {
      const current = bridge.view, table = current && tableAt(current.state, pos);
      if (!previewed || !current || !table) return;
      current.dispatch(current.state.tr.setNodeAttribute(table.pos, 'cols', original).setMeta('addToHistory', false));
      previewed = false;
    };
    const end = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKey, true);
      root.style.cursor = cursor;
      busy.current = false;
      stopGesture.current = null;
      setResize(null);
    };
    const onMove = (e: PointerEvent) => {
      const next = resizedWidth(start, e.clientX - startX);
      if (next === width) return;
      width = next;
      preview(width);
    };
    const onUp = (e: PointerEvent) => {
      width = resizedWidth(start, e.clientX - startX);
      end();
      restore();
      if (width === start) return; // a click, or back where it started: nothing to save
      const current = bridge.view, tr = current && setColumnWidth(current.state, pos, col, width);
      if (current && tr) current.dispatch(closeHistory(tr));
    };
    const onCancel = () => { end(); restore(); };
    // Esc cancels: the width goes back (inference).
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); } };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKey, true);
    stopGesture.current = onCancel;
  };

  // ── menu ────────────────────────────────────────────────────────

  const runAction = useCallback((action: TableAction): boolean => {
    const view = bridge.view, request = menuRef.current;
    if (!view || !request) return false;
    ownChange.current = action.type === 'headerRow' || action.type === 'headerColumn';
    try { return runTableAction(view, request.pos, request.axis, request.index, action); } finally {
      if (ownChange.current && pickRef.current) {
        const doc = view.state.doc; // the switch flipped: the pick goes on with the new document
        pickRef.current = { ...pickRef.current, doc };
        setPick(current => current && { ...current, doc });
      }
      ownChange.current = false;
    }
  }, [bridge]);
  const closeMenu = useCallback((refocus: boolean) => {
    setMenu(null);
    if (refocus) bridge.view?.focus();
  }, [bridge]);

  // ── render ──────────────────────────────────────────────────────

  const view = bridge.view, overlay = bridge.overlay();
  if (!view || !view.editable || !overlay) return null;
  const origin = overlay.getBoundingClientRect();
  const place = (b: Box): CSSProperties => ({ left: b.left - origin.left, top: b.top - origin.top, width: b.width, height: b.height });
  const measures = new Map<number, Measured | null>();
  const measure = (pos: number) => {
    if (!measures.has(pos)) { const dom = tableDom(pos); measures.set(pos, dom && measureTable(dom)); }
    return measures.get(pos)!;
  };

  const out: ReactNode[] = [];
  const pills = new Set<string>();
  const pill = (pos: number, axis: Axis, index: number, layout: TableLayout, pressed: boolean) => {
    const key = `${pos}-${axis}-${index}`;
    if (pills.has(key)) return; // a range row / column that is also hovered or picked: one pill
    const at = pressed ? pressedButton(layout, axis, index, move && move.pos === pos ? move.point : undefined) : axis === 'row' ? rowPill(layout, index) : colPill(layout, index);
    if (!at) return;
    pills.add(key);
    out.push(<div
      key={key}
      className="nb-table-pill"
      role="button"
      aria-label={axis === 'row' ? '행' : '열'}
      data-axis={axis}
      data-pressed={pressed ? '' : undefined}
      data-nb-table-control=""
      style={place(at)}
      onPointerDown={event => pressPill(event, pos, axis, index)}
    />);
  };

  // Cell range: one box over its cells (2px, no fill, z below the pills) and the 6×12 handle on its right border (D1-15).
  const range = cellRangeOf(view.state), rangePos = range ? range.pos - 1 : null; // the table's block container
  const ranged = rangePos != null ? measure(rangePos) : null;
  if (range && ranged) {
    const at = rangeBox(ranged.layout, rangeRect(range));
    out.push(<div key="range" className="nb-table-range" style={place(at)} />);
    out.push(<div key="range-handle" className="nb-table-range-handle" style={place(rangeHandle(at))} />);
  }
  if (pick && pick.doc === view.state.doc) {
    const measured = measure(pick.pos);
    if (measured && pick.index < (pick.axis === 'row' ? measured.layout.rows.length : measured.layout.cols.length)) {
      out.push(<div key="selection" className="nb-table-selection" style={place(selectionBox(measured.layout, pick.axis, pick.index))} />);
      if (move && move.target != null) {
        indicatorSegments(measured.layout, move.axis, move.index, move.target).forEach((segment, i) => out.push(<div key={`drop-${i}`} className="nb-table-drop" style={place(segment)} />));
      }
      pill(pick.pos, pick.axis, pick.index, measured.layout, true);
    }
  }
  // Every row and column of the range shows its pill (raw t_cellsel: 2 column + 2 row pills for a 2 × 2 range).
  if (range && ranged && rangePos != null && !menu && !move && !frozen && !resize) {
    const rect = rangeRect(range), { rows, cols } = ranged.layout;
    for (let row = rect.top; row <= rect.bottom && row < rows.length; row++) pill(rangePos, 'row', row, ranged.layout, false);
    for (let col = rect.left; col <= rect.right && col < cols.length; col++) pill(rangePos, 'col', col, ranged.layout, false);
  }
  const shownPos = !menu && !move && !frozen && !resize && hover?.block.isConnected ? blockPosFromDOM(hover.block) : null;
  const shown = shownPos != null ? hover : null;
  if (shown && shownPos != null) {
    const measured = measure(shownPos);
    if (measured) {
      const picked = (axis: Axis, index: number) => pick?.pos === shownPos && pick.axis === axis && pick.index === index;
      if (shown.row != null && shown.row < measured.layout.rows.length && !picked('row', shown.row)) pill(shownPos, 'row', shown.row, measured.layout, false);
      if (shown.col != null && shown.col < measured.layout.cols.length && !picked('col', shown.col)) pill(shownPos, 'col', shown.col, measured.layout, false);
    }
  }
  // Width bars on every cell's right border of the hovered table; while dragging only that column's, all blue (D1-09).
  // Not during a range drag: the pointer crosses borders there.
  const widthPos = resize?.pos ?? (shownPos != null && !barDrag && !range?.dragging ? shownPos : null);
  const widths = widthPos != null ? measure(widthPos) : null;
  if (widthPos != null && widths) {
    widths.layout.cols.forEach((_, col) => {
      if (resize && resize.col !== col) return;
      const active = !!resize || (resizeHover?.pos === widthPos && resizeHover.col === col);
      widths.layout.rows.forEach((_, row) => {
        const at = resizeBar(widths.layout, row, col);
        if (!at) return;
        out.push(<div
          key={`${widthPos}-width-${row}-${col}`}
          className="nb-table-resize"
          aria-hidden="true"
          data-active={active ? '' : undefined}
          data-nb-table-control=""
          style={place(at)}
          onPointerDown={event => pressResize(event, widthPos, col)}
          onMouseEnter={event => { if (!event.buttons) setResizeHover({ pos: widthPos, col }); }}
        />);
      });
    });
  }
  const bars = barDrag ?? (shown?.bar && shownPos != null ? { pos: shownPos, side: shown.bar } : null);
  if (bars) {
    const measured = measure(bars.pos);
    const at = measured && (bars.side === 'bottom' ? bottomBar(measured.layout) : rightBar(measured.layout));
    if (at) {
      const word = bars.side === 'bottom' ? '행' : '열';
      out.push(<div
        key={`${bars.pos}-bar-${bars.side}`}
        className="nb-table-bar"
        role="button"
        aria-label={`새로운 ${word}을 추가하려면 클릭하세요`}
        data-side={bars.side}
        data-dragging={barDrag ? '' : undefined}
        data-nb-table-control=""
        style={place(at)}
        onPointerDown={event => pressBar(event, bars.pos, bars.side)}
        onMouseEnter={() => { if (barDrag) return; clearTimeout(tipTimer.current); tipTimer.current = setTimeout(() => setTip(bars.side), TIP_DELAY); }}
        onMouseLeave={hideTip}
      />);
      if (tip === bars.side && !barDrag) {
        // Under the bar's centre, 6px gap, two lines with the verbs in bold (D1-01, raw t_table_add bottomTooltip).
        out.push(<div key="bar-tip" className="nb-tooltip nb-table-bar-tip" role="tooltip" style={{ left: at.left + at.width / 2 - origin.left, top: at.bottom + 6 - origin.top, transform: 'translateX(-50%)' }}>
          <div>새로운 {word}을 추가하려면 <b>클릭</b>하세요</div>
          <div>{word}을 추가하거나 제거하려면 <b>드래그</b>하세요.</div>
        </div>);
      }
    }
  }
  return <>
    {out}
    {menu && <TableMenu bridge={bridge} request={menu} run={runAction} onClose={closeMenu} />}
  </>;
}
