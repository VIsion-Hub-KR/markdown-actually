import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { Plugin, PluginKey, type Command, type Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { isBlock } from '../schema';
import { blockPosFromDOM } from './nodeViews';

// Small typed API for the Phase-3 UI (handles, menus, toolbar, drag): where blocks are, what the pointer is over,
// where the selection is, and how to change the document. UI lives in `.nb-overlay` inside `.nb-editor`.

/** A block container: position before it, the node, its `.nb-block` element and nesting level (0 = page top). */
export type BlockHit = { pos: number; node: PMNode; dom: HTMLElement; depth: number };
export type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
/** 'update' = state changed (doc, selection or meta); 'hover' = the hovered block changed. */
export type BridgeEvent = 'update' | 'hover';

export interface NotionBridge {
  /** The editor view (null before mount / after destroy). */
  readonly view: EditorView | null;
  subscribe(listener: (event: BridgeEvent, bridge: NotionBridge) => void): () => void;
  /** Deepest block under a viewport point. Pointer left of a block (handle gutter) still counts by height. */
  blockAtPoint(x: number, y: number): BlockHit | null;
  /** Block container starting at `pos`. */
  blockAt(pos: number): BlockHit | null;
  /** Block under the mouse (updated on mousemove over `.nb-editor`, cleared on leave). */
  hovered(): BlockHit | null;
  /** Viewport rectangle of the selection (caret = zero width), or null. */
  selectionRect(): Rect | null;
  /** `.nb-editor` frame and its `.nb-overlay` host. */
  frame(): HTMLElement | null;
  overlay(): HTMLElement | null;
  dispatch(tr: Transaction): void;
  /** Run a ProseMirror command on the current state. */
  run(command: Command): boolean;
  focus(): void;
}

const levelOf = (view: EditorView, pos: number) => (view.state.doc.resolve(pos).depth) / 2;
const childBlocks = (parent: Element) => Array.from(parent.children).filter((child): child is HTMLElement => child.classList.contains('nb-block'));

/** Pick the element whose vertical range holds y; side-by-side columns are told apart by x. */
function pick(elements: HTMLElement[], x: number, y: number): HTMLElement | null {
  const rows = elements.map(element => ({ element, rect: element.getBoundingClientRect() })).filter(({ rect }) => rect.height > 0 && y >= rect.top && y < rect.bottom);
  if (rows.length < 2) return rows[0]?.element ?? null;
  const distance = (rect: DOMRect) => (x < rect.left ? rect.left - x : x >= rect.right ? x - rect.right + 1 : 0);
  return rows.reduce((best, row) => (distance(row.rect) < distance(best.rect) ? row : best)).element;
}

export function createBridge(): { bridge: NotionBridge; plugin: Plugin } {
  let view: EditorView | null = null;
  let hovered: BlockHit | null = null;
  let pointer: { x: number; y: number } | null = null;
  const listeners = new Set<(event: BridgeEvent, bridge: NotionBridge) => void>();
  const emit = (event: BridgeEvent) => { for (const listener of [...listeners]) listener(event, bridge); };

  const hit = (dom: HTMLElement): BlockHit | null => {
    if (!view) return null;
    const pos = blockPosFromDOM(dom);
    const node = pos == null ? null : view.state.doc.nodeAt(pos);
    return pos != null && isBlock(node) ? { pos, node, dom, depth: levelOf(view, pos) } : null;
  };
  const setHovered = (next: BlockHit | null) => {
    if (next?.pos === hovered?.pos && next?.dom === hovered?.dom) { hovered = next; return; }
    hovered = next;
    emit('hover');
  };

  const bridge: NotionBridge = {
    get view() { return view; },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    blockAtPoint(x, y) {
      if (!view) return null;
      let list = childBlocks(view.dom), found: HTMLElement | null = null;
      // Over the fixed title and metadata (#118) only the metadata itself is there: the text under them is hidden.
      const plate = view.dom.parentElement?.closest('.nb-editor[data-head-stuck]')?.querySelector(':scope > .nb-head-plate > div');
      if (plate && y < plate.getBoundingClientRect().bottom) list = list.slice(0, 1).filter(block => block.querySelector(':scope > .nb-props'));
      for (let next = pick(list, x, y); next; next = pick(list, x, y)) {
        found = next;
        const kids = next.querySelector(':scope > .nb-children');
        if (!kids) break;
        list = childBlocks(kids);
      }
      return found ? hit(found) : null;
    },
    blockAt(pos) {
      const dom = view?.nodeDOM(pos);
      return dom instanceof HTMLElement ? hit(dom) : null;
    },
    hovered: () => hovered,
    selectionRect() {
      if (!view) return null;
      const { from, to, empty } = view.state.selection;
      try {
        const a = view.coordsAtPos(from), b = empty ? a : view.coordsAtPos(to, -1);
        const left = Math.min(a.left, b.left), right = Math.max(a.right, b.right), top = Math.min(a.top, b.top), bottom = Math.max(a.bottom, b.bottom);
        return { left, top, right, bottom, width: right - left, height: bottom - top };
      } catch { return null; } // no layout (e.g. hidden editor)
    },
    frame: () => (view?.dom.closest('.nb-editor') as HTMLElement | null) ?? null,
    overlay: () => bridge.frame()?.querySelector(':scope > .nb-overlay') ?? null,
    dispatch(tr) { view?.dispatch(tr); },
    run(command) { return !!view && command(view.state, view.dispatch, view); },
    focus() { view?.focus(); },
  };

  const plugin = new Plugin({
    key: new PluginKey('notionBridge'),
    view(editorView) {
      view = editorView;
      const frame = bridge.frame() ?? editorView.dom;
      const onMove = (event: MouseEvent) => { pointer = { x: event.clientX, y: event.clientY }; setHovered(bridge.blockAtPoint(event.clientX, event.clientY)); };
      const onLeave = () => { pointer = null; setHovered(null); };
      frame.addEventListener('mousemove', onMove);
      frame.addEventListener('mouseleave', onLeave);
      return {
        update(_view, prev) {
          if (_view.state.doc !== prev.doc && pointer) setHovered(bridge.blockAtPoint(pointer.x, pointer.y));
          emit('update');
        },
        destroy() {
          frame.removeEventListener('mousemove', onMove);
          frame.removeEventListener('mouseleave', onLeave);
          view = null;
          hovered = null;
          listeners.clear();
        },
      };
    },
  });
  return { bridge, plugin };
}
