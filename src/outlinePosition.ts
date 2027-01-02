import { inBackTab } from './notion/ui/PinnedHead';
import { locateBlock } from './readingPosition';

/** The first row in view: how far it is below the panel's top, and below the heading 2 rows kept there. */
export type OutlinePosition = { keys: string[]; index: number; offset: number; below: number };

const rowsOf = (panel: HTMLElement) => Array.from(panel.querySelectorAll<HTMLElement>('nav button'));
const key = (row: HTMLElement) => row.textContent ?? '';

/** Where the kept heading 2 rows end, and which rows they are. */
function stack(panel: HTMLElement, rows: HTMLElement[]) {
  const edge = panel.getBoundingClientRect().top, kept = new Set<HTMLElement>();
  let line = edge;
  for (const row of rows) {
    if (!row.classList.contains('outline-pin')) continue;
    const { top, bottom } = row.getBoundingClientRect();
    if (top - edge <= parseFloat(row.style.top) + .5) { kept.add(row); line = Math.max(line, bottom); }
  }
  return { edge, line, kept };
}

/** Call before the rows change. Null: nothing to keep (at the top, no rows, or a tab that is not laid out). */
export function captureOutline(panel: HTMLElement | null): OutlinePosition | null {
  if (!panel || inBackTab(panel) || panel.scrollTop <= 0) return null;
  const rows = rowsOf(panel), { edge, line, kept } = stack(panel, rows);
  const index = rows.findIndex(row => !kept.has(row) && row.getBoundingClientRect().bottom > line);
  if (index < 0) return null;
  const { top } = rows[index].getBoundingClientRect();
  return { keys: rows.map(key), index, offset: top - edge, below: top - line };
}

/** Puts that row, or its nearest surviving neighbor, back where it was. */
export function restoreOutline(panel: HTMLElement, { keys, index, offset, below }: OutlinePosition) {
  const rows = rowsOf(panel), row = rows[locateBlock(keys, rows.map(key), index)];
  if (!row) return;
  panel.scrollTop = 0; // a kept row tells its own place only while nothing is kept
  panel.scrollTop = row.getBoundingClientRect().top - panel.getBoundingClientRect().top - offset;
  // Headings 2 added above it make the kept rows taller: do not leave the row behind them. Those after it make way as it comes down.
  const covered = below - (row.getBoundingClientRect().top - stack(panel, rows.slice(0, rows.indexOf(row))).line);
  if (covered > 0) panel.scrollTop -= covered;
}
