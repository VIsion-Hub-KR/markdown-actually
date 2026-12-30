import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateState } from '../updates';
import { UpdateCard } from './UpdateCard';

let host: HTMLDivElement;
let root: Root;
const calls = { download: vi.fn(), restart: vi.fn(), notes: vi.fn() };
const state = (value: Partial<UpdateState>): UpdateState => ({ phase: 'available', version: '0.4.0', percent: null, message: null, ...value });
const show = (update: UpdateState | null) => act(async () => root.render(<UpdateCard update={update} onDownload={calls.download} onRestart={calls.restart} onReleaseNotes={calls.notes} />));
const button = (text: string) => Array.from(host.querySelectorAll('button')).find(item => item.textContent === text || item.getAttribute('aria-label') === text)!;
const press = (text: string) => act(async () => button(text).click());

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear(); vi.clearAllMocks();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe('update card', () => {
  it('stays away until there is a newer version', async () => {
    await show(null); expect(host.innerHTML).toBe('');
    await show(state({ phase: 'none', version: '' })); expect(host.innerHTML).toBe('');
  });
  it('offers the version, its release notes and the download', async () => {
    await show(state({}));
    expect(host.textContent).toContain('→ v0.4.0');
    await press('릴리스 노트'); expect(calls.notes).toHaveBeenCalledWith('0.4.0');
    await press('다운로드'); expect(calls.download).toHaveBeenCalledOnce();
  });
  it('shows progress without another download button', async () => {
    await show(state({ phase: 'downloading', percent: 42 }));
    expect(host.textContent).toContain('다운로드 중... 42%');
    expect(host.querySelector('[role=progressbar]')!.getAttribute('aria-valuenow')).toBe('42');
    expect(button('다운로드')).toBeUndefined();
  });
  it('restarts only when the user asks', async () => {
    await show(state({ phase: 'ready' })); expect(calls.restart).not.toHaveBeenCalled();
    await press('다시 시작'); expect(calls.restart).toHaveBeenCalledOnce();
  });
  it('explains a failure and offers another try', async () => {
    await show(state({ phase: 'failed', message: '내려받지 못했습니다.' }));
    expect(host.textContent).toContain('내려받지 못했습니다.');
    await press('릴리스 페이지에서 직접 받기'); expect(calls.notes).toHaveBeenCalledWith('0.4.0');
    await press('다시 시도'); expect(calls.download).toHaveBeenCalledOnce();
  });
  it('stays folded for that version and opens again for a newer one', async () => {
    await show(state({}));
    await press('업데이트 알림 접기');
    expect(host.querySelector('.update-card')).toBeNull();
    await show(state({ phase: 'downloading', percent: 7 })); expect(host.textContent).toBe('다운로드 중 7%');
    await act(async () => root.unmount()); root = createRoot(host);
    await show(state({})); expect(host.querySelector('.update-chip')).not.toBeNull();
    await show(state({ version: '0.5.0' })); expect(host.querySelector('.update-card')).not.toBeNull();
    await show(state({})); await act(async () => host.querySelector<HTMLButtonElement>('.update-chip')!.click());
    expect(host.querySelector('.update-card')).not.toBeNull();
  });
});

it('keeps the same plain-text changes through download, installation and restart', async () => {
  for (const phase of ['available', 'downloading', 'installing', 'ready'] as const) {
    await show(state({ phase, notes: '사이드바를 엽니다.\n\n<img src=x>\n' }));
    expect(host.querySelector('.update-version')?.textContent).toContain('→ v0.4.0');
    expect([...host.querySelectorAll('li')].map(el => el.textContent)).toEqual(['사이드바를 엽니다.', '<img src=x>']);
    expect(host.querySelector('img')).toBeNull();
  }
  await show(state({ version: '0.5.0', notes: '   ' }));
  expect(host.querySelector('ul')).toBeNull();
  expect(button('다운로드')).toBeDefined();
});

it('shows the installed version even if its download was folded, and dismisses without restarting', async () => {
  await show(state({}));
  await press('업데이트 알림 접기');
  await show(state({ phase: 'installed', notes: '목차를 열 수 있습니다.' }));
  expect(host.textContent).toContain('목차를 열 수 있습니다.');
  expect(button('다시 시작')).toBeUndefined();
  await press('확인');
  expect(host.innerHTML).toBe('');
  expect(calls.restart).not.toHaveBeenCalled();
  await show(state({ version: '0.5.0' }));
  expect(button('다운로드')).toBeDefined();
});
