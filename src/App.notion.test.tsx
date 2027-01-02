import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

// App with the real Notion editor in both modes (App.test.tsx stubs the editable editor).
const mock = vi.hoisted(() => ({
  menuListener: undefined as undefined | ((event: { payload: string }) => void),
  closeListener: undefined as undefined | ((quitting?: boolean) => void),
  openPath: vi.fn(), changeProposal: vi.fn(), saveDocument: vi.fn(), saveDocumentAs: vi.fn(), confirmClose: vi.fn(), openExternal: vi.fn(), resolveLocalImage: vi.fn(), openLocal: vi.fn(), revealPath: vi.fn(), renameDocument: vi.fn(), sharedSnapshot: vi.fn(), sharedCommit: vi.fn(), sharedUpdate: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke })); // native pasteboard: no real clipboard is touched
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, callback: typeof mock.menuListener) => { if (name === 'menu-action') mock.menuListener = callback; return () => {}; } }));
// These tests count native calls; update news has its own tests.
vi.mock('./updates', () => ({ useUpdate: () => ({ update: null, download: () => {}, restart: () => {} }), releaseUrl: () => '' }));
vi.mock('./native', () => ({
  isNative: () => true, onFullscreen: async () => () => {},
  onOpenPaths: async () => () => {},
  onCloseRequested: async (callback: typeof mock.closeListener) => { mock.closeListener = callback; return () => {}; },
  takePendingPaths: async () => ['/docs/문서.md'], openPath: mock.openPath,
  changeProposal: mock.changeProposal, saveDocument: mock.saveDocument, saveDocumentAs: mock.saveDocumentAs, confirmClose: mock.confirmClose,
  resolveLocalImage: mock.resolveLocalImage, pickAndOpen: vi.fn(), openExternal: mock.openExternal, openLocal: mock.openLocal, revealPath: mock.revealPath,
  setWindowTheme: async () => {}, setPageZoom: async () => {}, windowLabel: () => 'main',
  renameDocument: mock.renameDocument, sharedSnapshot: mock.sharedSnapshot, sharedCommit: mock.sharedCommit, sharedUpdate: mock.sharedUpdate, sharedRelease: async () => null, onSharedDocument: async () => () => {}, sharedDetach: async () => {},
  existingPaths: async (paths: string[]) => paths.map(() => true), onWindowFocus: async () => () => {},
  reportTabs: async () => {}, takeTabSeeds: async () => [], openPendingReview: async () => null, focusOpenPath: async () => false, newWindow: vi.fn(), tabDragStart: async () => {}, onWindowEvent: async () => () => {},
}));

// BOM, CRLF, extra blank lines and trailing spaces: the editor's own serialization would not give these bytes back.
const CONTENT = [
  '﻿---', 'title: 문서', '---', '', '# 개요', '', '본문  ', '', '',
  '<toggle heading="h2">', '접는 제목', '', '숨은 자식 문장', '</toggle>', '',
  '<callout icon="💡" color="gray_bg">', '콜아웃 글', '</callout>', '',
  '<div class="note">보존할 HTML</div>', '',
  '[다음 문서](../다음%20문서.md) [웹](https://example.com) [위로](#개요)', '',
  '![그림](그림.png)', '',
].join('\r\n');
const file = { path: '/docs/문서.md', name: '문서.md', content: CONTENT, revision: 'r1' };

let host: HTMLDivElement;
let root: Root;
beforeAll(async () => { await import('./notion/NotionEditor'); });
beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  mock.openPath.mockImplementation(async (path: string) => path === file.path ? file : { path, name: '다음 문서.md', content: '# 다음 문서\n', revision: 'r2' });
  mock.confirmClose.mockResolvedValue(undefined);
  mock.sharedSnapshot.mockResolvedValue(null);
  mock.renameDocument.mockImplementation(async (path: string, name: string) => ({ path: path.replace(/[^/]+$/, name), name }));
  mock.resolveLocalImage.mockResolvedValue('asset://그림.png');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  window.requestAnimationFrame = callback => { callback(0); return 0; };
  HTMLElement.prototype.scrollTo = vi.fn();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); });

const doc = () => host.querySelector<HTMLElement>('.nb-doc')!;
const menu = (payload: string) => act(async () => { mock.menuListener?.({ payload }); });
const dirty = () => !!host.querySelector('[aria-label="저장하지 않은 변경 사항"]');
/** jsdom neither scrolls nor draws: `area` really scrolls here, and each frame comes 100 ms after the one before. */
const slideFrames = (area: HTMLElement) => {
  let time = 0;
  window.requestAnimationFrame = callback => { callback(time += 100); return 0; };
  area.scrollTo = vi.fn((options: ScrollToOptions) => { area.scrollTop = options.top!; }) as never;
};
const wait = (ms: number) => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

