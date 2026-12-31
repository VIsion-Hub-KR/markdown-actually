import { afterEach, describe, expect, it } from 'vitest';
import { clearPreview, isHeavy, previewZoom, readingPlace } from './zoomPreview';

const box = (element: Element, read: () => Partial<DOMRect>) => { element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON() {}, ...read() }) as DOMRect; };
function page() {
  document.body.innerHTML = '<div class="tab-page inactive"><main class="document-scroll"><div class="notion-page"></div></main></div><div class="tab-page"><main class="document-scroll"><div class="notion-page"><div class="nb-doc"><p class="nb-block">글</p></div><div class="nb-overlay"><p class="nb-block">고정한 머리글</p></div></div></main></div>';
  const area = document.querySelector<HTMLElement>('.tab-page:not(.inactive) .document-scroll')!, body = area.firstElementChild as HTMLElement;
  return { area, body, block: body.querySelector<HTMLElement>('.nb-doc .nb-block')!, pinned: body.querySelector<HTMLElement>('.nb-overlay .nb-block')! };
}
afterEach(() => { clearPreview(); document.body.innerHTML = ''; });

describe('zoom preview', () => {
  it('calls only a window with many elements heavy', () => {
    page();
    expect(isHeavy()).toBe(false);
    document.body.append(...Array.from({ length: 4000 }, () => document.createElement('i')));
    expect(isHeavy()).toBe(true);
  });

  it('scales the page in front about the top of what is read, also after a scroll between two steps', () => {
    const { area, body } = page();
    let top = -900, shift = 0, scale = 1; // the page is scrolled down by 1000 px under a pane that starts at 100 px
    box(area, () => ({ left: 200, top: 100, width: 800, right: 1000 }));
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
    Object.defineProperty(body, 'offsetWidth', { value: 800 });
    const read = () => { const [, x, y, s] = /translate\((.+)px, (.+)px\) scale\((.+)\)/.exec(body.style.transform)!; shift = Number(y); scale = Number(s); return { x: Number(x), y: shift, s: scale }; };
    box(body, () => ({ top: top + shift }));
    expect(previewZoom(1.1)).toBe(true);
    const first = read();
    expect(first.s).toBe(1.1);
    expect(top + first.y + 1000 * 1.1).toBeCloseTo(100); // the line at the pane's top stays there
    expect(first.x).toBeCloseTo(400 * -0.1 + 200 * 0.1 / 2); // the column grows about its middle, which a wider side list moves
    top -= 110; // scrolled on by 110 px: 100 px of the document
    previewZoom(1.2);
    expect(top + read().y + 1100 * 1.2).toBeCloseTo(100);
    expect(document.querySelector<HTMLElement>('.inactive .notion-page')!.style.transform).toBe('');
    clearPreview();
    expect(body.style.transform).toBe('');
  });

  it('has nothing to scale without a document page', () => {
    document.body.innerHTML = '<div class="tab-page"><main class="document-scroll"><div class="source-wrapper"></div></main></div>';
    expect(previewZoom(1.1)).toBe(false);
  });

  it('puts the line that was read back at the same place of the screen', () => {
    const { area, block, pinned } = page();
    let rect = { top: 60, height: 200 };
    box(area, () => ({ left: 0, top: 100, width: 800 }));
    box(block, () => rect);
    document.elementsFromPoint = () => [pinned, block, area]; // a copy of a table's header lies over the text
    area.scrollTop = 500;
    let moved = 0;
    area.scrollBy = ((options: ScrollToOptions) => { moved = options.top!; }) as typeof area.scrollBy;
    const restore = readingPlace(1.25)!;
    rect = { top: 400, height: 300 }; // laid out again: elsewhere, and taller
    restore();
    const point = 196; // 96 px under the pane's top, below pinned lines: 68% of the block
    expect(400 + 300 * ((point - 60) / 200) - moved).toBeCloseTo(100 + 96 / 1.25);
    moved = 0; area.scrollTop = 0;
    readingPlace(1.25)!();
    expect(moved).toBe(0); // the top of the document stays its top
  });
});
