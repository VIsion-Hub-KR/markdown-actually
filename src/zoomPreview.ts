// Laying a long document out for a new scale takes WebKit some hundred milliseconds, once per step. While zoom keys keep
// coming, only the picture of the page is scaled (a CSS transform: no layout); the real scale follows once they stop.
let shown: { area: HTMLElement; body: HTMLElement; y: number; scale: number } | null = null;

const front = () => {
  const area = document.querySelector<HTMLElement>('.tab-page:not(.inactive) .document-scroll'), body = area?.querySelector<HTMLElement>(':scope > .notion-page');
  return area && body ? { area, body } : null;
};

/** About 10 µs an element: from here on, a step is felt. Documents in back tabs count, as their styles are read too. */
export const isHeavy = () => document.getElementsByTagName('*').length > 4000;

/** Shows the page in front at `scale` times its laid out size, holding the line at the top of its pane. */
export function previewZoom(scale: number): boolean {
  const page = front();
  if (!page) return false;
  if (shown?.body !== page.body) clearPreview();
  const { area, body } = page, pane = area.getBoundingClientRect(), old = shown ?? { y: 0, scale: 1 };
  const base = body.getBoundingClientRect().top - old.y, line = (pane.top - base - old.y) / old.scale;
  // The column is centred in its pane, and the side lists next to the pane grow with the scale as well.
  const x = body.offsetWidth / 2 * (1 - scale) + (pane.left - (window.innerWidth - pane.right)) / 2 * (scale - 1), y = pane.top - base - line * scale;
  area.style.overflowX = 'hidden'; // no sideways scroll bar for the picture
  body.style.transformOrigin = '0 0';
  body.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  shown = { area, body, y, scale };
  return true;
}

export function clearPreview() {
  if (!shown) return;
  shown.area.style.overflowX = shown.body.style.transform = shown.body.style.transformOrigin = '';
  shown = null;
}

/** Remembers a line near the top of the pane, below what is pinned there; the function it gives puts that line back after the layout for `ratio` times the scale. */
export function readingPlace(ratio: number): (() => void) | null {
  const page = front();
  if (!page) return null;
  const { area } = page, pane = area.getBoundingClientRect();
  if (!area.scrollTop) return () => {};
  for (const below of [96, 120, 144, 72, 48, 24, 8]) {
    // Only the text itself: copies of table headers and pinned lines lie over it.
    const block = document.elementsFromPoint(pane.left + pane.width / 2, pane.top + below).map(element => element.closest('.nb-doc .nb-block, .nb-doc tr')).find(element => element && area.contains(element));
    if (!block) continue;
    const { top, height } = block.getBoundingClientRect(), part = height ? (pane.top + below - top) / height : 0;
    return () => {
      if (!block.isConnected) return;
      const now = block.getBoundingClientRect();
      area.scrollBy({ top: now.top + now.height * part - (area.getBoundingClientRect().top + below / ratio), behavior: 'instant' });
    };
  }
  return null;
}
