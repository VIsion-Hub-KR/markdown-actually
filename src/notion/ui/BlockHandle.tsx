import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { blockAt, childRefs, parentBlock, typeOf } from '../commands/structure';
import type { NotionBridge } from '../editor/bridge';
import { isWindows, shortcutText } from '../../platform';
import { handleOrigin, handleTop, inHandleZone, passedDragThreshold, toBox, type Box, type HandleAnchor } from './drag/geometry';
import { inBackTab } from './PinnedHead';

// Block handle: + (add below / ⌥ above) and ⋮⋮ (click = block menu, drag = move). REA 본문 §3-1, 추가측정 §3-8 H-1~H-8,
// 검수3 H1~H4·D1, 검수4 b08 (move = fade in at the new place, leave = gone next frame), 검증 V1 #5·#6, V3 B11·B12.
// No comment button: the right 30% of a block shows nothing (H-2, app has no comments).

/** Whose handle shows for the block at `pos`: a callout's first line shows the callout's (H-6); columns have none. */
export function handleOwner(doc: PMNode, pos: number): { pos: number; quoteChild: boolean } | null {
  const ref = blockAt(doc, pos);
  if (!ref || typeOf(ref) === 'column') return null;
  let owner = ref;
  const parent = parentBlock(doc, ref);
  if (parent && typeOf(parent) === 'callout' && childRefs(parent)[0]?.pos === ref.pos) owner = parent;
  const outer = parentBlock(doc, owner);
  return { pos: owner.pos, quoteChild: !!outer && typeOf(outer) === 'quote' }; // H-5: quote children −47
}

const LINE_TYPES = new Set(['paragraph', 'heading', 'bulleted', 'numbered', 'todo', 'toggle', 'quote']);

/** Vertical anchor from the laid-out block (see geometry.handleTop). */
function anchorOf(dom: HTMLElement, type: string): HandleAnchor {
  const rect = dom.getBoundingClientRect();
  if (type === 'callout') return { kind: 'top', top: rect.top + 8 }; // box top: editor.css callout ::before inset 8 (H-6)
  if (type === 'divider') return { kind: 'center', blockTop: rect.top, blockHeight: rect.height }; // 부록6D D9
  const content = dom.firstElementChild as HTMLElement | null;
  if (!content) return { kind: 'top', top: rect.top };
  if (!LINE_TYPES.has(type)) return { kind: 'top', top: content.getBoundingClientRect().top }; // code, equation, image, table, toc, raw: box top (inference)
  // The text line: `.nb-text` next to a marker (lists, to-do, toggles), else the content box itself.
  const line = content.querySelector<HTMLElement>(':scope > .nb-text') ?? content;
  const style = getComputedStyle(line);
  const lineHeight = parseFloat(style.lineHeight);
  return { kind: 'line', lineTop: line.getBoundingClientRect().top + (parseFloat(style.paddingTop) || 0) + (parseFloat(style.borderTopWidth) || 0), lineHeight: Number.isFinite(lineHeight) ? lineHeight : 24 };
}

type Target = { pos: number; left: number; top: number };
type Tip = 'drag' | 'plus';
const TIP_DELAY = 350; // 검수4: 318~371ms, V3 B11: between 300 and 450ms (H-8)
const MODIFIERS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'CapsLock']);

