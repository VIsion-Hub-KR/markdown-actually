import { readFileSync } from 'node:fs';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FindBar } from '../../components/FindBar';
import { NotionEditor } from '../NotionEditor';
import { showReviewStop } from '../../reviewNav';
import { headHeight } from './PinnedHead';

// jsdom has no layout: the title is 39px high, the metadata 54px, every other block 40px; the page starts 36px above the title's place.
const TITLE = 39, META = 54, REST = 36, HEIGHT = 600;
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
    if (this.matches('.nb-page-title')) return rect(Math.max(16, 16 + REST - scroll.scrollTop), titleHeight);
    if (this.matches('.nb-head-plate > div')) return rect(Math.max(0, REST - scroll.scrollTop), headHeight(this.closest<HTMLElement>('.nb-editor')));
    if (this.matches('.nb-block') && this.querySelector(':scope > .nb-props')) return rect(Math.max(16 + TITLE, 16 + TITLE + REST - scroll.scrollTop), META);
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

describe('title and metadata fixed at the top (#118)', () => {
  it('covers the title and the metadata, and hides passing text only once they stick', async () => {
    await open(FRONT + BODY);
    expect(has('data-head-fixed')).toBe(true);
    expect(headHeight(frame())).toBe(16 + TITLE + META);
    expect(has('data-head-stuck')).toBe(false);
    await scrollTo(REST - 1);
    expect(has('data-head-stuck')).toBe(false);
    await scrollTo(REST);
    expect(has('data-head-stuck')).toBe(true);
    await scrollTo(0);
    expect(has('data-head-stuck')).toBe(false);
  });

  it('stays hidden with its page: a tab behind the one on screen must not cover it (#122)', async () => {
    const style = document.createElement('style');
    style.textContent = readFileSync('src/notion/styles/editor.css', 'utf8').split('\n').filter(line => line.includes('.nb-head-plate')).join('\n'); // vitest empties CSS imports
    document.head.append(style);
    try {
      await open(FRONT + BODY);
      const shown = () => {
        let at: Element = frame().querySelector('.nb-head-plate > div')!;
        while (getComputedStyle(at).visibility === 'inherit') at = at.parentElement!; // jsdom does not resolve the keyword
        return getComputedStyle(at).visibility;
      };
      expect(shown()).toBe('hidden');
      await scrollTo(REST);
      expect(shown()).toBe('visible');
      scroll.style.visibility = 'hidden'; // `.tab-page.inactive`
      expect(shown()).toBe('hidden');
    } finally { style.remove(); }
  });

  it('fixes the title alone when there is no metadata, and nothing without a title', async () => {
    await open(BODY);
    expect(headHeight(frame())).toBe(16 + TITLE);
    await act(async () => root.render(null));
    await act(async () => { root.render(<NotionEditor source={FRONT + BODY} editable={false} onChange={vi.fn()} onError={vi.fn()} />); });
    expect(headHeight(frame())).toBe(0);
    expect(frame().querySelector('.nb-head-plate')).toBeNull();
  });

  it('scrolls away as before when it would cover more than half of a low window', async () => {
    height = 200;
    await open(FRONT + BODY);
    await scrollTo(100);
    expect(has('data-head-fixed')).toBe(false);
    expect(has('data-head-stuck')).toBe(false);
    expect(headHeight(frame())).toBe(0);
  });

  it('is display only: the document keeps its text and the plate is not part of it', async () => {
    await open(FRONT + BODY);
    await scrollTo(100);
    expect(frame().querySelector('.ProseMirror .nb-head-plate')).toBeNull();
    expect(frame().querySelector('.nb-head-plate')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('a draft change under the fixed head counts as not on screen, and the jump lands below the head', async () => {
    await open(FRONT + BODY);
    const change = frame().querySelector('.nb-doc > .nb-block:last-child')!; // 150 + 40 * index down the page
    const mark = document.createElement('span'); mark.className = 'ai-change'; mark.getBoundingClientRect = () => change.getBoundingClientRect();
    frame().append(mark);
    Object.defineProperty(scroll, 'scrollHeight', { value: 5000, configurable: true });
    const at = change.getBoundingClientRect().top + scroll.scrollTop;
    const moved = vi.fn(); scroll.scrollTo = moved as never;
    await scrollTo(at - 50); // on the screen, but behind the title
    expect(showReviewStop(scroll, -1)).toEqual({ index: 1, total: 1 });
    expect(moved).toHaveBeenCalledTimes(1);
    expect(at - moved.mock.calls[0][0].top).toBeGreaterThan(headHeight(frame()));
    moved.mockClear();
    await scrollTo(at - 200); // below the title
    expect(showReviewStop(scroll, -1)).toEqual({ index: 1, total: 1 });
    expect(moved).not.toHaveBeenCalled();
  });

  it('a search match in the fixed metadata does not move the document', async () => {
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
      expect(bar.textContent).toContain('1');
      expect(moved).not.toHaveBeenCalled();
      await type('본문');
      expect(moved).toHaveBeenCalled();
    } finally {
      await act(async () => find.unmount());
      bar.remove();
      Range.prototype.getBoundingClientRect = range;
    }
  });
});
