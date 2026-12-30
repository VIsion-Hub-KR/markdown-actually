import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { TabSeed } from './tabs';

// Tabs: documents open as tabs, ⌘1–⌘9 and Ctrl+Tab move between them, and tabs move to other windows.
const mock = vi.hoisted(() => ({
  label: 'main',
  menu: undefined as undefined | ((event: { payload: string }) => void),
  open: undefined as undefined | ((paths: string[]) => void),
  close: undefined as undefined | ((quitting: boolean) => void),
  events: {} as Record<string, (payload: unknown) => void>,
  editorSnapshot: null as string | null,
  takePendingPaths: vi.fn(), openPath: vi.fn(), confirmClose: vi.fn(), cancelQuit: vi.fn(), newWindow: vi.fn(), focusOpenPath: vi.fn(), openPendingReview: vi.fn(),
  takeTabSeeds: vi.fn(), tabDragStart: vi.fn(), reportTabs: vi.fn(), saveDocument: vi.fn(), saveDocumentAs: vi.fn(), trashDocument: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, callback: typeof mock.menu) => { if (name === 'menu-action') mock.menu = callback; return () => {}; } }));
vi.mock('./notion/NotionEditor', () => ({
  NotionEditor: ({ source, editable, onChange, onSnapshotReady }: { source: string; editable?: boolean; onChange: (text: string) => void; onSnapshotReady?: (read: (() => string | null) | null) => void }) => {
    useEffect(() => { onSnapshotReady?.(() => mock.editorSnapshot); return () => onSnapshotReady?.(null); }, [onSnapshotReady]);
    return <div aria-label="문서 화면 테스트" data-source={source}>{editable !== false && <button aria-label="테스트 문장 입력" onClick={() => onChange(`${source}\n새 문장`)}>입력</button>}</div>;
  },
}));
vi.mock('./native', () => ({
  isNative: () => true, onFullscreen: async () => () => {},
  windowLabel: () => mock.label,
  onOpenPaths: async (callback: typeof mock.open) => { mock.open = callback; return () => {}; },
  onCloseRequested: async (callback: typeof mock.close) => { mock.close = callback; return () => {}; },
  onWindowEvent: async (name: string, callback: (payload: unknown) => void) => { mock.events[name] = callback; return () => {}; },
  takePendingPaths: mock.takePendingPaths, openPath: mock.openPath, pickAndOpen: vi.fn(), confirmClose: mock.confirmClose, cancelQuit: mock.cancelQuit,
  saveDocument: mock.saveDocument, saveDocumentAs: mock.saveDocumentAs, windowShortcut: vi.fn(), resolveLocalImage: async () => null, openExternal: vi.fn(),
  trashDocument: mock.trashDocument,
  setWindowTheme: async () => {}, setPageZoom: async () => {}, existingPaths: async (paths: string[]) => paths.map(() => true), onWindowFocus: async () => () => {},
  sharedSnapshot: async () => null, onSharedDocument: async () => () => {}, sharedDetach: async () => {},
  newWindow: mock.newWindow, focusOpenPath: mock.focusOpenPath, openPendingReview: mock.openPendingReview, takeTabSeeds: mock.takeTabSeeds, reportTabs: mock.reportTabs,
  tabDragStart: mock.tabDragStart,
}));

const doc = (name: string, content = `# ${name}\n`) => ({ path: `/docs/${name}.md`, name: `${name}.md`, content, revision: name });
let host: HTMLDivElement;
let root: Root;
beforeAll(async () => { await import('./notion/NotionEditor'); });
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  mock.label = 'main'; mock.menu = undefined; mock.open = undefined; mock.close = undefined; mock.events = {}; mock.editorSnapshot = null;
  mock.takePendingPaths.mockResolvedValue(['/docs/a.md']);
  mock.openPath.mockImplementation(async (path: string) => doc(path.replace(/^\/docs\/|\.md$/g, '')));
  mock.confirmClose.mockResolvedValue(undefined); mock.cancelQuit.mockResolvedValue(undefined); mock.newWindow.mockResolvedValue(undefined);
  mock.focusOpenPath.mockResolvedValue(false); mock.takeTabSeeds.mockResolvedValue([]); mock.reportTabs.mockResolvedValue(undefined);
  mock.tabDragStart.mockResolvedValue(undefined);
  mock.trashDocument.mockResolvedValue(undefined);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  window.requestAnimationFrame = callback => { callback(0); return 0; };
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const tabs = () => Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]'));
const names = () => tabs().map(tab => tab.querySelector('.tab-title')?.textContent);
const activeName = () => host.querySelector('[role="tab"][aria-selected="true"] .tab-title')?.textContent;
const page = () => host.querySelector<HTMLElement>('.tab-page:not(.inactive)')!;
const shown = () => page().querySelector('[aria-label="문서 화면 테스트"]')?.getAttribute('data-source');
const key = async (init: KeyboardEventInit) => { const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }); await act(async () => { window.dispatchEvent(event); }); return event; };
const menu = async (payload: string) => { await act(async () => { mock.menu?.({ payload }); }); };
const pointer = (target: Element, type: string, init: MouseEventInit) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, ...init }));
async function openAll(...paths: string[]) { await act(async () => { root.render(<App />); }); for (const path of paths) await act(async () => { mock.open?.([path]); }); }

