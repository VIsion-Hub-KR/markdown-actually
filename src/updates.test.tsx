import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ invoke: vi.fn(), send: undefined as undefined | ((event: { payload: unknown }) => void), stop: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (_: string, callback: typeof mock.send) => { mock.send = callback; return mock.stop; } }));
vi.mock('./native', () => ({ isNative: () => true }));
import { releaseUrl, useUpdate } from './updates';

function Probe() { const { update, download } = useUpdate(); return <button onClick={download}>{update ? `${update.phase} ${update.version}` : '-'}</button>; }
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
