import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ invoke: vi.fn(), send: undefined as undefined | ((event: { payload: unknown }) => void), stop: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_: string, callback: typeof mock.send) => { mock.send = callback; return mock.stop; } }));
vi.mock('./native', () => ({ isNative: () => true }));
import { releaseUrl, useUpdate } from './updates';

function Probe() { const { update, download } = useUpdate('main'); return <button onClick={download}>{update ? `${update.phase} ${update.version}` : '-'}</button>; }
afterEach(() => vi.restoreAllMocks());

it('starts from the current state, follows events and stops listening', async () => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mock.invoke.mockResolvedValue({ phase: 'available', version: '0.4.0', percent: null, message: null });
  const host = document.createElement('div'), root = createRoot(host);
  await act(async () => root.render(<Probe />));
  expect(host.textContent).toBe('available 0.4.0');
  await act(async () => mock.send!({ payload: { phase: 'ready', version: '0.4.0', percent: null, message: null } }));
  expect(host.textContent).toBe('ready 0.4.0');
  await act(async () => host.querySelector('button')!.click());
  expect(mock.invoke).toHaveBeenLastCalledWith('download_update');
  await act(async () => root.unmount());
  expect(mock.stop).toHaveBeenCalledOnce();
});

it('links to the release of this system', () => {
  const platform = vi.spyOn(navigator, 'platform', 'get');
  platform.mockReturnValue('MacIntel'); expect(releaseUrl('0.4.0')).toMatch(/\/tag\/v0\.4\.0$/);
  platform.mockReturnValue('Win32'); expect(releaseUrl('0.4.0')).toMatch(/\/tag\/v0\.4\.0-windows$/);
});

it('shows the installed build once, including upgrades from a version without a tracker', async () => {
  const { version } = await import('../src-tauri/tauri.conf.json');
  const { installedUpdate } = await import('./updates');
  localStorage.clear();
  expect(installedUpdate()).toBeNull(); // clean install
  localStorage.setItem('markdown:theme', 'system');
  expect(installedUpdate()).toMatchObject({ phase: 'installed', version, notes: expect.any(String) });
  localStorage.setItem('markdown:last-version', version);
  expect(installedUpdate()).toBeNull();
  localStorage.setItem('markdown:last-version', '0.3.9');
  expect(installedUpdate()?.version).toBe(version);
  localStorage.setItem('markdown:last-version', '10.0.0');
  expect(installedUpdate()).toBeNull();
  localStorage.clear();
});

it('announces an upgrade only in the main window and only once', async () => {
  const { version } = await import('../src-tauri/tauri.conf.json');
  mock.invoke.mockResolvedValue({ phase: 'none', version: '' });
  localStorage.clear();
  localStorage.setItem('markdown:theme', 'system');
  function WindowProbe({ label }: { label: string }) {
    const { update } = useUpdate(label);
    return <span>{update?.phase}</span>;
  }
  const host = document.createElement('div'), root = createRoot(host);
  const mount = (label: string) => act(async () => root.render(<WindowProbe key={label} label={label} />));
  await mount('linked-1');
  expect(host.textContent).toBe('');
  expect(localStorage.getItem('markdown:last-version')).toBeNull();
  await mount('main');
  expect(host.textContent).toBe('installed');
  expect(localStorage.getItem('markdown:last-version')).toBe(version);
  await act(async () => root.render(null));
  await mount('main');
  expect(host.textContent).toBe('');
  await act(async () => root.unmount());
  localStorage.clear();
});