describe('App with the Notion editor', () => {
  it('reads with the same editor, read-only: Notion blocks, preserved HTML, local image through the document folder', async () => {
    await act(async () => { root.render(<App />); });
    const reader = host.querySelector('article[aria-label="마크다운 읽기 화면"]')!;
    expect(reader.querySelector('.nb-editor > .nb-doc')).toBe(doc());
    expect(doc().getAttribute('contenteditable')).toBe('false');
    expect(doc().querySelector('.nb-callout')).toBeTruthy();
    expect(Array.from(doc().querySelectorAll('.nb-raw'), raw => raw.getAttribute('data-source'))).toEqual(['---\ntitle: 문서\n---', '<div class="note">보존할 HTML</div>']);
    expect(mock.resolveLocalImage).toHaveBeenCalledWith('/docs/문서.md', '그림.png');
    expect(doc().querySelector('img')?.getAttribute('src')).toBe('asset://그림.png');
    expect(host.querySelector('.nb-handle, .nb-toolbar')).toBeNull();
  });

  it('a link to another local file opens it in its default app with its #section; a missing file shows why', async () => {
    mock.openPath.mockResolvedValue({ ...file, content: '[트리](../300%20Outputs/%ED%8A%B8%EB%A6%AC.html#corporate) [폴더](./그림/) [없음](../없음.pdf)\n' });
    mock.openLocal.mockImplementation(async (path: string) => { if (path.endsWith('없음.pdf')) throw { code: 'NOT_FOUND', message: '링크한 파일을 찾을 수 없습니다: /없음.pdf' }; });
    await act(async () => { root.render(<App />); });
    const click = (text: string) => act(async () => { Array.from(doc().querySelectorAll('a')).find(a => a.textContent === text)!.click(); });
    await click('트리');
    expect(mock.openLocal).toHaveBeenLastCalledWith('/300 Outputs/트리.html', 'corporate');
    await click('폴더');
    expect(mock.openLocal).toHaveBeenLastCalledWith('/docs/그림', null);
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(1); // other files never open a tab
    await click('없음');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('찾을 수 없습니다');
  });

  it.each(['/Users/demo/공유 폴더/문서 #1.md', 'C:\\공유 폴더\\문서 #1.md'])('copies the full path as plain text: %s', async path => {
    mock.openPath.mockResolvedValue({ ...file, path, name: '문서 #1.md' });
    mock.invoke.mockResolvedValue(undefined);
    await act(async () => { root.render(<App />); });
    const button = host.querySelector<HTMLButtonElement>('.status-path + button[aria-label="파일 경로 복사"]')!;
    await act(async () => { button.click(); });
    expect(mock.invoke).toHaveBeenCalledExactlyOnceWith('clipboard_write_rich', { plain: path, html: '', notionJson: '', notionText: '' });
    expect(button.title).toBe('파일 경로 복사됨');
    expect(mock.revealPath).not.toHaveBeenCalled();
    expect(dirty()).toBe(false);

    mock.invoke.mockRejectedValueOnce(new Error('pasteboard busy'));
    await act(async () => { button.click(); });
    expect(button.title).toBe('파일 경로 복사');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('파일 경로를 복사하지 못했습니다');
  });

  it('the status bar shows the file location; only ⌘+click opens a folder or shows the file in Finder', async () => {
    mock.revealPath.mockResolvedValue(undefined);
    await act(async () => { root.render(<App />); });
    const crumbs = Array.from(host.querySelectorAll<HTMLElement>('.status-path .status-crumb-name'));
    expect(crumbs.map(crumb => crumb.textContent)).toEqual(['docs', '문서.md']);
    expect(crumbs[1].classList.contains('file')).toBe(true);
    await act(async () => { crumbs[0].click(); });
    expect(mock.revealPath).not.toHaveBeenCalled();
    await act(async () => { crumbs[0].dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })); });
    expect(mock.revealPath).toHaveBeenLastCalledWith('/docs');
    await act(async () => { crumbs[1].dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: true })); });
    expect(mock.revealPath).toHaveBeenLastCalledWith('/docs/문서.md');
    const nav = host.querySelector<HTMLElement>('.status-path')!;
    await act(async () => { nav.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, metaKey: true })); });
    expect(nav.classList.contains('reveal-ready')).toBe(true);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keyup', { metaKey: false })); });
    expect(nav.classList.contains('reveal-ready')).toBe(false);
  });

  it('an image opens large: one click while reading, a double click while editing; Esc, × and the backdrop close it', async () => {
    await act(async () => { root.render(<App />); });
    const viewer = () => host.querySelector<HTMLElement>('[role="dialog"][aria-label="이미지 크게 보기"]');
    const picture = () => doc().querySelector<HTMLImageElement>('.nb-block[data-type="image"] img')!;
    await act(async () => { picture().click(); });
    expect(viewer()?.querySelector('img')?.getAttribute('src')).toBe('asset://그림.png');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('닫기');
    const big = viewer()!.querySelector('img')!;
    await act(async () => { big.click(); });
    expect(viewer()!.querySelector('.image-viewer-stage')!.classList.contains('actual')).toBe(true);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => { window.dispatchEvent(esc); });
    expect(viewer()).toBeNull();
    expect(esc.defaultPrevented).toBe(true);
    await act(async () => { picture().click(); });
    await act(async () => { viewer()!.click(); }); // the backdrop
    expect(viewer()).toBeNull();
    await act(async () => { picture().click(); });
    await act(async () => { host.querySelector<HTMLButtonElement>('.image-viewer-close')!.click(); });
    expect(viewer()).toBeNull();
    await menu('toggle-edit');
    await act(async () => { picture().click(); });
    expect(viewer()).toBeNull(); // one click selects the image block while editing
    await act(async () => { picture().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(viewer()).toBeTruthy();
    expect(dirty()).toBe(false);
  });

  it('"페이지 전체 복사" writes the whole page with its heading colors, while reading and while editing; a failure shows an error', async () => {
    mock.invoke.mockResolvedValue(undefined);
    await act(async () => { root.render(<App />); });
    const copyPage = () => act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="페이지 전체 복사"]')!.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    await copyPage();
    expect(mock.invoke).toHaveBeenCalledOnce();
    const [command, flavors] = mock.invoke.mock.calls[0] as [string, { plain: string; html: string; notionJson: string; notionText: string }];
    expect(command).toBe('clipboard_write_rich');
    expect(flavors.plain).toContain('# 개요');
    expect(flavors.plain).toContain('콜아웃 글');
    expect(flavors.notionJson).toContain('"type":"header"');
    expect(flavors.notionJson).toContain('"toggleable":true,"block_color":"yellow_background"'); // <toggle heading="h2">
    expect(host.querySelector('.nb-toast')!.textContent).toBe('페이지 복사 완료');
    await menu('toggle-edit');
    await copyPage();
    expect(mock.invoke).toHaveBeenCalledTimes(2);
    mock.invoke.mockRejectedValue(new Error('pasteboard busy'));
    await copyPage();
    expect(host.querySelector('.notice.error')?.textContent).toContain('클립보드에 복사하지 못했습니다');
    expect(doc().getAttribute('contenteditable')).toBe('true'); // a failed copy keeps editing
  });

  it('separates the Mac outline shortcut from opening all toggles while editing', async () => {
    await act(async () => { root.render(<App />); });
    await menu('toggle-edit');
    // ProseMirror resolves Mod to Ctrl in jsdom. The window panel shortcut uses Mac modifiers.
    const pressT = async (allToggles: boolean) => {
      const event = new KeyboardEvent('keydown', { key: allToggles ? 't' : 'T', code: 'KeyT', keyCode: 84, metaKey: !allToggles, shiftKey: !allToggles, ctrlKey: allToggles, altKey: allToggles, bubbles: true, cancelable: true });
      await act(async () => { doc().dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
    };
    const opened = () => doc().querySelector('.nb-heading[data-toggle="true"]')!.getAttribute('data-open') === 'true';
    await pressT(false);
    expect(host.querySelector('aside.outline')).toBeTruthy();
    expect(opened()).toBe(false);
    await pressT(true);
    expect(opened()).toBe(true);
    expect(host.querySelector('aside.outline')).toBeTruthy();
    await pressT(false);
    expect(host.querySelector('aside.outline')).toBeNull();
    expect(opened()).toBe(true);
    expect(dirty()).toBe(false);
  });

  it('opening, reading, toggles, edit and back, and closing an unchanged file never dirties or writes it', async () => {
    await act(async () => { root.render(<App />); });
    // Reading: a click and a toggle open/close change only view state.
    await act(async () => { doc().dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    const marker = () => doc().querySelector<HTMLElement>('.nb-heading[data-toggle="true"] > .nb-marker')!;
    await act(async () => { marker().click(); });
    expect(doc().querySelector('.nb-heading[data-toggle="true"]')!.getAttribute('data-open')).toBe('true');
    await act(async () => { marker().click(); });
    await wait(200);
    expect(dirty()).toBe(false);
    // Edit and back with clicks and caret moves only.
    await menu('toggle-edit');
    expect(doc().getAttribute('contenteditable')).toBe('true');
    await act(async () => { doc().dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    await act(async () => { doc().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    await wait(200);
    expect(dirty()).toBe(false);
    await menu('toggle-edit');
    expect(doc().getAttribute('contenteditable')).toBe('false');
    await menu('save');
    await act(async () => { mock.closeListener?.(); });
    expect(host.querySelector('[role="alertdialog"]')).toBeNull();
    expect(mock.confirmClose).toHaveBeenCalledOnce();
    expect(mock.saveDocument).not.toHaveBeenCalled();
    expect(mock.saveDocumentAs).not.toHaveBeenCalled();
    expect(host.textContent).toContain('모든 변경 사항 저장됨');
  });

  it('a real edit saves Notion Markdown with the file BOM and CRLF, keeps preserved blocks and shows it when reading', async () => {
    await act(async () => { root.render(<App />); });
    await menu('toggle-edit');
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => { doc().dispatchEvent(enter); });
    expect(enter.defaultPrevented).toBe(true); // handled by the editor keymap
    await wait(200); // debounced change → draft
    expect(dirty()).toBe(true);
    mock.saveDocument.mockImplementation(async (_document, content: string) => ({ ...file, content, revision: 'r3' }));
    await menu('toggle-edit');
    expect(mock.saveDocument).toHaveBeenCalledOnce();
    const saved: string = mock.saveDocument.mock.calls[0][1];
    expect(saved.startsWith('﻿---\r\ntitle: 문서\r\n---\r\n')).toBe(true);
    expect(saved.replace(/\r\n/g, '')).not.toContain('\n');
    expect(saved).toContain('<div class="note">보존할 HTML</div>');
    expect(saved).toContain('<callout icon="💡" color="gray_bg">\r\n콜아웃 글\r\n</callout>');
    expect(doc().getAttribute('contenteditable')).toBe('false');
    expect(dirty()).toBe(false);
    expect(host.querySelectorAll('article .nb-heading').length).toBe(2);
  });

  it('outline tells heading levels apart: the top level (heading 2) large and bold, then normal, then the same size in gray', async () => {
    mock.openPath.mockResolvedValue({ ...file, content: '## 큰 제목\n\n### 중간 제목\n\n#### 작은 제목\n\n## 다음 큰 제목\n' });
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="목차 열기 또는 닫기"]')!.click(); });
    const items = Array.from(host.querySelectorAll<HTMLButtonElement>('.outline nav button'));
    expect(items.map(item => [item.textContent, item.classList[0], item.style.paddingLeft])).toEqual([
      ['큰 제목', 'outline-rank-0', '10px'], ['중간 제목', 'outline-rank-1', '24px'], ['작은 제목', 'outline-rank-2', '38px'], ['다음 큰 제목', 'outline-rank-0', '10px'],
    ]);
  });

  it('outline lists headings with toggle headings and scrolls to their blocks; links follow the reader rules', async () => {
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="목차 열기 또는 닫기"]')!.click(); });
    const items = Array.from(host.querySelectorAll<HTMLButtonElement>('.outline nav button'));
    expect(items.map(item => item.textContent)).toEqual(['개요', '접는 제목']);
    await act(async () => { items[1].click(); });
    const target = document.getElementById('접는-제목')!;
    expect(target.classList.contains('nb-block')).toBe(true);
    const link = (text: string) => act(async () => { Array.from(doc().querySelectorAll('a')).find(a => a.textContent === text)!.click(); });
    await link('웹');
    expect(mock.openExternal).toHaveBeenCalledWith('https://example.com');
    await link('위로');
    expect(document.getElementById('개요')!.scrollIntoView).toHaveBeenCalled();
    await link('다음 문서');
    expect(mock.openPath).toHaveBeenLastCalledWith('/다음 문서.md');
    // A linked document opens in its own tab next to this one.
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(host.querySelector('.tab-page:not(.inactive) article .nb-heading')?.textContent).toBe('다음 문서');
  });

  it('search skips closed toggle children until the toggle opens; dark theme reaches the editor', async () => {
    await act(async () => { root.render(<App />); });
    await menu('find');
    const field = host.querySelector<HTMLInputElement>('[aria-label="문서에서 찾기"]')!;
    await act(async () => { field.value = '숨은 자식'; field.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(host.querySelector('.find-count')?.textContent).toBe('결과 없음');
    await act(async () => { doc().querySelector<HTMLElement>('.nb-heading[data-toggle="true"] > .nb-marker')!.click(); });
    expect(host.querySelector('.find-count')?.textContent).toBe('1 / 1');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="다크모드 켜기"]')!.click(); });
    expect(host.querySelector('.nb-editor')?.getAttribute('data-theme')).toBe('dark');
    expect(dirty()).toBe(false);
  });

  it('wiki links, footnotes, reference links, titles, ::: blocks and indented code: editable, kept byte for byte on save; a wiki link opens its document', async () => {
    const forms = ['[[다른 문서]] 와 [[그림.png]] 각주[^1] [참조][ref] [제목](https://e.com "링크 제목")', '::: note\n확장 블록\n:::', '    들여쓴 코드', '[ref]: https://example.com', '[^1]: 각주 설명'];
    const wikiDoc = { ...file, content: `${['# 지식', ...forms].join('\n\n')}\n`.replace(/\n/g, '\r\n') };
    mock.openPath.mockImplementation(async (path: string) => path === file.path ? wikiDoc : { path, name: '다른 문서.md', content: '# 다른 문서\n', revision: 'r2' });
    await act(async () => { root.render(<App />); });
    const wiki = () => doc().querySelector<HTMLAnchorElement>('a.nb-wiki-link')!;
    expect([wiki().textContent, wiki().getAttribute('href')]).toEqual(['다른 문서', '%EB%8B%A4%EB%A5%B8%20%EB%AC%B8%EC%84%9C.md']);
    expect(doc().querySelectorAll('a.nb-wiki-link')[1].hasAttribute('href')).toBe(false); // a file, not a document
    expect(doc().querySelector('sup.nb-footnote-ref')?.textContent).toBe('1');
    // Editing opens the editor (no reading-view notice); a click on the wiki link atom never navigates the window.
    await menu('toggle-edit');
    expect(doc().getAttribute('contenteditable')).toBe('true');
    expect(host.querySelector('.notice')).toBeNull();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(async () => { wiki().dispatchEvent(click); });
    expect(click.defaultPrevented).toBe(true);
    expect(mock.openPath).toHaveBeenCalledTimes(1);
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => { doc().dispatchEvent(enter); });
    await wait(200);
    expect(dirty()).toBe(true);
    mock.saveDocument.mockImplementation(async (_document, content: string) => ({ ...wikiDoc, content, revision: 'r3' }));
    await menu('toggle-edit');
    const saved: string = mock.saveDocument.mock.calls[0][1];
    for (const form of forms) expect(saved).toContain(form.replace(/\n/g, '\r\n'));
    expect(saved.endsWith(forms.slice(1).join('\n\n').replace(/\n/g, '\r\n') + '\r\n')).toBe(true);
    // Reading: the wiki link opens `다른 문서.md` next to the document.
    await act(async () => { wiki().click(); });
    expect(mock.openPath).toHaveBeenLastCalledWith('/docs/다른 문서.md');
    // A linked document opens in its own tab next to this one.
    expect(host.querySelectorAll('[role="tab"]')).toHaveLength(2);
    expect(host.querySelector('.tab-page:not(.inactive) article .nb-heading')?.textContent).toBe('다른 문서');
  });
});

describe('AI draft review', () => {
  const review = {
    ...file, content: '## 일정\n\n발표는 금요일입니다.\n\n- **추가한 문장**\n',
    reviewBase: '## 일정\n\n발표는 수요일입니다.\n',
  };
  it('starts in edit mode and finishes even without typing, without inserting formatting', async () => {
    mock.openPath.mockResolvedValueOnce(review);
    await act(async () => { root.render(<App />); });
    expect(doc().getAttribute('contenteditable')).toBe('true');
    const highlighted = [...doc().querySelectorAll('.ai-change')].map(n => n.textContent).join('');
    expect(highlighted).toContain('금');
    expect(highlighted).toContain('추가한 문장');
    expect(highlighted).not.toContain('일정');
    expect(host.querySelector('.review-nav')).toBeTruthy();
    expect(dirty()).toBe(false);
    mock.saveDocument.mockResolvedValueOnce({ ...file, content: review.content });
    await menu('toggle-edit');
    expect(mock.saveDocument).toHaveBeenCalledWith(review, review.content, true);
    expect(doc().getAttribute('contenteditable')).toBe('false');
    expect(doc().querySelector('.ai-change')).toBeNull();
    expect(host.querySelector('.review-nav')).toBeNull();
    await menu('toggle-edit');
    expect(doc().querySelector('.ai-change')).toBeNull();
  });

  it('keeps review after a failed save or intermediate save, clears it after successful Done', async () => {
    mock.openPath.mockResolvedValueOnce(review);
    await act(async () => { root.render(<App />); });
    await act(async () => { doc().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    mock.saveDocument.mockRejectedValueOnce(new Error('쓰기 실패'));
    await menu('toggle-edit');
    expect(doc().getAttribute('contenteditable')).toBe('true');
    expect(doc().querySelector('.ai-change')).toBeTruthy();
    expect(host.textContent).toContain('쓰기 실패');
    mock.saveDocument.mockImplementationOnce(async (_, content) => ({ ...review, content, revision: 'r2' }));
    await menu('save');
    expect(mock.saveDocument.mock.calls[1][2]).toBe(false);
    expect(doc().querySelector('.ai-change')).toBeTruthy();
    mock.saveDocument.mockImplementationOnce(async (_, content) => ({ ...file, content, revision: 'r3' }));
    await menu('toggle-edit');
    const [, saved, done] = mock.saveDocument.mock.calls[2];
    expect(done).toBe(true);
    expect(saved).not.toEqual(review.content);
    expect(saved).not.toContain('ai-change');
    expect(saved).not.toContain('<u>');
    expect(doc().getAttribute('contenteditable')).toBe('false');
    expect(doc().querySelector('.ai-change')).toBeNull();
  });
});

describe('headings kept at the top of the outline', () => {
  const toggleOutline = () => act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="목차 열기 또는 닫기"]')!.click(); });
  const pins = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.outline nav button.outline-pin'));
  const open = async (content: string) => {
    mock.openPath.mockResolvedValueOnce({ ...file, content });
    await act(async () => { root.render(<App />); });
    await toggleOutline();
  };
  const rect = (top: number, height = 36) => ({ top, bottom: top + height, left: 0, right: 200, width: 200, height, x: 0, y: top, toJSON() {} });

  it('stacks heading 2 only, one row each, and puts the 11th and later ones in the 10th row', async () => {
    await open(Array.from({ length: 12 }, (_, index) => `## 큰 ${index + 1}\n\n### 작은 ${index + 1}\n`).join('\n'));
    expect(pins().map(pin => pin.textContent)).toEqual(Array.from({ length: 12 }, (_, index) => `큰 ${index + 1}`));
    expect(pins().map(pin => pin.style.top)).toEqual([0, 36, 72, 108, 144, 180, 216, 252, 288, 324, 324, 324].map(top => `${top}px`));
  });

  it('pins heading 2 in a document that also has heading 1, and nothing in one without heading 2', async () => {
    await open('# 책\n\n## 장\n\n### 절\n');
    expect(pins().map(pin => pin.textContent)).toEqual(['장']);
    await act(async () => { root.unmount(); }); root = createRoot(host);
    await open('### 절\n\n#### 항\n');
    expect(pins()).toEqual([]);
  });

  it('keeps fewer rows when the panel is short, so the list below stays readable', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('outline') ? 270 : 0; });
    await open(Array.from({ length: 5 }, (_, index) => `## 큰 ${index + 1}\n`).join('\n'));
    expect(pins().map(pin => pin.style.top)).toEqual(['0px', '36px', '72px', '72px', '72px']);
    height.mockRestore();
  });

  it('folds the kept headings into the current one, says how many are hidden, and remembers it', async () => {
    const button = () => host.querySelector<HTMLButtonElement>('.outline-fold button');
    const scrollPast = async (count: number) => {
      const outline = host.querySelector<HTMLElement>('.outline')!;
      outline.getBoundingClientRect = () => rect(100, 400);
      pins().forEach((pin, index) => { pin.getBoundingClientRect = () => rect(index < count ? 100 + parseInt(pin.style.top) : 480); });
      await act(async () => { outline.dispatchEvent(new Event('scroll')); });
    };
    const content = Array.from({ length: 5 }, (_, index) => `## 큰 ${index + 1}\n\n### 작은 ${index + 1}\n`).join('\n');
    await open(content);
    await scrollPast(1);
    expect(button()).toBeNull(); // nothing to fold yet
    await scrollPast(4);
    expect(button()!.getAttribute('aria-label')).toBe('쌓인 제목 접기');
    await act(async () => { button()!.click(); });
    expect(pins().map(pin => pin.style.top)).toEqual(Array(5).fill('0px'));
    expect(button()!.getAttribute('aria-label')).toBe('쌓인 제목 3개 펼치기');
    expect(button()!.textContent).toBe('3');
    await act(async () => { root.unmount(); }); root = createRoot(host);
    await open(content);
    expect(pins().map(pin => pin.style.top)).toEqual(Array(5).fill('0px'));
    await scrollPast(2);
    await act(async () => { button()!.click(); });
    expect(pins().map(pin => pin.style.top)).toEqual(['0px', '36px', '72px', '108px', '144px']);
    expect(button()!.textContent).toBe('');
  });

  it('brings the rows under a picked heading back into view when they had scrolled away beneath it', async () => {
    await open('## 하나\n\n### 가\n\n## 둘\n\n### 나\n');
    const outline = host.querySelector<HTMLElement>('.outline')!, rows = Array.from(outline.querySelectorAll<HTMLButtonElement>('nav button'));
    outline.getBoundingClientRect = () => rect(100, 400);
    rows[3].getBoundingClientRect = () => rect(120); // hidden behind the two kept rows, which end at 172
    outline.scrollTop = 300;
    Object.defineProperty(outline, 'scrollHeight', { value: 2000 });
    slideFrames(outline);
    await act(async () => { rows[2].click(); });
    expect(outline.scrollTop).toBe(248);
    rows[3].getBoundingClientRect = () => rect(260); // already visible
    await act(async () => { rows[2].click(); });
    expect(outline.scrollTop).toBe(248);
  });
});

describe('outline after a reload', () => {
  const reload = () => act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="새로고침"]')!.click(); });
  const texts = () => Array.from(host.querySelectorAll('.outline nav button'), row => row.textContent);
  const ROW = 30, LABEL = 50, EDGE = 100;
  /** jsdom has no layout: rows are 30px tall under a 50px label. As in a browser, reading any position lays the page out, and a panel emptied by then goes back to its top. */
  const layOut = () => {
    const outline = host.querySelector<HTMLElement>('.outline')!, scroll = host.querySelector<HTMLElement>('.document-scroll')!;
    let top = 0;
    const place = (value = top) => top = Math.min(Math.max(value, 0), Math.max(0, LABEL + outline.querySelectorAll('nav button').length * ROW - 300));
    Object.defineProperty(outline, 'scrollTop', { configurable: true, get: () => place(), set: place });
    Object.defineProperty(scroll, 'scrollTop', { configurable: true, get: () => { place(); return 0; }, set: () => {} });
    const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      place();
      if (this === outline) return new DOMRect(0, EDGE, 200, 300);
      const index = Array.from(outline.querySelectorAll('nav button')).indexOf(this);
      return index < 0 ? new DOMRect() : new DOMRect(0, EDGE + LABEL + index * ROW - top, 200, ROW);
    });
    return { outline, done: () => rects.mockRestore() };
  };
  const open = async (names: string[]) => {
    const content = (list: string[]) => list.map(name => `### ${name}\n\n본문\n`).join('\n');
    mock.openPath.mockResolvedValueOnce({ ...file, content: content(names) });
    await act(async () => { root.render(<App />); });
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="목차 열기 또는 닫기"]')!.click(); });
    return (next: string[]) => mock.openPath.mockResolvedValueOnce({ ...file, content: content(next), revision: 'r9' });
  };
  const names = Array.from({ length: 40 }, (_, index) => `제목 ${index + 1}`);
  const seen = (outline: HTMLElement) => { // the first row in view, and how far below the panel's top it is
    const row = Array.from(outline.querySelectorAll('nav button')).find(item => item.getBoundingClientRect().bottom > EDGE)!;
    return [row.textContent, row.getBoundingClientRect().top - EDGE];
  };

  it('stays where it was when the file did not change', async () => {
    const onDisk = await open(names);
    const { outline, done } = layOut();
    outline.scrollTop = 500;
    const before = seen(outline);
    onDisk(names); await reload();
    expect(texts()).toEqual(names);
    expect(outline.scrollTop).toBe(500);
    expect(seen(outline)).toEqual(before);
    done();
  });

  it('keeps the same heading in view when headings were added or removed above it', async () => {
    const onDisk = await open(names);
    const { outline, done } = layOut();
    outline.scrollTop = 500;
    const before = seen(outline);
    onDisk(['새 제목 1', '새 제목 2', ...names]); await reload();
    expect(texts()).toHaveLength(42);
    expect(seen(outline)).toEqual(before);
    onDisk(names.slice(5)); await reload();
    expect(seen(outline)).toEqual(before);
    done();
  });

  it('stays at the top when it was at the top', async () => {
    const onDisk = await open(names);
    const { outline, done } = layOut();
    onDisk(['새 제목', ...names]); await reload();
    expect(outline.scrollTop).toBe(0);
    done();
  });
});

