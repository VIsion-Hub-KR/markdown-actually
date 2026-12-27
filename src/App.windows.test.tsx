import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

// Windows has no native app menu: the app's own keys open, save, create, close and quit, and labels read Ctrl.
const mock = vi.hoisted(() => ({
  native: true,
  file: { path: 'C:\\Users\\User\\Documents\\문서.md', name: '문서.md', content: '# 문서\n', revision: 'r1' },
  takePendingPaths: vi.fn(), openPath: vi.fn(), pickAndOpen: vi.fn(), saveDocument: vi.fn(), saveDocumentAs: vi.fn(), confirmClose: vi.fn(), windowShortcut: vi.fn(), newWindow: vi.fn(),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
vi.mock('./notion/NotionEditor', () => ({ NotionEditor: () => <div aria-label="문서 화면 테스트" /> }));
vi.mock('./native', () => ({
  isNative: () => mock.native, onFullscreen: async () => () => {},
  onOpenPaths: async () => () => {}, onCloseRequested: async () => () => {},
  takePendingPaths: mock.takePendingPaths, openPath: mock.openPath, pickAndOpen: mock.pickAndOpen,
  saveDocument: mock.saveDocument, saveDocumentAs: mock.saveDocumentAs, confirmClose: mock.confirmClose, windowShortcut: mock.windowShortcut,
  resolveLocalImage: async () => null, openExternal: vi.fn(), cancelQuit: async () => {},
  setWindowTheme: async () => {}, setPageZoom: async () => {}, windowLabel: () => 'main',
  sharedSnapshot: async () => null, onSharedDocument: async () => () => {}, sharedDetach: async () => {},
  existingPaths: async (paths: string[]) => paths.map(() => true), onWindowFocus: async () => () => {},
  reportTabs: async () => {}, takeTabSeeds: async () => [], openPendingReview: async () => null, focusOpenPath: async () => false, newWindow: mock.newWindow, tabDragStart: async () => {}, onWindowEvent: async () => () => {},
}));

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => { await import('./notion/NotionEditor'); });
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  mock.native = true;
  mock.takePendingPaths.mockResolvedValue([mock.file.path]);
  mock.openPath.mockResolvedValue(mock.file);
  mock.pickAndOpen.mockResolvedValue(null);
  mock.saveDocumentAs.mockResolvedValue(null);
  mock.windowShortcut.mockResolvedValue(undefined);
  mock.confirmClose.mockResolvedValue(undefined); mock.newWindow.mockResolvedValue(undefined);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  window.requestAnimationFrame = callback => { callback(0); return 0; };
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** Press a chord on the document view; returns the event and whether it reached the view's own listener (the editor). */
async function press(init: KeyboardEventInit) {
  const view = host.querySelector<HTMLElement>('[aria-label="문서 화면 테스트"]') ?? host;
  const reached = vi.fn();
  view.addEventListener('keydown', reached);
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  await act(async () => { view.dispatchEvent(event); });
  view.removeEventListener('keydown', reached);
  return { event, reached: reached.mock.calls.length > 0 };
}
const status = () => host.querySelector('.tab-page:not(.inactive) .status-bar')?.textContent ?? '';

describe('Windows app keys (no native menu)', () => {
  it('Ctrl+O, Ctrl+Shift+S, Ctrl+T, Ctrl+N and Ctrl+S run the app actions; Ctrl+W closes the tab, Ctrl+Shift+W and Ctrl+Q close and quit through the app', async () => {
    await act(async () => { root.render(<App />); });
    expect(mock.openPath).toHaveBeenCalledWith(mock.file.path);
    let chord = await press({ key: 'o', ctrlKey: true });
    expect(mock.pickAndOpen).toHaveBeenCalledOnce();
    expect(chord.event.defaultPrevented).toBe(true);
    expect(chord.reached).toBe(false); // like the macOS menu, the editor never sees a handled chord
    chord = await press({ key: 'S', ctrlKey: true, shiftKey: true });
    expect(mock.saveDocumentAs).toHaveBeenLastCalledWith(mock.file.content, mock.file.path);
    expect(chord.reached).toBe(false); // Ctrl+Shift+S is also the editor's strikethrough
    await press({ key: 'n', ctrlKey: true });
    expect(mock.newWindow).toHaveBeenCalledOnce(); // Ctrl+N is a new window, as in Chrome
    await press({ key: 't', ctrlKey: true });
    expect(status()).toContain('새 문서 · 아직 저장하지 않음');
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2);
    await press({ key: 's', ctrlKey: true });
    expect(mock.saveDocumentAs).toHaveBeenLastCalledWith('', '제목 없는 문서.md');
    chord = await press({ key: 'w', ctrlKey: true });
    expect(chord.event.defaultPrevented).toBe(true);
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(1);
    expect(status()).toContain('모든 변경 사항 저장됨');
    chord = await press({ key: 'W', ctrlKey: true, shiftKey: true });
    expect(mock.windowShortcut).toHaveBeenLastCalledWith('close');
    expect(chord.event.defaultPrevented).toBe(true);
    chord = await press({ key: 'q', ctrlKey: true });
    expect(mock.windowShortcut).toHaveBeenLastCalledWith('quit');
    expect(chord.event.defaultPrevented).toBe(true);
    expect(mock.windowShortcut).toHaveBeenCalledTimes(2);
  });

  it('ignores Korean composition, repeats and other modifiers; plain letters reach the editor', async () => {
    await act(async () => { root.render(<App />); });
    for (const init of [
      { key: 'w', ctrlKey: true, isComposing: true }, { key: 'q', ctrlKey: true, repeat: true }, { key: 'w', ctrlKey: true, altKey: true },
      { key: 'w', ctrlKey: true, metaKey: true }, { key: 'q', ctrlKey: true, shiftKey: true }, { key: 'o', ctrlKey: true, isComposing: true },
    ]) {
      const chord = await press(init);
      expect(chord.event.defaultPrevented, JSON.stringify(init)).toBe(false);
    }
    const letter = await press({ key: 'w' });
    expect(letter.event.defaultPrevented).toBe(false);
    expect(letter.reached).toBe(true);
    window.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    await press({ key: 'w', ctrlKey: true });
    await press({ key: 'o', ctrlKey: true });
    window.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    expect(mock.confirmClose).not.toHaveBeenCalled();
    expect(mock.pickAndOpen).not.toHaveBeenCalled();
    await press({ key: 'w', ctrlKey: true }); // the last tab closes the window
    expect(mock.confirmClose).toHaveBeenCalledExactlyOnceWith(true);
    expect(mock.windowShortcut).not.toHaveBeenCalled();
  });

  it('the browser preview on Windows leaves Ctrl+W and Ctrl+Q to the browser', async () => {
    mock.native = false;
    await act(async () => { root.render(<App />); });
    for (const key of ['w', 'q']) expect((await press({ key, ctrlKey: true })).event.defaultPrevented).toBe(false);
    expect(mock.windowShortcut).not.toHaveBeenCalled();
  });

  it('on macOS the native menu keeps owning the keys and labels stay in Mac notation', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    await act(async () => { root.render(<App />); });
    for (const key of ['o', 's', 'n', 't', 'w', 'q']) expect((await press({ key, metaKey: true })).event.defaultPrevented).toBe(false);
    expect(mock.pickAndOpen).not.toHaveBeenCalled();
    expect(mock.windowShortcut).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLElement>('.new-button')!.dataset).toMatchObject({ tip: '새로 만들기', tipKeys: '⌘T' });
    expect(host.querySelector('[aria-label="새로고침"]')!.getAttribute('aria-keyshortcuts')).toBe('Meta+R');
  });
});

