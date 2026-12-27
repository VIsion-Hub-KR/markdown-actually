import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FindBar } from '../../components/FindBar';
import { NotionEditor } from '../NotionEditor';
import { showReviewStop } from '../../reviewNav';
import { BAR, headHeight } from './PinnedHead';

// jsdom has no layout: the page starts 52px above the title, which is 39px high; 16px below it the metadata is 54px high; every other block is 40px.
const TITLE = 39, META = 54, TOP = 52, GAP = 16, HEIGHT = 600, PANEL = 120;
const TITLE_GONE = TOP + TITLE - BAR, META_GONE = TITLE_GONE + GAP + META; // scrolled this far, they are under the line
const FRONT = '---\ntitle: 안내\nstatus: draft\n---\n\n';
const BODY = '## 제목\n\n본문\n\n| 번호 | 이름 |\n|---|---|\n| 1 | 가 |\n| 2 | 나 |\n';
const rect = (top: number, height: number) => ({ left: 0, top, width: 720, height, right: 720, bottom: top + height, x: 0, y: top, toJSON() {} }) as DOMRect;

let scroll: HTMLElement, root: Root, height = HEIGHT, titleHeight = TITLE;
const original = Element.prototype.getBoundingClientRect;
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  height = HEIGHT; titleHeight = TITLE;
  scroll = document.createElement('main');
  scroll.id = 'document-scroll';
  scroll.style.overflowY = 'auto';
  Object.defineProperty(scroll, 'clientHeight', { get: () => height, configurable: true });
  document.body.append(scroll);
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this === scroll) return rect(0, height);
    if (this.matches('.nb-page-title')) return rect(TOP - scroll.scrollTop, titleHeight);
    if (this.matches('.nb-head-bar > div')) return rect(Math.max(0, TOP - scroll.scrollTop), BAR + (this.querySelector('.nb-props-rows') ? PANEL : 0));
    if (this.matches('.nb-block') && this.querySelector(':scope > .nb-props')) return rect(TOP + titleHeight + GAP - scroll.scrollTop, META);
    if (this.matches('.nb-doc > .nb-block')) return rect(150 + 40 * Array.from(this.parentElement!.children).indexOf(this) - scroll.scrollTop, 40);
    return rect(0, 0);
  };
  root = createRoot(scroll);
});
afterEach(async () => {
  await act(async () => root.unmount());
  Element.prototype.getBoundingClientRect = original;
  scroll.remove();
});

const open = (source: string, title: string | undefined = '안내') => act(async () => {
  root.render(<NotionEditor title={title} source={source} editable={false} onChange={vi.fn()} onError={message => { throw new Error(message); }} />);
});
const scrollTo = (top: number) => act(async () => { scroll.scrollTop = top; scroll.dispatchEvent(new Event('scroll')); });
const frame = () => scroll.querySelector<HTMLElement>('.nb-editor')!;
const has = (name: string) => frame().hasAttribute(name);
const bar = () => frame().querySelector<HTMLElement>('.nb-head-bar > div')!;
const metaButton = () => bar().querySelector<HTMLButtonElement>('.nb-head-meta');

