import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureOutline, restoreOutline } from './outlinePosition';

const ROW = 36, LABEL = 60, EDGE = 100;
/** jsdom has no layout: 36px rows under a 60px label, and heading 2 rows (`## …`) that stick one under another. */
function panelOf(names: string[]) {
  const panel = document.createElement('aside'), nav = document.createElement('nav');
  panel.append(nav); document.body.append(panel);
  let scroll = 0;
  Object.defineProperty(panel, 'scrollTop', { get: () => scroll, set: value => { scroll = Math.max(0, value); } });
  panel.getBoundingClientRect = () => new DOMRect(0, EDGE, 200, 400);
  const show = (list: string[]) => {
    let pins = 0;
    nav.replaceChildren(...list.map((name, index) => {
      const row = document.createElement('button'), pin = name.startsWith('## ');
      row.textContent = name;
      if (pin) { row.className = 'outline-pin'; row.style.top = `${pins++ * ROW}px`; }
      row.getBoundingClientRect = () => new DOMRect(0, EDGE + Math.max(LABEL + index * ROW - scroll, pin ? parseInt(row.style.top) : -Infinity), 200, ROW);
      return row;
    }));
  };
  show(names);
  return { panel, show, top: (name: string) => Array.from(nav.children).find(row => row.textContent === name)!.getBoundingClientRect().top - EDGE };
}
const chapter = (n: number) => [`## ${n}장`, ...Array.from({ length: 5 }, (_, index) => `${n}-${index + 1}`)];
const book = [1, 2, 3, 4, 5, 6, 7, 8].flatMap(chapter);
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe('outline position', () => {
  it('moves the row down by exactly the one kept row a new chapter above adds, also right before the next chapter', () => {
    for (const [name, kept] of [['4-3', 4], ['4-5', 4]] as const) {
      const { panel, show, top } = panelOf(book);
      panel.scrollTop = LABEL + book.indexOf(name) * ROW - kept * ROW + 10; // 10px of it behind the kept rows
      expect(top(name)).toBe(kept * ROW - 10);
      const saved = captureOutline(panel)!;
      expect(saved.keys[saved.index]).toBe(name);
      show([...chapter(0), ...book]); restoreOutline(panel, saved);
      expect(top(name)).toBe((kept + 1) * ROW - 10);
    }
  });

  it('keeps the row in its place when a chapter above is removed', () => {
    const { panel, show, top } = panelOf(book);
    panel.scrollTop = 700;
    const saved = captureOutline(panel)!, name = saved.keys[saved.index], before = top(name);
    show(book.slice(6)); restoreOutline(panel, saved);
    expect(top(name)).toBe(before);
  });

  it('goes to the nearest heading left when the one in view is gone, and stays put when none is', () => {
    const { panel, show, top } = panelOf(book);
    panel.scrollTop = 700;
    const saved = captureOutline(panel)!, name = saved.keys[saved.index], before = top(name);
    const next = saved.keys[saved.index + 1];
    show(book.filter(item => item !== name)); restoreOutline(panel, saved);
    expect(top(next)).toBe(before);
    panel.scrollTop = 300;
    show(['다른 글']); restoreOutline(panel, saved);
    expect(panel.scrollTop).toBe(300);
  });

  it('keeps nothing at the top, without rows, or in a tab behind another one, which it does not measure', () => {
    const { panel, show } = panelOf(book);
    expect(captureOutline(panel)).toBeNull();
    expect(captureOutline(null)).toBeNull();
    panel.scrollTop = 700;
    const back = document.createElement('div'); back.className = 'tab-page inactive';
    document.body.append(back); back.append(panel);
    const measured = vi.spyOn(panel, 'getBoundingClientRect');
    expect(captureOutline(panel)).toBeNull();
    expect(measured).not.toHaveBeenCalled();
    document.body.append(panel);
    show([]);
    expect(captureOutline(panel)).toBeNull();
  });
});