describe('zoom with documents in back tabs', () => {
  const zoomText = (tab: Element) => tab.querySelector('[aria-label="확대 비율"]')!.textContent;
  it('leaves a back tab alone until it comes forward, then shows the new scale and the place the reader left', async () => {
    await openAll('/docs/b.md');
    const back = page(), area = back.querySelector<HTMLElement>('.document-scroll')!;
    area.scrollTop = 1494;
    await act(async () => { area.dispatchEvent(new Event('scroll')); });
    await key({ key: '1', code: 'Digit1', metaKey: true });
    expect(back.classList.contains('inactive')).toBe(true);
    await key({ key: '=', metaKey: true });
    expect(zoomText(page())).toBe('110%');
    expect(zoomText(back)).toBe('100%');
    expect(back.classList.contains('resting')).toBe(true);
    expect(page().classList.contains('resting')).toBe(false);
    area.scrollTop = 1359; // what WebKit gives for the page it did not lay out
    await act(async () => { area.dispatchEvent(new Event('scroll')); });
    const scrollTo = vi.spyOn(area, 'scrollTo').mockImplementation(() => {});
    await key({ key: '2', code: 'Digit2', metaKey: true });
    expect(page()).toBe(back);
    expect(back.classList.contains('resting')).toBe(false);
    expect(zoomText(back)).toBe('110%');
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 1494, left: 0, behavior: 'instant' });
    await key({ key: '1', code: 'Digit1', metaKey: true });
    await key({ key: '2', code: 'Digit2', metaKey: true });
    expect(scrollTo).toHaveBeenCalledTimes(1); // same scale: the browser kept the place
  });
});

describe('documents open as tabs', () => {
  it('opens each new file in its own tab, puts a second open of the same file on its tab and keeps every document mounted', async () => {
    await openAll('/docs/b.md', '/docs/c.md');
    expect(names()).toEqual(['a', 'b', 'c']);
    expect(activeName()).toBe('c');
    expect(host.querySelectorAll('[aria-label="문서 화면 테스트"]')).toHaveLength(3); // hidden tabs keep their editor and undo history
    await act(async () => { mock.open?.(['/docs/a.md']); });
    expect(names()).toEqual(['a', 'b', 'c']);
    expect(activeName()).toBe('a');
    expect(mock.openPath).toHaveBeenCalledTimes(3);
    expect(host.querySelectorAll('.tab-page:not(.inactive)')).toHaveLength(1);
    expect(host.querySelector('#document-scroll')?.closest('.tab-page')).toBe(page()); // only the visible tab has the shared element ids
  });

  it('reopens a clean tab into draft without replacing an active editor', async () => {
    await openAll('/docs/b.md');
    mock.openPendingReview.mockResolvedValueOnce({ ...doc('b', '추가'), reviewBase: '이전' });
    await act(async () => { mock.open?.(['/docs/b.md']); });
    expect(page().querySelector('.review-nav')).toBeTruthy();
    expect(page().querySelector('[data-source]')?.getAttribute('data-source')).toBe('추가');
    await act(async () => { mock.open?.(['/docs/b.md']); });
    expect(mock.openPendingReview).toHaveBeenCalledTimes(1);
  });

  it('several files opened at once each get a tab', async () => {
    mock.takePendingPaths.mockResolvedValue(['/docs/a.md', '/docs/b.md', '/docs/c.md']);
    await act(async () => { root.render(<App />); });
    expect(names()).toEqual(['a', 'b', 'c']);
  });

  it('a file already shown in another window goes there instead of a new tab', async () => {
    mock.focusOpenPath.mockImplementation(async (path: string) => path === '/docs/b.md');
    await openAll('/docs/b.md');
    expect(names()).toEqual(['a']);
    expect(mock.openPath).toHaveBeenCalledTimes(1);
  });

  it('the first file fills the empty start tab; New makes a new tab only when a document is open', async () => {
    mock.takePendingPaths.mockResolvedValue([]);
    await act(async () => { root.render(<App />); });
    expect(names()).toEqual(['새 탭']);
    await act(async () => { mock.open?.(['/docs/a.md']); });
    expect(names()).toEqual(['a']);
    await menu('new');
    expect(names()).toEqual(['a', '제목 없는 문서']);
    expect(page().querySelector('.status-bar')?.textContent).toContain('새 문서');
    await act(async () => { host.querySelector<HTMLButtonElement>('.tab-new')!.click(); });
    expect(names()).toEqual(['a', '제목 없는 문서', '제목 없는 문서']);
  });

  it('reports the open files and strip of this window to native code', async () => {
    await openAll('/docs/b.md');
    expect(mock.reportTabs).toHaveBeenLastCalledWith(['/docs/a.md', '/docs/b.md'], expect.any(Number), expect.any(Number));
  });
});

