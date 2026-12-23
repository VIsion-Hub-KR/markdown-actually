import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { closeHistory } from '@milkdown/kit/prose/history';
import type { Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  clearColumn, clearRow, deleteColumn, deleteRow, duplicateColumn, duplicateRow, insertColumn, insertRow, setColumnColor, setHeaderColumn, setHeaderRow,
  setRowColor, tableAt,
} from '../commands';
import type { NotionBridge } from '../editor/bridge';
import { colorGroups, Row, type MenuEntry } from './BlockMenu';
import { submenuBeside, toBox, type Box, type Placed } from './drag/geometry';
import { modKey, viewport as visibleArea } from './inlineKit';
import { tableMenuAt, type Axis } from './tableGeometry';

// Row / column handle menu of a simple table: pill click (D1-10, D1-11), its actions (D1-12, D1-13, D1-17).
// REA 부록6D D1, raw 200 Work/QA/CL_REA_6D/t_handlemenus.json, t_firstmenus.json, t_rowcolops.json.
// Card 265 wide, radius 10, search "작업을 검색하세요" focused, rows 28 (the block menu's card, editor.css .nb-block-menu).
//   column: 색 › / 왼쪽에 삽입 / 오른쪽에 삽입 / 복제 ⌘D / 콘텐츠 삭제 / 삭제 — first column: the 제목 행 switch first
//           (header column; the Korean UI names it 제목 행 too, only the icon differs)
//   row:    색 › / 위에 삽입 / 아래에 삽입 / 복제 ⌘D / 콘텐츠 삭제 / 삭제 — first row: the 제목 행 switch (header row) first
// Left out: the row menu's bottom "최종 편집 일시·편집자" (no edit history in a local file).

export type TableAction =
  | { type: 'headerRow' }
  | { type: 'headerColumn' }
  | { type: 'insert'; after: boolean }
  | { type: 'duplicate' }
  | { type: 'clear' }
  | { type: 'delete' }
  | { type: 'color'; value: string | null };
export type TableEntry = MenuEntry<TableAction>;

/** Items of the menu of row / column `index`, in Notion's order (one group, no label). */
export function tableMenuEntries(table: PMNode, axis: Axis, index: number): TableEntry[] {
  const row = axis === 'row';
  const entries: TableEntry[] = [];
  if (index === 0) {
    entries.push(row
      ? { id: 'headerRow', label: '제목 행', icon: 'headerRow', action: { type: 'headerRow' }, toggle: !!table.attrs.headerRow }
      : { id: 'headerColumn', label: '제목 행', icon: 'headerColumn', action: { type: 'headerColumn' }, toggle: !!table.attrs.headerColumn });
  }
  entries.push(
    { id: 'color', label: '색', icon: 'color', submenu: 'color' },
    { id: 'insertBefore', label: row ? '위에 삽입' : '왼쪽에 삽입', icon: row ? 'insertAbove' : 'insertLeft', action: { type: 'insert', after: false } },
    { id: 'insertAfter', label: row ? '아래에 삽입' : '오른쪽에 삽입', icon: row ? 'insertBelow' : 'insertRight', action: { type: 'insert', after: true } },
    { id: 'duplicate', label: '복제', icon: 'duplicate', hint: '⌘D', action: { type: 'duplicate' } },
    { id: 'clear', label: '콘텐츠 삭제', icon: 'clear', action: { type: 'clear' } },
    { id: 'delete', label: '삭제', icon: 'delete', action: { type: 'delete' } }, // no confirmation (D1-12)
  );
  return entries;
}

/** 색 ›: 텍스트 색상 10 and 배경 색상 10, no 최근 사용 (raw t_firstmenus colorSub). The block menu's color rows. */
export function tableColorGroups(): { label?: string; entries: TableEntry[] }[] {
  return colorGroups(null).map(group => ({
    label: group.label,
    entries: group.entries.map(entry => ({ ...entry, action: entry.action?.type === 'color' ? entry.action : undefined })),
  }));
}

const normalize = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');
const ALIASES: Record<string, string> = {
  headerRow: 'header row', headerColumn: 'header column', color: 'color colour', insertBefore: 'insert add', insertAfter: 'insert add',
  duplicate: 'duplicate copy', clear: 'clear content', delete: 'delete remove',
};
/** Search box: the menu's items plus the colors of 색 (inference, as the block menu). */
export function searchTableEntries(entries: TableEntry[], query: string): TableEntry[] {
  const q = normalize(query);
  if (!q) return entries;
  const pool = [...entries, ...tableColorGroups().flatMap(group => group.entries)];
  return pool.filter(entry => normalize(entry.label).includes(q) || (ALIASES[entry.id] ?? '').includes(q));
}

