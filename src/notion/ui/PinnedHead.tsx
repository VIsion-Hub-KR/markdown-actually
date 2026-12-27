import { useEffect, useRef } from 'react';
import type { NotionBridge } from '../editor/bridge';

// The page title and the "메타데이터" table stay at the top while the document scrolls (#118).
// Both stay where they are in the page (`position: sticky`, editor.css), so nothing moves when they start to stick. This
// component measures them and tells the CSS and the other code how much of the scroll area they cover (`--nb-pin`),
// and draws the plate behind them that hides the text passing under.

/** Room above the title once it sticks. */
export const HEAD_TOP = 16;
/** A head that covers more than this share of the scroll area scrolls away as before. */
const MOST = 0.5;
/** An open metadata table shows this share of the scroll area and scrolls inside itself. */
const ROWS = 0.3, ROW = 31; // one-line row in editor.css
/** Ends in the middle of a row, so it is clear that more follow. */
const rowsHeight = (area: number) => Math.max(2, Math.floor(area * ROWS / ROW)) * ROW + 16;

/** Nearest box that scrolls the page up and down. */
export function scrollArea(frame: HTMLElement): HTMLElement | null {
  for (let up = frame.parentElement; up; up = up.parentElement) if (/(auto|scroll)/.test(getComputedStyle(up).overflowY)) return up;
  return null;
}

/** Height at the top of the scroll area covered by the fixed title and metadata (0 = they are not fixed). */
export const headHeight = (frame: HTMLElement | null | undefined) => parseFloat(frame?.style.getPropertyValue('--nb-pin') ?? '') || 0;

/** The metadata block, only when it is the first block of the page. */
const metadataOf = (page: Element) => { const first = page.querySelector(':scope > .nb-block'); return first?.querySelector(':scope > .nb-props') ? first as HTMLElement : null; };

export function PinnedHead({ bridge }: { bridge: NotionBridge | null }) {
  const plate = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = bridge?.frame(), page = bridge?.view?.dom, title = frame?.querySelector<HTMLElement>(':scope > .nb-page-title');
    const area = frame && scrollArea(frame);
    if (!bridge || !frame || !page || !title || !area) return;

    const set = (name: string, value: number | null) => {
      const text = value === null ? '' : `${value}px`;
      if (frame.style.getPropertyValue(name) !== text) { if (text) frame.style.setProperty(name, text); else frame.style.removeProperty(name); }
    };
    /** Text passes under the head only once it has reached its place. */
    const stick = () => frame.toggleAttribute('data-head-stuck', headHeight(frame) > 0 && !!plate.current
      && area.scrollTop > 0 && plate.current.getBoundingClientRect().top <= area.getBoundingClientRect().top + area.clientTop + 0.5);
    const measure = () => {
      if (!area.clientHeight) return; // not laid out
      set('--nb-pin-rows', rowsHeight(area.clientHeight));
      const metadata = metadataOf(page), gap = parseFloat(getComputedStyle(page).paddingTop) || 0;
      const under = HEAD_TOP + title.getBoundingClientRect().height + gap; // where the metadata sticks
      const height = metadata ? under + metadata.getBoundingClientRect().height : under - gap / 2;
      const fixed = height <= area.clientHeight * MOST;
      set('--nb-pin-under', fixed ? under : null);
      set('--nb-pin', fixed ? height : null);
      frame.toggleAttribute('data-head-fixed', fixed);
      stick();
    };

    area.addEventListener('scroll', stick, { passive: true });
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure); // window, side panels, metadata opened or closed
    for (const element of [area, title, page]) sizes?.observe(element);
    const stop = bridge.subscribe(event => { if (event === 'update') measure(); }); // metadata added, moved or removed
    measure();
    return () => { stop(); sizes?.disconnect(); area.removeEventListener('scroll', stick); };
  }, [bridge]);
  // A press on the plate must not take the caret away.
  return <div className="nb-head-plate" aria-hidden="true" onMouseDown={event => event.preventDefault()}><div ref={plate} /></div>;
}