describe('outline while editing', () => {
  const toggleOutline = () => act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="목차 열기 또는 닫기"]')!.click(); });
  const items = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.outline nav button'));
  const draft = { ...file, content: '## 일정\n\n발표는 금요일입니다.\n\n### 장소\n\n본문\n', reviewBase: '## 일정\n\n발표는 수요일입니다.\n' };

  it('lists the headings of a draft, which opens in edit mode, and slides to the picked one without taking the focus', async () => {
    mock.openPath.mockResolvedValueOnce(draft);
    await act(async () => { root.render(<App />); });
    expect(doc().getAttribute('contenteditable')).toBe('true');
    await toggleOutline();
    expect(items().map(item => item.textContent)).toEqual(['일정', '장소']);
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    items()[1].dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    const target = document.getElementById('장소')!, scroll = host.querySelector<HTMLElement>('.document-scroll')!;
    expect(doc().contains(target)).toBe(true);
    Object.defineProperty(scroll, 'scrollHeight', { value: 5000 });
    target.getBoundingClientRect = () => ({ top: 900 - scroll.scrollTop, bottom: 940 - scroll.scrollTop, left: 0, right: 700, height: 40 }) as DOMRect;
    slideFrames(scroll);
    await act(async () => { items()[1].click(); });
    expect(scroll.scrollTop).toBe(900);
    expect(vi.mocked(scroll.scrollTo).mock.calls.length).toBeGreaterThan(3);
    expect(dirty()).toBe(false);
  });

  it('stays filled when an ordinary document goes from reading to editing and back, and follows an edited heading', async () => {
    mock.openPath.mockResolvedValueOnce({ ...file, content: '## 일정\n\n본문\n' });
    await act(async () => { root.render(<App />); });
    await toggleOutline();
    expect(items().map(item => item.textContent)).toEqual(['일정']);
    await menu('toggle-edit');
    expect(doc().getAttribute('contenteditable')).toBe('true');
    expect(items().map(item => item.textContent)).toEqual(['일정']);
    await act(async () => { doc().dispatchEvent(new KeyboardEvent('keydown', { key: '새', bubbles: true })); doc().querySelector('.nb-heading')!.firstChild!.textContent = '새 일정'; await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(items().map(item => item.textContent)).toEqual(['새 일정']);
    mock.saveDocument.mockImplementationOnce(async (_, content) => ({ ...file, content, revision: 'r2' }));
    await menu('toggle-edit');
    expect(doc().getAttribute('contenteditable')).toBe('false');
    expect(items().map(item => item.textContent)).toEqual(['새 일정']);
  });

  it('flashes the picked section, from its heading to the next heading, without touching the document', async () => {
    mock.openPath.mockResolvedValueOnce({ ...draft, content: '## 일정\n\n본문 1\n\n본문 2\n\n### 장소\n\n- 목록\n' });
    await act(async () => { root.render(<App />); });
    await toggleOutline();
    const scroll = host.querySelector<HTMLElement>('.document-scroll')!;
    // jsdom has no layout: each top-level block is 100px tall and 700px wide, and the page starts at (50, 40).
    const rects = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this === scroll) return { top: 40, left: 50 } as DOMRect;
      const index = Array.from(doc().children).indexOf(this), top = 40 + index * 100;
      return (index < 0 ? { height: 0 } : { top, bottom: top + 100, left: 150, right: 850, height: 100 }) as DOMRect;
    });
    const flash = () => host.querySelector<HTMLElement>('.section-flash');
    const place = () => { const { top, left, width, height } = flash()!.style; return [top, left, width, height]; };
    const before = doc().innerHTML;
    await act(async () => { items()[0].click(); });
    expect(place()).toEqual(['-6px', '86px', '728px', '312px']); // heading and two paragraphs, not the next heading
    expect(doc().contains(flash())).toBe(false);
    await act(async () => { items()[1].click(); });
    expect(place()).toEqual(['294px', '86px', '728px', '212px']);
    expect(doc().innerHTML).toBe(before);
    expect(dirty()).toBe(false);
    await act(async () => { flash()!.dispatchEvent(new Event('animationend', { bubbles: true })); });
    expect(flash()).toBeNull();
    rects.mockRestore();
  });

  it('says why it is empty: no headings in the document, or the Markdown source is being edited', async () => {
    mock.openPath.mockResolvedValueOnce({ ...draft, content: '본문만\n' });
    await act(async () => { root.render(<App />); });
    await toggleOutline();
    expect(host.querySelector('.outline-empty')?.textContent).toBe('제목을 추가하면 목차가 표시됩니다.');
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="더 보기"]')!.click(); });
    await act(async () => { Array.from(host.querySelectorAll<HTMLButtonElement>('.settings-menu button')).find(item => item.textContent!.includes('원문 편집'))!.click(); });
    expect(host.querySelector('.source-editor')).toBeTruthy();
    expect(host.querySelector('.outline-empty')?.textContent).toBe('원문 편집을 마치면 목차가 표시됩니다.');
  });
});

