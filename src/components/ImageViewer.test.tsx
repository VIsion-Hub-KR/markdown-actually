import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ImageViewer } from './ImageViewer';

it('steps through the document images with ←/→ and the side buttons, wrapping around, with caption and count', async () => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host), close = vi.fn();
  await act(async () => { root.render(<ImageViewer images={[{ src: 'a.png', caption: '첫 그림' }, { src: 'b.png', caption: '' }]} start={1} onClose={close} />); });
  const shown = () => [host.querySelector('.image-viewer-stage img')!.getAttribute('src'), host.querySelector('.image-viewer-caption')!.textContent];
  expect(shown()).toEqual(['b.png', '2 / 2']);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
  expect(shown()).toEqual(['a.png', '첫 그림1 / 2']);
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="이전 이미지"]')!.click(); });
  expect(shown()).toEqual(['b.png', '2 / 2']);
  await act(async () => { host.querySelector<HTMLElement>('.image-viewer-stage')!.click(); }); // around the picture
  expect(close).toHaveBeenCalledOnce();
  await act(async () => { root.unmount(); }); host.remove();
});