describe('moving documents to the macOS Trash', () => {
  const trashButton = () => page().querySelector<HTMLButtonElement>('[aria-label="휴지통으로 이동"]');

  it('moves only the selected file, closes its tab and forgets its recent entry', async () => {
    await openAll('/docs/b.md');
    await act(async () => { trashButton()!.click(); });
    expect(mock.trashDocument).toHaveBeenCalledExactlyOnceWith(doc('b'));
    expect(names()).toEqual(['a']);
    expect(activeName()).toBe('a');
    expect(localStorage.getItem('markdown:recent-files')).not.toContain('/docs/b.md');
  });

  it('keeps the file tab when the move fails and returns to a new tab after a successful retry', async () => {
    await openAll();
    mock.trashDocument.mockRejectedValueOnce({ message: '휴지통 이동 실패' });
    await act(async () => { trashButton()!.click(); });
    expect(names()).toEqual(['a']);
    expect(page().querySelector('[role="alert"]')?.textContent).toContain('휴지통 이동 실패');
    await act(async () => { trashButton()!.click(); });
    expect(names()).toEqual(['새 탭']);
    expect(trashButton()).toBeNull();
    expect(mock.confirmClose).not.toHaveBeenCalled();
  });

  it('disables the button during editing and omits it for an unsaved new document', async () => {
    await openAll();
    await act(async () => { page().querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!.click(); });
    expect(trashButton()?.disabled).toBe(true);
    await menu('new');
    expect(trashButton()).toBeNull();
    expect(mock.trashDocument).not.toHaveBeenCalled();
  });
});

describe('moving between tabs', () => {
  it('⌘1–⌘8 pick a tab, ⌘9 the last one; numbers past the last tab do nothing', async () => {
    await openAll('/docs/b.md', '/docs/c.md');
    let event = await key({ key: '1', code: 'Digit1', metaKey: true });
    expect(activeName()).toBe('a'); expect(event.defaultPrevented).toBe(true);
    await key({ key: '2', code: 'Digit2', metaKey: true }); expect(activeName()).toBe('b');
    await key({ key: '9', code: 'Digit9', metaKey: true }); expect(activeName()).toBe('c');
    await key({ key: '1', code: 'Digit1', metaKey: true });
    event = await key({ key: '5', code: 'Digit5', metaKey: true });
    expect(activeName()).toBe('a'); expect(event.defaultPrevented).toBe(true);
    expect(shown()).toBe('# a\n');
    await key({ key: '2', code: '', ctrlKey: true }); // a key without a position (Windows IME, injected input)
    expect(activeName()).toBe('b');
  });

  it('Ctrl+Tab, Ctrl+Shift+Tab, ⌘⇧] / ⌘⇧[ and the Window menu step through tabs and wrap around', async () => {
    await openAll('/docs/b.md', '/docs/c.md');
    await key({ key: 'Tab', ctrlKey: true }); expect(activeName()).toBe('a');
    await key({ key: 'Tab', ctrlKey: true, shiftKey: true }); expect(activeName()).toBe('c');
    await key({ key: '[', code: 'BracketLeft', metaKey: true, shiftKey: true }); expect(activeName()).toBe('b');
    await key({ key: ']', code: 'BracketRight', metaKey: true, shiftKey: true }); expect(activeName()).toBe('c');
    await menu('previous-tab'); expect(activeName()).toBe('b');
    await menu('next-tab'); expect(activeName()).toBe('c');
  });

  it('clicking a tab shows it; ⌘⌥1 stays with the editor (turn into heading)', async () => {
    await openAll('/docs/b.md');
    await act(async () => { pointer(tabs()[0], 'pointerdown', { clientX: 10, clientY: 10 }); pointer(tabs()[0], 'pointerup', { clientX: 10, clientY: 10 }); });
    expect(activeName()).toBe('a');
    const event = await key({ key: '¡', code: 'Digit1', metaKey: true, altKey: true });
    expect(event.defaultPrevented).toBe(false);
    expect(activeName()).toBe('a');
  });
});

