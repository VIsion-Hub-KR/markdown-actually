import { describe, expect, it } from 'vitest';
import { blockSelect, md, press, run, selected, stateOf } from './_testkit';
import { duplicateBlocks } from './duplicate';
import { BlockSelection } from './selection';

describe('⌘D duplicate (K-4~K-7, BM06)', () => {
  it('K-4 / K-5 the caret block is copied right after itself with children, block color and formats', () => {
    const next = run(stateOf('<p color="red_bg">\n**가**‸\n\n자식\n</p>\n\n뒤'), duplicateBlocks);
    expect(md(next)).toBe('<p color="red_bg">\n<b>가</b>\n\n자식\n</p>\n\n<p color="red_bg">\n<b>가</b>\n\n자식\n</p>\n\n뒤');
  });
  it('K-4 toggle open/closed state and to-do check are copied; copies get new ids', () => {
    const state = blockSelect(stateOf('<toggle>\n토글\n\n안\n</toggle>\n\n- [x] 할 일', { open: ['토글'] }), '토글', '할 일');
    const next = run(state, duplicateBlocks);
    expect(md(next)).toBe('<toggle>\n토글\n\n안\n</toggle>\n\n- [x] 할 일\n\n<toggle>\n토글\n\n안\n</toggle>\n\n- [x] 할 일');
    const ids = new Set<string>();
    next.doc.descendants(node => { if (node.type.name === 'block') ids.add(node.attrs.id); return true; });
    expect(ids.size).toBe(6);
    const toggles: boolean[] = [];
    next.doc.descendants(node => { if (node.type.name === 'toggle') toggles.push(node.attrs.open); return true; });
    expect(toggles).toEqual([true, true]);
  });
  it('K-5 several selected blocks are copied as one group after the last one, same order', () => {
    const next = run(blockSelect(stateOf('가\n\n나\n\n다'), '가', '나'), duplicateBlocks);
    expect(md(next)).toBe('가\n\n나\n\n가\n\n나\n\n다');
  });
  it('K-5 a sub-item copy stays at the same depth, before the later sibling', () => {
    expect(md(run(stateOf('- 부모\n  - 하나‸\n  - 둘'), duplicateBlocks))).toBe('- 부모\n  - 하나\n  - 하나\n  - 둘');
  });
  it('K-6 caret on a callout line → only that line is copied, inside the callout', () => {
    expect(md(run(stateOf('<callout icon="💡">\n첫‸\n\n둘\n</callout>'), duplicateBlocks))).toBe('<callout icon="💡">\n첫\n\n첫\n\n둘\n</callout>');
  });
  it('K-6 a selected callout is copied whole (icon and color too)', () => {
    const source = '<callout icon="🔥" color="blue_bg">\n줄\n</callout>';
    const state = stateOf(source);
    const next = run(state.apply(state.tr.setSelection(BlockSelection.create(state.doc, [0]))), duplicateBlocks);
    expect(md(next)).toBe(`${source}\n\n${source}`);
  });
  it('K-7 the caret goes away and the copies are block-selected', () => {
    const next = run(stateOf('가‸\n\n나'), duplicateBlocks);
    expect(next.selection).toBeInstanceOf(BlockSelection);
    expect(next.selection.from).toBe(next.doc.child(0).nodeSize);
    expect(selected(next)).toEqual(['가']);
  });
  it('keymap: Mod-d is bound', () => {
    expect(md(press(stateOf('가‸'), 'Mod-d'))).toBe('가\n\n가');
    expect(md(press(stateOf('가‸'), 'Mod-Shift-d'))).toBe('가\n\n가');
  });
});
