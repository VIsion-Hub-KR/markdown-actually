import { describe, expect, it, vi } from 'vitest';
import type { EditorState } from '@milkdown/kit/prose/state';
import { serializeNotionMarkdown } from '../markdown';
import { blockSelect, findBlock, md, press, run, stateOf } from './_testkit';
import { toggleAllToggles, toggleBlockState } from './blockState';
import { linkRange, setLink, setTextColor, toggleBold } from './marks';

const plain = (state: EditorState) => serializeNotionMarkdown(state.doc).trimEnd();
/** Mark names on the text run whose text is exactly `text`. */
function marksOn(state: EditorState, text: string): string[] {
  let found: string[] | null = null;
  state.doc.descendants(node => {
    if (found === null && node.isText && node.text === text) found = node.marks.map(mark => mark.type.name);
    return found === null;
  });
  if (found === null) throw new Error(`no text run "${text}"`);
  return found;
}

describe('Inline formats (REA §4-4, 부록6C §3)', () => {
  it('부록6C ⌘B ⌘I ⌘U ⌘⇧S ⌘⇧X ⌘E toggle formats on the selection', () => {
    const keys: Array<[string, string]> = [['Mod-b', 'bold'], ['Mod-i', 'italic'], ['Mod-u', 'underline'], ['Mod-Shift-s', 'strike'], ['Mod-Shift-x', 'strike'], ['Mod-e', 'code']];
    for (const [key, mark] of keys) {
      const on = press(stateOf('가‸나다‸라'), key);
      expect(marksOn(on, '나다')).toEqual([mark]);
      expect(marksOn(on, '가')).toEqual([]);
      expect(marksOn(press(on, key), '가나다라')).toEqual([]);
    }
  });
  it('부록6C ⌘B with a caret: the next typed text is bold', () => {
    const state = run(stateOf('가‸'), toggleBold);
    expect(marksOn(state.apply(state.tr.insertText('굵')), '굵')).toEqual(['bold']);
  });
  it('code blocks take no formats', () => {
    expect(run(stateOf('```js\n‸ab‸\n```'), toggleBold).handled).toBe(false);
  });
  it('§6 setTextColor sets / replaces / removes a color run', () => {
    const red = run(stateOf('가‸나다‸라'), setTextColor('red'));
    expect(plain(red)).toBe('가<span color="red">나다</span>라');
    expect(plain(run(red, setTextColor('yellow_bg')))).toBe('가<span color="yellow_bg">나다</span>라');
    expect(plain(run(red, setTextColor(null)))).toBe('가나다라');
  });
  it('부록6C link: set on a range; with a caret inside a link, edit or remove the whole link', () => {
    const linked = run(stateOf('가‸나다‸라'), setLink('https://a.example'));
    expect(plain(linked)).toBe('가[나다](https://a.example)라');
    const caret = stateOf('가[나‸다](https://a.example)라');
    expect(linkRange(caret)).toEqual({ from: 3, to: 5, href: 'https://a.example' });
    expect(plain(run(caret, setLink('https://b.example')))).toBe('가[나다](https://b.example)라');
    expect(plain(run(caret, setLink(null)))).toBe('가나다라');
    expect(run(stateOf('가‸나'), setLink('x')).handled).toBe(false);
  });
  it('keymap: Mod-k and Mod-/ call the UI hooks (K-8); without hooks the keys fall through', () => {
    const openLinkPopover = vi.fn(() => true), openBlockMenu = vi.fn(() => true);
    const state = stateOf('가‸나', { hooks: { openLinkPopover, openBlockMenu } });
    expect(press(state, 'Mod-k').handled).toBe(true);
    expect(press(state, 'Mod-/').handled).toBe(true);
    expect(openLinkPopover).toHaveBeenCalledTimes(1);
    expect(openBlockMenu).toHaveBeenCalledTimes(1);
    expect(press(stateOf('가‸'), 'Mod-k').handled).toBe(false);
  });
});

describe('⌘Enter, ⌘⌥⇧T (REA §4-4, 부록6D D3·D4, L-26)', () => {
  it('D3-02 ⌘Enter checks / unchecks a to-do; the caret stays', () => {
    const next = press(stateOf('- [ ] 할‸ 일'), 'Mod-Enter');
    expect(md(next)).toBe('- [x] 할‸ 일');
    expect(md(run(next, toggleBlockState))).toBe('- [ ] 할‸ 일');
  });
  it('D4-02 ⌘Enter opens / closes a toggle or toggle heading', () => {
    const next = run(stateOf('<toggle heading="h2">\n제‸목\n\n안\n</toggle>'), toggleBlockState);
    expect(findBlock(next.doc, '제목').node.firstChild!.attrs.open).toBe(true);
  });
  it('L-26 ⌘Enter in code: nothing happens (key consumed); on text it is not handled', () => {
    const code = run(stateOf('```js\na‸\n```'), toggleBlockState);
    expect(code.handled).toBe(true);
    expect(md(code)).toBe('```js\na‸\n```');
    expect(run(stateOf('가‸'), toggleBlockState).handled).toBe(false);
  });
  it('D4 ⌘⌥⇧T opens every toggle when one is closed, then closes them all', () => {
    const source = '<toggle>\n하나\n\n안\n</toggle>\n\n<toggle heading="h1">\n둘\n\n안\n</toggle>';
    const initial = stateOf(source, { open: ['하나'] });
    const opened = press(initial, 'Meta-Alt-Shift-t');
    const states = (s: typeof opened) => ['하나', '둘'].map(text => findBlock(s.doc, text).node.firstChild!.attrs.open);
    expect(states(opened)).toEqual([true, true]);
    expect(states(press(initial, 'Ctrl-Alt-t'))).toEqual([true, true]);
    expect(states(run(opened, toggleAllToggles))).toEqual([false, false]);
  });
  it('⌘Enter on selected blocks toggles each to-do', () => {
    expect(md(run(blockSelect(stateOf('- [ ] 가\n- [x] 나'), '가', '나'), toggleBlockState))).toBe('- [x] 가\n- [ ] 나');
  });
});
