import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { DocumentHeading } from '../notion/editor/headingAnchors';
import { slideTo } from '../slide';
import { hoverTip } from './HoverTip';

/** Heading 2 rows stay at the top of the panel as it scrolls, one under another. Same height as `.outline-pin` in styles.css. */
const PIN_HEIGHT = 36;
const MAX_PINS = 10;
/** Height always left for the scrolling rows, so a short window is not filled with kept headings. */
const LIST_ROOM = 160;

/** How many headings fit at the top of a panel this tall. */
const pinRows = (height: number) => height ? Math.max(1, Math.min(MAX_PINS, Math.floor((height - LIST_ROOM) / PIN_HEIGHT))) : MAX_PINS;

/** The rows of the outline panel. The panel around them (`.outline`) is what scrolls. */
export function OutlineList({ headings, onPick, folded, onFold }: { headings: DocumentHeading[]; onPick: (id: string) => void; folded: boolean; onFold: (folded: boolean) => void }) {
  const list = useRef<HTMLElement>(null);
  const [fitting, setRows] = useState(MAX_PINS);
  const rows = folded ? 1 : fitting;
  useLayoutEffect(() => {
    const panel = list.current?.parentElement;
    if (!panel) return;
    const measure = () => setRows(pinRows(panel.clientHeight));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  // How many headings have reached their place at the top. The fold button shows once there are two.
  const [kept, setKept] = useState(0);
  useLayoutEffect(() => {
    const panel = list.current?.parentElement;
    if (!panel) return;
    const count = () => {
      const edge = panel.getBoundingClientRect().top;
      const pins = Array.from(panel.querySelectorAll<HTMLElement>('.outline-pin'));
      setKept(pins.filter(pin => pin.getBoundingClientRect().top - edge <= parseFloat(pin.style.top) + .5).length);
    };
    count();
    panel.addEventListener('scroll', count, { passive: true });
    return () => panel.removeEventListener('scroll', count);
  }, [headings, rows]);

  // Levels read by size and weight: the document's top heading level is rank 0 (large, bold), then 1, then 2+.
  const topLevel = headings.reduce((top, heading) => Math.min(top, heading.level), 6);
  let pins = 0;
  const foldLabel = folded ? `쌓인 제목 ${kept - 1}개 펼치기` : '쌓인 제목 접기';
  return <>{kept > 1 && <div className="outline-fold"><button aria-label={foldLabel} aria-expanded={!folded} {...hoverTip(foldLabel)}
    onMouseDown={event => event.preventDefault()} onClick={() => onFold(!folded)}>{folded ? <>{kept - 1}<ChevronDown size={14} /></> : <ChevronUp size={14} />}</button></div>}<nav ref={list}>{headings.map(heading => {
    const rank = Math.min(heading.level - topLevel, 2);
    // Past the last row, each heading takes that row over from the one before, so the current one always shows.
    const top = heading.level === 2 ? Math.min(pins++, rows - 1) * PIN_HEIGHT : null;
    return <button key={heading.id} className={`outline-rank-${rank}${top === null ? '' : ' outline-pin'}`} style={{ paddingLeft: `${10 + rank * 14}px`, ...(top !== null && { top }) }}
      onMouseDown={event => event.preventDefault()}
      onClick={event => {
        onPick(heading.id);
        const panel = list.current?.parentElement, next = event.currentTarget.nextElementSibling;
        if (top === null || !panel || !next) return;
        // A kept heading's own rows may have scrolled away beneath it: bring them back under it.
        const hidden = panel.getBoundingClientRect().top + top + PIN_HEIGHT - next.getBoundingClientRect().top;
        const back = panel.scrollTop - hidden;
        if (hidden > 0) slideTo(panel, () => back);
      }}>{heading.text}</button>;
  })}</nav></>;
}