/**
 * Run an item on row / column `index` of the table block at `blockPos`: one W1 command, one undo step of its own
 * (closeHistory: not merged with typing just before). The caret is not moved. False when nothing changed.
 */
export function runTableAction(view: EditorView, blockPos: number, axis: Axis, index: number, action: TableAction): boolean {
  const { state } = view;
  const ref = tableAt(state, blockPos);
  if (!ref) return false;
  const row = axis === 'row';
  let tr: Transaction | null = null;
  switch (action.type) {
    case 'headerRow': tr = setHeaderRow(state, blockPos, !ref.node.attrs.headerRow); break;
    case 'headerColumn': tr = setHeaderColumn(state, blockPos, !ref.node.attrs.headerColumn); break;
    case 'insert': tr = (row ? insertRow : insertColumn)(state, blockPos, index + (action.after ? 1 : 0)); break;
    case 'duplicate': tr = (row ? duplicateRow : duplicateColumn)(state, blockPos, index); break;
    case 'clear': tr = (row ? clearRow : clearColumn)(state, blockPos, index); break;
    case 'delete': tr = (row ? deleteRow : deleteColumn)(state, blockPos, index); break;
    case 'color': tr = (row ? setRowColor : setColumnColor)(state, blockPos, index, action.value); break;
  }
  if (!tr) return false;
  view.dispatch(closeHistory(tr));
  return true;
}

// ── component ─────────────────────────────────────────────────────

export type TableMenuRequest = {
  /** Position of the table's block (valid while the menu is open: any change but its own switches closes it). */
  pos: number;
  axis: Axis;
  index: number;
  /** The row / column pill (viewport box): the card opens beside it (tableGeometry.tableMenuAt). */
  anchor: Box;
  doc: PMNode;
};

/** The switches flip in place and the menu stays open (as the block menu's 제목 행, raw t_tabletoggles; inference). */
const STAYS_OPEN = new Set<TableAction['type']>(['headerRow', 'headerColumn']);

