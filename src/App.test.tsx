import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { SharedSnapshot } from './shared';

const mock = vi.hoisted(() => ({
  openListener: undefined as undefined | ((paths: string[]) => void),
  closeListener: undefined as undefined | ((quitting?: boolean) => void),
  menuTarget: undefined as string | undefined,
  menuListener: undefined as undefined | ((event: { payload: string }) => void),
  openPendingReview: vi.fn(), openPath: vi.fn(), saveDocument: vi.fn(), saveDocumentAs: vi.fn(), confirmClose: vi.fn(), takePendingPaths: vi.fn(), setWindowTheme: vi.fn(), setPageZoom: vi.fn(),
  editorSnapshot: null as string | null,
  native: true, fullscreen: undefined as undefined | ((full: boolean) => void),
  resetScrollOnMount: false,
  sharedListener: undefined as undefined | ((snapshot: SharedSnapshot) => void),
  yieldListener: undefined as undefined | (() => void),
  sharedSnapshot: vi.fn(), duplicateWindow: vi.fn(), sharedUpdate: vi.fn(), sharedRequestEdit: vi.fn(), sharedYield: vi.fn(), sharedRelease: vi.fn(), sharedCommit: vi.fn(), sharedReplace: vi.fn(), sharedDiscard: vi.fn(), sharedDetach: vi.fn(), sharedCancelRequest: vi.fn(), cancelQuit: vi.fn(),
  existingPaths: vi.fn(), focusListener: undefined as undefined | (() => void),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, callback: typeof mock.menuListener, options?: { target: string }) => { if (name === 'menu-action') { mock.menuListener = callback; mock.menuTarget = options?.target; } return () => {}; } }));
// Reading uses the real Notion editor (editable=false). Editing is a stub that controls the editor snapshot;
// App.notion.test.tsx covers the real editor in edit mode.
vi.mock('./notion/NotionEditor', async importOriginal => {
  const actual = await importOriginal<typeof import('./notion/NotionEditor')>();
  const EditStub = ({ source, onChange, onSnapshotReady }: { source: string; onChange: (text: string) => void; onSnapshotReady?: (read: (() => string | null) | null) => void }) => {
    useEffect(() => { if (mock.resetScrollOnMount) document.getElementById('document-scroll')!.scrollTop = 0; onSnapshotReady?.(() => mock.editorSnapshot); return () => onSnapshotReady?.(null); }, [onSnapshotReady]);
    return <div aria-label="시각 편집 테스트"><button aria-label="테스트 문장 입력" onClick={() => onChange(`${source}\n새 문장`)}>문장 입력</button></div>;
  };
  return { NotionEditor: (props: Parameters<typeof actual.NotionEditor>[0]) => props.editable === false ? <actual.NotionEditor {...props} /> : <EditStub {...props} /> };
});
vi.mock('./native', () => ({
  isNative: () => mock.native,
  onFullscreen: async (callback: typeof mock.fullscreen) => { mock.fullscreen = callback; return () => {}; },
  onOpenPaths: async (callback: typeof mock.openListener) => { mock.openListener = callback; return () => {}; },
  onCloseRequested: async (callback: typeof mock.closeListener) => { mock.closeListener = callback; return () => {}; },
  takePendingPaths: mock.takePendingPaths, openPath: mock.openPath,
  saveDocument: mock.saveDocument, saveDocumentAs: mock.saveDocumentAs, confirmClose: mock.confirmClose,
  resolveLocalImage: async () => null, pickAndOpen: vi.fn(), openExternal: vi.fn(),
  setWindowTheme: mock.setWindowTheme, setPageZoom: mock.setPageZoom,
  windowLabel: () => 'main', sharedSnapshot: mock.sharedSnapshot, duplicateWindow: mock.duplicateWindow,
  sharedUpdate: mock.sharedUpdate, sharedRequestEdit: mock.sharedRequestEdit, sharedYield: mock.sharedYield, sharedRelease: mock.sharedRelease, sharedCommit: mock.sharedCommit, sharedReplace: mock.sharedReplace, sharedDiscard: mock.sharedDiscard, sharedDetach: mock.sharedDetach, sharedCancelRequest: mock.sharedCancelRequest, cancelQuit: mock.cancelQuit,
  onSharedDocument: async (_view: string, callback: typeof mock.sharedListener, yieldCallback: typeof mock.yieldListener) => { mock.sharedListener = callback; mock.yieldListener = yieldCallback; return () => {}; },
  existingPaths: mock.existingPaths, onWindowFocus: async (callback: typeof mock.focusListener) => { mock.focusListener = callback; return () => {}; },
  reportTabs: async () => {}, takeTabSeeds: async () => [], openPendingReview: mock.openPendingReview, focusOpenPath: async () => false, newWindow: vi.fn(), tabDragStart: async () => {}, onWindowEvent: async () => () => {},
}));

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => { await import('./notion/NotionEditor'); }); // the lazy editor module resolves at once in every test
let systemDark = false;
let mediaChanged: ((event: { matches: boolean }) => void) | undefined;
const first = { path: '/first.md', name: 'first.md', content: '\uFEFF# 첫 문서\r\n\r\n본문  \r\n', revision: 'first' };
const second = { path: '/second.md', name: 'second.md', content: '# 두 번째\n', revision: 'second' };

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.clearAllMocks();
  systemDark = false; mediaChanged = undefined;
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: systemDark, addEventListener: (_name: string, listener: typeof mediaChanged) => { mediaChanged = listener; }, removeEventListener: vi.fn() })));
  mock.setWindowTheme.mockResolvedValue(undefined);
  mock.setPageZoom.mockResolvedValue(undefined);
  mock.openListener = undefined; mock.closeListener = undefined; mock.menuListener = undefined;
  mock.editorSnapshot = null;
  mock.openPendingReview.mockResolvedValue(null);
  mock.native = true; mock.resetScrollOnMount = false;
  mock.sharedListener = undefined; mock.yieldListener = undefined;
  mock.sharedSnapshot.mockResolvedValue(null);
  mock.sharedDetach.mockResolvedValue(undefined);
  mock.takePendingPaths.mockResolvedValue(['/first.md']);
  mock.openPath.mockImplementation(async path => path === '/first.md' ? first : second);
  mock.confirmClose.mockResolvedValue(undefined);
  mock.saveDocumentAs.mockResolvedValue(null);
  mock.existingPaths.mockImplementation(async (paths: string[]) => paths.map(() => true)); mock.focusListener = undefined;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  window.requestAnimationFrame = callback => { callback(0); return 0; };
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); });
// Hidden tabs stay mounted; the visible tab is the one the user sees.
const page = () => host.querySelector<HTMLElement>('.tab-page:not(.inactive)')!;
const tabNames = () => Array.from(host.querySelectorAll('[role="tab"] .tab-title')).map(item => item.textContent);

