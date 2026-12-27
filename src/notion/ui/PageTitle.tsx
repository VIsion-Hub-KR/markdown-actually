import { useEffect, useRef, useState } from 'react';

/** Applies a title still being typed; false = it was refused, so what was about to happen should stop. */
export type SettleTitle = () => Promise<boolean>;

/** Leaving the field with a press on a button applies the title just before the click: the click must know it failed. */
const SAME_PRESS = 1000;

/**
 * The page title as a field: the file name, changed on Enter or on leaving it (#124). Esc puts it back.
 * `onRename` answers the title the page has now, or null when it was refused.
 */
export function PageTitle({ title, onRename, onReady, onEnter }: {
  title: string; onRename: (text: string) => Promise<string | null>; onReady?: (settle: SettleTitle | null) => void; onEnter: () => void;
}) {
  const [text, setText] = useState(title);
  const typed = useRef(title), shown = useRef(title);
  const running = useRef<Promise<boolean> | null>(null);
  const refused = useRef(-Infinity);
  const write = (next: string) => { typed.current = next; setText(next); };
  useEffect(() => { shown.current = title; write(title); }, [title]);

  const apply = (): Promise<boolean> => {
    if (running.current) return running.current;
    if (typed.current === shown.current) return Promise.resolve(true);
    return running.current = (async () => {
      const next = await onRename(typed.current);
      if (next !== null) shown.current = next;
      refused.current = next === null ? performance.now() : -Infinity;
      write(shown.current);
      return next !== null;
    })().finally(() => { running.current = null; });
  };
  const latest = useRef(apply); latest.current = apply;
  useEffect(() => {
    onReady?.(async () => {
      const done = await latest.current();
      const justRefused = performance.now() - refused.current < SAME_PRESS;
      refused.current = -Infinity;
      return done && !justRefused;
    });
    return () => onReady?.(null);
  }, [onReady]);

  // The box behind the field has the same text, so the title grows with its lines.
  return <span className="nb-title-field" data-text={text}>
    <textarea rows={1} value={text} spellCheck={false} placeholder="제목" aria-label="문서 제목(파일 이름)" title="제목을 바꾸면 파일 이름도 바뀝니다"
      onChange={event => write(event.target.value.replace(/[\r\n]+/g, ' '))}
      onBlur={() => { void apply(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') { event.preventDefault(); write(shown.current); }
        else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) { event.preventDefault(); void apply().then(done => { if (done) onEnter(); }); }
      }} />
  </span>;
}
