import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { slideMs, slideTo } from './slide';

let area: HTMLElement, frames: FrameRequestCallback[], now: number;
/** Runs the waiting frames `ms` later. */
const frame = (ms: number) => { now += ms; const due = frames; frames = []; due.forEach(run => run(now)); };
/** Positions seen at every 10 ms until nothing moves any more. */
const play = () => { const seen = [area.scrollTop]; for (let i = 0; i < 300 && frames.length; i++) { frame(10); seen.push(area.scrollTop); } return seen; };

beforeEach(() => {
  frames = []; now = 1000;
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  area = document.createElement('div'); document.body.append(area);
  Object.defineProperties(area, { clientHeight: { value: 600 }, scrollHeight: { value: 5600 } });
  area.scrollTo = vi.fn((options: ScrollToOptions) => { area.scrollTop = options.top!; }) as never;
});
afterEach(() => { area.remove(); vi.unstubAllGlobals(); });

describe('slideTo', () => {
  it.each([[0, 2000], [4000, 500]])('goes from %d to %d, starting slowly and stopping even more slowly, never past or back', (from, to) => {
    area.scrollTop = from;
    const arrived = vi.fn();
    slideTo(area, () => to, arrived);
    expect(area.scrollTop).toBe(from);
    const seen = play(), steps = seen.slice(1).map((top, i) => (top - seen[i]) * Math.sign(to - from));
    expect(seen.at(-1)).toBe(to);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
    const fastest = Math.max(...steps), peak = steps.indexOf(fastest) / steps.length;
    expect(peak).toBeGreaterThan(.08); expect(peak).toBeLessThan(.2);
    expect(steps[2]).toBeLessThan(fastest / 5);
    // The last third of the time covers only the last few percent of the way.
    expect(Math.abs(to - seen[Math.round(seen.length * 2 / 3)]) / Math.abs(to - from)).toBeLessThan(.05);
    expect(arrived).toHaveBeenCalledTimes(1);
    expect(vi.mocked(area.scrollTo).mock.calls.every(([options]) => (options as ScrollToOptions).behavior === 'instant')).toBe(true);
  });

  it('takes a little longer for a longer way, within limits', () => {
    expect(slideMs(100)).toBeLessThan(slideMs(1000));
    expect(slideMs(0)).toBeGreaterThanOrEqual(200);
    expect(slideMs(400)).toBeLessThan(1300);
    expect(slideMs(1e6)).toBe(2300); // 0.3 s to speed up, 2 s to slow down
  });

  it('stops at the end of the page, and arrives at once when already there', () => {
    const arrived = vi.fn();
    slideTo(area, () => 9999, arrived); play();
    expect(area.scrollTop).toBe(5000);
    slideTo(area, () => 9999, arrived);
    expect(arrived).toHaveBeenCalledTimes(2);
    expect(frames).toHaveLength(0);
  });

  it('has arrived once less than a pixel is left, because the rest cannot be seen', () => {
    area.scrollTop = 4000;
    let left = NaN, at = 0;
    slideTo(area, () => 500, () => { left = area.scrollTop - 500; at = now - 1000; });
    play();
    expect(left).toBeLessThan(1);
    expect(at).toBeLessThan(slideMs(3500) - 150);
    expect(area.scrollTop).toBe(500);
  });

  it('follows a target that moves on the way', () => {
    let target = 1000;
    slideTo(area, () => target);
    frame(0); frame(100); target = 1300; play();
    expect(area.scrollTop).toBe(1300);
  });

  it.each([
    ['the wheel', () => area.dispatchEvent(new Event('wheel'))],
    ['a press', () => window.dispatchEvent(new Event('pointerdown'))],
    ['a key', () => window.dispatchEvent(new Event('keydown'))],
    ['another scroll', () => { area.scrollTop = 77; }],
  ])('gives way to %s', (_name, act) => {
    const arrived = vi.fn();
    slideTo(area, () => 3000, arrived);
    frame(0); frame(150); act();
    const at = area.scrollTop;
    play();
    expect(area.scrollTop).toBe(at);
    expect(at).toBeLessThan(3000);
    expect(arrived).not.toHaveBeenCalled();
  });

  it('a new slide replaces the one before; a target that is gone ends it', () => {
    const first = vi.fn();
    slideTo(area, () => 3000, first); frame(0); frame(100);
    slideTo(area, () => 200); play();
    expect(area.scrollTop).toBe(200);
    expect(first).not.toHaveBeenCalled();
    slideTo(area, () => null, first);
    expect(frames).toHaveLength(0);
    expect(first).not.toHaveBeenCalled();
  });

  it('jumps when the system asks for less motion', () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' })));
    const arrived = vi.fn();
    slideTo(area, () => 3000, arrived);
    expect(area.scrollTop).toBe(3000);
    expect(arrived).toHaveBeenCalledTimes(1);
  });
});
