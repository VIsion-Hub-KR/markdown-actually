import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { afterEach, describe, expect, it } from 'vitest';
import { CARET, md } from '../commands/_testkit';
import { outline } from '../markdown/outline';
import { createNotionEditor, type NotionEditorInstance } from './createEditor';

// Markdown shortcuts typed through the real input-rule plugin (handleTextInput), as a user would type them.

let editors: NotionEditorInstance[] = [];
afterEach(() => { editors.forEach(editor => editor.destroy()); editors = []; document.body.replaceChildren(); });

/** Editor from Markdown with "‸" at the caret. */
function open(markdown: string): EditorView {
  const mount = document.createElement('div');
  document.body.append(mount);
  const editor = createNotionEditor({ mount, source: markdown });
  editors.push(editor);
  const { view } = editor;
  let at = -1;
  view.state.doc.descendants((node, pos) => { if (at < 0 && node.isText && node.text!.includes(CARET)) at = pos + node.text!.indexOf(CARET); return at < 0; });
  const tr = view.state.tr.delete(at, at + 1).setMeta('addToHistory', false);
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at)));
  return view;
}

function type(view: EditorView, text: string) {
  for (const ch of text) {
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(ch, from, to);
    if (!view.someProp('handleTextInput', handler => handler(view, from, to, ch, insert))) view.dispatch(insert());
  }
}

const typed = (markdown: string, text: string) => { const view = open(markdown); type(view, text); return md(view.state); };
const tree = (markdown: string, text: string) => { const view = open(markdown); type(view, text); return outline(view.state.doc); };

describe('block shortcuts on an empty block (REA 본문 §4-1, 검수3 t5_md.json)', () => {
  it('# ## ### #### → 제목1~4; ##### stays text', () => {
    expect(typed('‸', '# ')).toBe('# ‸');
    expect(typed('‸', '## ')).toBe('## ‸');
    expect(typed('‸', '### ')).toBe('### ‸');
    expect(typed('‸', '#### ')).toBe('#### ‸');
    expect(tree('‸', '##### ')).toBe('paragraph "##### "');
  });
  it('- * + → bulleted list (A3M05~07)', () => {
    for (const mark of ['-', '*', '+']) expect(tree('‸', `${mark} `)).toBe('bulleted ""');
  });
  it('1. a. i. → numbered list; a./i. keep the letter/roman format (A3M08~10)', () => {
    expect(tree('‸', '1. ')).toBe('numbered ""');
    expect(tree('‸', 'a. ')).toBe('numbered format=a ""');
    expect(tree('‸', 'i. ')).toBe('numbered format=i ""');
    expect(tree('‸', '2. ')).toBe('paragraph "2. "'); // only 1. was measured
  });
  it('[] → to-do (A3M11)', () => {
    expect(typed('‸', '[] ')).toBe('- [ ] ‸');
  });
  it('> → toggle, open (A3M12, L-18) — not a quote', () => {
    expect(tree('‸', '> ')).toBe('toggle open=true ""');
  });
  it('" → quote (A3M13)', () => {
    expect(tree('‸', '" ')).toBe('quote ""');
  });
  it('``` → code on the third backtick, Plain Text (txt); the next space is code text (M14)', () => {
    const view = open('‸');
    type(view, '``');
    expect(outline(view.state.doc)).toBe('paragraph "``"');
    type(view, '`');
    expect(outline(view.state.doc)).toBe('code_block language=txt ""');
    type(view, ' 코드');
    expect(md(view.state)).toBe('```txt\n 코드‸\n```');
  });
  it('--- → divider; the second - shows — first; caret goes to a new empty block below (M15)', () => {
    const view = open('‸\n\n다음');
    type(view, '--');
    expect(outline(view.state.doc)).toBe('paragraph "—"\nparagraph "다음"');
    type(view, '-');
    expect(outline(view.state.doc)).toBe('divider\nparagraph ""\nparagraph "다음"');
    expect(view.state.selection.$from.parent.type.name).toBe('paragraph');
    expect(view.state.selection.$from.parent.content.size).toBe(0);
    expect(view.state.selection.$from.index(0)).toBe(1); // the new block right below the divider
  });
  it('# then > → toggle heading that takes the blocks below until a heading of the same or higher level (M16, T-9)', () => {
    expect(tree('‸\n\n흡수1\n\n흡수2\n\n# 다음 제목\n\n밖', '# > ')).toBe(
      'heading level=1 toggle=true open=true ""\n  paragraph "흡수1"\n  paragraph "흡수2"\nheading level=1 "다음 제목"\nparagraph "밖"');
  });
});

