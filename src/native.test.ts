import { beforeEach, describe, expect, it, vi } from 'vitest';

const bus = vi.hoisted(() => ({
  label: 'main',
  handlers: [] as { event: string; target?: string; handler: (event: { payload: unknown }) => void }[],
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: bus.invoke }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: bus.label, onFocusChanged: async () => () => {} }) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (event: string, handler: (event: { payload: unknown }) => void, options?: { target: string }) => {
  const item = { event, handler, target: options?.target }; bus.handlers.push(item);
  return () => { bus.handlers = bus.handlers.filter(value => value !== item); };
} }));
import { saveDocument, changeProposal, existingPaths, onCloseRequested, onOpenPaths, onSharedDocument, setPageZoom } from './native';

// Tauri 2.11.6 delivers targeted emits to every Any listener. Explicit targets
// are required; the caller's webview does not scope listen() automatically.
function emitTo(target: string, event: string, payload: unknown) {
  bus.handlers.filter(item => item.event === event && (!item.target || item.target === target)).forEach(item => item.handler({ payload }));
}
beforeEach(() => { vi.clearAllMocks(); bus.handlers = []; bus.label = 'main'; Object.assign(window, { __TAURI_INTERNALS__: {} }); bus.invoke.mockResolvedValue([]); });
describe('native targeted window events', () => {
  it('closes only the addressed linked window', async () => {
    const main = vi.fn(), child = vi.fn(); await onCloseRequested(main);
    bus.label = 'linked-1'; await onCloseRequested(child);
    emitTo('linked-1', 'close-requested', false);
    expect(child).toHaveBeenCalledWith(false); expect(main).not.toHaveBeenCalled();
  });
  it('delivers shared updates and handoff requests only to addressed windows', async () => {
    const main = vi.fn(), mainYield = vi.fn(), child = vi.fn(), childYield = vi.fn();
    await onSharedDocument('main/1', main, mainYield); bus.label = 'linked-1'; await onSharedDocument('linked-1/1', child, childYield);
    emitTo('main', 'shared-yield', 'main/1'); emitTo('linked-1', 'shared-document', { view: 'linked-1/1', snapshot: { version: 1 } });
    expect(mainYield).toHaveBeenCalledOnce(); expect(childYield).not.toHaveBeenCalled();
    expect(child).toHaveBeenCalledWith({ version: 1 }); expect(main).not.toHaveBeenCalled();
  });
  it('delivers shared events only to the addressed tab of a window', async () => {
    const first = vi.fn(), second = vi.fn(), firstYield = vi.fn(), secondYield = vi.fn();
    await onSharedDocument('main/1', first, firstYield); await onSharedDocument('main/2', second, secondYield);
    emitTo('main', 'shared-document', { view: 'main/2', snapshot: { version: 3 } }); emitTo('main', 'shared-yield', 'main/1');
    expect(second).toHaveBeenCalledWith({ version: 3 }); expect(first).not.toHaveBeenCalled();
    expect(firstYield).toHaveBeenCalledOnce(); expect(secondYield).not.toHaveBeenCalled();
  });
  it('does not drain another window pending-open queue', async () => {
    await onOpenPaths(vi.fn()); bus.label = 'linked-1'; await onOpenPaths(vi.fn());
    emitTo('linked-1', 'open-paths', []); await Promise.resolve();
    expect(bus.invoke).toHaveBeenCalledTimes(1);
  });
});

// Exercise the real Tauri Webview wrapper and inspect its IPC boundary.
it('sets zoom on the current webview, including a linked window', async () => {
  Object.assign(window, { __TAURI_INTERNALS__: {invoke:bus.invoke,metadata: {currentWindow: {label:'linked-7'},currentWebview: {label:'linked-7'}}} });
  bus.label = 'linked-7';
  await setPageZoom(1.4);
  expect(bus.invoke).toHaveBeenCalledExactlyOnceWith('plugin:webview|set_webview_zoom', {label:'linked-7',value:1.4}, undefined);
});

it('checks recent paths through the native command and treats every path as present in the browser', async () => {
  bus.invoke.mockResolvedValue([true, false]);
  await expect(existingPaths(['/a.md', '/b.md'])).resolves.toEqual([true, false]);
  expect(bus.invoke).toHaveBeenCalledExactlyOnceWith('existing_paths', { paths: ['/a.md', '/b.md'] });
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  await expect(existingPaths(['/a.md', '/b.md'])).resolves.toEqual([true, true]);
  expect(bus.invoke).toHaveBeenCalledOnce();
});

it('checks visible recent paths beyond the native command limit in order', async () => {
  const paths = Array.from({ length: 61 }, (_, index) => `/docs/${index}.md`);
  const expected = paths.map((_, index) => index !== 51);
  bus.invoke.mockResolvedValueOnce(expected.slice(0, 50)).mockResolvedValueOnce(expected.slice(50));
  await expect(existingPaths(paths)).resolves.toEqual(expected);
  expect(bus.invoke).toHaveBeenNthCalledWith(1, 'existing_paths', { paths: paths.slice(0, 50) });
  expect(bus.invoke).toHaveBeenNthCalledWith(2, 'existing_paths', { paths: paths.slice(50) });
});

it('routes an intermediate draft save only to the proposal store even with the legacy done flag', async () => {
  const doc = {
    path: '/docs/note.md', name: 'note.md', revision: 'base', content: 'two', reviewBase: 'one',
    proposal: { ai: true, author: 'AI', status: 'private' as const, token: 't1', conflict: false, updated: 123 },
  };
  await saveDocument(doc, 'three', true);
  expect(bus.invoke).toHaveBeenCalledExactlyOnceWith('change_proposal', {
    path: doc.path, base: 'base', token: 't1', action: 'save', content: 'three', author: '',
  });
  await changeProposal(doc, 'approve', 'three');
  expect(bus.invoke).toHaveBeenLastCalledWith('change_proposal', {
    path: doc.path, base: 'base', token: 't1', action: 'approve', content: 'three', author: '',
  });
});