export function TableMenu({ bridge, request, run, onClose }: {
  bridge: NotionBridge;
  request: TableMenuRequest;
  /** Runs an item (TableControls keeps the row / column selected across its own switch changes). */
  run: (action: TableAction) => boolean;
  /** `refocus`: give the editor its focus back (Esc, an item ran). */
  onClose: (refocus: boolean) => void;
}) {
  const view = bridge.view!;
  const cardRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowEls = useRef<(HTMLDivElement | null)[]>([]);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<{ row: number; active: number } | null>(null);
  const [place, setPlace] = useState<Placed | null>(null);
  const [subPlace, setSubPlace] = useState<Placed | null>(null);
  const [doc, setDoc] = useState(request.doc);
  const docRef = useRef(request.doc);
  const acting = useRef(false);

  const table = useMemo(() => {
    const node = doc.nodeAt(request.pos)?.firstChild;
    return node?.type.name === 'table' ? node : null;
  }, [doc, request]);
  const entries = useMemo(() => (table ? tableMenuEntries(table, request.axis, request.index) : []), [table, request]);
  const rows = useMemo(() => searchTableEntries(entries, query), [entries, query]);
  const subGroups = sub ? tableColorGroups() : [];
  const subRows = subGroups.flatMap(group => group.entries);

  const origin = () => { const rect = bridge.overlay()?.getBoundingClientRect(); return { x: rect?.left ?? 0, y: rect?.top ?? 0 }; };

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !table) { onClose(false); return; }
    setPlace(tableMenuAt(request.axis, request.anchor, { width: card.offsetWidth, height: card.offsetHeight }, visibleArea(bridge.overlay())));
  }, [bridge, request]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!sub || !subRef.current || !cardRef.current) { setSubPlace(null); return; }
    const row = rowEls.current[sub.row];
    if (!row) return;
    setSubPlace(submenuBeside(toBox(cardRef.current.getBoundingClientRect()), toBox(row.getBoundingClientRect()), { width: subRef.current.offsetWidth, height: subRef.current.offsetHeight }, visibleArea(bridge.overlay())));
  }, [sub?.row, place]); // eslint-disable-line react-hooks/exhaustive-deps

  // The search box has the focus at once (D1-10 "작업을 검색하세요(포커스)").
  const placed = place !== null;
  useEffect(() => { if (placed) inputRef.current?.focus({ preventScroll: true }); }, [placed]);
  useEffect(() => setActive(query ? 0 : -1), [query]);

  // Outside press closes; a document change made elsewhere closes too.
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (cardRef.current?.contains(target) || subRef.current?.contains(target)) return;
      onClose(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !cardRef.current?.contains(document.activeElement)) { event.preventDefault(); event.stopPropagation(); onClose(true); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    const stop = bridge.subscribe(event => { if (event === 'update' && !acting.current && bridge.view?.state.doc !== docRef.current) onClose(false); });
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey, true); stop(); };
  }, [bridge, onClose]);

  const pick = (entry: TableEntry, row: number) => {
    if (entry.submenu) { setSub({ row, active: 0 }); return; }
    if (!entry.action) return;
    acting.current = true;
    run(entry.action);
    if (STAYS_OPEN.has(entry.action.type)) {
      acting.current = false;
      docRef.current = view.state.doc;
      setDoc(view.state.doc);
      return;
    }
    onClose(true);
  };
  const openSub = (row: number, viaKeyboard: boolean) => {
    if (rows[row]?.submenu) setSub({ row, active: viaKeyboard ? 0 : -1 });
    else setSub(null);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const key = event.key;
    if (event.nativeEvent.isComposing) return;
    // Esc closes the menu; the row / column stays selected (raw t_handlemenus afterEscOverlay).
    if (key === 'Escape') { event.preventDefault(); if (sub) setSub(null); else onClose(true); return; }
    // ⌘D (⌘⇧D in a draft under review) = 복제, the shortcut the item shows (inference: the key itself was not pressed in the measurement).
    if (modKey(event) && !event.altKey && key.toLowerCase() === 'd') {
      event.preventDefault();
      const duplicate = entries.find(entry => entry.action?.type === 'duplicate');
      if (duplicate) pick(duplicate, -1);
      return;
    }
    if (sub) {
      if (key === 'ArrowDown' || key === 'ArrowUp') { event.preventDefault(); const n = subRows.length; setSub({ ...sub, active: (sub.active + (key === 'ArrowDown' ? 1 : -1) + n) % n }); return; }
      if (key === 'ArrowLeft') { event.preventDefault(); setSub(null); return; }
      if (key === 'Enter') { event.preventDefault(); const entry = subRows[sub.active]; if (entry) pick(entry, sub.row); return; }
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      const n = rows.length;
      if (n) setActive(current => (current < 0 ? (key === 'ArrowDown' ? 0 : n - 1) : (current + (key === 'ArrowDown' ? 1 : -1) + n) % n));
      return;
    }
    if (key === 'ArrowRight' && active >= 0 && rows[active]?.submenu) { event.preventDefault(); openSub(active, true); return; }
    if (key === 'Enter') { event.preventDefault(); const entry = rows[active]; if (entry) pick(entry, active); }
  };

  const o = origin();
  const cardStyle: CSSProperties = place ? { left: place.left - o.x, top: place.top - o.y } : { left: 0, top: 0, visibility: 'hidden' };
  return <>
    <div
      ref={cardRef}
      className="nb-block-menu nb-table-menu"
      role="dialog"
      aria-label={request.axis === 'row' ? '행 메뉴' : '열 메뉴'}
      data-nb-table-control=""
      data-placement="bottom-start"
      style={cardStyle}
      onKeyDown={onKeyDown}
    >
      <div className="nb-menu-search">
        <div className="nb-menu-search-box">
          <input ref={inputRef} value={query} placeholder="작업을 검색하세요" aria-label="작업을 검색하세요" onChange={event => { setQuery(event.target.value); setSub(null); }} />
        </div>
      </div>
      <div className="nb-menu-scroll" role="listbox">
        <div className="nb-menu-group">
          {rows.map((entry, row) => <Row
            key={entry.id}
            entry={entry}
            active={row === active || sub?.row === row}
            rowRef={el => { rowEls.current[row] = el; }}
            onHover={() => { setActive(row); openSub(row, false); }}
            onPick={() => pick(entry, row)}
          />)}
          {query && !rows.length && <div className="nb-menu-empty">결과 없음</div>}
        </div>
      </div>
    </div>
    {sub && <div
      ref={subRef}
      className="nb-submenu"
      role="listbox"
      data-nb-table-control=""
      data-placement={subPlace?.placement === 'left' ? 'left' : 'right'}
      style={subPlace ? { left: subPlace.left - o.x, top: subPlace.top - o.y } : { left: 0, top: 0, visibility: 'hidden' }}
      onMouseDown={event => event.preventDefault()}
    >
      <div className="nb-menu-scroll">
        {(() => {
          let subIndex = 0;
          return subGroups.map((group, g) => <div key={g}>
            {g > 0 && <div className="nb-menu-sep" />}
            <div className="nb-menu-group">
              {group.label && <div className="nb-menu-label">{group.label}</div>}
              {group.entries.map(entry => {
                const row = subIndex++;
                return <Row key={entry.id} entry={entry} active={row === sub.active} onHover={() => setSub(current => (current ? { ...current, active: row } : current))} onPick={() => pick(entry, sub.row)} />;
              })}
            </div>
          </div>);
        })()}
      </div>
    </div>}
  </>;
}
