import { headHeight } from './notion/ui/PinnedHead';

// The draft's up and down buttons move by screenful, not by sentence: changes that fit on one screen are one stop.
const MARK = '.ai-change';
const CLOSED = ".nb-content[data-open='false']";

export type ReviewStop = { index: number; total: number }; // 1-based

/** Room kept above the change a jump lands on. */
const headroom = (height: number) => Math.min(96, height * 0.15);
/** Changes this far from a stop's first change are still comfortably on the same screen. */
const reach = (height: number) => height - headroom(height) - Math.min(48, height * 0.1);

/** First change of every stop, from the document top. `tops` are in document order. */
export function reviewStops(tops: number[], height: number): number[] {
  const starts: number[] = [];
  let limit = -Infinity;
  tops.forEach((top, index) => {
    if (top <= limit) return;
    starts.push(index);
    limit = top + Math.max(0, reach(height));
  });
  return starts;
}

/** Toggle lines that hide `mark`, outermost first. */
function closedToggles(mark: Element, scroll: Element): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let block = mark.closest('.nb-children')?.parentElement; block && scroll.contains(block); block = block.parentElement?.closest('.nb-children')?.parentElement) {
    const line = block.querySelector<HTMLElement>(`:scope > ${CLOSED}`);
    if (line) found.unshift(line);
  }
  return found;
}

/**
 * Scroll to the next (1) or previous (-1) screen that has changes, wrapping at either end. A change already on screen
 * counts as seen; one inside a closed toggle does not, and its toggle is opened (view state only: not saved, not an
 * undo step). Returns the stop now shown, or null when the draft has no marked change.
 */
export function showReviewStop(scroll: HTMLElement, direction: 1 | -1): ReviewStop | null {
  const measure = () => {
    const origin = scroll.getBoundingClientRect().top - scroll.scrollTop;
    return Array.from(scroll.querySelectorAll<HTMLElement>(MARK)).filter(mark => !mark.closest('.nb-overlay')).map(mark => { // not the pinned copy of a table header
      const closed = closedToggles(mark, scroll);
      return { closed, top: (closed[0] ?? mark).getBoundingClientRect().top - origin };
    });
  };
  // The fixed title and metadata cover the top: the screen starts below them.
  const head = headHeight(scroll.querySelector<HTMLElement>('.nb-editor'));
  const height = scroll.clientHeight - head, view = scroll.scrollTop + head;
  const atEnd = view + height >= scroll.scrollHeight - 1;
  const bottom = atEnd ? Infinity : view + headroom(height) + reach(height);
  let marks = measure();
  if (!marks.length) return null;
  const stops = () => reviewStops(marks.map(mark => mark.top), height);
  const open = (items: typeof marks) => {
    const lines = new Set(items.flatMap(({ closed }) => closed));
    for (const line of lines) line.querySelector<HTMLElement>(':scope > .nb-marker')?.click();
    if (!lines.size) return false;
    const hidden = () => marks.reduce((sum, { closed }) => sum + closed.length, 0), before = hidden();
    marks = measure();
    return hidden() < before; // false when nothing opened, so the search below always ends
  };

  let target: number;
  if (direction > 0) {
    target = Math.max(0, marks.findIndex(({ top, closed }) => top > bottom || (closed.length > 0 && top >= view)));
    // Open every toggle on the coming screen, so nothing there is passed over unseen.
    const until = marks[target].top + reach(height);
    open(marks.slice(target).filter(({ top }) => top <= until));
  } else {
    // The stop holding the last change not yet seen: above this screen, or on it but inside a closed toggle.
    // Opening its toggles can split it, so look again until none is closed.
    const unseen = marks.map(({ top, closed }) => top < view || (closed.length > 0 && top <= bottom)).lastIndexOf(true);
    const last = unseen < 0 ? marks.length - 1 : unseen;
    do target = stops().filter(start => start <= last).at(-1)!;
    while (open(marks.slice(target, last + 1)));
  }

  const { top } = marks[target];
  if (top < view || top > bottom) scroll.scrollTo({ top: Math.max(0, top - headroom(height) - head), behavior: 'instant' });
  const starts = stops();
  return { index: starts.filter(start => start <= target).length, total: starts.length };
}