describe('closing tabs', () => {
  it('⌘W closes the tab and shows its right neighbor; the last tab closes the window', async () => {
    await openAll('/docs/b.md', '/docs/c.md');
    await key({ key: '2', code: 'Digit2', metaKey: true });
    await menu('close-tab');
    expect(names()).toEqual(['a', 'c']); expect(activeName()).toBe('c');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="a 탭 닫기"]')!.click(); });
    expect(names()).toEqual(['c']); expect(activeName()).toBe('c');
    expect(mock.confirmClose).not.toHaveBeenCalled();
    await menu('close-tab');
    expect(mock.confirmClose).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('a tab with unsaved changes asks first, in that tab; Cancel keeps it', async () => {
    await openAll('/docs/b.md');
    await menu('toggle-edit');
    await act(async () => { page().querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    expect(tabs()[1].classList.contains('dirty')).toBe(true);
    await key({ key: '1', code: 'Digit1', metaKey: true });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="b 탭 닫기"]')!.click(); });
    expect(activeName()).toBe('b');
    expect(page().querySelector('#unsaved-title')?.textContent).toBe('변경 사항을 저장할까요?');
    await act(async () => { Array.from(page().querySelectorAll('button')).find(button => button.textContent === '취소')!.click(); });
    expect(names()).toEqual(['a', 'b']);
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="b 탭 닫기"]')!.click(); });
    await act(async () => { Array.from(page().querySelectorAll('button')).find(button => button.textContent === '저장하지 않음')!.click(); });
    expect(names()).toEqual(['a']);
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });

  it('⌘⇧T toggles the outline without reopening a file and ⌘⌥⇧T reopens it', async () => {
    await openAll('/docs/b.md');
    await menu('close-tab');
    await key({ key: 'T', code: 'KeyT', metaKey: true, shiftKey: true });
    expect(names()).toEqual(['a']);
    expect(page().querySelector('aside.outline')).toBeTruthy();
    await key({ key: 'T', code: 'KeyT', metaKey: true, shiftKey: true, altKey: true });
    expect(names()).toEqual(['a', 'b']);
    expect(activeName()).toBe('b');
  });

  it('the menu reopens the last closed file', async () => {
    await openAll('/docs/b.md');
    await menu('close-tab');
    expect(names()).toEqual(['a']);
    await menu('reopen-tab');
    expect(names()).toEqual(['a', 'b']); expect(activeName()).toBe('b');
  });

  it('closing the window asks every unsaved tab; one Cancel keeps the window and stops a quit', async () => {
    await openAll('/docs/b.md');
    await menu('toggle-edit');
    await act(async () => { page().querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    await key({ key: '1', code: 'Digit1', metaKey: true });
    await act(async () => { mock.close?.(true); });
    expect(activeName()).toBe('b');
    await act(async () => { Array.from(page().querySelectorAll('button')).find(button => button.textContent === '취소')!.click(); });
    expect(mock.cancelQuit).toHaveBeenCalledOnce();
    expect(mock.confirmClose).not.toHaveBeenCalled();
    await act(async () => { mock.close?.(false); });
    await act(async () => { Array.from(page().querySelectorAll('button')).find(button => button.textContent === '저장하지 않음')!.click(); });
    expect(mock.confirmClose).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('⌘N opens a new window from the menu', async () => {
    await openAll();
    await menu('new-window');
    expect(mock.newWindow).toHaveBeenCalledOnce();
  });
});

describe('dragging tabs between windows', () => {
  const event = async (name: string, payload: unknown) => { await act(async () => { mock.events[name]?.(payload); }); };
  const layout = () => {
    tabs().forEach(tab => { Object.defineProperty(tab, 'offsetLeft', { configurable: true, get: () => 12 + tabs().indexOf(tab) * 100 }); Object.defineProperty(tab, 'offsetWidth', { configurable: true, get: () => 100 }); });
    Object.defineProperty(host.querySelector('.tab-strip')!, 'clientWidth', { configurable: true, get: () => 800 });
  };

  it('a drag past 10 px hands the tab, its whole state and the grab point to native code', async () => {
    await openAll('/docs/b.md');
    await menu('toggle-edit');
    await act(async () => { page().querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    const moving = tabs()[1];
    moving.getBoundingClientRect = () => ({ left: 112, width: 100, top: 72, bottom: 104, right: 212, height: 32, x: 112, y: 72, toJSON: () => ({}) });
    await act(async () => { pointer(moving, 'pointerdown', { clientX: 140, clientY: 88 }); pointer(moving, 'pointermove', { clientX: 146, clientY: 92 }); });
    expect(mock.tabDragStart).not.toHaveBeenCalled(); // under Chrome's 10 px
    await act(async () => { pointer(moving, 'pointermove', { clientX: 140, clientY: 120 }); });
    const [id, seed, anchorX, anchorY, onlyTab] = mock.tabDragStart.mock.calls[0] as [string, TabSeed, number, number, boolean];
    expect([id, anchorX, anchorY, onlyTab]).toEqual(['2', 40, 88, false]); // 12 px strip padding + 28 px into the tab
    expect(seed.session?.draft).toBe('# b\n\n새 문장');
    expect(seed.mode).toBe('edit');
    expect(seed.view).toBeUndefined(); // not linked to another window
    expect(tabs()[1].classList.contains('dragging')).toBe(true);
  });

  it('pressing a tab never starts a text selection in the document', async () => {
    await openAll('/docs/b.md');
    const press = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 20, clientY: 80 });
    await act(async () => { tabs()[0].dispatchEvent(press); });
    expect(press.defaultPrevented).toBe(true);
    const selected = document.createRange(); selected.selectNodeContents(page()); window.getSelection()!.addRange(selected);
    await act(async () => { pointer(tabs()[0], 'pointermove', { clientX: 20, clientY: 140 }); });
    expect(window.getSelection()!.rangeCount).toBe(0);
  });

  it('the only tab drags its whole window', async () => {
    await openAll();
    const only = tabs()[0];
    await act(async () => { pointer(only, 'pointerdown', { clientX: 20, clientY: 80 }); pointer(only, 'pointermove', { clientX: 60, clientY: 84 }); });
    expect(mock.tabDragStart.mock.calls[0][4]).toBe(true);
  });

  it('follows the cursor on the strip: the tab moves to the slot under it and slides with the pointer', async () => {
    await openAll('/docs/b.md', '/docs/c.md');
    layout();
    await event('tab-drag-move', { tab: '1', x: 280, grab: 30 });
    expect(names()).toEqual(['b', 'c', 'a']);
    expect(tabs()[2].classList.contains('dragging')).toBe(true);
    layout();
    await event('tab-drag-move', { tab: '1', x: 40, grab: 30 });
    expect(names()).toEqual(['a', 'b', 'c']);
    expect(tabs()[0].style.transform).toBe('translateX(0px)'); // clamped at the strip start
    await event('tab-drag-end', '1');
    expect(tabs()[0].classList.contains('dragging')).toBe(false);
    expect(tabs()[0].style.transform).toBe('');
  });

  it('a tab pulled off the strip leaves this window at once, without asking about its draft (it moved)', async () => {
    await openAll('/docs/b.md');
    await menu('toggle-edit');
    await act(async () => { page().querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    await event('tab-drag-leave', '2');
    expect(names()).toEqual(['a']);
    expect(page().querySelector('#unsaved-title')).toBeNull();
    expect(mock.confirmClose).not.toHaveBeenCalled();
  });

  it('a tab dragged onto this strip lands at the cursor at once, keeps its unsaved draft and stays in the drag', async () => {
    await openAll('/docs/b.md');
    layout();
    mock.takeTabSeeds.mockResolvedValue([{ tabId: 'm7', session: { document: doc('c'), name: 'c.md', original: '# c\n', draft: '# c\n\n옮긴 입력', kind: 'file' }, mode: 'read' }]);
    await event('tabs-incoming', { x: 20, drag: 'm7' });
    expect(names()).toEqual(['c', 'a', 'b']);
    expect(activeName()).toBe('c');
    expect(tabs()[0].classList.contains('dirty')).toBe(true);
    expect(tabs()[0].classList.contains('dragging')).toBe(true);
    expect(shown()).toBe('# c\n\n옮긴 입력');
  });

  it('a window made for moved tabs shows them, not an empty tab', async () => {
    mock.label = 'linked-3';
    mock.takePendingPaths.mockResolvedValue([]);
    mock.takeTabSeeds.mockResolvedValue([{ tabId: 'm2', session: { document: doc('z'), name: 'z.md', original: '# z\n', draft: '# z\n', kind: 'file' } }]);
    await act(async () => { root.render(<App />); });
    expect(names()).toEqual(['z']);
  });

  it('native code can bring a file\'s tab forward', async () => {
    await openAll('/docs/b.md');
    await act(async () => { mock.events['focus-path']?.('/docs/a.md'); });
    expect(activeName()).toBe('a');
  });
});