describe('Windows labels and paths', () => {
  it('writes every toolbar shortcut with Ctrl and shows Windows folders', async () => {
    localStorage.setItem('markdown:recent-files', JSON.stringify([{ path: 'D:\\메모\\영상\\b.md', name: 'b.md' }]));
    await act(async () => { root.render(<App />); });
    // An enabled button shows its shortcut in the app's hover tip, a disabled one in the system tooltip.
    const title = (selector: string) => {
      const element = host.querySelector<HTMLElement>(selector)!, { tip, tipKeys } = element.dataset;
      return tip ? `${tip} (${tipKeys})` : element.getAttribute('title');
    };
    expect(title('.sidebar-toggle')).toBe('사이드바 (Ctrl+\\)');
    expect(title('.new-button')).toBe('새로 만들기 (Ctrl+T)');
    expect(title('.open-button')).toBe('열기 (Ctrl+O)');
    expect(title('.save-button')).toBe('저장하기 (Ctrl+S)');
    expect(title('[aria-label="찾기"]')).toBe('찾기 (Ctrl+F)');
    expect(title('[aria-label="새로고침"]')).toBe('새로고침 (Ctrl+R)');
    expect(host.querySelector('[aria-label="새로고침"]')!.getAttribute('aria-keyshortcuts')).toBe('Control+R');
    expect(title('.edit-toggle')).toBe('문서 편집 (Ctrl+Enter)');
    expect(host.querySelector('.edit-toggle')!.getAttribute('aria-keyshortcuts')).toBe('Control+Enter');
    expect(title('[aria-label="확대 비율"]')).toBe('Ctrl++ 확대 · Ctrl+− 축소 · Ctrl+0 원래 크기');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="더 보기"]')!.click(); });
    expect(host.querySelector('.settings-menu .shortcut')?.textContent).toBe('Ctrl+Shift+S');
    expect([...host.querySelectorAll('.recent-row small')].map(item => item.textContent)).toEqual(['User\\Documents', '메모\\영상']);
  });

  it('shows the empty-state keycap and recent folders the Windows way', async () => {
    mock.takePendingPaths.mockResolvedValue([]);
    localStorage.setItem('markdown:recent-files', JSON.stringify([{ path: 'C:\\Users\\User\\Documents\\a.md', name: 'a.md' }, { path: 'C:\\b.md', name: 'b.md' }]));
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('.empty-state .keycap')?.textContent).toBe('Ctrl+O');
    expect([...host.querySelectorAll('.recent-file small')].map(item => item.textContent)).toEqual(['C:\\Users\\User\\Documents', 'C:\\']);
  });
});
