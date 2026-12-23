import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import type { EditorView } from '@milkdown/kit/prose/view';
import type { NotionBridge } from '../editor/bridge';
import { shortcutText } from '../../platform';
import type { Box, Point, Viewport } from './inline';

// Small helpers shared by the toolbar, link popover, color menu, icon picker, equation editor and `:` menu.

export const isMac = typeof navigator !== 'undefined' && /Mac|iP(?:hone|[oa]d)/.test(navigator.platform);
/** ⌘ on macOS, Ctrl elsewhere (and in jsdom). */
export const modKey = (event: KeyboardEvent | ReactKeyboardEvent) => (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);

/**
 * Window size, with x narrowed to the editor's visible area. `.nb-overlay` lives inside the app's scroll area, which cuts
 * off anything past its left/right edge (recent-file sidebar, outline). `inside` = an element in `.nb-editor` (the overlay
 * or the doc); the search starts at its parent. No clipping parent or no layout (jsdom) → the window.
 */
export function viewport(inside?: Element | null): Viewport {
  const room = { width: window.innerWidth, height: window.innerHeight };
  for (let el = inside?.parentElement; el && el !== document.body; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowX;
    if (!overflow || overflow === 'visible') continue;
    if (el.clientWidth <= 0) break;
    const left = el.getBoundingClientRect().left + el.clientLeft;
    return { ...room, left: Math.max(0, left), width: Math.min(room.width, left + el.clientWidth) };
  }
  return room;
}
export const boxOf = (element: Element): Box => element.getBoundingClientRect();

/** Viewport point → `left`/`top` style inside `.nb-overlay` (its children are absolutely positioned). */
export function toOverlay(bridge: NotionBridge, point: Point): { left: number; top: number } {
  const origin = bridge.overlay()?.getBoundingClientRect();
  const round = (value: number) => Math.round(value * 100) / 100;
  return { left: round(point.left - (origin?.left ?? 0)), top: round(point.top - (origin?.top ?? 0)) };
}

/** Viewport box of the document range from..to (caret = zero width), or null without layout. */
export function rangeBox(view: EditorView, from: number, to: number): Box | null {
  try {
    const a = view.coordsAtPos(from, 1), b = to > from ? view.coordsAtPos(to, -1) : a;
    return { left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) };
  } catch { return null; }
}

/** Tooltip 6px above a button, centered: name + shortcut lines (부록6C §2-2, `.nb-tooltip`). */
export function Tooltip({ bridge, anchor, title, sub }: { bridge: NotionBridge; anchor: Box; title: string; sub?: string }) {
  const { left, top } = toOverlay(bridge, { left: (anchor.left + anchor.right) / 2, top: anchor.top - 6 });
  return <div className="nb-tooltip" role="tooltip" style={{ left, top, transform: 'translate(-50%, -100%)' }}>
    {title}{sub ? <span className="nb-tooltip-sub">{shortcutText(sub)}</span> : null}
  </div>;
}

/** Hover tooltip state: shows `delay` ms after the pointer enters a button (부록6C §2-2: 165~230ms). */
export function useHoverTip(delay = 170) {
  const [tip, setTip] = useState<{ anchor: Box; title: string; sub?: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const bind = (title: string, sub?: string) => ({
    onMouseEnter: (event: ReactMouseEvent<HTMLElement>) => {
      const target = event.currentTarget;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setTip({ anchor: boxOf(target), title, sub }), delay);
    },
    onMouseLeave: () => { clearTimeout(timer.current); setTip(null); },
  });
  const hide = () => { clearTimeout(timer.current); setTip(null); };
  return { tip, bind, hide };
}

/** Close on a mouse press outside `ref` (and outside the `keep` elements). */
export function useOutsidePress(ref: RefObject<HTMLElement | null>, onPress: () => void, keep: () => Array<Element | null | undefined> = () => []) {
  const latest = useRef({ onPress, keep });
  latest.current = { onPress, keep };
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target || ref.current?.contains(target) || latest.current.keep().some(element => element?.contains(target))) return;
      latest.current.onPress();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => document.removeEventListener('mousedown', onDown, true);
  }, [ref]);
}

/** Keep the editor's focus and text selection when a menu button is pressed. */
export const keepFocus = (event: ReactMouseEvent) => event.preventDefault();

/** True while a draft is under review: the app then uses ⌘D to move between changes, and 복제 is ⌘⇧D. */
export const ReviewContext = createContext(false);
/** A menu row's shortcut as it works right now, written for this platform. */
export function MenuHint({ keys }: { keys: string }) {
  const review = useContext(ReviewContext);
  return <span className="nb-menu-hint">{shortcutText(review && keys === '⌘D' ? '⌘⇧D' : keys)}</span>;
}