describe('next changed screen in a draft', () => {
  // jsdom has no layout: each block is 100px tall in a 600px viewport; what a closed toggle hides measures 0.
  const HEIGHT = 600, LINE = 100;
  let scroll: HTMLElement;
  const line = (n: number) => `문단 ${n}`;
  function layout() {
    scroll = host.querySelector<HTMLElement>('.document-scroll')!;
    const shown = () => [...doc().querySelectorAll<HTMLElement>('.nb-content')].filter(item => {
      for (let kids = item.closest('.nb-children'); kids; kids = kids.parentElement!.closest('.nb-children')) if (kids.parentElement!.querySelector(':scope > [data-open="false"]')) return false;
      return true;
    });
    Object.defineProperties(scroll, { clientHeight: { value: HEIGHT }, scrollHeight: { get: () => shown().length * LINE + 400 } });
    scroll.scrollTo = vi.fn((options: ScrollToOptions) => { scroll.scrollTop = Math.min(options.top!, scroll.scrollHeight - HEIGHT); }) as never;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const index = shown().indexOf(this.closest<HTMLElement>('.nb-content')!);
      return { top: this === scroll || index < 0 ? 0 : index * LINE - scroll.scrollTop } as DOMRect;
    });
  }
  const open = async (before: string[], after: string[]) => {
    mock.openPath.mockResolvedValueOnce({ ...file, content: after.join('\n\n'), reviewBase: before.join('\n\n') });
    await act(async () => { root.render(<App />); });
    layout();
  };
  const nav = () => host.querySelector<HTMLElement>('.review-nav')!;
  const up = () => nav().querySelectorAll('button')[0], button = () => nav().querySelectorAll('button')[1];
  const at = () => [scroll.scrollTop, nav().querySelector('.review-stop')!.textContent!];
  const press = async (init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key: 'ㅠ', code: 'KeyB', metaKey: true, bubbles: true, cancelable: true, ...init });
    await act(async () => { doc().dispatchEvent(event); });
    return event.defaultPrevented;
  };
  afterEach(() => vi.restoreAllMocks());

  it('goes screen by screen, not change by change, and wraps to the first', async () => {
    const before = Array.from({ length: 40 }, (_, i) => line(i));
    const changed = [1, 2, 12, 13, 14, 30];
    await open(before, before.map((text, i) => changed.includes(i) ? `${text} 새로` : text));
    expect(nav().textContent).toContain('수정');
    const visited: unknown[] = [];
    for (let i = 0; i < 3; i++) {
      await act(async () => { button().click(); });
      visited.push(at());
    }
    // 1 and 2 were on screen from the start; 12–14 are one stop; then 30; then back to 1.
    expect(visited).toEqual([[1110, '2/3'], [2910, '3/3'], [10, '1/3']]);
    // Up visits the same screens in reverse, wrapping from the first to the last.
    visited.length = 0;
    for (let i = 0; i < 4; i++) { await act(async () => { up().click(); }); visited.push(at()); }
    expect(visited).toEqual([[2910, '3/3'], [1110, '2/3'], [10, '1/3'], [2910, '3/3']]);
    // From between two stops, up goes to the one above and down to the one below.
    scroll.scrollTop = 2000; await act(async () => { up().click(); });
    expect(at()).toEqual([1110, '2/3']);
    scroll.scrollTop = 2000; await act(async () => { button().click(); });
    expect(at()).toEqual([2910, '3/3']);
    expect(dirty()).toBe(false);
  });

  it('⌘G goes up and ⌘B down with a Korean layout, without bold; ⌘F still finds, and outside a draft ⌘B is bold again', async () => {
    const before = Array.from({ length: 20 }, (_, i) => line(i));
    await open(before, before.map((text, i) => i === 12 ? `${text} 새로` : text));
    await press({ repeat: true }); await press({ isComposing: true });
    expect(scroll.scrollTop).toBe(0);
    await act(async () => { window.getSelection()!.selectAllChildren(doc().querySelector('.nb-content')!); document.dispatchEvent(new Event('selectionchange')); });
    expect(await press()).toBe(true);
    expect(scroll.scrollTop).toBe(1110);
    scroll.scrollTop = 1400;
    expect(await press({ key: 'ㅎ', code: 'KeyG' })).toBe(true);
    expect(scroll.scrollTop).toBe(1110);
    expect(doc().querySelector('strong, b')).toBeNull();
    expect([up(), button()].map(item => item.getAttribute('data-tip-keys'))).toEqual(['⌘G', '⌘B']);
    expect(host.querySelector('.find-bar')).toBeNull();
    expect(await press({ key: 'f', code: 'KeyF' })).toBe(true);
    expect(host.querySelector('.find-bar')).toBeTruthy();
    expect(scroll.scrollTop).toBe(1110);
    vi.restoreAllMocks();
    mock.saveDocument.mockResolvedValueOnce(file);
    await menu('toggle-edit');
    expect(nav()).toBeNull();
    expect(await press({ key: 'g', code: 'KeyG' })).toBe(false);
    expect(await press()).toBe(false);
  });

  it('⌘⇧G and ⌘⇧B go to the very top and bottom of the document, in a draft and outside one', async () => {
    const before = Array.from({ length: 40 }, (_, i) => line(i));
    await open(before, before.map((text, i) => i === 12 || i === 30 ? `${text} 새로` : text));
    const end = scroll.scrollHeight - HEIGHT;
    await press();
    expect(at()).toEqual([1110, '1/2']);
    expect(await press({ shiftKey: true })).toBe(true);
    expect(scroll.scrollTop).toBe(end);
    expect(nav().querySelector('.review-stop')).toBeNull();
    await press({ key: 'ㅎ', code: 'KeyG' }); // up from the bottom: the last changed screen
    expect(at()).toEqual([2910, '2/2']);
    await press({ key: 'ㅎ', code: 'KeyG', shiftKey: true, repeat: true });
    expect(scroll.scrollTop).toBe(2910);
    expect(await press({ key: 'ㅎ', code: 'KeyG', shiftKey: true })).toBe(true);
    expect(scroll.scrollTop).toBe(0);
    expect(dirty()).toBe(false);
    mock.saveDocument.mockResolvedValueOnce({ ...file, content: before.join('\n\n') });
    await menu('toggle-edit');
    expect(nav()).toBeNull();
    expect(await press({ shiftKey: true })).toBe(true);
    expect(scroll.scrollTop).toBeGreaterThan(0);
    expect(await press({ key: 'G', code: 'KeyG', shiftKey: true })).toBe(true);
    expect(scroll.scrollTop).toBe(0);
  });

  const topButton = () => host.querySelector<HTMLButtonElement>('.scroll-top');
  const scrollBy = async (area: HTMLElement, top: number) => { await act(async () => { area.scrollTop = top; area.dispatchEvent(new Event('scroll')); }); };

  it('a button at the bottom right appears once an ordinary document is scrolled down and goes back to its top', async () => {
    mock.openPath.mockResolvedValueOnce({ ...file, content: Array.from({ length: 40 }, (_, i) => line(i)).join('\n\n') });
    await act(async () => { root.render(<App />); });
    layout();
    expect(nav()).toBeNull();
    expect(topButton()).toBeNull();
    await scrollBy(scroll, 1500);
    expect(topButton()!.getAttribute('aria-label')).toBe('맨 위로 이동');
    expect(topButton()!.getAttribute('data-tip-keys')).toBe('⌘⇧G');
    await act(async () => { topButton()!.click(); });
    expect(scroll.scrollTop).toBe(0);
    await scrollBy(scroll, 0);
    expect(topButton()).toBeNull();
    expect(dirty()).toBe(false);
  });

  it('the button leaves the caret in the editor', async () => {
    const before = Array.from({ length: 40 }, (_, i) => line(i));
    await open(before, before);
    await scrollBy(scroll, 1500);
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    await act(async () => { topButton()!.dispatchEvent(down); });
    expect(down.defaultPrevented).toBe(true);
  });

  it('the button follows the text field in source mode and does not stay behind after leaving it', async () => {
    mock.openPath.mockResolvedValueOnce({ ...file, content: Array.from({ length: 40 }, (_, i) => line(i)).join('\n\n') });
    await act(async () => { root.render(<App />); });
    layout();
    await act(async () => { host.querySelector<HTMLElement>('[aria-label="더 보기"]')!.click(); });
    await act(async () => { [...host.querySelectorAll<HTMLElement>('.settings-menu button')].at(-1)!.click(); });
    const source = host.querySelector<HTMLElement>('.source-editor')!;
    for (const area of [scroll, source]) area.scrollTo = vi.fn((options: ScrollToOptions) => { area.scrollTop = options.top!; }) as never;
    await scrollBy(source, 900);
    await act(async () => { topButton()!.click(); });
    expect(source.scrollTop).toBe(0);
    await scrollBy(source, 900);
    expect(topButton()).toBeTruthy();
    await menu('toggle-edit');
    expect(host.querySelector('.source-editor')).toBeNull();
    expect(topButton()).toBeNull();
  });

  it('opens a closed toggle that hides a change, without marking the document as edited', async () => {
    const before = Array.from({ length: 12 }, (_, i) => line(i));
    const toggle = (text: string) => `<toggle>\n바깥\n\n<toggle>\n안쪽\n\n${text}\n</toggle>\n</toggle>`;
    await open([...before, toggle('숨은 문장')], [...before, toggle('숨은 문장 새로')]);
    expect(doc().querySelectorAll('.nb-content[data-open="false"]')).toHaveLength(2);
    await act(async () => { button().click(); });
    await wait(200);
    expect(doc().querySelectorAll('.nb-content[data-open="false"]')).toHaveLength(0);
    expect(scroll.scrollTop).toBeGreaterThan(0);
    expect(nav().querySelector('.review-stop')!.textContent).toBe('1/1');
    expect(dirty()).toBe(false);
  });

  it('going up opens a closed toggle too and lands on its last changed screen', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => line(i));
    const toggle = (mark: string) => `<toggle>\n바깥\n\n${lines.map((text, i) => i === 0 || i === 11 ? `안 ${text}${mark}` : `안 ${text}`).join('\n\n')}\n</toggle>`;
    await open([...lines, toggle(''), ...lines], [...lines, toggle(' 새로'), ...lines]);
    scroll.scrollTop = scroll.scrollHeight - HEIGHT;
    await act(async () => { up().click(); });
    await wait(200);
    expect(doc().querySelectorAll('.nb-content[data-open="false"]')).toHaveLength(0);
    expect(at()[1]).toBe('2/2');
    await act(async () => { up().click(); });
    expect(at()[1]).toBe('1/2');
    expect(dirty()).toBe(false);
  });

  it('going up from the bottom does not pass over a change hidden in a closed toggle on that very screen', async () => {
    const lines = Array.from({ length: 20 }, (_, i) => line(i));
    const toggle = (text: string) => `<toggle>\n기록\n\n${text}\n</toggle>`;
    await open([...lines, toggle('숨은 문장')], [...lines.map((text, i) => i === 2 ? `${text} 새로` : text), toggle('숨은 문장 새로')]);
    await press({ shiftKey: true });
    await act(async () => { up().click(); });
    await wait(200);
    expect(doc().querySelectorAll('.nb-content[data-open="false"]')).toHaveLength(0);
    expect(nav().querySelector('.review-stop')!.textContent).toBe('2/2');
  });

  it('explains when nothing is marked, e.g. only deletions', async () => {
    await open(['남는 문장', '지운 문장'], ['남는 문장']);
    await act(async () => { button().click(); });
    expect(host.querySelector('.notice')?.textContent).toContain('표시할 수정이 없습니다');
  });
});

