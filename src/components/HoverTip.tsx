import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { shortcutText } from '../platform';

const DELAY = 170; // same as the editor's selection toolbar (notion/ui/inlineKit useHoverTip)
const GAP = 6, EDGE = 8;

/**
 * Props for a button's hover tip: its name and, when it has one, its shortcut in Mac notation.
 * A disabled button gets the system tooltip instead, because it receives no pointer events in every web view.
 */
export function hoverTip(label: string, keys = '', disabled = false) {
  const shortcut = shortcutText(keys);
  return disabled ? { title: shortcut ? `${label} (${shortcut})` : label } : { 'data-tip': label, 'data-tip-keys': shortcut || undefined };
}

type Tip = { anchor: HTMLElement; label: string; keys: string };

/** The window's one tooltip, for every element with `hoverTip` props. */
export function HoverTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hovered: HTMLElement | null = null; // stays set after a press, so the tip waits for the pointer to leave and return
    const hide = () => { clearTimeout(timer); setTip(null); };
    const over = (event: Event) => {
      const anchor = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') : null;
      if (anchor === hovered) return;
      hide();
      hovered = anchor;
      if (anchor) timer = setTimeout(() => {
        if (anchor.isConnected && anchor.dataset.tip) setTip({ anchor, label: anchor.dataset.tip, keys: anchor.dataset.tipKeys ?? '' });
      }, DELAY);
    };
    const leave = () => { hovered = null; hide(); };
    window.addEventListener('pointerover', over);
    document.documentElement.addEventListener('pointerleave', leave);
    window.addEventListener('blur', leave);
    for (const name of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(name, hide, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerover', over);
      document.documentElement.removeEventListener('pointerleave', leave);
      window.removeEventListener('blur', leave);
      for (const name of ['pointerdown', 'keydown', 'wheel']) window.removeEventListener(name, hide, { capture: true });
    };
  }, []);

  // Below the button, or above it near the window's bottom; never cut off at the sides.
  useLayoutEffect(() => {
    const element = box.current;
    if (!tip || !element) return;
    const anchor = tip.anchor.getBoundingClientRect(), { width, height } = element.getBoundingClientRect();
    const left = Math.min(Math.max(anchor.left + anchor.width / 2 - width / 2, EDGE), Math.max(EDGE, window.innerWidth - width - EDGE));
    const below = anchor.bottom + GAP;
    element.style.left = `${left}px`;
    element.style.top = `${below + height > window.innerHeight - EDGE ? anchor.top - GAP - height : below}px`;
  }, [tip]);

  return tip && <div ref={box} className="hover-tip" role="tooltip">{tip.label}{tip.keys && <kbd>{tip.keys}</kbd>}</div>;
}
