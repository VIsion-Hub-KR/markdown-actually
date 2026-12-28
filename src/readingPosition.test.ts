import { afterEach, expect, it, vi } from 'vitest';
import { capturePosition, locateBlock, restorePosition } from './readingPosition';

afterEach(() => { vi.unstubAllGlobals(); });

it('tracks the right occurrence after inserting text before repeated paragraphs', () => {
  const before = ['first', 'same', 'second', 'same', 'last'];
  expect(locateBlock(before, ['intro', ...before], 3)).toBe(4);
  expect(locateBlock(before, ['last', 'first', 'second'], 4)).toBe(0);
});

it('uses the closest surviving paragraph, preferring the following one on ties', () => {
  const before = ['a', 'b', 'c', 'd', 'e'];
  expect(locateBlock(before, ['a', 'b', 'd', 'e'], 2)).toBe(2);
  expect(locateBlock(before, ['a', 'b', 'e'], 2)).toBe(1);
  expect(locateBlock(before, ['new'], 2)).toBe(-1);
  expect(locateBlock(before, [...Array(500).fill('extra'), 'b', 'e'], 2)).toBe(500);
});

it('keeps a partially visible block through late image layout and yields to the reader', () => {
  const area = document.createElement('main');
  area.innerHTML = '<div class="nb-editor"><div class="ProseMirror"><div class="nb-block"><div class="nb-content">text</div></div></div></div>';
  const node = area.querySelector<HTMLElement>('.nb-content')!;
  let y = 300;
  node.getBoundingClientRect = () => new DOMRect(0, y - area.scrollTop, 200, 48);
  let resize!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(fn: () => void) { resize = fn; }
    observe() {}
    disconnect = disconnect;
  });
  area.scrollTop = 310;
  const saved = capturePosition(area);
  area.scrollTop = 0;
  y += 120;
  const stop = restorePosition(area, saved);
  expect(area.scrollTop).toBe(430);
  y += 55;
  resize();
  expect(area.scrollTop).toBe(485);
  window.dispatchEvent(new WheelEvent('wheel'));
  expect(disconnect).toHaveBeenCalledOnce();
  stop?.();
});

it('preserves the source field scroll separately and keeps a new document at the top', () => {
  const area = document.createElement('main');
  const field = document.createElement('textarea');
  field.className = 'source-editor';
  area.append(field);
  field.scrollTop = 540;
  const saved = capturePosition(area);
  field.scrollTop = 0;
  restorePosition(area, saved);
  expect(field.scrollTop).toBe(540);
  restorePosition(area, { top: 0 });
  expect(field.scrollTop).toBe(0);
});
