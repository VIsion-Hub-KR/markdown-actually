import { useEffect } from 'react';
import type { NotionBridge } from '../editor/bridge';

// Header row of a long table, kept at the top of the scroll area while the table's rows pass under it (#90).
// The table's own box scrolls sideways (overflow-x), so `position: sticky` cannot work on the real row. A copy of the row is
// drawn in `.nb-overlay` instead, inside a track as tall as the table: the browser pins the copy while the table is on
// screen and pushes it out with the last row, without a script moving it on every scroll event.
// The copy is display only: outside the document (never saved, copied or found by search) and not editable.

type Pinned = { track: HTMLElement; page: HTMLElement; signature: string };

/** Nearest box that scrolls the page up and down. The table's own box is inside the editor, so it is never met here. */
function scrollArea(frame: HTMLElement): HTMLElement | null {
  for (let up = frame.parentElement; up; up = up.parentElement) if (/(auto|scroll)/.test(getComputedStyle(up).overflowY)) return up;
  return null;
}

/** Row `row` of `table` in shallow copies of its parents, so the same editor.css rules draw it. Cell sizes are fixed to the measured ones. */
function copyRow(content: HTMLElement, table: HTMLTableElement, row: HTMLTableRowElement): HTMLElement {
  const page = document.createElement('div');
  page.className = 'nb-doc';
  const copy = row.cloneNode(true) as HTMLTableRowElement;
  Array.from(copy.cells).forEach((cell, index) => {
    const { width, height } = row.cells[index].getBoundingClientRect();
    Object.assign(cell.style, { width: `${width}px`, minWidth: `${width}px`, maxWidth: `${width}px`, height: `${height}px` });
    cell.removeAttribute('data-focused');
  });
  copy.querySelectorAll('[id]').forEach(element => element.removeAttribute('id'));
  copy.querySelectorAll('[contenteditable]').forEach(element => element.removeAttribute('contenteditable'));
  let inner: HTMLElement = copy;
  for (let up = row.parentElement; up && up !== table; up = up.parentElement) { const shell = up.cloneNode(false) as HTMLElement; shell.append(inner); inner = shell; }
  const sheet = table.cloneNode(false) as HTMLElement, box = content.cloneNode(false) as HTMLElement, block = document.createElement('div');
  sheet.style.width = `${table.getBoundingClientRect().width}px`;
  block.className = 'nb-block';
  block.setAttribute('data-type', 'table');
  sheet.append(inner); box.append(sheet); block.append(box); page.append(block);
  return page;
}

export function StickyTableHeader({ bridge }: { bridge: NotionBridge | null }) {
  useEffect(() => {
    const frame = bridge?.frame(), overlay = bridge?.overlay();
    if (!bridge || !frame || !overlay) return;
    const area = scrollArea(frame);
    let pinned: Pinned | null = null, covered = 0, raf = 0;

    /** The caret's row must not stop under the copy when the arrow keys scroll up. 5 = ProseMirror's own margin. */
    const cover = (height: number) => {
      if (height === covered || !bridge.view) return;
      covered = height;
      bridge.view.setProps({ scrollThreshold: { top: height, right: 0, bottom: 0, left: 0 }, scrollMargin: { top: height + 5, right: 5, bottom: 5, left: 5 } });
    };
    const clear = () => { pinned?.track.remove(); pinned = null; cover(0); };

    const sync = () => {
      const view = bridge.view;
      if (!view) return;
      const top = area ? area.getBoundingClientRect().top + area.clientTop : 0;
      const height = area ? area.clientHeight : window.innerHeight;
      for (const table of view.dom.querySelectorAll<HTMLTableElement>('.nb-block[data-type="table"] > .nb-content[data-header-row="true"] > table')) {
        const box = table.getBoundingClientRect();
        if (box.top >= top || box.bottom <= top) continue;
        const row = table.rows[0], content = table.parentElement!;
        const rowHeight = row?.getBoundingClientRect().height ?? 0;
        // One row has nothing to pass under it; a header taller than half the screen would hide the rows it explains.
        if (table.rows.length < 2 || !rowHeight || rowHeight > height / 2) break;
        const signature = [content.cloneNode(false) as HTMLElement, row].map(element => element.outerHTML).join('') + Array.from(row.cells, cell => cell.getBoundingClientRect().width).join();
        if (pinned?.signature !== signature) {
          pinned?.track.remove();
          const track = document.createElement('div'), head = document.createElement('div'), page = copyRow(content, table, row);
          track.className = 'nb-sticky-table';
          track.setAttribute('aria-hidden', 'true');
          head.className = 'nb-sticky-table-head';
          head.append(page); track.append(head);
          track.addEventListener('mousedown', event => event.preventDefault()); // keep the caret and the selection
          overlay.prepend(track); // under the menus and table controls
          pinned = { track, page, signature };
        }
        const origin = overlay.getBoundingClientRect(), outer = content.getBoundingClientRect();
        Object.assign(pinned.track.style, {
          left: `${outer.left - origin.left}px`, top: `${box.top - origin.top}px`, width: `${content.clientWidth}px`, height: `${box.height}px`,
        });
        pinned.page.style.marginLeft = `${box.left - outer.left}px`; // follows the table's sideways scroll
        cover(Math.ceil(rowHeight));
        return;
      }
      clear();
    };
    const later = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; sync(); }); };

    window.addEventListener('scroll', sync, true); // the table's own sideways scroll too
    window.addEventListener('resize', later);
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later); // side panels, loaded images, toggles
    sizes?.observe(bridge.view!.dom);
    const stop = bridge.subscribe(event => { if (event === 'update') later(); });
    sync();
    return () => {
      stop();
      sizes?.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', later);
      pinned?.track.remove();
    };
  }, [bridge]);
  return null;
}
