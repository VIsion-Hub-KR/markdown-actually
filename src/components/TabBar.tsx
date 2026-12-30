import { Fragment, useLayoutEffect, useRef, type CSSProperties, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import { FileText, Plus, X } from 'lucide-react';
import { hoverTip } from './HoverTip';
import { tabTitle, type TabInfo } from '../tabs';

// A tab being dragged in this strip: x is the cursor in the page (logical px), grab the cursor's offset inside the tab.
export type StripDrag = { id: string; x: number | null; grab: number };
type Props = {
  tabs: { id: string; info: TabInfo }[]; activeId: string; dragging: StripDrag | null; zoom: number;
  stripRef: MutableRefObject<HTMLDivElement | null>;
  onActivate: (id: string) => void; onClose: (id: string) => void; onNew: () => void;
  // anchor: where the cursor sits on the tab, as a point in a fresh window's page (CSS px).
  onDragStart: (id: string, anchor: { x: number; y: number }) => void;
};
type Pointer = { id: string; pointerId: number; x: number; y: number; anchor: { x: number; y: number } };

const DRAG_START = 10; // Chrome: kMinimumDragDistance
const STRIP_PAD = 12; // .tab-strip left padding

// Chrome-style tab strip under the toolbar. Once a drag starts, native code follows the mouse across windows;
// this strip only shows the dragged tab where native code says the cursor is.
export function TabBar({ tabs, activeId, dragging, zoom, stripRef, onActivate, onClose, onNew, onDragStart }: Props) {
  const pointer = useRef<Pointer | null>(null);

  // The dragged tab follows the cursor exactly (clamped to the strip); the others keep their places.
  useLayoutEffect(() => {
    const strip = stripRef.current;
    for (const element of Array.from(strip?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? [])) element.style.transform = '';
    if (!strip || !dragging || dragging.x === null) return;
    const element = Array.from(strip.querySelectorAll<HTMLElement>('[data-tab-id]')).find(item => item.dataset.tabId === dragging.id);
    if (!element) return;
    const max = strip.clientWidth - element.offsetWidth - STRIP_PAD;
    const left = Math.min(Math.max(dragging.x / zoom - dragging.grab, STRIP_PAD), Math.max(max, STRIP_PAD));
    element.style.transform = `translateX(${left - element.offsetLeft}px)`;
  });

  function down(event: ReactPointerEvent<HTMLDivElement>, id: string) {
    if (event.button !== 0 || (event.target as Element).closest('.tab-close')) return;
    // A held mouse moving over the page would otherwise start a text selection across the document.
    event.preventDefault();
    onActivate(id);
    const box = event.currentTarget.getBoundingClientRect();
    pointer.current = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, anchor: { x: STRIP_PAD + event.clientX - box.left, y: event.clientY } };
  }
  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const state = pointer.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - state.x, event.clientY - state.y) <= DRAG_START) return;
    pointer.current = null;
    window.getSelection()?.removeAllRanges();
    onDragStart(state.id, state.anchor);
  }
  function up() { pointer.current = null; }

  return <div className="tab-strip" style={{ '--zoom': zoom } as CSSProperties} ref={stripRef} role="tablist" aria-label="열린 문서" onDoubleClick={event => { if (event.target === event.currentTarget) onNew(); }}>
    {tabs.map(tab => {
      const title = tabTitle(tab.info), active = tab.id === activeId;
      return <Fragment key={tab.id}>
        <div role="tab" data-tab-id={tab.id} aria-selected={active} tabIndex={active ? 0 : -1} title={tab.info.path ?? title}
          className={`tab${active ? ' active' : ''}${tab.info.dirty ? ' dirty' : ''}${dragging?.id === tab.id ? ' dragging' : ''}`}
          onPointerDown={event => down(event, tab.id)} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose(tab.id); } }}
          onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onActivate(tab.id); } }}>
          <FileText size={14} className="tab-icon" />
          <span className="tab-title">{title}</span>
          {tab.info.dirty && <span className="dirty-dot" aria-label="저장하지 않은 변경 사항" />}
          <button className="tab-close" aria-label={`${title} 탭 닫기`} title="" {...hoverTip('탭 닫기', '⌘W')} onClick={event => { event.stopPropagation(); onClose(tab.id); }}><X size={13} /></button>
        </div>
      </Fragment>;
    })}
    <button className="icon-button tab-new" aria-label="새 탭" {...hoverTip('새 탭', '⌘T')} onClick={onNew}><Plus size={16} /></button>
  </div>;
}
