import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react';
import { findDocumentRanges, findTextOffsets, type TextMatch } from '../find';
import { hoverTip } from './HoverTip';

type Props = { open: boolean; documentKey: number; onClose: () => void };
export function FindBar({ open, documentKey, onClose }: Props) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [ranges, setRanges] = useState<Range[]>([]);
  const [sourceMatches, setSourceMatches] = useState<TextMatch[]>([]);
  const [index, setIndex] = useState(0);
  const source = useRef<HTMLTextAreaElement | null>(null);
  const total = sourceMatches.length || ranges.length;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    field.current?.focus({ preventScroll: true }); field.current?.select();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true }); };
  }, [open]);
  useEffect(() => { setIndex(0); }, [query, documentKey]);
  useEffect(() => {
    if (!open) return;
    const scope = document.getElementById('document-scroll');
    if (!scope) return;
    const refresh = () => {
      const textarea = scope.querySelector<HTMLTextAreaElement>('.source-editor');
      source.current = textarea;
      const nextRanges = textarea ? [] : findDocumentRanges(scope.querySelector<HTMLElement>('.reader, .ProseMirror') ?? scope, query);
      const offsets = textarea ? findTextOffsets(textarea.value, query) : [];
      setRanges(nextRanges); setSourceMatches(offsets);
      setIndex(current => Math.min(current, Math.max(0, (offsets.length || nextRanges.length) - 1)));
    };
    refresh();
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(refresh); };
    // The overlay (menus, the pinned table header) is not document text: a redraw there must not scroll back to the match.
    const observer = new MutationObserver(records => { if (records.some(({ target }) => !(target instanceof Element ? target : target.parentElement)?.closest('.nb-overlay'))) schedule(); });
    observer.observe(scope, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['open', 'hidden', 'data-open'] }); // data-open: Notion toggles
    scope.addEventListener('input', schedule);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); scope.removeEventListener('input', schedule); };
  }, [open, query, documentKey]);

  useEffect(() => {
    if (!open) return;
    const registry = globalThis.CSS?.highlights;
    const HighlightClass = globalThis.Highlight;
    const active = ranges[index];
    if (registry && HighlightClass) {
      const all = new HighlightClass();
      for (const range of ranges) all.add(range);
      registry.set('markdown-find', all);
      registry.set('markdown-find-current', new HighlightClass(...(active ? [active] : [])));
    }
    const scope = document.getElementById('document-scroll');
    const offset = sourceMatches[index], textarea = source.current;
    if (offset && textarea) {
      textarea.setSelectionRange(offset.start, offset.end);
      const line = textarea.value.slice(0, offset.start).split('\n').length - 1;
      const lineHeight = Number.parseFloat(getComputedStyle(textarea).lineHeight) || 26;
      textarea.scrollTop = Math.max(0, line * lineHeight - textarea.clientHeight / 2);
    } else if (active && scope && typeof active.getBoundingClientRect === 'function') {
      // The fixed metadata is on screen at any scroll position: only its own list may have to move.
      const row = active.startContainer.parentElement?.closest('.nb-editor[data-head-fixed] .nb-props-row');
      const rect = active.getBoundingClientRect(), bounds = scope.getBoundingClientRect();
      if (row) row.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
      else if (rect.height) scope.scrollTo({ top: scope.scrollTop + rect.top - bounds.top - scope.clientHeight / 2 + rect.height / 2, behavior: 'instant' });
      if (!registry || !HighlightClass) { const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(active); }
    }
    return () => { registry?.delete('markdown-find'); registry?.delete('markdown-find-current'); };
  }, [open, ranges, sourceMatches, index]);

  const move = (direction: number) => { if (total) setIndex(current => (current + direction + total) % total); };
  if (!open) return null;
  return <div className="find-bar" role="search" aria-label="문서 검색" onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
    else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey) { event.preventDefault(); event.stopPropagation(); move(event.shiftKey ? -1 : 1); }
  }}>
    <Search size={16} aria-hidden="true" />
    <input ref={field} type="text" aria-label="문서에서 찾기" placeholder="문서에서 찾기" value={query} onInput={event => setQuery(event.currentTarget.value)} spellCheck={false} />
    <span className="find-count" role="status" aria-live="polite">{query ? total ? `${index + 1} / ${total}` : '결과 없음' : ''}</span>
    <button className="icon-button" aria-label="이전 검색 결과" {...hoverTip('이전 결과', '⇧Enter', !total)} disabled={!total} onClick={() => move(-1)}><ArrowUp size={16} /></button>
    <button className="icon-button" aria-label="다음 검색 결과" {...hoverTip('다음 결과', 'Enter', !total)} disabled={!total} onClick={() => move(1)}><ArrowDown size={16} /></button>
    <button className="icon-button" aria-label="검색 닫기" {...hoverTip('검색 닫기', 'Esc')} onClick={onClose}><X size={16} /></button>
  </div>;
}
