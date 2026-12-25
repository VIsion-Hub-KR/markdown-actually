/** Slides a scrolled area to a place, starting slowly and coming to rest softly, so the reader sees which way and how far it went. */

/** Milliseconds spent speeding up and slowing down. A longer way takes longer, up to 0.3 s and 2 s. */
const speedUp = (distance: number) => Math.min(300, 150 + 2 * Math.sqrt(distance));
const slowDown = (distance: number) => Math.min(2000, 600 + 20 * Math.sqrt(distance));
export const slideMs = (distance: number) => speedUp(distance) + slowDown(distance);

/** Share of the way covered after `ms`. `turn` is the share where speeding up meets slowing down, at one speed. */
function covered(ms: number, up: number, down: number) {
  const turn = 4 * up / (3 * down + 4 * up);
  return ms < up ? turn * (ms / up) ** 3 : 1 - (1 - turn) * Math.max(0, 1 - (ms - up) / down) ** 4;
}

const running = new WeakMap<HTMLElement, () => void>();

/**
 * `target` gives the wanted scroll position and is asked again on every frame, because the page may still change;
 * null means it is gone. A scroll, press or key of the user, or any other scroll of the area, ends the slide where it is.
 * `onArrive` runs only when it got there: once less than a pixel is left, which cannot be seen.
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

  const up = speedUp(distance), down = slowDown(distance), abort = new AbortController();
  const stop = () => { abort.abort(); running.delete(area); };
  running.set(area, stop);
  const options = { passive: true, capture: true, signal: abort.signal };
  area.addEventListener('wheel', stop, options);
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, stop, options);

  let start: number | null = null, last = from, arrived = false;
  const step = (time: number) => {
    if (abort.signal.aborted) return;
    const to = goal();
    if (to === null || Math.abs(area.scrollTop - last) > 1) { stop(); return; }
    start ??= time;
    const ms = time - start;
    put(from + (to - from) * covered(ms, up, down));
    last = area.scrollTop;
    if (ms < up + down) requestAnimationFrame(step); else stop();
    if (!arrived && Math.abs(to - last) < 1) { arrived = true; onArrive?.(); }
  };
  requestAnimationFrame(step);
}
