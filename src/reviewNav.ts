// "다음 수정" in a draft moves by screenful, not by sentence: changes that fit on one screen are one stop.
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
 * Scroll to the next screen that has changes, wrapping to the first. A change already on screen counts as seen;
 * one inside a closed toggle does not, and its toggle is opened (view state only: not saved, not an undo step).
 * Returns the stop now shown, or null when the draft has no marked change.
 */
export function showNextReviewStop(scroll: HTMLElement): ReviewStop | null {
  const measure = () => {
    const origin = scroll.getBoundingClientRect().top - scroll.scrollTop;
    return Array.from(scroll.querySelectorAll<HTMLElement>(MARK), mark => {
      const closed = closedToggles(mark, scroll);
      return { closed, top: (closed[0] ?? mark).getBoundingClientRect().top - origin };
    });
  };
  const height = scroll.clientHeight, view = scroll.scrollTop;
  const atEnd = view + height >= scroll.scrollHeight - 1;
  const bottom = atEnd ? Infinity : view + headroom(height) + reach(height);
  let marks = measure();
  if (!marks.length) return null;
  const next = Math.max(0, marks.findIndex(({ top, closed }) => top > bottom || (closed.length > 0 && top >= view)));

  // Open every toggle on the coming screen, so nothing there is passed over unseen.
  const until = marks[next].top + reach(height);
  const lines = new Set(marks.slice(next).filter(({ top }) => top <= until).flatMap(({ closed }) => closed));
  for (const line of lines) line.querySelector<HTMLElement>(':scope > .nb-marker')?.click();
  if (lines.size) marks = measure();

  const { top } = marks[next];
  if (top < view || top > bottom) scroll.scrollTo({ top: Math.max(0, top - headroom(height)), behavior: 'instant' });
  const starts = reviewStops(marks.map(mark => mark.top), height);
  return { index: starts.filter(start => start <= next).length, total: starts.length };
}
