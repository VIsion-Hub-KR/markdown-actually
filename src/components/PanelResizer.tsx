import { useRef, type KeyboardEvent, type PointerEvent } from 'react';

export const PANEL_MIN = 160;
export const PANEL_MAX = 520;
export const clampPanel = (width: number) => Math.round(Math.min(PANEL_MAX, Math.max(PANEL_MIN, width)));

// The border between a side panel and the page: drag it to resize the panel, double-click for the default width.
// side: where the panel is ('left' grows as the pointer moves right, 'right' grows as it moves left).
export function PanelResizer({ side, width, label, onResize, onReset }: { side: 'left' | 'right'; width: number; label: string; onResize: (width: number, done: boolean) => void; onReset: () => void }) {
  const drag = useRef<{ x: number; width: number; pointer: number } | null>(null);
  const sized = (x: number) => clampPanel(drag.current!.width + (side === 'left' ? x - drag.current!.x : drag.current!.x - x));
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag.current = { x: event.clientX, width, pointer: event.pointerId };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    document.body.classList.add('resizing-panel');
  };
  const move = (event: PointerEvent<HTMLDivElement>) => { if (drag.current?.pointer === event.pointerId) onResize(sized(event.clientX), false); };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    onResize(sized(event.clientX), true);
    drag.current = null;
    document.body.classList.remove('resizing-panel');
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const grow = (event.key === 'ArrowRight') === (side === 'left');
    onResize(clampPanel(width + (grow ? 16 : -16)), true);
  };
  return <div className={`panel-resizer ${side}`} role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={width} aria-valuemin={PANEL_MIN} aria-valuemax={PANEL_MAX} tabIndex={0}
    title="끌어서 너비 조절 · 두 번 누르면 기본 너비" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={onReset} onKeyDown={key} />;
}
