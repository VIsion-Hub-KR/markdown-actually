import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { TextSelection, type EditorState } from '@milkdown/kit/prose/state';
import { useEffect, useState } from 'react';
import { BlockSelection, selectedContainers } from '../commands/selection';
import { blockAround, topMost, visibleBlocks, type BlockRef } from '../commands/structure';
import type { NotionBridge } from '../editor/bridge';
import { createAutoScroller } from './drag/autoScroll';
import { box, inset, intersects, MARQUEE_THRESHOLD, spanBox, toBox, type Box } from './drag/geometry';
import { inBackTab } from './PinnedHead';

// Block selection: the blue covers (`.nb-selection`, 2px inside each block, radius 4, rgba(35,131,226,0.14)), Shift+click /
// ⌘⇧+click ranges and the page-margin marquee. Esc, Shift+↑↓, Backspace/Delete, Enter and ⌘A are keymap.ts (W4a).
// REA 본문 §3-5·§9-1·§17-2 C, 부록6C §4-1·§4-2, 부록6D D9, 검증 V3 B9.

/** Shift+click: every visible block from the anchor block to the clicked one (top-most kept). 부록6C §4-2 */
export function rangeSelection(doc: PMNode, anchor: number, head: number): BlockSelection | null {
  const order = visibleBlocks(doc);
  const a = order.findIndex(ref => ref.pos === anchor), b = order.findIndex(ref => ref.pos === head);
  if (a < 0 || b < 0) return null;
  const range = order.slice(Math.min(a, b), Math.max(a, b) + 1);
  return BlockSelection.create(doc, topMost(range).map(ref => ref.pos), anchor, head);
}

/**
 * Shift/⌘⇧ click in another block. Caret + Shift = range; blocks + Shift = range from the anchor block;
 * blocks + ⌘⇧ = add/remove the clicked block; caret + ⌘⇧ = caret block and clicked block. 부록6C §4-2
 */
export function clickSelection(state: EditorState, clicked: number, toggle: boolean): BlockSelection | null {
  const { selection, doc } = state;
  if (selection instanceof BlockSelection) {
    if (!toggle) return rangeSelection(doc, selection.anchorBlock, clicked);
    const has = selection.positions.includes(clicked);
    const next = has ? selection.positions.filter(pos => pos !== clicked) : [...selection.positions, clicked];
    return next.length ? BlockSelection.create(doc, next, selection.anchorBlock, clicked) : null;
  }
  const own = blockAround(selection.$anchor);
  if (!own || own.pos === clicked) return null; // same block: normal text selection
  return toggle ? BlockSelection.create(doc, [own.pos, clicked], own.pos, clicked) : rangeSelection(doc, own.pos, clicked);
}

/** Marquee: blocks whose own row (children excluded) meets the rectangle; a parent wins over its children. 부록6C §4-2 */
export function marqueeSelection(doc: PMNode, rows: { ref: BlockRef; row: Box }[], area: Box): BlockSelection | null {
  const hit = rows.filter(({ row }) => intersects(row, area)).map(({ ref }) => ref);
  return hit.length ? BlockSelection.create(doc, topMost(hit).map(ref => ref.pos)) : null;
}

type Cover = { key: string; left: number; top: number; width: number; height: number };