export function BlockHandle({ bridge, frozen, onMenu, onDragStart, onPlus }: {
  bridge: NotionBridge;
  /** Menu open or a drag running: keep the handle where it is. */
  frozen: boolean;
  /** ⋮⋮ released before 7px: open the block menu (the ⋮⋮ button rectangle is the anchor). */
  onMenu: (pos: number, handle: Box) => void;
  /** ⋮⋮ moved 7px: start dragging (`grab` = press point). */
  onDragStart: (pos: number, grab: { x: number; y: number }) => void;
  /** + click; `focused` = the editor had focus at press time (V3 B12). */
  onPlus: (pos: number, above: boolean, focused: boolean) => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [tip, setTip] = useState<{ kind: Tip; anchor: Box } | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const typing = useRef(false);
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  const shownPos = useRef<number | null>(null);
  const tipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const press = useRef<{ x: number; y: number; pos: number; dragging: boolean } | null>(null);
  const focusedAtPress = useRef(false);

  const hideTip = () => { clearTimeout(tipTimer.current); setTip(null); };

  const compute = useCallback(() => {
    if (frozenRef.current) return;
    const view = bridge.view, at = pointer.current;
    const hide = () => setTarget(null);
    if (!view || !view.editable || !at || typing.current) return hide();
    const hit = bridge.blockAtPoint(at.x, at.y);
    if (!hit) return hide();
    // Zone: the block under the mouse, left of 70% of its width (H-1); left edge = the page's handle (검수4 b08).
    if (!inHandleZone(at.x, hit.dom.getBoundingClientRect(), view.dom.getBoundingClientRect().left)) return hide();
    const owner = handleOwner(view.state.doc, hit.pos);
    const dom = owner && bridge.blockAt(owner.pos)?.dom;
    if (!owner || !dom) return hide();
    const origin = handleOrigin(dom.getBoundingClientRect().left, handleTop(anchorOf(dom, typeOf(blockAt(view.state.doc, owner.pos)!))), owner.quoteChild);
    setTarget(prev => (prev && prev.pos === owner.pos && prev.left === origin.left && prev.top === origin.top ? prev : { pos: owner.pos, ...origin }));
  }, [bridge]);

  useEffect(() => {
    const frame = bridge.frame(), view = bridge.view;
    if (!frame || !view) return;
    let raf = 0;
    const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; compute(); }); }; // next frame (검수3 H4: hide ≈17ms)
    const onMove = (event: MouseEvent) => { pointer.current = { x: event.clientX, y: event.clientY }; typing.current = false; schedule(); };
    const onLeave = () => { pointer.current = null; schedule(); };
    // Typing hides the handle until the mouse moves again.
    const onKey = (event: KeyboardEvent) => { if (MODIFIERS.has(event.key) || frozenRef.current) return; typing.current = true; setTarget(null); };
    frame.addEventListener('mousemove', onMove);
    frame.addEventListener('mouseleave', onLeave);
    view.dom.addEventListener('keydown', onKey);
    const onLayout = () => { if (!inBackTab(frame)) schedule(); };
    window.addEventListener('scroll', onLayout, true);
    window.addEventListener('resize', onLayout);
    const stop = bridge.subscribe(schedule);
    return () => {
      cancelAnimationFrame(raf);
      frame.removeEventListener('mousemove', onMove);
      frame.removeEventListener('mouseleave', onLeave);
      view.dom.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onLayout, true);
      window.removeEventListener('resize', onLayout);
      stop();
    };
  }, [bridge, compute]);
  useEffect(() => { if (!frozen) compute(); }, [frozen, compute]);
  useEffect(() => () => clearTimeout(tipTimer.current), []);

  // Appear: opacity 0 → 1 over 0.2s ease-out at the new place, no slide (검수3 H4, 검수4 jump); hide: removed at once.
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!target || !row) { shownPos.current = null; hideTip(); return; }
    if (shownPos.current !== target.pos) {
      row.setAttribute('data-visible', 'false');
      void row.offsetWidth; // commit the hidden state so the fade restarts
      row.removeAttribute('data-visible');
      shownPos.current = target.pos;
      hideTip();
    }
  }, [target]);

  // Tooltip above the button, centred, 6px gap (position inferred from the toolbar tooltips, 부록6C §2-2).
  useLayoutEffect(() => {
    const el = tipRef.current, overlay = bridge.overlay();
    if (!el || !tip || !overlay) return;
    const o = overlay.getBoundingClientRect();
    el.style.left = `${tip.anchor.left + tip.anchor.width / 2 - el.offsetWidth / 2 - o.left}px`;
    el.style.top = `${tip.anchor.top - 6 - el.offsetHeight - o.top}px`;
  }, [tip, bridge]);

  const showTip = (kind: Tip, button: HTMLElement) => {
    clearTimeout(tipTimer.current);
    tipTimer.current = setTimeout(() => setTip({ kind, anchor: toBox(button.getBoundingClientRect()) }), TIP_DELAY);
  };

  if (!target) return null;
  const origin = bridge.overlay()?.getBoundingClientRect();
  return <>
    <div ref={rowRef} className="nb-handle" style={origin ? { left: target.left - origin.left, top: target.top - origin.top } : undefined}>
      <button
        type="button"
        className="nb-handle-plus"
        aria-label={`블록을 아래에 추가하려면 클릭하고 위에 추가하려면 ${isWindows() ? 'Alt' : 'Option'} + 클릭하세요.`}
        onMouseEnter={event => showTip('plus', event.currentTarget)}
        onMouseLeave={hideTip}
        onMouseDown={event => { event.preventDefault(); focusedAtPress.current = !!bridge.view?.hasFocus(); hideTip(); }}
        onClick={event => onPlus(target.pos, event.altKey, focusedAtPress.current)}
      />
      <button
        type="button"
        className="nb-handle-drag"
        aria-label="드래그하여 이동하고 클릭하여 메뉴를 여세요"
        onMouseEnter={event => showTip('drag', event.currentTarget)}
        onMouseLeave={hideTip}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault();
          hideTip();
          event.currentTarget.setPointerCapture?.(event.pointerId);
          press.current = { x: event.clientX, y: event.clientY, pos: target.pos, dragging: false };
        }}
        onPointerMove={event => {
          const p = press.current;
          if (!p || p.dragging || !passedDragThreshold(event.clientX - p.x, event.clientY - p.y)) return;
          p.dragging = true; // 7px: drag, not a click (검수3 D1)
          onDragStart(p.pos, { x: p.x, y: p.y });
        }}
        onPointerUp={event => {
          const p = press.current;
          press.current = null;
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          if (p && !p.dragging) onMenu(p.pos, toBox(event.currentTarget.getBoundingClientRect()));
        }}
        onPointerCancel={() => { press.current = null; }}
      />
    </div>
    {tip && <div ref={tipRef} className="nb-tooltip" role="tooltip">
      {tip.kind === 'drag'
        ? <><div>드래그해서 <span className="nb-tooltip-sub" style={{ display: 'inline' }}>옮기기</span></div><div>클릭하거나 <span className="nb-tooltip-key">{shortcutText('⌘/')}</span><span className="nb-tooltip-sub" style={{ display: 'inline' }}>로 메뉴 열기</span></div></>
        : <><div>클릭해서 <span className="nb-tooltip-sub" style={{ display: 'inline' }}>아래에 추가</span></div><div>{isWindows() ? 'Alt-클릭해서' : '옵션-클릭해서'} <span className="nb-tooltip-sub" style={{ display: 'inline' }}>위에 추가</span></div></>}
    </div>}
  </>;
}
