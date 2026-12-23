import type { EditorView } from '@milkdown/kit/prose/view';
import {
  CalendarDays, ChevronRight, Code, Columns2, Columns3, Columns4, Copy, Heading1, Heading2, Heading3, Heading4, Image, Lightbulb, List, ListOrdered,
  Minus, Quote, Radical, Sigma, Smile, SquareCheck, Table, TableOfContents, Trash2, Type, Workflow, type LucideIcon,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useReducer, useRef, type CSSProperties } from 'react';
import type { NotionBridge } from '../editor/bridge';
import { blockAround } from '../commands/structure';
import { runSlashItem } from './slash/execute';
import type { SlashIcon, SlashItem } from './slash/items';
import { SLASH_GAP, SLASH_LEFT_FROM_CARET, slashPlacement, type SlashPlacement } from './slash/placement';
import { shortcutText } from '../../platform';
import { viewport } from './inlineKit';
import { closeSlashMenu, openState, slashMenuModel, type SlashOpen } from './slash/state';

// `/` menu card. Look: editor.css `.nb-slash-menu` (324 wide, 40% of the window up to 448, items 32, fade + 0.96→1 in
// 0.2s on insertion, gone at once on close). Keys and state: slash/plugin.ts. REA 본문 §3-3·§7, 추가측정 §3-4.
// Wiring: createNotionEditor lists slashMenuPlugin (installSlashMenu(view) is then a no-op);
// openSlashMenuAt(view, pos, { above, focused }) is the `+` handle click.
export { installSlashMenu, openSlashMenuAt } from './slash/plugin';

const ICONS: Record<string, LucideIcon> = {
  text: Type, h1: Heading1, h2: Heading2, h3: Heading3, h4: Heading4, bulleted: List, numbered: ListOrdered, todo: SquareCheck,
  toggle: ChevronRight, callout: Lightbulb, quote: Quote, table: Table, divider: Minus, image: Image, code: Code, mermaid: Workflow,
  toc: TableOfContents, equation: Sigma, date: CalendarDays, emoji: Smile, 'inline-equation': Radical, columns2: Columns2, columns3: Columns3, columns4: Columns4,
  columns5: Columns4, duplicate: Copy, delete: Trash2,
};

/** Menu icon: lucide line icon, or the "A"/swatch of a color item (same `.nb-color-swatch` as the color menu). */
export function SlashMenuIcon({ icon }: { icon: SlashIcon }) {
  const [kind, color] = icon.split(':');
  if (kind === 'text-color') return <span className="nb-color-swatch" style={{ color: color === 'default' ? 'var(--nb-text)' : `var(--nb-${color})` }}>A</span>;
  if (kind === 'bg-color') return <span className="nb-color-swatch" style={{ background: color === 'default' ? 'transparent' : `var(--nb-${color}-block-bg)` }} />;
  const Icon = ICONS[icon];
  return Icon ? <Icon size={20} strokeWidth={1.5} aria-hidden="true" /> : null;
}

/** Filtered list: items 32 apart, group bottom 6 → card = 81.4 + 32 × n (g4/s02: 2 → 145.4, 8 → 337.4, 9 → 369.4). */
const FILTERED_GROUP: CSSProperties = { gap: 0, paddingBottom: 6 };
const FILTERED_LABEL: CSSProperties = { marginBottom: 1 };
const TURN_SUFFIX: CSSProperties = { color: 'var(--nb-menu-hint)' };

/** Viewport placement for an open session (side decided once at open, coordinates follow the text). */
function measure(view: EditorView, s: SlashOpen, side: SlashPlacement['placement'] | null): SlashPlacement | null {
  try {
    let caret: { left: number; top: number; bottom: number }, left: number;
    if (s.mode === 'slash') {
      caret = view.coordsAtPos(s.from + 1, -1); // right after "/"
      left = caret.left - SLASH_LEFT_FROM_CARET;
    } else {
      caret = view.coordsAtPos(s.from);
      const ref = blockAround(view.state.doc.resolve(s.from));
      const dom = ref ? view.nodeDOM(ref.pos) : null;
      left = dom instanceof HTMLElement ? dom.getBoundingClientRect().left : caret.left; // `+`: block left (t2f)
    }
    const room = viewport(view.dom); // x: the visible editor area (sidebar, outline)
    const placed = slashPlacement(caret, left, { ...room, width: Math.min(room.width, document.documentElement.clientWidth || window.innerWidth) });
    if (side && side !== placed.placement) return { placement: side, left: placed.left, y: side === 'bottom' ? caret.bottom + SLASH_GAP : caret.top - SLASH_GAP };
    return placed;
  } catch { return null; } // no layout (hidden editor)
}