export function BlockSelectionLayer({ bridge }: { bridge: NotionBridge }) {
  const [covers, setCovers] = useState<Cover[]>([]);
  const [marquee, setMarquee] = useState<Box | null>(null);

  // Covers follow the state and the layout.
  useEffect(() => {
    const view = bridge.view;
    if (!view) return;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const overlay = bridge.overlay(), current = bridge.view;
      if (!overlay || !current) return;
      const o = overlay.getBoundingClientRect();
      const next: Cover[] = [];
      for (const ref of selectedContainers(current.state)) {
        const hit = bridge.blockAt(ref.pos);
        if (!hit) continue;
        const rect = inset(toBox(hit.dom.getBoundingClientRect()), 2); // 사방 2px 안쪽 (§3-5, 부록6D D9: 716×9 in 720×13)
        next.push({ key: String(ref.node.attrs.id || ref.pos), left: rect.left - o.left, top: rect.top - o.top, width: rect.width, height: rect.height });
      }
      setCovers(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };
    draw();
    const stop = bridge.subscribe(event => { if (event === 'update') schedule(); });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    observer?.observe(view.dom);
    const onResize = () => { if (!inBackTab(view.dom)) schedule(); };
    window.addEventListener('resize', onResize);
    return () => { stop(); observer?.disconnect(); window.removeEventListener('resize', onResize); cancelAnimationFrame(raf); };
  }, [bridge]);

  // Shift+click / ⌘⇧+click in another block → block selection (before ProseMirror sees the press).
  useEffect(() => {
    const frame = bridge.frame(), view = bridge.view;
    if (!frame || !view) return;
    const onDown = (event: MouseEvent) => {
      if (event.button !== 0 || !event.shiftKey || !view.editable || !view.dom.contains(event.target as Node)) return;
      const hit = bridge.blockAtPoint(event.clientX, event.clientY);
      if (!hit) return;
      const next = clickSelection(view.state, hit.pos, event.metaKey || event.ctrlKey);
      if (!next) return;
      event.preventDefault();
      event.stopPropagation();
      view.dispatch(view.state.tr.setSelection(next));
      view.focus();
    };
    frame.addEventListener('mousedown', onDown, true);
    return () => frame.removeEventListener('mousedown', onDown, true);
  }, [bridge]);

  // Marquee from the page margin (left or right of the 720 column), any direction. A 3px move is a click: caret at the
  // start of the nearest line (부록6C §4-2).
  useEffect(() => {
    const frame = bridge.frame(), view = bridge.view;
    if (!frame || !view) return;
    const onDown = (event: MouseEvent) => {
      if (event.button !== 0 || !view.editable || event.shiftKey) return;
      const target = event.target as Element;
      const overlay = bridge.overlay();
      if (target !== frame && target !== overlay) return; // only the bare margin (not the text, not a menu)
      const page = view.dom.getBoundingClientRect();
      if (event.clientX >= page.left && event.clientX <= page.right) return;
      event.preventDefault();
      const start = { x: event.clientX, y: event.clientY, frameTop: frame.getBoundingClientRect().top };
      const before = view.state.selection;
      let active = false, last = { x: start.x, y: start.y };
      const rows = () => visibleBlocks(view.state.doc).flatMap(ref => {
        const hit = bridge.blockAt(ref.pos);
        if (!hit) return [];
        const rect = hit.dom.getBoundingClientRect();
        const kids = hit.dom.querySelector(':scope > .nb-children > .nb-block');
        const bottom = kids && kids.getClientRects().length ? kids.getBoundingClientRect().top : rect.bottom;
        // Rows span the page width (a box drawn only in the margin selects); inside columns the column's own x range counts.
        const inColumn = !!hit.dom.closest('.nb-block[data-type="column"]');
        return [{ ref, row: inColumn ? box(rect.left, rect.top, rect.width, Math.max(1, bottom - rect.top)) : box(-1e6, rect.top, 2e6, Math.max(1, bottom - rect.top)) }];
      });
      const update = () => {
        // The start point moves with the content when the page scrolls under the pointer.
        const area = spanBox(start.x, start.y + frame.getBoundingClientRect().top - start.frameTop, last.x, last.y);
        const o = bridge.overlay()!.getBoundingClientRect();
        setMarquee(box(area.left - o.left, area.top - o.top, area.width, area.height));
        // Blocks are selected while dragging (§17-2 C); nothing under the box → the selection from before.
        const next = marqueeSelection(view.state.doc, rows(), area) ?? before;
        if (!next.eq(view.state.selection)) view.dispatch(view.state.tr.setSelection(next));
      };
      const scroller = createAutoScroller(frame, () => { if (active) update(); });
      const onMove = (move: MouseEvent) => {
        last = { x: move.clientX, y: move.clientY };
        if (!active && Math.max(Math.abs(last.x - start.x), Math.abs(last.y - start.y)) < MARQUEE_THRESHOLD) return;
        active = true;
        update();
        scroller.move(last.x, last.y);
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('mouseup', onUp, true);
        scroller.stop();
        setMarquee(null);
        if (active) { view.focus(); return; }
        const x = Math.min(Math.max(start.x, page.left + 1), page.right - 1);
        const found = view.posAtCoords({ left: x, top: start.y });
        if (found) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(found.pos))));
        view.focus();
      };
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('mouseup', onUp, true);
    };
    frame.addEventListener('mousedown', onDown);
    return () => frame.removeEventListener('mousedown', onDown);
  }, [bridge]);

  return <>
    {covers.map(cover => <div key={cover.key} className="nb-selection" style={{ left: cover.left, top: cover.top, width: cover.width, height: cover.height }} />)}
    {marquee && <div className="nb-marquee" style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }} />}
  </>;
}