describe('block shortcuts in the middle or at offset 0 of text (M17, MD18)', () => {
  it('M17 typed in the middle of text: nothing converts', () => {
    expect(tree('가‸', ' # 제목아님 - 목록아님 > 토글아님')).toBe('paragraph "가 # 제목아님 - 목록아님 > 토글아님"');
  });
  it('MD18 offset 0 of a text block: kind changes in place, text and caret kept', () => {
    expect(typed('‸글', '- ')).toBe('- ‸글');
    expect(typed('- ‸글머리', '# ')).toBe('# ‸글머리');
  });
  it('C-16 callout first line and child: kind changes in place inside the callout', () => {
    expect(tree('<callout icon="💡">\n‸첫 줄\n\n둘째\n</callout>', '# ')).toBe('callout icon=💡\n  heading level=1 "첫 줄"\n  paragraph "둘째"');
    expect(tree('<callout icon="💡">\n첫 줄\n\n‸둘째\n</callout>', '- ')).toBe('callout icon=💡\n  paragraph "첫 줄"\n  bulleted "둘째"');
  });
  it('MD18 toggle child: > turns the child into a toggle in place (depth kept)', () => {
    expect(tree('<toggle>\n토글\n\n‸자식\n</toggle>', '> ')).toBe('toggle "토글"\n  toggle open=true "자식"');
  });
  it('Q-11 quote with text: the quote stays, its text moves into a new first child; caret at the child start', () => {
    const view = open('> ‸인용 글');
    type(view, '- ');
    expect(outline(view.state.doc)).toBe('quote ""\n  bulleted "인용 글"');
    expect(view.state.selection.$from.parent.type.name).toBe('bulleted');
    expect(view.state.selection.$from.parentOffset).toBe(0);
    expect(tree('<quote>\n‸인용\n\n기존 자식\n</quote>', '[] ')).toBe('quote ""\n  todo "인용"\n  paragraph "기존 자식"');
    expect(tree('> ‸인용', '# ')).toBe('quote ""\n  heading level=1 "인용"');
    expect(tree('> ‸인용', '1. ')).toBe('quote ""\n  numbered "인용"');
  });
  it('MD18 heading: 1. stays text (제목3), - stays text; > makes a toggle heading', () => {
    expect(tree('### ‸제목', '1. ')).toBe('heading level=3 "1. 제목"');
    expect(tree('## ‸제목', '- ')).toBe('heading level=2 "- 제목"');
    expect(tree('## ‸제목', '> ')).toBe('heading level=2 toggle=true open=true "제목"');
  });
  it('heading: # to #### changes the level, text and caret kept; the same level stays text', () => {
    for (let from = 1; from <= 4; from++) for (let to = 1; to <= 4; to++) {
      const result = typed(`${'#'.repeat(from)} ‸제목`, `${'#'.repeat(to)} `);
      if (from === to) expect(result).toContain('제목');
      else expect(result).toBe(`${'#'.repeat(to)} ‸제목`);
    }
    expect(tree('### ‸제목', '### ')).toBe('heading level=3 "### 제목"');
    expect(typed('### ‸', '## ')).toBe('## ‸'); // empty heading
    expect(tree('### 제‸목', '## ')).toBe('heading level=3 "제## 목"');
    expect(tree('### ‸제목', '##### ')).toBe('heading level=3 "##### 제목"');
  });
  it('toggle heading: the level changes, the toggle, its children and the closed state stay', () => {
    expect(tree('<toggle heading="h3">\n‸제목\n\n자식\n</toggle>\n\n밖', '## ')).toBe('heading level=2 toggle=true "제목"\n  paragraph "자식"\nparagraph "밖"');
  });
  it('⌘Z right after a level change gives the old level and the typed symbols back', () => {
    const view = open('### ‸제목');
    type(view, '## ');
    expect(outline(view.state.doc)).toBe('heading level=2 "제목"');
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true });
    expect(view.someProp('handleKeyDown', handler => handler(view, event))).toBe(true);
    expect(outline(view.state.doc)).toBe('heading level=3 "## 제목"');
  });
  it('T-3 a block with children turned into a heading: the children become following siblings', () => {
    expect(tree('<p>\n‸부모\n\n자식\n</p>', '## ')).toBe('heading level=2 "부모"\nparagraph "자식"');
  });
  it('same kind again stays text', () => {
    expect(tree('- ‸글', '- ')).toBe('bulleted "- 글"');
  });
  it('no block shortcut inside code, equation or a table cell', () => {
    expect(tree('```js\n‸\n```', '# ')).toBe('code_block language=js "# "');
    expect(tree('| ‸ |\n|---|\n| b |', '- ')).toBe('table\n  | -  |\n  | b |');
  });
});

