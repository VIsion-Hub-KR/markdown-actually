import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { NotionBridge } from '../editor/bridge';
import { hoverTip } from '../../components/HoverTip';

// The large title and the "메타데이터" table scroll with the page. Once they have passed, one line with a small title and a
// metadata button stays at the top instead (#118, #126). The line is outside the document: never saved, copied or found by
// search. It tells the CSS and the other code how much of the scroll area it covers (`--nb-pin`).

/** Height of the line. */
export const BAR = 36;
/** The metadata opened under the line shows at most this share of the scroll area and scrolls inside itself. */
const ROWS = 0.4, ROW = 31; // one-line row in editor.css
/** Ends in the middle of a row, so it is clear that more follow. */
const rowsHeight = (area: number) => Math.max(2, Math.floor(area * ROWS / ROW)) * ROW + 16;

/** Nearest box that scrolls the page up and down. */
export function scrollArea(frame: HTMLElement): HTMLElement | null {
  for (let up = frame.parentElement; up; up = up.parentElement) if (/(auto|scroll)/.test(getComputedStyle(up).overflowY)) return up;
  return null;
}

/** True for a page in a tab behind another one. Measuring it would lay the whole hidden document out. */
export const inBackTab = (frame: Element | null | undefined) => !!frame?.closest('.tab-page.inactive');

/** Height at the top of the scroll area covered by the fixed line, with the metadata opened under it (0 = no line). */
export const headHeight = (frame: HTMLElement | null | undefined) => parseFloat(frame?.style.getPropertyValue('--nb-pin') ?? '') || 0;

/** The metadata block, only when it is the first block of the page. */
const metadataOf = (page: Element) => { const first = page.querySelector(':scope > .nb-block'); return first?.querySelector(':scope > .nb-props') ? first as HTMLElement : null; };

export function PinnedHead({ bridge, title }: { bridge: NotionBridge | null; title: string }) {
  const box = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null), toggle = useRef<HTMLButtonElement>(null);
  const [count, setCount] = useState<string | null>(null); // null = no metadata, or its table is still on screen
  const [open, setOpen] = useState(false);

  /** The rows as they are in the page now. */
  const fill = useCallback(() => {
    const rows = bridge?.view && metadataOf(bridge.view.dom)?.querySelector('.nb-props-rows')?.cloneNode(true);
    if (panel.current && rows) panel.current.replaceChildren(rows);
  }, [bridge]);
  const cover = useCallback(() => {
    const frame = bridge?.frame();
    if (!frame || !box.current || !scrollArea(frame)?.clientHeight) return; // not laid out
    frame.style.setProperty('--nb-pin', `${panel.current ? box.current.getBoundingClientRect().height : BAR}px`);
  }, [bridge]);
  useLayoutEffect(() => { fill(); cover(); }, [open, fill, cover]);

  useEffect(() => {
    const frame = bridge?.frame(), page = bridge?.view?.dom, large = frame?.querySelector<HTMLElement>(':scope > .nb-page-title');
    const area = frame && scrollArea(frame);
    if (!bridge || !frame || !page || !large || !area) return;

    const place = () => {
      if (!area.clientHeight) return; // not laid out
      const line = area.getBoundingClientRect().top + area.clientTop + BAR;
      const passed = (element: Element) => area.scrollTop > 0 && element.getBoundingClientRect().bottom <= line;
      frame.toggleAttribute('data-head-stuck', passed(large));
      const metadata = metadataOf(page), gone = metadata && passed(metadata);
      setCount(gone ? metadata.querySelector('.nb-props-count')?.textContent ?? '' : null);
      if (!gone) setOpen(false);
    };
    const measure = () => {
      if (area.clientHeight) frame.style.setProperty('--nb-pin-rows', `${rowsHeight(area.clientHeight)}px`);
      cover();
      place();
    };

    area.addEventListener('scroll', place, { passive: true });
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure); // window, side panels, metadata opened or closed
    for (const element of [area, large, page]) sizes?.observe(element);
    const stop = bridge.subscribe(event => { if (event === 'update') { fill(); measure(); } }); // metadata added, changed or removed
    measure();
    return () => { stop(); sizes?.disconnect(); area.removeEventListener('scroll', place); };
  }, [bridge, fill, cover]);

  const field = () => bridge?.frame()?.querySelector<HTMLTextAreaElement>(':scope > .nb-page-title textarea');
  const toTitle = () => {
    const frame = bridge?.frame();
    if (frame) scrollArea(frame)?.scrollTo({ top: 0, behavior: 'instant' });
    field()?.focus({ preventScroll: true });
  };
  return <div className="nb-head-bar"><div ref={box} onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault(); event.stopPropagation(); setOpen(false); toggle.current?.focus({ preventScroll: true });
  }}>
    {/* A press on the line must not take the caret away. */}
    <div className="nb-head-line" onMouseDown={event => event.preventDefault()}>
      <button type="button" className="nb-head-title" onClick={toTitle} {...hoverTip('맨 위 제목으로 이동')}>{title}</button>
      {count !== null && <button ref={toggle} type="button" className="nb-props-toggle nb-head-meta" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <span className="nb-props-arrow" aria-hidden="true" />메타데이터<span className="nb-props-count">{count}</span>
      </button>}
    </div>
    {open && <div ref={panel} className="nb-head-props" tabIndex={-1} />}
  </div></div>;
}
