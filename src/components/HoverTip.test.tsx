import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HoverTip, hoverTip } from './HoverTip';

let host: HTMLDivElement, root: Root;
beforeEach(async () => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<>
    <button id="find" {...hoverTip('찾기', '⌘F')}><svg /></button><button id="list" {...hoverTip('목차')} /><p />
    <HoverTip />
  </>); });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });
const send = (selector: string, type: string) => act(async () => { host.querySelector(selector)!.dispatchEvent(new Event(type, { bubbles: true })); });
const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
const tip = () => host.querySelector('.hover-tip');

it('shows the name and the shortcut shortly after the pointer enters, and hides when it leaves', async () => {
  await send('#find svg', 'pointerover');
  expect(tip()).toBeNull();
  await pass(170);
  expect(tip()?.textContent).toBe('찾기⌘F');
  expect(tip()?.querySelector('kbd')?.textContent).toBe('⌘F');
  await send('p', 'pointerover');
  expect(tip()).toBeNull();
});
it('shows only the name without a shortcut', async () => {
  await send('#list', 'pointerover'); await pass(170);
  expect(tip()?.textContent).toBe('목차');
  expect(tip()?.querySelector('kbd')).toBeNull();
});
it('hides on press and stays hidden until the pointer returns', async () => {
  await send('#find', 'pointerover'); await pass(170);
  await send('#find', 'pointerdown'); await send('#find svg', 'pointerover'); await pass(500);
  expect(tip()).toBeNull();
  await send('p', 'pointerover'); await send('#find', 'pointerover'); await pass(170);
  expect(tip()).toBeTruthy();
});
it('writes Windows keys and falls back to the system tooltip on a disabled button', () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  expect(hoverTip('저장하기', '⌘S')).toEqual({ 'data-tip': '저장하기', 'data-tip-keys': 'Ctrl+S' });
  expect(hoverTip('저장하기', '⌘S', true)).toEqual({ title: '저장하기 (Ctrl+S)' });
});
