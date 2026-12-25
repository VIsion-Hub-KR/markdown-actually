/** Room around the section, so the glowing frame does not touch the letters. */
const PAD = { x: 14, y: 6 };

export type SectionBox = { top: number; left: number; width: number; height: number };

/** The heading's block and the blocks below it, up to the next heading of any level. */
export function sectionBlocks(heading: Element): Element[] {
  const blocks = [heading];
  for (let next = heading.nextElementSibling; next && next.getAttribute('data-type') !== 'heading'; next = next.nextElementSibling) {
    if (next.classList.contains('nb-block')) blocks.push(next);
  }
  return blocks;
}

/** Scroll position that shows the heading at the top, under its `scroll-margin-top`; null when it is not shown. */
export function headingTop(heading: Element, scroll: HTMLElement): number | null {
  const rect = heading.getBoundingClientRect();
  if (!rect.height) return null;
  return scroll.scrollTop + rect.top - scroll.getBoundingClientRect().top - (parseFloat(getComputedStyle(heading).scrollMarginTop) || 0);
}

/** Where that section is inside the scrolled content, or null when it is not shown (inside a closed toggle). */
export function sectionBox(heading: Element, scroll: HTMLElement): SectionBox | null {
  const rects = sectionBlocks(heading).map(block => block.getBoundingClientRect()).filter(rect => rect.height > 0);
  if (!rects.length) return null;
  const origin = scroll.getBoundingClientRect();
  const top = Math.min(...rects.map(rect => rect.top)), left = Math.min(...rects.map(rect => rect.left));
  return {
    top: top - origin.top + scroll.scrollTop - PAD.y,
    left: left - origin.left + scroll.scrollLeft - PAD.x,
    width: Math.max(...rects.map(rect => rect.right)) - left + PAD.x * 2,
    height: Math.max(...rects.map(rect => rect.bottom)) - top + PAD.y * 2,
  };
}