describe('inline shortcuts (REA 본문 §4-2, t5d_inline_ascii.json, t5c_inline_methods.json)', () => {
  it('**b** bold, *i* italic, `c` code, ~s~ strike — typing after them is plain', () => {
    expect(tree('‸', 'a **b** c')).toBe('paragraph "a {b:b} c"');
    expect(tree('‸', 'a *it* c')).toBe('paragraph "a {i:it} c"');
    expect(tree('‸', 'a `cd` c')).toBe('paragraph "a {code:cd} c"');
    expect(tree('‸', 'a ~st~ c')).toBe('paragraph "a {s:st} c"');
  });
  it('~~s~~ and $y^2$ stay text', () => {
    expect(tree('‸', 'a ~~st2~~ c')).toBe('paragraph "a ~~st2~~ c"');
    expect(tree('‸', 'a $y^2$ c')).toBe('paragraph "a $y^2$ c"');
  });
  it('$$x^2$$ → inline equation', () => {
    expect(tree('‸', 'a $$x^2$$ c')).toBe('paragraph "a {$:x^2} c"');
  });
  it('spaces inside the markers keep the text (2 * 3 * 4)', () => {
    expect(tree('‸', '2 * 3 * 4')).toBe('paragraph "2 * 3 * 4"');
  });
  it('inline shortcuts also work in headings and table cells, not in code', () => {
    expect(tree('# ‸', '**굵게**')).toBe('heading level=1 "{b:굵게}"');
    expect(tree('```\n‸\n```', '**a**')).toBe('code_block "**a**"');
  });
  it('-- → — in text (자동 고침, M15)', () => {
    expect(tree('a‸', ' -- b')).toBe('paragraph "a — b"');
  });
  it('... → … in text, not in code (자동 고침, REA 본문 §4-3)', () => {
    expect(tree('a‸', ' ... b')).toBe('paragraph "a … b"');
    expect(tree('‸', '그래서....')).toBe('paragraph "그래서…."');
    expect(tree('a `x‸y`', '...')).toBe('paragraph "a {code:x...y}"');
    expect(tree('```\n‸\n```', '...')).toBe('code_block "..."');
  });
});

describe('undo right after a shortcut (L-14)', () => {
  it('⌘Z right after -- or ... gives the typed text back, caret after it (same as the block shortcuts)', () => {
    for (const [typedText, back] of [['a--', 'a--‸'], ['a...', 'a...‸']]) {
      const view = open('‸');
      type(view, typedText);
      const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true });
      expect(view.someProp('handleKeyDown', handler => handler(view, event))).toBe(true);
      expect(md(view.state)).toBe(back);
    }
  });
  it('⌘Z gives the typed symbol back as text, caret after it', () => {
    const view = open('‸글');
    type(view, '- ');
    expect(outline(view.state.doc)).toBe('bulleted "글"');
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, cancelable: true });
    expect(view.someProp('handleKeyDown', handler => handler(view, event))).toBe(true);
    expect(md(view.state)).toBe('\\- ‸글');
  });
});