describe('one line with the title and the metadata, fixed while the document scrolls (#118, #126)', () => {
  it('shows the line only once the large title has gone under it', async () => {
    await open(FRONT + BODY);
    expect(headHeight(frame())).toBe(BAR);
    expect(has('data-head-stuck')).toBe(false);
    await scrollTo(TITLE_GONE - 1);
    expect(has('data-head-stuck')).toBe(false);
    await scrollTo(TITLE_GONE);
    expect(has('data-head-stuck')).toBe(true);
    expect(bar().querySelector('.nb-head-title')!.textContent).toBe('안내');
    await scrollTo(0);
    expect(has('data-head-stuck')).toBe(false);
  });

  it('waits for a long title to pass', async () => {
    titleHeight = 3 * TITLE;
    await open(FRONT + BODY);
    await scrollTo(TITLE_GONE);
    expect(has('data-head-stuck')).toBe(false);
    await scrollTo(TITLE_GONE + 2 * TITLE);
    expect(has('data-head-stuck')).toBe(true);
  });

  it('stays hidden with its page: a tab behind the one on screen must not cover it (#122)', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/notion/styles/editor.css', 'utf8').split('\n').filter(line => line.includes('.nb-head-bar')).join('\n'); // vitest empties CSS imports
    document.head.append(style);
    try {
      await open(FRONT + BODY);
      const shown = () => {
        let at: Element = bar();
        while (getComputedStyle(at).visibility === 'inherit') at = at.parentElement!; // jsdom does not resolve the keyword
        return getComputedStyle(at).visibility;
      };
      expect(shown()).toBe('hidden');
      await scrollTo(TITLE_GONE);
      expect(shown()).toBe('visible');
      scroll.style.visibility = 'hidden'; // `.tab-page.inactive`
      expect(shown()).toBe('hidden');
    } finally { style.remove(); }
  });

  it('has no metadata button without metadata, and no line without a title', async () => {
    await open(BODY);
    await scrollTo(400);
    expect(has('data-head-stuck')).toBe(true);
    expect(metaButton()).toBeNull();
    await act(async () => root.render(null));
    await act(async () => { root.render(<NotionEditor source={FRONT + BODY} editable={false} onChange={vi.fn()} onError={vi.fn()} />); });
    expect(headHeight(frame())).toBe(0);
    expect(bar()).toBeNull();
  });

  it('offers the metadata once its own table has passed, and opens it under the line', async () => {
    await open(FRONT + BODY);
    await scrollTo(META_GONE - 1);
    expect(metaButton()).toBeNull();
    await scrollTo(META_GONE);
    expect(metaButton()!.textContent).toBe('메타데이터2');
    expect(metaButton()!.getAttribute('aria-expanded')).toBe('false');
    await act(async () => metaButton()!.click());
    expect(metaButton()!.getAttribute('aria-expanded')).toBe('true');
    expect(Array.from(bar().querySelectorAll('.nb-props-key')).map(key => key.textContent)).toEqual(['title', 'status']);
    expect(headHeight(frame())).toBe(BAR + PANEL); // jumps, table headers and the caret keep clear of it
    await scrollTo(META_GONE + 200);
    expect(headHeight(frame())).toBe(BAR + PANEL); // stays open while reading
    await act(async () => { bar().querySelector('.nb-props-rows')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(headHeight(frame())).toBe(BAR);
  });

  it('closes the opened metadata when the table in the page is back on screen', async () => {
    await open(FRONT + BODY);
    await scrollTo(META_GONE);
    await act(async () => metaButton()!.click());
    await scrollTo(0);
    expect(headHeight(frame())).toBe(BAR);
    await scrollTo(META_GONE);
    expect(metaButton()!.getAttribute('aria-expanded')).toBe('false');
  });

  it('leaves the metadata table in the page as it was', async () => {
    await open(FRONT + BODY);
    const own = () => frame().querySelector<HTMLElement>('.ProseMirror .nb-props')!.dataset.open, before = own();
    await scrollTo(META_GONE);
    await act(async () => metaButton()!.click());
    expect(own()).toBe(before);
    expect(frame().querySelector('.ProseMirror .nb-head-bar')).toBeNull();
  });

  it('a press on the title goes to the top; while editing it also puts the caret in the title', async () => {
    const moved = scroll.scrollTo = vi.fn() as never;
    await open(FRONT + BODY);
    await scrollTo(300);
    await act(async () => bar().querySelector<HTMLButtonElement>('.nb-head-title')!.click());
    expect(moved).toHaveBeenCalledWith(expect.objectContaining({ top: 0 }));
    await act(async () => { root.render(<NotionEditor key="edit" title="안내" source={FRONT + BODY} onRename={async text => text} onChange={vi.fn()} onError={vi.fn()} />); });
    await scrollTo(300);
    await act(async () => bar().querySelector<HTMLButtonElement>('.nb-head-title')!.click());
    expect(document.activeElement).toBe(frame().querySelector('.nb-page-title textarea'));
  });

  it('a draft change under the fixed line counts as not on screen, and the jump lands below the line', async () => {
    await open(FRONT + BODY);
    const change = frame().querySelector('.nb-doc > .nb-block:last-child')!; // 150 + 40 * index down the page
    const mark = document.createElement('span'); mark.className = 'ai-change'; mark.getBoundingClientRect = () => change.getBoundingClientRect();
    frame().append(mark);
    Object.defineProperty(scroll, 'scrollHeight', { value: 5000, configurable: true });
    const at = change.getBoundingClientRect().top + scroll.scrollTop;
    const moved = vi.fn(); scroll.scrollTo = moved as never;
    await scrollTo(at - 20); // on the screen, but behind the line
    expect(showReviewStop(scroll, -1)).toEqual({ index: 1, total: 1 });
    expect(moved).toHaveBeenCalledTimes(1);
    expect(at - moved.mock.calls[0][0].top).toBeGreaterThan(headHeight(frame()));
    moved.mockClear();
    await scrollTo(at - 200); // below the line
    expect(showReviewStop(scroll, -1)).toEqual({ index: 1, total: 1 });
    expect(moved).not.toHaveBeenCalled();
  });

  it('a search match in the metadata scrolls to it, because the table scrolls with the page', async () => {
    await open(FRONT + BODY);
    await scrollTo(300);
    const moved = scroll.scrollTo = vi.fn() as never;
    const bar = document.createElement('div'); document.body.append(bar);
    const find = createRoot(bar);
    const range = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = () => rect(80, 20);
    try {
      await act(async () => find.render(<FindBar open documentKey={1 as never} onClose={vi.fn()} />));
      const input = bar.querySelector('input')!;
      const type = (value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await type('draft');
      expect(bar.textContent).toContain('1 / 1'); // the line's copy is not document text
      expect(moved).toHaveBeenCalled();
    } finally {
      await act(async () => find.unmount());
      bar.remove();
      Range.prototype.getBoundingClientRect = range;
    }
  });
});
