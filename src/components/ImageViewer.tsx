import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { hoverTip } from './HoverTip';

export type ViewerImage = { src: string; caption: string };

// Document images, one at a time over the page (like Notion's image view).
// Click the picture: fit to the window ↔ actual size. ←/→ other images, Esc / × / backdrop close.
export function ImageViewer({ images, start, onClose }: { images: ViewerImage[]; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(start);
  const [actual, setActual] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const image = images[index];
  const step = (by: number) => { if (images.length > 1) { setIndex(value => (value + by + images.length) % images.length); setActual(false); } };

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus({ preventScroll: true });
    return () => previous?.focus?.({ preventScroll: true });
  }, []);
  useEffect(() => {
    // Own these keys before the editor, the find bar and the window shortcuts.
    const key = (event: KeyboardEvent) => {
      const handled = event.key === 'Escape' || event.key === 'ArrowLeft' || event.key === 'ArrowRight';
      if (!handled) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === 'Escape') onClose();
      else step(event.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });

  if (!image) return null;
  return <div className="image-viewer" role="dialog" aria-modal="true" aria-label="이미지 크게 보기" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <button ref={closeRef} className="image-viewer-close" aria-label="닫기" {...hoverTip('닫기', 'Esc')} onClick={onClose}><X size={20} /></button>
    {images.length > 1 && <>
      <button className="image-viewer-step previous" aria-label="이전 이미지" {...hoverTip('이전 이미지', '←')} onClick={() => step(-1)}><ChevronLeft size={26} /></button>
      <button className="image-viewer-step next" aria-label="다음 이미지" {...hoverTip('다음 이미지', '→')} onClick={() => step(1)}><ChevronRight size={26} /></button>
    </>}
    <div className={`image-viewer-stage${actual ? ' actual' : ''}`} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <img src={image.src} alt={image.caption} title={actual ? '화면에 맞추기' : '원래 크기로 보기'} onClick={() => setActual(value => !value)} />
    </div>
    {(image.caption || images.length > 1) && <div className="image-viewer-caption">
      {image.caption && <span>{image.caption}</span>}
      {images.length > 1 && <span className="image-viewer-count">{index + 1} / {images.length}</span>}
    </div>}
  </div>;
}