export function SlashMenu({ bridge }: { bridge: NotionBridge | null }) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const card = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const side = useRef<{ session: number; placement: SlashPlacement['placement'] } | null>(null);
  useEffect(() => bridge?.subscribe(event => { if (event === 'update') rerender(); }), [bridge]);

  const view = bridge?.view ?? null;
  const s = view ? openState(view.state) : null;
  const session = s?.session ?? 0;

  useEffect(() => {
    if (!session || !view) return;
    const onResize = () => rerender();
    // A press outside the card and the text closes the menu; presses in the text move the caret (the plugin closes then).
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && !card.current?.contains(target) && !view.dom.contains(target)) closeSlashMenu(view);
    };
    // The text moves without an editor update when the frame width changes: a page scrollbar appears or goes and the centered
    // page shifts 7.5px while the overlay stays (W10 §4-3: card at "/" glyph +1.06 instead of −6.5). Measure again then.
    const frame = view.dom.closest('.nb-editor');
    const observer = frame && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    if (frame) observer?.observe(frame);
    window.addEventListener('resize', onResize);
    document.addEventListener('mousedown', onDown, true);
    return () => { observer?.disconnect(); window.removeEventListener('resize', onResize); document.removeEventListener('mousedown', onDown, true); };
  }, [session, view]);

  // Keep the highlighted item visible inside the list (keyboard ↑↓).
  useLayoutEffect(() => {
    const box = scroller.current, item = box?.querySelector<HTMLElement>('[data-active]');
    if (!box || !item) return;
    if (s?.active === 0) { box.scrollTop = 0; return; }
    const outer = box.getBoundingClientRect(), inner = item.getBoundingClientRect();
    if (inner.top < outer.top) box.scrollTop -= outer.top - inner.top;
    else if (inner.bottom > outer.bottom) box.scrollTop += inner.bottom - outer.bottom;
  }, [session, s?.active, s?.query]);

  if (!view || !s || !bridge) return null;
  const overlay = bridge.overlay();
  const known = side.current?.session === session ? side.current.placement : null;
  const placed = overlay ? measure(view, s, known) : null;
  if (!placed || !overlay) return null;
  if (!known) side.current = { session, placement: placed.placement };
  const frame = overlay.getBoundingClientRect();
  const style: CSSProperties = placed.placement === 'bottom'
    ? { left: placed.left - frame.left, top: placed.y - frame.top }
    : { left: placed.left - frame.left, bottom: frame.bottom - placed.y };

  const model = slashMenuModel(s);
  let index = 0;
  const row = (item: SlashItem) => {
    const i = index++;
    const active = i === s.active;
    return <div
      key={`${item.id}-${i}`}
      className="nb-menu-item"
      role="option"
      aria-selected={active}
      data-active={active ? '' : undefined}
      data-item={item.id}
      onClick={() => runSlashItem(view, item)}
    >
      <span className="nb-menu-icon"><SlashMenuIcon icon={item.icon} /></span>
      <span className="nb-menu-text">{item.label}{model.filtered && item.group === 'turn' && <span style={TURN_SUFFIX}> · 전환</span>}</span>
      {item.hint && <span className="nb-menu-hint">{shortcutText(item.hint)}</span>}
    </div>;
  };

  return <div
    key={session}
    ref={card}
    className="nb-slash-menu"
    role="dialog"
    aria-label="블록 삽입 메뉴"
    data-placement={placed.placement === 'top' ? 'top-start' : 'bottom-start'}
    style={style}
    onMouseDown={event => event.preventDefault()} // keep the caret and focus in the text
  >
    {model.items.length > 0 && <div ref={scroller} className="nb-menu-scroll" role="listbox">
      {model.sections.map((section, n) => <Fragment key={section.id}>
        {n > 0 && <div className="nb-menu-sep" role="separator" />}
        <div className="nb-menu-group" role="group" aria-label={section.label} style={model.filtered ? FILTERED_GROUP : undefined}>
          <div className="nb-menu-label" style={model.filtered ? FILTERED_LABEL : undefined}>{section.label}</div>
          {section.items.map(row)}
        </div>
      </Fragment>)}
    </div>}
    {/* No result: only this 40px footer stays (REA §3-3 결과 없음, t2d "메뉴 닫기 esc") */}
    <div className="nb-menu-footer" style={model.items.length ? undefined : { borderTop: 0 }}>
      <button type="button" className="nb-menu-item" onClick={() => closeSlashMenu(view)}>
        <span className="nb-menu-text">메뉴 닫기</span>
        <span className="nb-menu-hint">esc</span>
      </button>
    </div>
  </div>;
}
