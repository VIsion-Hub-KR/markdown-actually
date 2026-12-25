/** Slides a scrolled area to a place, starting slowly and coming to rest softly, so the reader sees which way and how far it went. */

/** Speeds up for the first 30% of the time and slows down for the rest; TURN is the way covered when the two meet at one speed. */
const SPEED_UP = .3, TURN = 4 * SPEED_UP / (3 * (1 - SPEED_UP) + 4 * SPEED_UP);
const ease = (t: number) => t < SPEED_UP ? TURN * (t / SPEED_UP) ** 3 : 1 - (1 - TURN) * ((1 - t) / (1 - SPEED_UP)) ** 4;

/** A longer way takes a little longer, but never long enough to wait for. */
export const slideMs = (distance: number) => Math.min(1000, 350 + 11 * Math.sqrt(distance));

const running = new WeakMap<HTMLElement, () => void>();

/**
 * `target` gives the wanted scroll position and is asked again on every frame, because the page may still change;
 * null means it is gone. A scroll, press or key of the user, or any other scroll of the area, ends the slide where it is.
 * `onArrive` runs only when it got there.
 */
export function slideTo(area: HTMLElement, target: () => number | null, onArrive?: () => void) {
  running.get(area)?.();
  const goal = () => {
    const top = target();
    return top === null ? null : Math.max(0, Math.min(top, area.scrollHeight - area.clientHeight));
  };
  // 'instant': the page's own `scroll-behavior: smooth` would lag behind every frame.
  const put = (top: number) => area.scrollTo({ top, behavior: 'instant' });
  const from = area.scrollTop, first = goal();
  if (first === null) return;
  const distance = Math.abs(first - from);
  if (distance < 1 || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { put(first); onArrive?.(); return; }

  const duration = slideMs(distance), abort = new AbortController();
  const stop = () => { abort.abort(); running.delete(area); };
  running.set(area, stop);
  const options = { passive: true, capture: true, signal: abort.signal };
  area.addEventListener('wheel', stop, options);
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, stop, options);

  let start: number | null = null, last = from;
  const step = (time: number) => {
    if (abort.signal.aborted) return;
    const to = goal();
    if (to === null || Math.abs(area.scrollTop - last) > 1) { stop(); return; }
    start ??= time;
    const progress = Math.min(1, (time - start) / duration);
    put(from + (to - from) * ease(progress));
    last = area.scrollTop;
    if (progress < 1) requestAnimationFrame(step);
    else { stop(); onArrive?.(); }
  };
  requestAnimationFrame(step);
}
