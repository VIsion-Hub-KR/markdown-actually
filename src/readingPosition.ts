import { diffArrays } from 'diff';
import { headHeight } from './notion/ui/PinnedHead';

type Anchor = { keys: string[]; index: number; offset: number };
export type ReadingPosition = { top: number; anchor?: Anchor };

function blocks(area: HTMLElement) {
  // Generated block ids don't survive a reparse. Exclude folded descendants and sticky copies.
  return Array.from(area.querySelectorAll<HTMLElement>('.ProseMirror .nb-block > .nb-content'))
    .filter(node => node.getBoundingClientRect().height > 0);
}

function key(node: HTMLElement) {
  return node.dataset.src || node.textContent?.trim() || '';
}

export function capturePosition(area: HTMLElement | null): ReadingPosition {
  const source = area?.querySelector('.source-editor');
  const top = (source ?? area)?.scrollTop ?? 0;
  if (!area || source || top <= 0) return { top };
  const origin = area.getBoundingClientRect().top;
  const line = origin + headHeight(area.querySelector<HTMLElement>('.nb-editor'));
  const nodes = blocks(area);
  const index = nodes.findIndex(node => node.getBoundingClientRect().bottom > line && key(node));
  if (index < 0) return { top };
  return { top, anchor: { keys: nodes.map(key), index, offset: nodes[index].getBoundingClientRect().top - origin } };
}

// Align repeated paragraphs in document order. For a deleted block prefer the next
// surviving neighbor on ties. Bound diff work when a large file was rewritten.
export function locateBlock(before: string[], after: string[], index: number): number {
  const first = after.indexOf(before[index]);
  if (first >= 0 && first === after.lastIndexOf(before[index])) return first;
  const parts = diffArrays(before, after, { maxEditLength: 256 });
  let best = -1, distance = Infinity;
  function consider(i: number, j: number) {
    if (before[i] && Math.abs(i - index) <= distance) {
      best = j;
      distance = Math.abs(i - index);
    }
  }
  if (!parts) {
    const positions = new Map(after.map((value, j) => [value, j]));
    before.forEach((value, i) => {
      const j = positions.get(value);
      if (j !== undefined) consider(i, j);
    });
  } else {
    let old = 0, next = 0;
    for (const part of parts) {
      if (!part.added && !part.removed) {
        for (let k = 0; k < part.value.length; k++) consider(old + k, next + k);
      }
      if (!part.added) old += part.value.length;
      if (!part.removed) next += part.value.length;
    }
  }
  return best;
}

export function restorePosition(area: HTMLElement, { top, anchor }: ReadingPosition) {
  const source = area.querySelector<HTMLElement>('.source-editor');
  const scroll = source ?? area;
  const nodes = anchor && !source ? blocks(area) : [];
  const target = anchor && nodes[locateBlock(anchor.keys, nodes.map(key), anchor.index)];
  const align = () => {
    const rect = target?.getBoundingClientRect();
    const desired = rect?.height && anchor
      ? area.scrollTop + rect.top - area.getBoundingClientRect().top - anchor.offset
      : top;
    const behavior = scroll.style.scrollBehavior;
    scroll.style.scrollBehavior = 'auto';
    scroll.scrollTop = desired;
    scroll.style.scrollBehavior = behavior;
  };
  align();
  const page = area.querySelector('.nb-editor');
  if (!target || !page || typeof ResizeObserver === 'undefined') return;
  // A local image may not even have a src at editor-ready time. Follow layout
  // changes until the reader takes control, the tab is replaced or it unmounts.
  const observer = new ResizeObserver(align);
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'beforeinput'];
  const stop = () => {
    observer.disconnect();
    for (const event of events) window.removeEventListener(event, stop, true);
  };
  observer.observe(page);
  for (const event of events) window.addEventListener(event, stop, { capture: true, passive: true });
  return stop;
}