describe('desktop document lifecycle', () => {
  it('saves from the toolbar Save button next to Open, shows unsaved state on it and no file name in the toolbar', async () => {
    await act(async () => { root.render(<App />); });
    const toolbar = host.querySelector('.toolbar-start')!;
    const buttons = Array.from(toolbar.querySelectorAll('button')).map(button => button.textContent);
    expect(buttons.indexOf('저장하기')).toBe(buttons.indexOf('열기') + 1);
    expect(toolbar.textContent).not.toContain('first.md');
    expect(host.querySelector('.file-title')).toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    const save = host.querySelector<HTMLButtonElement>('.save-button')!;
    expect(save.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeTruthy();
    mock.saveDocument.mockImplementation(async (doc: typeof first, content: string) => ({ ...doc, content, revision: 'saved' }));
    await act(async () => { save.click(); });
    expect(mock.saveDocument).toHaveBeenCalledTimes(1);
    expect(mock.saveDocument.mock.calls[0][1]).toContain('새 문장');
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
  });
  it('passes the file name without its extension to the editor as the page title', async () => {
    await act(async () => { root.render(<App />); });
    const titles = host.querySelectorAll('article.notion-page .nb-editor > h1.nb-page-title');
    expect(titles).toHaveLength(1);
    expect(titles[0].textContent).toBe('first');
  });

  it('zooms the current read/edit view and resets without changing the document', async () => {
    await act(async () => { root.render(<App />); });
    const article = host.querySelector('article');
    const chord = async (key: string, shiftKey = false) => {
      const event = new KeyboardEvent('keydown', { key, metaKey: true, shiftKey, bubbles: true, cancelable: true });
      await act(async () => { window.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
    };
    await chord('=');
    expect(mock.setPageZoom).toHaveBeenLastCalledWith(1.1);
    expect(host.querySelector('[aria-label="확대 비율"]')?.textContent).toBe('110%');
    expect(host.querySelector('article')).toBe(article);
    await chord('+', true);
    expect(mock.setPageZoom).toHaveBeenLastCalledWith(1.2);
    await chord('-');
    expect(mock.setPageZoom).toHaveBeenLastCalledWith(1.1);
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    const editor = host.querySelector('[aria-label="시각 편집 테스트"]');
    await chord('=');
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBe(editor);
    await chord('0');
    expect(mock.setPageZoom).toHaveBeenLastCalledWith(1);
    expect(host.querySelector('[aria-label="확대 비율"]')?.textContent).toBe('100%');
    await act(async () => { mock.menuListener?.({ payload: 'save' }); });
    expect(mock.saveDocument).not.toHaveBeenCalled();
    expect(host.textContent).toContain('모든 변경 사항 저장됨');
  });

  it('joins rapid zoom commands, clamps the range and uses the same native menu actions', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { for (let i = 0; i < 20; i++) mock.menuListener?.({ payload: 'zoom-in' }); });
    expect(host.querySelector('[aria-label="확대 비율"]')?.textContent).toBe('200%');
    expect(mock.setPageZoom.mock.calls.map(call => call[0])).toEqual([1.1, 2]); // one step at once, then straight to the last one
    await act(async () => { for (let i = 0; i < 30; i++) mock.menuListener?.({ payload: 'zoom-out' }); });
    expect(host.querySelector('[aria-label="확대 비율"]')?.textContent).toBe('50%');
    expect(mock.setPageZoom).toHaveBeenLastCalledWith(0.5);
    await act(async () => { mock.menuListener?.({ payload: 'zoom-reset' }); });
    expect(host.querySelector('[aria-label="확대 비율"]')?.textContent).toBe('100%');
  });

  it('goes straight to the last scale when more keys arrive while a scale is being applied', async () => {
    await act(async () => { root.render(<App />); });
    const applied: (() => void)[] = [];
    mock.setPageZoom.mockImplementation(() => new Promise<void>(resolve => applied.push(resolve)));
    const press = (action: string) => act(async () => { mock.menuListener?.({ payload: action }); });
    for (let i = 0; i < 5; i++) await press('zoom-in');
    expect(mock.setPageZoom.mock.calls).toEqual([[1.1]]);
    await act(async () => { applied.shift()!(); });
    expect(mock.setPageZoom.mock.calls).toEqual([[1.1], [1.5]]);
    await press('zoom-reset');
    await act(async () => { applied.shift()!(); });
    await act(async () => { applied.shift()!(); });
    expect(mock.setPageZoom.mock.calls).toEqual([[1.1], [1.5], [1]]);
    expect(applied).toHaveLength(0);
    expect(host.querySelector('[aria-label="확대 비율"]')?.textContent).toBe('100%');
  });

  it('shows a long document scaled at once and lays it out a single time, after the last key', async () => {
    await act(async () => { root.render(<App />); });
    const filler = document.createElement('div'); filler.append(...Array.from({ length: 4000 }, () => document.createElement('i')));
    host.append(filler);
    document.elementsFromPoint ??= () => []; // jsdom has none
    const body = host.querySelector<HTMLElement>('.notion-page')!, label = () => host.querySelector('[aria-label="확대 비율"]')?.textContent;
    const toolbar = () => host.querySelector<HTMLElement>('.toolbar')!.style.getPropertyValue('--zoom');
    vi.useFakeTimers();
    try {
      const press = (action: string) => act(async () => { mock.menuListener?.({ payload: action }); });
      await press('zoom-in');
      expect(label()).toBe('110%');
      expect(body.style.transform).toContain('scale(1.1)');
      await act(async () => { vi.advanceTimersByTime(400); });
      await press('zoom-in');
      expect(body.style.transform).toContain('scale(1.2)');
      await act(async () => { vi.advanceTimersByTime(400); });
      await act(async () => { host.querySelector('.document-scroll')!.dispatchEvent(new Event('scroll')); }); // reading on: not in the middle of it
      await act(async () => { vi.advanceTimersByTime(400); });
      expect(mock.setPageZoom).not.toHaveBeenCalled();
      expect(toolbar()).toBe('1'); // sized for the scale the window has
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(mock.setPageZoom.mock.calls).toEqual([[1.2]]);
      expect(body.style.transform).toBe('');
      expect([label(), toolbar()]).toEqual(['120%', '1.2']);
      await press('zoom-in'); await press('zoom-out'); // back where it was: nothing to lay out
      expect(body.style.transform).toBe('');
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(mock.setPageZoom).toHaveBeenCalledTimes(1);
      mock.setPageZoom.mockRejectedValueOnce(new Error('확대 비율을 적용하지 못했습니다.'));
      await press('zoom-in');
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect([label(), body.style.transform]).toEqual(['120%', '']);
    } finally { vi.useRealTimers(); }
  });

  it('keeps the last successful zoom on failure and accepts the next command', async () => {
    await act(async () => { root.render(<App />); });
    mock.setPageZoom.mockRejectedValueOnce(new Error('확대 비율을 적용하지 못했습니다.'));
    await act(async () => { mock.menuListener?.({ payload: 'zoom-in' }); });
    expect(host.querySelector('[aria-label="확대 비율"]')?.textContent).toBe('100%');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('확대 비율을 적용하지 못했습니다.');
    await act(async () => { mock.menuListener?.({ payload: 'zoom-out' }); });
    expect(mock.setPageZoom).toHaveBeenLastCalledWith(0.9);
    expect(host.querySelector('[aria-label="확대 비율"]')?.textContent).toBe('90%');
  });

  it('does not steal other chords or zoom during Korean composition', async () => {
    await act(async () => { root.render(<App />); });
    for (const options of [
      {key:'='}, {key:'=',metaKey:true,ctrlKey:true}, {key:'=',metaKey:true,altKey:true},
      {key:'_',metaKey:true,shiftKey:true}, {key:')',metaKey:true,shiftKey:true}, {key:',',metaKey:true},
      {key:'=',metaKey:true,isComposing:true},
    ]) await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true,cancelable:true,...options})); });
    window.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', {key:'=',metaKey:true,bubbles:true,cancelable:true})); });
    await act(async () => { mock.menuListener?.({payload:'zoom-in'}); });
    expect(mock.setPageZoom).not.toHaveBeenCalled();
    window.dispatchEvent(new CompositionEvent('compositionend', {bubbles:true}));
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', {key:'=',metaKey:true,bubbles:true,cancelable:true})); });
    expect(mock.setPageZoom).toHaveBeenCalledExactlyOnceWith(1.1);
  });

  it('zooms while search is focused without replacing the search field or its text', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({payload:'find'}); });
    const field = host.querySelector<HTMLInputElement>('[aria-label="문서에서 찾기"]')!;
    field.focus();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '첫 문서');
      field.dispatchEvent(new Event('input', {bubbles:true}));
    });
    field.setSelectionRange(1, 3);
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', {key:'-',metaKey:true,bubbles:true,cancelable:true})); });
    expect(mock.setPageZoom).toHaveBeenLastCalledWith(0.9);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('첫 문서'); expect(field.selectionStart).toBe(1); expect(field.selectionEnd).toBe(3);
  });

  it('shows the Recent area and guidance even before the first file is opened', async () => {
    mock.takePendingPaths.mockResolvedValue([]);
    await act(async () => { root.render(<App />); });
    const recent = host.querySelector('[aria-label="최근 파일"]');
    expect(recent).not.toBeNull();
    expect(recent?.textContent).toContain('최근에 연 파일이 없습니다.');
    expect(recent?.textContent).toContain('파일을 열면 여기에 표시합니다.');
    expect(host.querySelector('article')).toBeNull();
  });

  it('moves a reopened file above a file opened by another window', async () => {
    await act(async () => { root.render(<App />); });
    localStorage.setItem('markdown:recent-files', JSON.stringify([{path:'/second.md',name:'second.md'}, {path:'/first.md',name:'first.md'}]));
    await act(async () => { mock.openListener?.(['/first.md']); });
    expect(JSON.parse(localStorage.getItem('markdown:recent-files')!)[0].path).toBe('/first.md');
  });

  it('shows persisted recent files at startup and opens the clicked file', async () => {
    mock.takePendingPaths.mockResolvedValue([]);
    localStorage.setItem('markdown:recent-files', JSON.stringify([{path:'/second.md',name:'second.md'}]));
    await act(async () => { root.render(<App />); });
    expect(host.textContent).toContain('최근 파일');
    const recent = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('second.md'));
    expect(recent).toBeTruthy();
    await act(async () => { recent!.click(); });
    expect(host.querySelector('article')?.textContent).toContain('두 번째');
  });

  it('shows the next page of recent files on the start screen', async () => {
    mock.takePendingPaths.mockResolvedValue([]);
    const files = Array.from({ length: 11 }, (_, index) => ({ path: `/docs/${index + 1}.md`, name: `${index + 1}.md` }));
    localStorage.setItem('markdown:recent-files', JSON.stringify(files));
    await act(async () => { root.render(<App />); });
    const recent = host.querySelector('[aria-label="최근 파일"]')!;
    const more = () => recent.querySelector<HTMLButtonElement>('[aria-label="최근 파일 더 보기"]');
    expect(recent.querySelectorAll('.recent-file')).toHaveLength(10);
    await act(async () => { more()!.click(); });
    expect(recent.querySelectorAll('.recent-file')).toHaveLength(11);
    expect(more()).toBeNull();
  });
  it('remembers an opened file across a fresh app mount', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { root.unmount(); });
    root = createRoot(host); mock.takePendingPaths.mockResolvedValue([]);
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('[aria-label="최근 파일"]')?.textContent).toContain('first.md');
  });

  it('finds source text without changing or saving the source editor', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="더 보기"]')!.click(); });
    await act(async () => { Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Markdown 원문 편집'))!.click(); });
    const editor = host.querySelector<HTMLTextAreaElement>('[aria-label="마크다운 원문 편집"]')!;
    const before = editor.value;
    await act(async () => { mock.menuListener?.({ payload: 'find' }); });
    const field = host.querySelector<HTMLInputElement>('[aria-label="문서에서 찾기"]')!;
    await act(async () => { field.value = '본문'; field.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('1 / 1');
    expect(editor.value.slice(editor.selectionStart, editor.selectionEnd)).toBe('본문');
    expect(editor.value).toBe(before);
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });

  it('opens document find with Cmd F, moves results and closes with Escape without editing', async () => {
    mock.openPath.mockResolvedValue({ ...first, content: '# 검색 확인\n\n노션 **검색** 문장. 노션 검색 문장.\n' });
    await act(async () => { root.render(<App />); });
    const before = host.querySelector('article')!.innerHTML;
    const chord = new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(chord); });
    expect(chord.defaultPrevented).toBe(true);
    const field = host.querySelector<HTMLInputElement>('[aria-label="문서에서 찾기"]'); expect(field).toBeTruthy();
    await act(async () => { field!.value = '노션 검색'; field!.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('1 / 2');
    await act(async () => { field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('2 / 2');
    await act(async () => { field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('1 / 2');
    await act(async () => { field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })); });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('2 / 2');
    await act(async () => { field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })); });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('1 / 2');
    await act(async () => { field!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(host.querySelector('[aria-label="문서에서 찾기"]')).toBeNull();
    expect(host.querySelector('article')!.innerHTML).toBe(before);
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('opens search from the native focused-window menu event', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'find' }); });
    expect(host.querySelector('[aria-label="문서에서 찾기"]')).toBeTruthy();
    expect(mock.menuTarget).toBe('main');
  });

  it('listens to menu commands only for this native window', async () => {
    await act(async () => { root.render(<App />); });
    expect(mock.menuTarget).toBe('main');
  });

  it('restores this view position when the shared editor grant mounts an editor', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'linked-1/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft: first.content, kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state); mock.takePendingPaths.mockResolvedValue([]);
    mock.sharedRequestEdit.mockResolvedValue({ ...state, version: 2, epoch: 2, editor: 'main/1' });
    await act(async () => { root.render(<App />); });
    host.querySelector('#document-scroll')!.scrollTop = 320;
    mock.resetScrollOnMount = true;
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('#document-scroll')!.scrollTop).toBe(320);
  });

  it('keeps input typed while the first linked window is being created', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    let finish!: (state: SharedSnapshot) => void;
    mock.duplicateWindow.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    mock.sharedYield.mockImplementation(async (_view, _epoch, draft) => ({ id: 'group', version: 3, epoch: 2, editor: 'linked-1/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft, kind: 'file' } }));
    mock.sharedUpdate.mockImplementation(async (_view, _epoch, draft) => ({ id: 'group', version: 2, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft, kind: 'file' } }));
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="같은 문서 새 창"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    const initial: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data: mock.duplicateWindow.mock.calls[0][1] };
    await act(async () => { mock.sharedListener?.(initial); finish(initial); });
    expect(mock.sharedUpdate).toHaveBeenCalledWith('main/1', 1, `${first.content}\r\n새 문장`);
    mock.editorSnapshot = null;
    await act(async () => { mock.yieldListener?.(); });
    expect(host.querySelector('article')?.textContent).toContain('새 문장');
  });
  it('keeps the current source editing mode when first linking a document', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="더 보기"]')!.click(); });
    await act(async () => { Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Markdown 원문 편집'))!.click(); });
    mock.duplicateWindow.mockImplementation(async (_view, data) => ({ id: 'group', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data }));
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="같은 문서 새 창"]')!.click(); });
    expect(host.querySelector('[aria-label="마크다운 원문 편집"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeNull();
  });
  it('applies an explicit disk replacement even when its broadcast arrives before its reply', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft: '# 예전 초안\n', kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state); mock.takePendingPaths.mockResolvedValue([]);
    const disk = { ...first, content: '# 디스크 최신\n', revision: 'external' };
    mock.openPath.mockResolvedValue(disk);
    mock.sharedReplace.mockImplementation(async (_view, _version, data) => { const next = { ...state, version: 2, data }; mock.sharedListener?.(next); return next; });
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'reload' }); });
    await act(async () => { Array.from(host.querySelectorAll('button')).find(b => b.textContent === '저장하지 않음')!.click(); });
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
    // A later save must use the disk baseline, with no stale draft to write.
    await act(async () => { mock.menuListener?.({ payload: 'save' }); });
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('replaces the shared document when resolving an external save conflict from disk', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft: '# 로컬 편집\n', kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state); mock.takePendingPaths.mockResolvedValue([]);
    mock.saveDocument.mockRejectedValue({ code: 'CONFLICT', message: '외부 변경' });
    const disk = { ...first, content: '# 외부 변경\n', revision: 'external' }; mock.openPath.mockResolvedValue(disk);
    mock.sharedReplace.mockImplementation(async (_view, _version, data) => ({ ...state, version: 2, data }));
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'save' }); });
    expect(host.querySelector('#conflict-title')).toBeTruthy();
    await act(async () => { Array.from(host.querySelectorAll('button')).find(b => b.textContent === '디스크 파일 다시 열기')!.click(); });
    expect(mock.sharedReplace).toHaveBeenCalledWith('main/1', 1, { document: disk, name: disk.name, original: disk.content, draft: disk.content, kind: 'file' });
    expect(host.querySelector('#conflict-title')).toBeNull();
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
  });
  it('recovers after a rejected draft when a later shared update succeeds', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft: first.content, kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state); mock.takePendingPaths.mockResolvedValue([]);
    mock.sharedUpdate.mockRejectedValueOnce(new Error('문서가 너무 큽니다.')).mockImplementation(async (_view, _epoch, draft) => ({ ...state, version: 2, data: { ...state.data, draft } }));
    mock.sharedYield.mockImplementation(async (_view, _epoch, draft) => ({ ...state, version: 3, epoch: 2, editor: 'linked-1/1', data: { ...state.data, draft } }));
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('문서가 너무 큽니다');
    mock.editorSnapshot = '# 복구된 초안\n';
    await act(async () => { mock.yieldListener?.(); });
    expect(mock.sharedYield).toHaveBeenCalledWith('main/1', 1, '\uFEFF# 복구된 초안\r\n');
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('복구된 초안');
  });

  it('can save the last shared read view from its close dialog', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: null, pending: null, members: ['main/1'], data: { document: first, name: first.name, original: first.content, draft: '# 마지막 창의 미저장 내용\n', kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state); mock.takePendingPaths.mockResolvedValue([]);
    mock.sharedRequestEdit.mockResolvedValue({ ...state, version: 2, epoch: 2, editor: 'main/1' });
    const saved = { ...first, content: state.data.draft, revision: 'saved' };
    mock.saveDocument.mockResolvedValue(saved);
    mock.sharedCommit.mockResolvedValue({ ...state, version: 3, editor: 'main/1', epoch: 2, data: { ...state.data, document: saved, original: saved.content } });
    mock.sharedRelease.mockResolvedValue({ ...state, version: 4, epoch: 3, data: { ...state.data, document: saved, original: saved.content } });
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.closeListener?.(); });
    expect(host.querySelector('#unsaved-title')).toBeTruthy();
    await act(async () => { Array.from(host.querySelectorAll('button')).find(button => button.textContent === '저장')!.click(); });
    expect(mock.saveDocument).toHaveBeenCalledWith(first, state.data.draft);
    expect(mock.confirmClose).toHaveBeenCalledOnce();
  });
  it('defers an editor handoff until Korean composition finishes', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft: first.content, kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state); mock.takePendingPaths.mockResolvedValue([]);
    mock.sharedUpdate.mockResolvedValue({ ...state, version: 2 });
    mock.sharedYield.mockImplementation(async (_view, _epoch, draft) => ({ ...state, version: 3, epoch: 2, editor: 'linked-1/1', data: { ...state.data, draft } }));
    await act(async () => { root.render(<App />); });
    window.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    await act(async () => { mock.yieldListener?.(); });
    expect(mock.sharedYield).not.toHaveBeenCalled();
    mock.editorSnapshot = '# 한글 조합 완료\n';
    await act(async () => { window.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })); });
    expect(mock.sharedYield).toHaveBeenCalledWith('main/1', 1, '\uFEFF# 한글 조합 완료\r\n');
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('한글 조합 완료');
  });
  it('opens the same unsaved document in another window without saving it', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    mock.editorSnapshot = '# 공유할 마지막 입력\n';
    mock.duplicateWindow.mockImplementation(async (_view, data) => ({ id: 'group', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data }));
    const button = host.querySelector<HTMLButtonElement>('[aria-label="같은 문서 새 창"]');
    expect(button).toBeTruthy();
    await act(async () => { button!.click(); });
    expect(mock.duplicateWindow.mock.calls[0][1].draft).toBe('\uFEFF# 공유할 마지막 입력\r\n');
    expect(mock.saveDocument).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
  });
  it('receives another window draft without moving the reading position', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'linked-1/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft: first.content, kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state);
    mock.takePendingPaths.mockResolvedValue([]);
    await act(async () => { root.render(<App />); });
    host.querySelector('#document-scroll')!.scrollTop = 320;
    await act(async () => { mock.sharedListener?.({ ...state, version: 2, data: { ...state.data, draft: '# 다른 창의 미저장 편집\n' } }); });
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('다른 창의 미저장 편집');
    expect(host.querySelector('#document-scroll')!.scrollTop).toBe(320);
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeTruthy();
    await act(async () => { mock.sharedListener?.(state); });
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('다른 창의 미저장 편집');
  });
  it('waits for the editor grant and keeps final input when yielding', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'linked-1/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft: first.content, kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state); mock.takePendingPaths.mockResolvedValue([]);
    mock.sharedRequestEdit.mockResolvedValue({ ...state, version: 2, pending: 'main/1' });
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeNull();
    const granted = { ...state, version: 3, epoch: 2, editor: 'main/1', pending: null };
    await act(async () => { mock.sharedListener?.(granted); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    mock.editorSnapshot = '# 인계 직전의 입력\n';
    mock.sharedUpdate.mockResolvedValue({ ...granted, version: 4 });
    mock.sharedYield.mockImplementation(async (_view, _epoch, draft) => ({ ...granted, version: 5, epoch: 3, editor: 'linked-1/1', data: { ...state.data, draft } }));
    await act(async () => { mock.yieldListener?.(); });
    expect(mock.sharedYield).toHaveBeenCalledWith('main/1', 2, '\uFEFF# 인계 직전의 입력\r\n');
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('인계 직전의 입력');
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('closes one linked view without discarding the shared draft', async () => {
    const state: SharedSnapshot = { id: 'group', version: 1, epoch: 1, editor: 'linked-1/1', pending: null, members: ['main/1', 'linked-1/1'], data: { document: first, name: first.name, original: first.content, draft: '# 남길 미저장 문서\n', kind: 'file' } };
    mock.sharedSnapshot.mockResolvedValue(state); mock.takePendingPaths.mockResolvedValue([]);
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('남길 미저장 문서');
    await act(async () => { mock.closeListener?.(); });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(mock.confirmClose).toHaveBeenCalledOnce();
    expect(mock.sharedDiscard).not.toHaveBeenCalled();
  });
  it('keeps the reading position when focus opens a pending draft in the editor', async () => {
    await act(async () => { root.render(<App />); });
    const scroll = host.querySelector<HTMLElement>('#document-scroll')!;
    scroll.scrollTop = 410;
    mock.resetScrollOnMount = true;
    mock.openPendingReview.mockResolvedValueOnce({ ...first, reviewBase: first.content, content: 'new draft' });
    await act(async () => { mock.focusListener?.(); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(scroll.scrollTop).toBe(410);
  });

  it('reloads external file changes from the toolbar and Cmd+R while preserving scroll', async () => {
    await act(async () => { root.render(<App />); });
    const reload = host.querySelector<HTMLButtonElement>('[aria-label="새로고침"]');
    expect(reload).toBeTruthy();
    expect(reload!.getAttribute('aria-keyshortcuts')).toBe('Meta+R');
    host.querySelector('#document-scroll')!.scrollTop = 240;
    mock.openPath.mockResolvedValue({ ...first, content: '# 외부에서 수정\n', revision: 'external' });
    await act(async () => { reload!.click(); });
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('외부에서 수정');
    expect(host.querySelector('.notice')).toBeNull();
    expect(host.querySelector('#document-scroll')!.scrollTop).toBe(240);
    mock.openPath.mockResolvedValue({ ...first, content: '# 다시 수정\n', revision: 'external2' });
    const chord = new KeyboardEvent('keydown', { key: 'r', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(chord); });
    expect(chord.defaultPrevented).toBe(true);
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('다시 수정');
    expect(host.querySelector('.notice')).toBeNull();
  });
  it('collects unsaved editor input before reload and supports cancel or discard', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    mock.editorSnapshot = '# 저장하지 않은 입력\n';
    mock.openPath.mockResolvedValue({ ...first, content: '# 디스크의 최신 문장\n', revision: 'external' });
    await act(async () => { mock.menuListener?.({ payload: 'reload' }); });
    expect(host.querySelector('#unsaved-title')).toBeTruthy();
    expect(mock.openPath).toHaveBeenCalledTimes(1);
    await act(async () => { Array.from(host.querySelectorAll('button')).find(button => button.textContent === '취소')!.click(); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeTruthy();
    await act(async () => { mock.menuListener?.({ payload: 'reload' }); });
    // A remounted editor reads the new source instead of an old test snapshot.
    mock.editorSnapshot = null;
    await act(async () => { Array.from(host.querySelectorAll('button')).find(button => button.textContent === '저장하지 않음')!.click(); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('디스크의 최신 문장');
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('keeps the current document if reload fails and ignores repeated or composed reloads', async () => {
    await act(async () => { root.render(<App />); });
    for (const options of [{ repeat: true }, { isComposing: true }, { shiftKey: true }]) {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', metaKey: true, bubbles: true, cancelable: true, ...options })); });
    }
    expect(mock.openPath).toHaveBeenCalledTimes(1);
    mock.openPath.mockRejectedValue(new Error('파일을 찾을 수 없습니다.'));
    await act(async () => { mock.menuListener?.({ payload: 'reload' }); });
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('첫 문서');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('파일을 찾을 수 없습니다');
  });
  it('does not reload an unsaved new document', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'new' }); });
    expect(tabNames()).toEqual(['first', '제목 없는 문서']);
    expect(page().querySelector<HTMLButtonElement>('[aria-label="새로고침"]')?.disabled).toBe(true);
    await act(async () => { mock.menuListener?.({ payload: 'reload' }); });
    expect(mock.openPath).toHaveBeenCalledTimes(1);
    expect(page().querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
  });
  it('preserves input typed while disk reload is in flight', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    let finishReload!: (value: typeof first) => void;
    mock.openPath.mockImplementation(() => new Promise(resolve => { finishReload = resolve; }));
    await act(async () => { mock.menuListener?.({ payload: 'reload' }); });
    await act(async () => { mock.menuListener?.({ payload: 'reload' }); });
    expect(mock.openPath).toHaveBeenCalledTimes(2);
    mock.editorSnapshot = '# 새로고침 중 입력\n';
    await act(async () => { finishReload({ ...first, content: '# 디스크 변경\n' }); });
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('새로고침을 중단했습니다');
  });
  it('opens Finder documents read-first and switches with one edit/done button without exposing raw tabs', async () => {
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('첫 문서');
    expect(host.querySelector('[aria-label="문서 모드"]')).toBeNull();
    expect(Array.from(host.querySelectorAll('button')).some(button => button.textContent === '원문' || button.textContent === '읽기' || button.textContent === '저장')).toBe(false);
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!.click(); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="저장하고 읽기로 돌아가기"]')!.click(); });
    expect(host.querySelector('article .nb-heading')?.textContent).toBe('첫 문서');
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
    await act(async () => { mock.closeListener?.(); });
    expect(mock.confirmClose).toHaveBeenCalledOnce();
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('Done collects the latest editor snapshot, saves it and returns to reading', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!.click(); });
    mock.editorSnapshot = '# 첫 문서\n\n마지막으로 입력한 문장\n';
    mock.saveDocument.mockImplementation(async (_document, content) => ({ ...first, content, revision: 'saved' }));
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="저장하고 읽기로 돌아가기"]')!.click(); });
    expect(mock.saveDocument).toHaveBeenCalledWith(first, '\uFEFF# 첫 문서\r\n\r\n마지막으로 입력한 문장\r\n');
    expect(host.querySelector('article')?.textContent).toContain('마지막으로 입력한 문장');
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
    expect(host.querySelector('[aria-label="문서 편집"]')).toBeTruthy();
  });
  it('routes the native toggle menu through the same edit/save action and ignores it while saving', async () => {
    await act(async () => { root.render(<App />); });
    const edit = host.querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!;
    expect(edit.dataset.tipKeys).toBe('⌘↵');
    expect(edit.getAttribute('aria-keyshortcuts')).toBe('Meta+Enter');
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    mock.editorSnapshot = '# 첫 문서\n\n단축키로 저장한 내용\n';
    let finishSave!: (value: typeof first) => void;
    mock.saveDocument.mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(mock.saveDocument).toHaveBeenCalledOnce();
    await act(async () => { finishSave({ ...first, content: '\uFEFF# 첫 문서\r\n\r\n단축키로 저장한 내용\r\n', revision: 'saved' }); });
    expect(host.querySelector('article')?.textContent).toContain('단축키로 저장한 내용');
    expect(host.querySelector('[aria-label="문서 편집"]')).toBeTruthy();
  });
  it('blocks the native edit toggle while the unsaved-changes dialog is open', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    mock.editorSnapshot = '# 첫 문서\n\n저장하지 않은 내용\n';
    await act(async () => { mock.closeListener?.(); });
    expect(host.querySelector('[role="alertdialog"]')).toBeTruthy();
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('[role="alertdialog"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('performs the native DOM Cmd+Enter action when consuming WKWebView menu fallback', async () => {
    await act(async () => { root.render(<App />); });
    const editKey = new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(editKey); });
    expect(editKey.defaultPrevented).toBe(true);
    const editor = host.querySelector<HTMLElement>('[aria-label="시각 편집 테스트"]')!;
    expect(editor).toBeTruthy();
    const editorKeymap = vi.fn(); editor.addEventListener('keydown', editorKeymap);
    mock.editorSnapshot = '# 첫 문서\n\n네이티브 단축키 입력\n';
    mock.saveDocument.mockImplementation(async (_document, content) => ({ ...first, content, revision: 'saved' }));
    const doneKey = new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { editor.dispatchEvent(doneKey); });
    expect(doneKey.defaultPrevented).toBe(true);
    expect(editorKeymap).not.toHaveBeenCalled();
    expect(mock.saveDocument).toHaveBeenCalledOnce();
    expect(host.querySelector('article')?.textContent).toContain('네이티브 단축키 입력');
    expect(host.querySelector('[aria-label="문서 편집"]')).toBeTruthy();
  });
  it('keeps native editor composition mounted until Korean input composition has ended', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    const editor = host.querySelector('[aria-label="시각 편집 테스트"]')!;
    editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(mock.saveDocument).not.toHaveBeenCalled();
    editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('article .nb-heading')).toBeTruthy();
  });
  it('captures browser Cmd+Enter before editor keymaps and ignores the retired chord, repeats and composition', async () => {
    mock.native = false;
    await act(async () => { root.render(<App />); });
    for (const options of [
      { key: 'U', metaKey: true, shiftKey: true },
      { key: 'Enter', metaKey: true, shiftKey: true },
      { key: 'Enter', metaKey: true, altKey: true },
      { key: 'Enter', metaKey: true, isComposing: true },
      { key: 'Enter', metaKey: true, repeat: true },
    ]) await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { ...options, bubbles: true, cancelable: true })); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeNull();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true })); });
    const editor = host.querySelector<HTMLElement>('[aria-label="시각 편집 테스트"]')!;
    expect(editor).toBeTruthy();
    const editorKeymap = vi.fn();
    editor.addEventListener('keydown', editorKeymap);
    const normalEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    editor.dispatchEvent(normalEnter);
    expect(normalEnter.defaultPrevented).toBe(false);
    expect(editorKeymap).toHaveBeenCalledOnce();
    const done = new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true });
    await act(async () => { editor.dispatchEvent(done); });
    expect(done.defaultPrevented).toBe(true);
    expect(editorKeymap).toHaveBeenCalledOnce();
    expect(host.querySelector('article .nb-heading')).toBeTruthy();
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('blocks the native edit toggle while a disk-conflict dialog is open', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    mock.editorSnapshot = '# 첫 문서\n\n편집한 내용\n';
    mock.saveDocument.mockRejectedValue({ code: 'CONFLICT', message: '디스크 파일 변경' });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('#conflict-title')).toBeTruthy();
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(mock.saveDocument).toHaveBeenCalledOnce();
    expect(host.querySelector('#conflict-title')).toBeTruthy();
  });
  it('ignores the native edit toggle when no document is open', async () => {
    mock.takePendingPaths.mockResolvedValue([]);
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('.empty-state')).toBeTruthy();
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeNull();
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('keeps the draft and edit view when Done cannot save', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!.click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    mock.saveDocument.mockRejectedValue(new Error('파일을 저장할 수 없습니다.'));
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="저장하고 읽기로 돌아가기"]')!.click(); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeTruthy();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('파일을 저장할 수 없습니다.');
  });
  it('keeps late editor input when typing continues while Done is saving', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!.click(); });
    mock.editorSnapshot = '# 첫 문서\n\n저장 시작 전\n';
    let finishSave!: (value: typeof first) => void;
    mock.saveDocument.mockImplementation(() => new Promise(resolve => { finishSave = resolve; }));
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="저장하고 읽기로 돌아가기"]')!.click(); });
    mock.editorSnapshot = '# 첫 문서\n\n저장 시작 전\n저장 중 입력한 글\n';
    await act(async () => { finishSave({ ...first, content: '\uFEFF# 첫 문서\r\n\r\n저장 시작 전\r\n', revision: 'saved' }); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeTruthy();
    expect(host.querySelector('[role="status"]')?.textContent).toContain('추가한 변경 사항은 아직 저장하지 않았습니다');
  });
  it('stays in edit mode when saving a new document is cancelled', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { Array.from(host.querySelectorAll<HTMLButtonElement>('.toolbar-start button')).find(button => button.textContent === '새로 만들기')!.click(); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="저장하고 읽기로 돌아가기"]')!.click(); });
    expect(mock.saveDocumentAs).toHaveBeenCalledOnce();
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
  });
  it('reads wiki links and footnotes as a link and a superscript, and opens them in the visual editor (a save keeps them)', async () => {
    mock.openPath.mockResolvedValue({ ...first, content: '[[다른 문서]] 참고\n\n각주[^1]\n\n[^1]: 설명\n\n::: note\n확장 블록\n:::\n' });
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('article a.nb-wiki-link')?.textContent).toBe('다른 문서');
    expect(host.querySelector('article sup.nb-footnote-ref')?.textContent).toBe('1');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!.click(); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('.notice')).toBeNull();
  });
  it('opens Notion blocks, HTML, frontmatter and equations in the visual editor', async () => {
    mock.openPath.mockResolvedValue({ ...first, content: '---\ntitle: 문서\n---\n\n<callout icon="💡">\n중요한 내용\n</callout>\n\n<div class="note">HTML</div>\n\n$$\nx+y\n$$\n' });
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('article .nb-callout')).toBeTruthy();
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="문서 편집"]')!.click(); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('.notice')).toBeNull();
  });
  it('can edit, save and reopen editor-generated empty nested lists', async () => {
    const content = '* 부모 항목\n\n  * 자식 항목\n\n    * 손자 항목\n    * <br />\n\n마지막 문장\n';
    mock.openPath.mockResolvedValue({ ...first, content });
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    mock.editorSnapshot = `${content}\n회귀 검증 문장\n`;
    mock.saveDocument.mockImplementation(async (_document, savedContent) => ({ ...first, content: savedContent, revision: 'saved' }));
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(mock.saveDocument).toHaveBeenCalledOnce();
    const saved = mock.saveDocument.mock.calls[0][1];
    mock.openPath.mockResolvedValue({ ...first, content: saved, revision: 'saved' });
    await act(async () => { mock.openListener?.(['/first.md']); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain('지원하지 않습니다');
  });
  it('retains a Finder open event received while another file is still opening', async () => {
    let finishOpen!: (value: typeof first) => void;
    mock.openPath.mockImplementation(path => path === '/first.md' ? new Promise(resolve => { finishOpen = resolve; }) : Promise.resolve(second));
    await act(async () => { root.render(<App />); });
    expect(mock.openPath).toHaveBeenCalledWith('/first.md');
    await act(async () => { mock.openListener?.(['/second.md']); });
    expect(mock.openPath).toHaveBeenCalledTimes(1);
    await act(async () => { finishOpen(first); });
    expect(mock.openPath).toHaveBeenCalledWith('/second.md');
    expect(tabNames()).toEqual(['first', 'second']);
    expect(page().querySelector('article .nb-heading')?.textContent).toBe('두 번째');
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('exposes a persistent toolbar dark toggle and updates the native titlebar without changing the document', async () => {
    await act(async () => { root.render(<App />); });
    const toggle = host.querySelector<HTMLButtonElement>('[aria-label="다크모드 켜기"]')!;
    expect(toggle).toBeTruthy();
    await act(async () => { toggle.click(); });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.appearance).toBe('dark');
    expect(localStorage.getItem('markdown:theme')).toBe('dark');
    expect(mock.setWindowTheme).toHaveBeenLastCalledWith('dark');
    expect(host.querySelector('[aria-label="밝은 모드로 전환"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[aria-label="저장하지 않은 변경 사항"]')).toBeNull();
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('restores the saved dark preference and can return to light with one toolbar click', async () => {
    localStorage.setItem('markdown:theme', 'dark');
    await act(async () => { root.render(<App />); });
    expect(document.documentElement.dataset.appearance).toBe('dark');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="밝은 모드로 전환"]')!.click(); });
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('markdown:theme')).toBe('light');
    expect(mock.setWindowTheme).toHaveBeenLastCalledWith('light');
  });
  it('follows system appearance changes while keeping the system preference', async () => {
    systemDark = true;
    await act(async () => { root.render(<App />); });
    expect(document.documentElement.dataset.theme).toBe('system');
    expect(host.querySelector('[aria-label="밝은 모드로 전환"]')).toBeTruthy();
    expect(mock.setWindowTheme).toHaveBeenLastCalledWith(null);
    await act(async () => { mediaChanged?.({ matches: false }); });
    expect(document.documentElement.dataset.appearance).toBe('light');
    expect(host.querySelector('[aria-label="다크모드 켜기"]')).toBeTruthy();
    expect(localStorage.getItem('markdown:theme')).toBe('system');
  });
});

describe('toolbar in the Mac title bar', () => {
  const frame = () => host.querySelector<HTMLElement>('.tab-host')!;
  it('leaves room for the window buttons, except in full screen where they are hidden', async () => {
    await act(async () => { root.render(<App />); });
    expect(frame().classList.contains('in-title-bar')).toBe(true);
    await act(async () => { mock.fullscreen!(true); });
    expect(frame().classList.contains('in-title-bar')).toBe(false);
    await act(async () => { mock.fullscreen!(false); });
    expect(frame().classList.contains('in-title-bar')).toBe(true);
  });
  it('moves the window by the toolbar, but not from the open menu, and by the backdrop of a dialog', async () => {
    await act(async () => { root.render(<App />); });
    expect(page().querySelector('.toolbar')!.getAttribute('data-tauri-drag-region')).toBe('deep');
    expect(page().querySelector('.settings-anchor')!.getAttribute('data-tauri-drag-region')).toBe('false');
    await act(async () => { page().querySelector<HTMLButtonElement>('.edit-toggle')!.click(); });
    await act(async () => { page().querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    await act(async () => { mock.menuListener?.({ payload: 'close-tab' }); });
    expect(page().querySelector('.dialog-backdrop')!.getAttribute('data-tauri-drag-region')).toBe('');
  });
  it('keeps the system title bar on Windows and in the browser', async () => {
    vi.stubGlobal('navigator', { ...navigator, platform: 'Win32' });
    await act(async () => { root.render(<App />); });
    expect(frame().classList.contains('in-title-bar')).toBe(false);
    expect(page().querySelector('.toolbar')!.hasAttribute('data-tauri-drag-region')).toBe(false);
  });
  it('tells the styles the zoom, so the toolbar keeps its height and stays in line with the window buttons', async () => {
    await act(async () => { root.render(<App />); });
    const scales = () => ['.toolbar', '.tab-strip'].map(name => host.querySelector<HTMLElement>(name)!.style.getPropertyValue('--zoom'));
    expect(scales()).toEqual(['1', '1']);
    await act(async () => { mock.menuListener?.({ payload: 'zoom-in' }); });
    expect(scales()).toEqual(['1.1', '1.1']);
    // Inherited by the whole window it would restyle every block of every document.
    expect(frame().style.getPropertyValue('--zoom')).toBe('');
  });
});

describe('toolbar and recent-file sidebar', () => {
  const toolbarButton = (text: string) => Array.from(page().querySelectorAll<HTMLButtonElement>('.toolbar-start button')).find(button => button.textContent === text);
  const sidebar = () => page().querySelector<HTMLElement>('aside.recent-sidebar[aria-label="최근 연 파일"]');
  const rows = () => Array.from(sidebar()?.querySelectorAll<HTMLElement>('.recent-row') ?? []);
  const names = () => rows().map(row => row.querySelector('.recent-name')?.textContent);
  const row = (name: string) => rows().find(item => item.querySelector('.recent-name')?.textContent === name)!;
  const toggle = () => page().querySelector<HTMLButtonElement>('[aria-label="사이드바 열기 또는 닫기"]');
  const stored = () => (JSON.parse(localStorage.getItem('markdown:recent-files')!) as { path: string }[]).map(file => file.path);
  const press = async (options: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...options });
    await act(async () => { window.dispatchEvent(event); });
    return event;
  };
  const seed = () => localStorage.setItem('markdown:recent-files', JSON.stringify([{ path: '/Users/me/Documents/영상/second.md', name: 'second.md' }, { path: '/Users/me/Desktop/memo.md', name: 'memo.md' }]));
  beforeEach(() => { mock.openPath.mockImplementation(async (path: string) => path === '/first.md' ? first : { ...second, path, name: path.split('/').pop()! }); });

  it('lays out the toolbar with Trash between Outline and Edit on macOS', async () => {
    await act(async () => { root.render(<App />); });
    const start = Array.from(host.querySelector('.toolbar-start')!.children);
    expect(start.map(item => item.getAttribute('aria-label') ?? item.className)).toEqual(['사이드바 열기 또는 닫기', 'button quiet new-button', 'button quiet open-button', 'button quiet save-button', 'button proposal-start']);
    expect(host.querySelector('.app-mark')).toBeNull();
    const tip = ({ dataset, title }: HTMLElement) => dataset.tip ? [dataset.tip, dataset.tipKeys].filter(Boolean).join(' ') : title;
    expect(tip(toggle()!)).toBe('사이드바 ⌘⇧R, ⌘\\');
    expect(tip(toolbarButton('새로 만들기')!)).toBe('새로 만들기 ⌘T');
    expect(tip(toolbarButton('열기')!)).toBe('열기 ⌘O');
    expect(tip(toolbarButton('저장하기')!)).toBe('저장하기 ⌘S');
    expect(toolbarButton('파일 열기')).toBeUndefined();
    const end = Array.from(host.querySelectorAll<HTMLButtonElement>('.toolbar-end > button'));
    expect(end.map(button => button.getAttribute('aria-label'))).toEqual(['페이지 전체 복사', '찾기', '같은 문서 새 창', '새로고침', '목차 열기 또는 닫기', '휴지통으로 이동', '문서 편집', '다크모드 켜기']);
    expect(end.slice(0, 5).map(tip)).toEqual(['페이지 전체 복사', '찾기 ⌘F', '같은 문서 새 창', '새로고침 ⌘R', '목차 ⌘⇧T']);
    expect(host.querySelector('.toolbar-end')!.lastElementChild?.className).toBe('settings-anchor');
  });

  it('keeps New and Open without a document, and hides the sidebar toggle, Find and the sidebar shortcut', async () => {
    mock.takePendingPaths.mockResolvedValue([]);
    await act(async () => { root.render(<App />); });
    expect(toolbarButton('새로 만들기')).toBeTruthy();
    expect(toolbarButton('열기')).toBeTruthy();
    expect(toggle()).toBeNull();
    expect(host.querySelector('[aria-label="찾기"]')).toBeNull();
    const chord = await press({ key: '\\', code: 'Backslash', metaKey: true });
    expect(chord.defaultPrevented).toBe(true);
    expect(localStorage.getItem('markdown:sidebar')).toBe('open');
    await act(async () => { toolbarButton('새로 만들기')!.click(); });
    expect(host.querySelector('.status-bar')?.textContent).toContain('새 문서 · 아직 저장하지 않음');
    expect(host.querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
  });

  it('creates a new document from the toolbar New button', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { toolbarButton('새로 만들기')!.click(); });
    expect(tabNames()).toEqual(['first', '제목 없는 문서']);
    expect(page().querySelector('[aria-label="시각 편집 테스트"]')).toBeTruthy();
    expect(page().querySelector('[aria-label="파일 경로 복사"]')).toBeNull();
    expect(page().querySelector('.status-bar')?.textContent).toContain('새 문서 · 아직 저장하지 않음');
  });

  it('opens the find bar from the toolbar Find button', async () => {
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('[aria-label="문서에서 찾기"]')).toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="찾기"]')!.click(); });
    expect(host.querySelector('[aria-label="문서에서 찾기"]')).toBeTruthy();
    expect(document.activeElement).toBe(host.querySelector('[aria-label="문서에서 찾기"]'));
  });

  it('removes New document from the more menu and keeps Save As and source editing', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="더 보기"]')!.click(); });
    const menu = host.querySelector('.settings-menu')!;
    expect(Array.from(menu.children).map(item => item.tagName === 'BUTTON' ? item.textContent : item.className)).toEqual(['다른 이름으로 저장⇧⌘S', 'menu-rule', '고급: Markdown 원문 편집']);
    expect(menu.textContent).not.toContain('새 문서');
  });

  it('keeps Same document in new window, Reload and Outline working in place', async () => {
    mock.duplicateWindow.mockImplementation(async (_view, data) => ({ id: 'group', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'linked-1/1'], data }));
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="목차 열기 또는 닫기"]')!.click(); });
    expect(host.querySelector('aside.outline')).toBeTruthy();
    expect(Array.from(host.querySelector('.workspace')!.children).map(item => item.className.split(' ')[0])).toEqual(['recent-sidebar', 'panel-resizer', 'document-scroll', 'panel-resizer', 'outline']); // the outline sits right of the page
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="새로고침"]')!.click(); });
    expect(mock.openPath).toHaveBeenCalledTimes(2);
    expect(mock.openPath).toHaveBeenLastCalledWith('/first.md');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="같은 문서 새 창"]')!.click(); });
    expect(mock.duplicateWindow).toHaveBeenCalledOnce();
  });

  it('drags the panel borders to resize the outline (right) and the recent-file sidebar (left), keeps the widths and resets on double click', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { page().querySelector<HTMLButtonElement>('[aria-label="목차 열기 또는 닫기"]')!.click(); });
    const border = (label: string) => page().querySelector<HTMLElement>(`[role="separator"][aria-label="${label}"]`)!;
    const drag = async (target: HTMLElement, from: number, to: number) => act(async () => {
      for (const [type, x] of [['pointerdown', from], ['pointermove', to], ['pointerup', to]] as const) target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x }));
    });
    expect(page().querySelector<HTMLElement>('aside.outline')!.style.width).toBe('240px');
    await drag(border('목차 칸 너비'), 900, 800); // the outline grows as its left border moves left
    expect(page().querySelector<HTMLElement>('aside.outline')!.style.width).toBe('340px');
    await drag(border('최근 파일 칸 너비'), 248, 1000); // clamped
    expect(sidebar()!.style.width).toBe('520px');
    expect([localStorage.getItem('markdown:outline-width'), localStorage.getItem('markdown:sidebar-width')]).toEqual(['340', '520']);
    await act(async () => { border('최근 파일 칸 너비').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(sidebar()!.style.width).toBe('248px');
    expect(localStorage.getItem('markdown:sidebar-width')).toBeNull();
    await act(async () => { border('목차 칸 너비').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
    expect(page().querySelector<HTMLElement>('aside.outline')!.style.width).toBe('356px');
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => { root.render(<App />); });
    await act(async () => { page().querySelector<HTMLButtonElement>('[aria-label="목차 열기 또는 닫기"]')!.click(); });
    expect(page().querySelector<HTMLElement>('aside.outline')!.style.width).toBe('356px');
  });

  it('lists recent files with parent folders, highlights the open document and opens another one', async () => {
    seed();
    await act(async () => { root.render(<App />); });
    expect(sidebar()!.querySelector('.recent-sidebar-label')?.textContent).toBe('최근 연 파일');
    expect(names()).toEqual(['first.md', 'second.md', 'memo.md']);
    expect(rows().map(item => item.querySelector('small')?.textContent)).toEqual(['/', 'Documents/영상', 'me/Desktop']);
    expect(rows().map(item => item.querySelector('.recent-open')!.getAttribute('title'))).toEqual(['/first.md', '/Users/me/Documents/영상/second.md', '/Users/me/Desktop/memo.md']);
    expect(rows().map(item => item.classList.contains('current'))).toEqual([true, false, false]);
    expect(row('first.md').querySelector('.recent-open')!.getAttribute('aria-current')).toBe('true');
    expect(row('second.md').querySelector('.recent-open')!.hasAttribute('aria-current')).toBe(false);
    expect(mock.existingPaths).toHaveBeenLastCalledWith(['/first.md', '/Users/me/Documents/영상/second.md', '/Users/me/Desktop/memo.md']);
    expect(sidebar()!.querySelector('button button')).toBeNull();
    await act(async () => { row('first.md').querySelector<HTMLButtonElement>('.recent-open')!.click(); });
    expect(mock.openPath).toHaveBeenCalledTimes(1);
    await act(async () => { row('second.md').querySelector<HTMLButtonElement>('.recent-open')!.click(); });
    expect(mock.openPath).toHaveBeenLastCalledWith('/Users/me/Documents/영상/second.md');
    expect(page().querySelector('article')?.textContent).toContain('두 번째');
    expect(tabNames()).toEqual(['first', 'second']);
    expect(names()).toEqual(['second.md', 'first.md', 'memo.md']);
    expect(row('second.md').classList.contains('current')).toBe(true);
    expect(row('first.md').classList.contains('current')).toBe(false);
  });

  it('appends pages of ten in the sidebar and checks only paths displayed so far', async () => {
    const files = Array.from({ length: 24 }, (_, index) => ({ path: `/docs/${index + 1}.md`, name: `${index + 1}.md` }));
    localStorage.setItem('markdown:recent-files', JSON.stringify(files));
    await act(async () => { root.render(<App />); });
    const more = () => sidebar()!.querySelector<HTMLButtonElement>('[aria-label="최근 파일 더 보기"]');
    const expectedNames = ['first.md', ...files.map(file => file.name)];
    const expectedPaths = ['/first.md', ...files.map(file => file.path)];
    expect(names()).toEqual(expectedNames.slice(0, 10));
    expect(mock.existingPaths).toHaveBeenLastCalledWith(expectedPaths.slice(0, 10));
    await act(async () => { more()!.click(); });
    expect(names()).toEqual(expectedNames.slice(0, 20));
    expect(mock.existingPaths).toHaveBeenLastCalledWith(expectedPaths.slice(0, 20));
    await act(async () => { more()!.click(); });
    expect(names()).toEqual(expectedNames);
    expect(mock.existingPaths).toHaveBeenLastCalledWith(expectedPaths);
    expect(more()).toBeNull();
    expect(stored()).toEqual(expectedPaths);
  });

  it('opens a recent file in a new tab and keeps unsaved changes in the first tab', async () => {
    seed();
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'toggle-edit' }); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="테스트 문장 입력"]')!.click(); });
    await act(async () => { row('memo.md').querySelector<HTMLButtonElement>('.recent-open')!.click(); });
    expect(host.querySelector('#unsaved-title')).toBeNull();
    expect(mock.openPath).toHaveBeenCalledTimes(2);
    expect(tabNames()).toEqual(['first', 'memo']);
    expect(page().querySelector('.recent-row.current .recent-name')?.textContent).toBe('memo.md');
    await act(async () => { host.querySelector<HTMLElement>('[role="tab"][data-tab-id="1"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
    expect(page().querySelector('.status-bar')?.textContent).toContain('저장하지 않은 변경 사항');
  });

  it('removes a file only from the list and storage with the hover X button', async () => {
    seed();
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('[aria-label="first.md 목록에서 빼기"]')).toBeNull();
    const forget = host.querySelector<HTMLButtonElement>('[aria-label="memo.md 목록에서 빼기"]')!;
    expect(forget.title).toBe('목록에서 빼기');
    expect(forget.parentElement).toBe(row('memo.md'));
    await act(async () => { forget.click(); });
    expect(names()).toEqual(['first.md', 'second.md']);
    expect(stored()).toEqual(['/first.md', '/Users/me/Documents/영상/second.md']);
    expect(mock.openPath).toHaveBeenCalledTimes(1);
    expect(host.querySelector('.recent-row.current .recent-name')?.textContent).toBe('first.md');
  });

  it('shows missing files dimmed and disabled, rechecks on window focus, and still lets X remove them', async () => {
    seed();
    await act(async () => { root.render(<App />); });
    expect(rows().some(item => item.classList.contains('missing'))).toBe(false);
    mock.existingPaths.mockImplementation(async (paths: string[]) => paths.map(path => !path.endsWith('memo.md')));
    await act(async () => { mock.focusListener?.(); });
    const missing = row('memo.md');
    expect(missing.classList.contains('missing')).toBe(true);
    const open = missing.querySelector<HTMLButtonElement>('.recent-open')!;
    expect(open.disabled).toBe(true);
    expect(open.title).toBe('파일을 찾을 수 없습니다. 옮겼거나 지웠을 수 있습니다.');
    expect(missing.querySelector('small')?.textContent).toBe('파일을 찾을 수 없음');
    expect(row('second.md').classList.contains('missing')).toBe(false);
    await act(async () => { open.click(); });
    expect(mock.openPath).toHaveBeenCalledTimes(1);
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="memo.md 목록에서 빼기"]')!.click(); });
    expect(names()).toEqual(['first.md', 'second.md']);
    expect(stored()).not.toContain('/Users/me/Desktop/memo.md');
  });

  it('shows one line when the recent list is empty', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'new' }); });
    localStorage.removeItem('markdown:recent-files');
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'markdown:recent-files' })); });
    expect(rows()).toEqual([]);
    expect(sidebar()!.querySelector('.recent-sidebar-empty')?.textContent).toBe('최근에 연 파일이 없습니다.');
  });

  it('toggles the sidebar with the button, Cmd/Ctrl+Backslash and the native menu, and remembers the state', async () => {
    await act(async () => { root.render(<App />); });
    expect(sidebar()).toBeTruthy();
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    expect(toggle()!.classList.contains('active')).toBe(true);
    await act(async () => { toggle()!.click(); });
    expect(sidebar()).toBeNull();
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
    expect(toggle()!.classList.contains('active')).toBe(false);
    expect(localStorage.getItem('markdown:sidebar')).toBe('closed');
    const chord = await press({ key: '\\', code: 'Backslash', metaKey: true });
    expect(chord.defaultPrevented).toBe(true);
    expect(sidebar()).toBeTruthy();
    expect(localStorage.getItem('markdown:sidebar')).toBe('open');
    await press({ key: '₩', code: 'Backslash', ctrlKey: true });
    expect(sidebar()).toBeNull();
    for (const options of [{ shiftKey: true, metaKey: true }, { altKey: true, metaKey: true }, { metaKey: true, ctrlKey: true }, {}, { metaKey: true, repeat: true }]) {
      const ignored = await press({ key: '\\', code: 'Backslash', ...options });
      expect(sidebar()).toBeNull();
      if (!options.metaKey || options.ctrlKey || options.shiftKey || options.altKey) expect(ignored.defaultPrevented).toBe(false);
    }
    await act(async () => { mock.menuListener?.({ payload: 'sidebar' }); });
    expect(sidebar()).toBeTruthy();
    await act(async () => { mock.menuListener?.({ payload: 'sidebar' }); });
    expect(sidebar()).toBeNull();
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await act(async () => { root.render(<App />); });
    expect(sidebar()).toBeNull();
    expect(toggle()!.getAttribute('aria-pressed')).toBe('false');
  });

  it('routes Mac panel shortcuts by key position without reloading or creating tabs', async () => {
    await act(async () => { root.render(<App />); });
    const outline = () => page().querySelector('aside.outline');
    const chord = { metaKey: true, shiftKey: true };
    expect((await press({ ...chord, code: 'KeyR', key: 'R' })).defaultPrevented).toBe(true);
    expect(sidebar()).toBeNull();
    expect(outline()).toBeNull();
    expect((await press({ ...chord, code: 'KeyT', key: 'ㅅ' })).defaultPrevented).toBe(true);
    expect(outline()).toBeTruthy();
    expect(sidebar()).toBeNull();
    await press({ ...chord, key: 'r' });
    await press({ ...chord, key: 't' });
    expect(sidebar()).toBeTruthy();
    expect(outline()).toBeNull();
    expect(mock.openPath).toHaveBeenCalledOnce();
    expect(tabNames()).toHaveLength(1);
  });

  it('keeps the outline local to the active tab for menu actions and keyboard shortcuts', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { mock.menuListener?.({ payload: 'outline' }); });
    expect(page().querySelector('aside.outline')).toBeTruthy();
    await act(async () => { mock.openListener?.(['/second.md']); });
    expect(page().querySelector('aside.outline')).toBeNull();
    await press({ metaKey: true, shiftKey: true, code: 'KeyT', key: 'T' });
    expect(host.querySelectorAll('aside.outline')).toHaveLength(2);
    await act(async () => { mock.menuListener?.({ payload: 'outline' }); });
    expect(page().querySelector('aside.outline')).toBeNull();
    expect(host.querySelectorAll('aside.outline')).toHaveLength(1);
  });

  it('ignores repeats, composition and unrelated modifiers for panel shortcuts', async () => {
    await act(async () => { root.render(<App />); });
    for (const key of ['r', 't']) {
      for (const options of [{ repeat: true }, { isComposing: true }, { shiftKey: false, altKey: true }, { ctrlKey: true }, { metaKey: false }]) {
        const event = await press({ metaKey: true, shiftKey: true, key, ...options });
        if (options.altKey || options.ctrlKey || options.metaKey === false) expect(event.defaultPrevented).toBe(false);
        expect(sidebar()).toBeTruthy();
        expect(page().querySelector('aside.outline')).toBeNull();
      }
    }
  });

  it('leaves Ctrl+Alt and Windows toolbar hints unchanged', async () => {
    vi.stubGlobal('navigator', { ...navigator, platform: 'Win32' });
    await act(async () => { root.render(<App />); });
    expect(toggle()!.dataset.tipKeys).toBe('Ctrl+\\');
    expect(page().querySelector('.outline-toggle')!.hasAttribute('data-tip-keys')).toBe(false);
    for (const key of ['r', 't']) expect((await press({ ctrlKey: true, altKey: true, key })).defaultPrevented).toBe(false);
  });

  it('opens the sidebar by default and does not toggle it during Korean composition', async () => {
    await act(async () => { root.render(<App />); });
    expect(sidebar()).toBeTruthy();
    window.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    const chord = await press({ key: '\\', code: 'Backslash', metaKey: true });
    expect(chord.defaultPrevented).toBe(true);
    expect(sidebar()).toBeTruthy();
    window.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await press({ key: '\\', code: 'Backslash', metaKey: true });
    expect(sidebar()).toBeNull();
  });
});