describe('original-preserving proposals', () => {
  const info = { token: 'p1', author: '기획팀', status: 'private', updated: 1000, conflict: false, ai: false };
  const base = { ...file, content: '일정은 수요일입니다.' };
  const proposal = { ...base, reviewBase: base.content, content: '일정은 목요일입니다.', proposal: info };
  const click = async (text: string) => act(async () => {
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent === text);
    expect(buttons.length).toBeGreaterThan(0);
    buttons[buttons.length - 1].click();
  });
  it('starts manually, shows the original, requests review and returns without writing to the source', async () => {
    mock.openPath.mockResolvedValueOnce(base);
    await act(async () => { root.render(<App />); });
    await click('드래프트 시작');
    const input = host.querySelector<HTMLInputElement>('.proposal-dialog input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '기획팀');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const started = { ...proposal, content: base.content };
    mock.changeProposal.mockResolvedValueOnce(started);
    await click('드래프트 시작');
    expect(mock.changeProposal).toHaveBeenCalledWith(base, 'start', base.content, '기획팀');
    expect(host.textContent).toContain('이 기기에만 저장');
    await click('원본 보기');
    expect(host.querySelector('.proposal-dialog pre')?.textContent).toBe(base.content);
    await click('닫기');
    await act(async () => { doc().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    await click('검토 요청');
    expect(host.textContent).toContain('.markdaum');
    mock.changeProposal.mockResolvedValueOnce({ ...proposal, proposal: { ...info, status: 'requested' } });
    await click('검토 요청');
    expect(host.textContent).toContain('검토 요청됨');
    expect(doc().querySelector('.ai-change')?.textContent).toBe('목');
    await click('반려');
    mock.changeProposal.mockResolvedValueOnce({ ...proposal, proposal: { ...info, status: 'returned' } });
    await click('반려');
    expect(host.textContent).toContain('다시 검토 요청');
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  const press = async (target: EventTarget, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    await act(async () => { target.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  const commandE = { key: 'e', code: 'KeyE', metaKey: true };

  it.each(['private', 'requested'])('opens %s approval with ⌘E and applies once on plain Enter', async status => {
    const draft = { ...proposal, proposal: { ...info, status } };
    mock.openPath.mockResolvedValueOnce(draft);
    await act(async () => { root.render(<App />); });
    expect(host.querySelector('.edit-toggle')?.getAttribute('aria-keyshortcuts')).toContain('Meta+E');
    expect(await press(doc(), { ...commandE, key: 'ㄷ' })).toBe(true);
    const confirm = host.querySelector<HTMLButtonElement>('.proposal-dialog.approve button[type="submit"]')!;
    expect(document.activeElement).toBe(confirm);
    expect(confirm.textContent).toBe('승인하고 원본에 반영');
    for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { metaKey: true }]) {
      await press(confirm, { key: 'Enter', ...extra });
    }
    expect(mock.changeProposal).not.toHaveBeenCalled();
    mock.changeProposal.mockResolvedValueOnce({ ...base, content: draft.content });
    await press(confirm, { key: 'Enter' });
    expect(mock.changeProposal).toHaveBeenCalledExactlyOnceWith(draft, 'approve', draft.content, '');
    expect(host.querySelector('.proposal-bar')).toBeNull();
  });

  it('ignores repeat and composition, supports Escape and keeps other confirmations on cancel', async () => {
    mock.openPath.mockResolvedValueOnce(proposal);
    await act(async () => { root.render(<App />); });
    await press(doc(), { ...commandE, repeat: true });
    await press(doc(), { ...commandE, isComposing: true });
    await press(doc(), { ...commandE, shiftKey: true });
    expect(host.querySelector('.proposal-dialog')).toBeNull();
    await press(doc(), commandE);
    expect(host.querySelector('.proposal-dialog.approve')).toBeTruthy();
    await press(document.activeElement!, { key: 'Escape' });
    expect(host.querySelector('.proposal-dialog')).toBeNull();
    await click('드래프트 삭제');
    expect(document.activeElement?.textContent).toBe('취소');
    await press(document.activeElement!, commandE);
    expect(host.querySelector('.proposal-dialog.discard')).toBeTruthy();
    expect(mock.changeProposal).not.toHaveBeenCalled();
  });

  const commandD = { key: 'd', code: 'KeyD', metaKey: true };

  it('keeps the same paragraph under the header when approval removes the review UI', async () => {
    mock.openPath.mockResolvedValueOnce(proposal);
    await act(async () => { root.render(<App />); });
    const area = host.querySelector<HTMLElement>('#document-scroll')!;
    area.scrollTop = 400;
    const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (!this.matches('.nb-paragraph')) return new DOMRect();
      const y = host.querySelector('.proposal-bar') ? 410 : 360;
      return new DOMRect(0, y - area.scrollTop, 300, 80);
    });
    try {
      await press(doc(), commandE);
      mock.changeProposal.mockResolvedValueOnce({ ...base, content: proposal.content });
      await press(document.body, commandD);
      expect(host.querySelector('.proposal-bar')).toBeNull();
      expect(area.scrollTop).toBe(350);
    } finally { geometry.mockRestore(); }
  });

  it('approves once with ⌘D and cancels with Escape wherever focus is, only while the approval dialog is open', async () => {
    mock.openPath.mockResolvedValueOnce(proposal);
    await act(async () => { root.render(<App />); });
    await press(window, commandD);
    expect(mock.changeProposal).not.toHaveBeenCalled();
    await press(doc(), commandE);
    const [cancel, confirm] = host.querySelectorAll<HTMLButtonElement>('.proposal-dialog.approve button');
    expect([cancel, confirm].map(button => button.getAttribute('aria-keyshortcuts'))).toEqual(['Escape', 'Meta+D']);
    expect([cancel, confirm].map(button => button.dataset.tipKeys)).toEqual(['Esc', '⌘D']);
    // A click beside the buttons leaves focus on the page itself.
    await act(async () => { confirm.blur(); });
    expect(document.activeElement).toBe(document.body);
    await press(document.body, { key: 'Escape', isComposing: true });
    expect(host.querySelector('.proposal-dialog.approve')).toBeTruthy();
    expect(await press(document.body, { key: 'Escape' })).toBe(true);
    expect(host.querySelector('.proposal-dialog')).toBeNull();
    await press(doc(), commandE);
    for (const extra of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }]) expect(await press(document.body, { ...commandD, ...extra })).toBe(true);
    for (const extra of [{ shiftKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: false }, { metaKey: false, ctrlKey: true }]) await press(document.body, { ...commandD, ...extra });
    expect(mock.changeProposal).not.toHaveBeenCalled();
    mock.changeProposal.mockResolvedValueOnce({ ...base, content: proposal.content });
    expect(await press(document.body, { ...commandD, key: 'ㅇ' })).toBe(true);
    expect(mock.changeProposal).toHaveBeenCalledExactlyOnceWith(proposal, 'approve', proposal.content, '');
    expect(host.querySelector('.proposal-bar')).toBeNull();
    await press(document.body, commandD);
    expect(mock.changeProposal).toHaveBeenCalledTimes(1);
  });

  it('keeps ⌘D away from the other draft dialogs and from an approval dialog in a hidden tab', async () => {
    mock.openPath.mockResolvedValueOnce(proposal);
    await act(async () => { root.render(<App />); });
    await click('드래프트 삭제');
    await press(document.activeElement!, commandD);
    expect(host.querySelector('.proposal-dialog.discard')).toBeTruthy();
    await click('취소');
    await press(doc(), commandE);
    await menu('new');
    expect(host.querySelector('.tab-page.inactive .proposal-dialog.approve')).toBeTruthy();
    await press(window, commandD);
    await press(window, { key: 'Escape' });
    expect(host.querySelector('.tab-page.inactive .proposal-dialog.approve')).toBeTruthy();
    expect(mock.changeProposal).not.toHaveBeenCalled();
  });

  it.each([base, { ...proposal, proposal: { ...info, status: 'returned' } }, { ...proposal, proposal: { ...info, conflict: true } }])(
    'leaves ⌘E available to the editor without an approvable draft (%#)', async file => {
      mock.openPath.mockResolvedValueOnce(file);
      await act(async () => { root.render(<App />); });
      if (file === base) await menu('toggle-edit');
      expect(await press(window, commandE)).toBe(false);
      expect(host.querySelector('.proposal-dialog')).toBeNull();
      expect(mock.changeProposal).not.toHaveBeenCalled();
    },
  );
  it('requires explicit confirmation to approve and retains review after cancel', async () => {
    mock.openPath.mockResolvedValueOnce({ ...proposal, proposal: { ...info, ai: true, author: 'AI' } });
    await act(async () => { root.render(<App />); });
    expect(doc().getAttribute('contenteditable')).toBe('true');
    await menu('toggle-edit');
    expect(mock.changeProposal).not.toHaveBeenCalled();
    await click('취소');
    expect(doc().querySelector('.ai-change')).toBeTruthy();
    await click('승인');
    mock.changeProposal.mockResolvedValueOnce({ ...base, content: proposal.content });
    await click('승인하고 원본에 반영');
    expect(mock.changeProposal.mock.calls[0].slice(1)).toEqual(['approve', proposal.content, '']);
    expect(doc().getAttribute('contenteditable')).toBe('false');
    expect(doc().querySelector('.ai-change')).toBeNull();
    expect(host.querySelector('.proposal-bar')).toBeNull();
    expect(mock.saveDocument).not.toHaveBeenCalled();
  });
  it('does not approve a stale proposal with the edit shortcut', async () => {
    mock.openPath.mockResolvedValueOnce({ ...proposal, proposal: { ...info, conflict: true } });
    await act(async () => { root.render(<App />); });
    await menu('toggle-edit');
    expect(host.textContent).toContain('판본 충돌');
    expect(host.querySelector('.proposal-dialog')).toBeNull();
    expect(mock.changeProposal).not.toHaveBeenCalled();
  });
});

describe('editing the title renames the file (#124)', () => {
  const field = () => host.querySelector<HTMLTextAreaElement>('.nb-page-title textarea');
  const edit = async () => { await act(async () => { root.render(<App />); }); await menu('toggle-edit'); };
  const type = (text: string) => act(async () => {
    field()!.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text);
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    await act(async () => { field()!.dispatchEvent(event); });
    return event;
  };
  const blur = () => act(async () => { field()!.blur(); });
  const done = () => act(async () => { host.querySelector<HTMLButtonElement>('.edit-toggle')!.click(); });
  const tabName = () => host.querySelector('[role="tab"]')!.textContent;
  const location = () => host.querySelector('.status-path')!.getAttribute('title');
  const metadata = () => doc().querySelector('.nb-props')!.getAttribute('data-source');
  const alert = () => host.querySelector('[role="alert"]')?.textContent;

  it('is locked while reading; Enter in the editor renames the file, the tab, the path and the recent list', async () => {
    await act(async () => { root.render(<App />); });
    expect(field()).toBeNull();
    expect(host.querySelector('.nb-page-title')!.textContent).toBe('문서');
    await menu('toggle-edit');
    expect(field()!.value).toBe('문서');
    await type('새 제목');
    expect(mock.renameDocument).not.toHaveBeenCalled();
    expect((await press('Enter')).defaultPrevented).toBe(true);
    expect(mock.renameDocument).toHaveBeenCalledExactlyOnceWith('/docs/문서.md', '새 제목.md');
    expect(tabName()).toBe('새 제목');
    expect(location()).toBe('/docs/새 제목.md');
    expect(JSON.parse(localStorage.getItem('markdown:recent-files')!)).toEqual([{ path: '/docs/새 제목.md', name: '새 제목.md' }]);
    expect(document.activeElement).toBe(doc()); // on to the text
    expect(field()!.value).toBe('새 제목');
  });

  it('the same title in the metadata follows and is saved to the new path', async () => {
    mock.saveDocument.mockImplementation(async (saved: typeof file, content: string) => ({ ...saved, content, revision: 'r9' }));
    await edit();
    await type('새 제목'); await press('Enter');
    expect(metadata()).toBe('---\ntitle: 새 제목\n---');
    await wait(150); // changes are reported in batches
    expect(dirty()).toBe(true);
    await done();
    expect(mock.saveDocument).toHaveBeenCalledOnce();
    expect(mock.saveDocument.mock.calls[0][0]).toMatchObject({ path: '/docs/새 제목.md', name: '새 제목.md', revision: 'r1' });
    expect(mock.saveDocument.mock.calls[0][1]).toContain('title: 새 제목');
    expect(host.querySelector('.nb-page-title')!.textContent).toBe('새 제목');
    expect(field()).toBeNull();
  });

  it('a different title in the metadata stays, and the document has nothing to save', async () => {
    mock.openPath.mockResolvedValue({ ...file, content: CONTENT.replace('title: 문서', 'title: 긴 제목') });
    await edit();
    await type('새 제목'); await press('Enter');
    expect(metadata()).toBe('---\ntitle: 긴 제목\n---');
    expect(dirty()).toBe(false);
    await done();
    expect(mock.saveDocument).not.toHaveBeenCalled();
    expect(location()).toBe('/docs/새 제목.md');
  });

  it('Esc puts the title back; a composing Enter only finishes the syllable', async () => {
    await edit();
    await type('새 제');
    await press('Enter', { isComposing: true });
    await press('Enter', { keyCode: 229 } as KeyboardEventInit);
    expect(mock.renameDocument).not.toHaveBeenCalled();
    await press('Escape');
    expect(field()!.value).toBe('문서');
    await blur();
    expect(mock.renameDocument).not.toHaveBeenCalled();
    expect(dirty()).toBe(false);
  });

  it('leaving the title applies it once', async () => {
    await edit();
    await type('새 제목'); await blur();
    expect(mock.renameDocument).toHaveBeenCalledExactlyOnceWith('/docs/문서.md', '새 제목.md');
    await act(async () => { field()!.focus(); }); await blur();
    expect(mock.renameDocument).toHaveBeenCalledOnce();
  });

  it('going to another tab applies it too', async () => {
    await edit();
    await type('새 제목');
    await menu('new');
    expect(mock.renameDocument).toHaveBeenCalledExactlyOnceWith('/docs/문서.md', '새 제목.md');
  });

  it('Done applies a title still being typed before it saves', async () => {
    const order: string[] = [];
    mock.renameDocument.mockImplementation(async (_path: string, name: string) => { await new Promise(resolve => setTimeout(resolve, 20)); order.push('rename'); return { path: `/docs/${name}`, name }; });
    mock.saveDocument.mockImplementation(async (saved: typeof file, content: string) => { order.push(`save ${saved.path}`); return { ...saved, content, revision: 'r9' }; });
    await edit();
    await type('새 제목');
    await act(async () => { field()!.blur(); host.querySelector<HTMLButtonElement>('.edit-toggle')!.click(); });
    await wait(60);
    expect(order).toEqual(['rename', 'save /docs/새 제목.md']);
    expect(field()).toBeNull();
  });

  it('a taken name changes nothing, says why, and stops the Done that was pressed with it', async () => {
    mock.renameDocument.mockRejectedValue({ code: 'NAME_EXISTS', message: '이 폴더에 ‘새 제목.md’ 파일이 이미 있습니다.' });
    await edit();
    await type('새 제목');
    await blur(); // the press on Done takes the focus first
    await done();
    expect(alert()).toContain('이미 있습니다');
    expect(field()!.value).toBe('문서');
    expect(location()).toBe('/docs/문서.md');
    expect(metadata()).toBe('---\ntitle: 문서\n---');
    expect(mock.saveDocument).not.toHaveBeenCalled();
    await done(); // read, pressed again
    expect(field()).toBeNull();
  });

  it('a title that cannot be a file name is refused before the file is touched', async () => {
    await edit();
    await type('9/12 회의'); await press('Enter');
    expect(mock.renameDocument).not.toHaveBeenCalled();
    expect(alert()).toContain('/');
    expect(field()!.value).toBe('문서');
  });

  it('a new document has no file yet: the title is the name offered when it is saved', async () => {
    await act(async () => { root.render(<App />); });
    await menu('new');
    const page = () => host.querySelector<HTMLElement>('.tab-page:not(.inactive)')!;
    const title = () => page().querySelector<HTMLTextAreaElement>('.nb-page-title textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(title(), '회의록');
      title().dispatchEvent(new Event('input', { bubbles: true }));
    });
    mock.saveDocumentAs.mockResolvedValue(null);
    await menu('save');
    expect(mock.renameDocument).not.toHaveBeenCalled();
    expect(mock.saveDocumentAs.mock.calls[0][1]).toBe('회의록.md');
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('회의록');
  });

  it('other windows with the same document get the new name', async () => {
    const data = { document: file, name: file.name, original: CONTENT, draft: CONTENT, kind: 'file' };
    const group = { id: 'g', version: 1, epoch: 1, editor: 'main/1', pending: null, members: ['main/1', 'other/1'], data };
    mock.sharedSnapshot.mockResolvedValue(group);
    mock.sharedCommit.mockImplementation(async (_view: string, next: typeof file) => ({ ...group, version: 2, data: { ...data, document: next, name: next.name } }));
    mock.sharedUpdate.mockImplementation(async (_view: string, _epoch: number, draft: string) => ({ ...group, version: 3, data: { ...data, document: { ...file, path: '/docs/새 제목.md', name: '새 제목.md' }, name: '새 제목.md', draft } }));
    await edit();
    await type('새 제목'); await press('Enter');
    expect(mock.sharedCommit).toHaveBeenCalledExactlyOnceWith('main/1', { ...file, path: '/docs/새 제목.md', name: '새 제목.md' }, CONTENT);
    expect(location()).toBe('/docs/새 제목.md');
  });
});
