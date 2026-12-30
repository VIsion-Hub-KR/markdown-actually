import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotionEditor } from '../NotionEditor';
import { FindBar } from '../../components/FindBar';
import { findDocumentRanges } from '../../find';
import { showReviewStop } from '../../reviewNav';

// jsdom has no layout: every row is 40px high and 100px wide per cell, the first table starts 50px down the page.
const ROW = 40, START = 50, HEIGHT = 300;
const MARKDOWN = `| 번호 | 이름 |\n|---|---|\n${Array.from({ length: 9 }, (_, i) => `| ${i + 1} | 값 ${i + 1} |`).join('\n')}\n\n끝`;
const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;

let scroll: HTMLElement, root: Root;
const original = Element.prototype.getBoundingClientRect;
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  scroll = document.createElement('main');
  scroll.style.overflowY = 'auto';
  Object.defineProperty(scroll, 'clientHeight', { value: HEIGHT, configurable: true });
  document.body.append(scroll);
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const top = START - scroll.scrollTop, table = this.closest('table');
    if (this instanceof HTMLTableElement) return rect(14, top, 100 * this.rows[0].cells.length, ROW * this.rows.length);
    if (this instanceof HTMLTableRowElement) return rect(14, top + ROW * this.rowIndex, 200, ROW);
    if (this instanceof HTMLTableCellElement) return rect(14 + 100 * this.cellIndex, top + ROW * (this.parentElement as HTMLTableRowElement).rowIndex, 100, ROW);
    return table ? rect(14, top, 100, 20) : this === scroll ? rect(0, 0, 720, HEIGHT) : rect(0, -scroll.scrollTop, 720, 1000);
  };
  root = createRoot(scroll);
});
afterEach(async () => {
  await act(async () => root.unmount());
  Element.prototype.getBoundingClientRect = original;
  scroll.remove();
});

const open = (source = MARKDOWN, props: Partial<Parameters<typeof NotionEditor>[0]> = {}) => act(async () => {
  root.render(<NotionEditor source={source} editable={false} onChange={vi.fn()} onError={message => { throw new Error(message); }} {...props} />);
});
const scrollTo = (top: number) => act(async () => { scroll.scrollTop = top; scroll.dispatchEvent(new Event('scroll')); });
const pinned = () => scroll.querySelector<HTMLElement>('.nb-overlay > .nb-sticky-table');

describe('pinned header row of a long table (#90)', () => {
  it('shows only while the header has left the top and rows remain on screen', async () => {
    await open();
    expect(pinned()).toBeNull();
    await scrollTo(START); // the real header is still whole
    expect(pinned()).toBeNull();
    await scrollTo(START + 1);
    expect(pinned()!.textContent).toBe('번호이름');
    await scrollTo(START + ROW * 10 - 1); // the last row's last pixel
    expect(pinned()).not.toBeNull();
    await scrollTo(START + ROW * 10);
    expect(pinned()).toBeNull();
    await scrollTo(200);
    await scrollTo(0);
    expect(pinned()).toBeNull();
  });

  it('does not measure the tables of a tab behind another one, which would lay the whole hidden document out', async () => {
    await open();
    await scrollTo(START + 1);
    scroll.className = 'tab-page inactive';
    const measured = vi.spyOn(HTMLTableElement.prototype, 'getBoundingClientRect');
    await scrollTo(START + 2);
    await act(async () => { window.dispatchEvent(new Event('resize')); await new Promise(resolve => requestAnimationFrame(resolve)); });
    expect(measured).not.toHaveBeenCalled();
    scroll.className = 'tab-page';
    await scrollTo(START + 3);
    expect(measured).toHaveBeenCalled();
    measured.mockRestore();
  });

  it('spans the whole table, so the last row pushes it out, and keeps the measured column widths', async () => {
    await open();
    await scrollTo(200);
    expect(pinned()!.style.top).toBe(`${START}px`);
    expect(pinned()!.style.height).toBe(`${ROW * 10}px`);
    expect(Array.from(pinned()!.querySelectorAll<HTMLElement>('td, th'), cell => cell.style.width)).toEqual(['100px', '100px']);
  });

  it('leaves out a table without a header row, a one-row table and a header taller than half the screen', async () => {
    const cells = (row: number) => `<tr>\n<td>\n${row}\n</td>\n</tr>`;
    await open(`<table header-row="false">\n${[1, 2, 3, 4, 5].map(cells).join('\n')}\n</table>`);
    expect(scroll.querySelectorAll('.ProseMirror tr')).toHaveLength(5);
    await scrollTo(100);
    expect(pinned()).toBeNull();
    await act(async () => root.render(null));
    await open(`<table header-row="true">\n${cells(1)}\n</table>`);
    await scrollTo(START + 10);
    expect(pinned()).toBeNull();
    await act(async () => root.render(null));
    Object.defineProperty(scroll, 'clientHeight', { value: ROW, configurable: true });
    await open();
    await scrollTo(200);
    expect(pinned()).toBeNull();
  });

  it('is not document text: search, draft changes and saving ignore it', async () => {
    const onChange = vi.fn();
    await open(MARKDOWN, { editable: true, reviewBase: MARKDOWN.replace('이름', '별명'), onChange });
    await scrollTo(200);
    expect(pinned()!.getAttribute('aria-hidden')).toBe('true');
    expect(pinned()!.querySelector('.ai-change')).not.toBeNull(); // drawn like the real header
    expect(findDocumentRanges(scroll, '번호')).toHaveLength(1);
    scroll.scrollTo = vi.fn() as never;
    expect(showReviewStop(scroll, 1)!.total).toBe(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not make an open search jump back to its match', async () => {
    await open();
    scroll.id = 'document-scroll';
    const jump = scroll.scrollTo = vi.fn() as never as ReturnType<typeof vi.fn>;
    Range.prototype.getBoundingClientRect = () => rect(0, 0, 10, 10);
    const bar = document.createElement('div'), barRoot = createRoot(bar);
    await act(async () => barRoot.render(<FindBar open documentKey={1} onClose={() => {}} />));
    const field = bar.querySelector('input')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '값 3'); field.dispatchEvent(new Event('input', { bubbles: true })); });
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); });
    await settle();
    expect(jump).toHaveBeenCalled();
    jump.mockClear();
    await scrollTo(200);
    await settle();
    expect(pinned()).not.toBeNull();
    expect(jump).not.toHaveBeenCalled();
    await act(async () => barRoot.unmount());
    delete (Range.prototype as Partial<Range>).getBoundingClientRect;
  });

  it('is removed with the editor', async () => {
    await open();
    await scrollTo(200);
    await act(async () => root.render(null));
    expect(pinned()).toBeNull();
  });
});
