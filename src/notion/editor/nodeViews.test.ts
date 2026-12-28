import { TextSelection } from '@milkdown/kit/prose/state';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlockSelection } from '../commands/selection';
import { outline } from '../markdown/outline';
import { createNotionEditor, type NotionEditorOptions } from './createEditor';
import { placeholderKey } from './placeholder';

afterEach(() => { document.body.replaceChildren(); });

function editorWith(source: string, options: Partial<NotionEditorOptions> = {}) {
  const frame = document.createElement('div');
  frame.className = 'nb-editor';
  const mount = document.createElement('div');
  frame.append(mount);
  document.body.append(frame);
  const editor = createNotionEditor({ mount, source, ...options });
  return { frame, mount, editor, view: editor.view };
}
const click = (target: Element, init: MouseEventInit = {}) => {
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
};
/** Position of the content node of the first block with this own text. */
function contentPos(doc: import('@milkdown/kit/prose/model').Node, text: string) {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found < 0 && node.type.name === 'block' && node.firstChild!.textContent === text) found = pos + 1;
    return found < 0;
  });
  return found;
}

describe('block container (설계 §4)', () => {
  it('sets data-type, data-depth, data-color, data-id and follows kind changes', () => {
    const { mount, view } = editorWith('<p color="red_bg">\n부모\n\n자식\n</p>\n\n<toggle>\n토글\n</toggle>');
    const blocks = [...mount.querySelectorAll<HTMLElement>('.nb-block')];
    expect(blocks.map(block => `${block.dataset.type}/${block.dataset.depth}/${block.dataset.color ?? '-'}/${block.dataset.open ?? '-'}`)).toEqual(['paragraph/0/red_bg/-', 'paragraph/1/-/-', 'toggle/0/-/false']);
    expect(new Set(blocks.map(block => block.dataset.id)).size).toBe(3);
    view.dispatch(view.state.tr.setNodeMarkup(1, view.state.schema.nodes.heading, { level: 2, color: null }));
    expect(mount.querySelector<HTMLElement>('.nb-block')!.dataset.type).toBe('heading');
    expect(mount.querySelector<HTMLElement>('.nb-block')!.hasAttribute('data-color')).toBe(false);
  });
  it('column ratio → --nb-ratio on the column block', () => {
    const { mount } = editorWith('<columns>\n<column ratio="0.6">\n가\n</column>\n<column>\n나\n</column>\n</columns>');
    const columns = [...mount.querySelectorAll<HTMLElement>('.nb-block[data-type="column"]')];
    expect(columns).toHaveLength(2);
    expect(columns[0].style.getPropertyValue('--nb-ratio')).toBe('0.6');
    expect(columns[1].style.getPropertyValue('--nb-ratio')).toBe('');
  });
  it('split blocks get unique ids (first keeps the id)', () => {
    const { view } = editorWith('가나');
    const id = view.state.doc.child(0).attrs.id;
    const tr = view.state.tr.split(3, 2);
    view.dispatch(tr);
    expect(view.state.doc.child(0).attrs.id).toBe(id);
    expect(view.state.doc.child(1).attrs.id).not.toBe(id);
    expect(view.state.doc.child(1).attrs.id).toBeTruthy();
  });
});

describe('to-do checkbox (부록6D D3)', () => {
  it('click toggles checked, not the text; the caret stays', () => {
    const { mount, view, editor } = editorWith('- [ ] 할 일\n\n다른 글');
    const caret = view.state.doc.child(0).nodeSize + 3;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, caret)));
    click(mount.querySelector('.nb-todo input')!);
    expect(editor.getMarkdown()).toBe('- [x] 할 일\n\n다른 글\n');
    expect(view.state.selection.from).toBe(caret);
    expect(mount.querySelector('.nb-todo')!.getAttribute('data-checked')).toBe('true');
    expect(mount.querySelector<HTMLInputElement>('.nb-todo input')!.checked).toBe(true);
    click(mount.querySelector('.nb-todo input')!);
    expect(editor.getMarkdown()).toBe('- [ ] 할 일\n\n다른 글\n');
  });
  it('read-only view: no change', () => {
    const { mount, editor } = editorWith('- [ ] 할 일', { editable: false });
    click(mount.querySelector('.nb-todo input')!);
    expect(editor.getMarkdown()).toBe('- [ ] 할 일\n');
  });
});

describe('toggle triangle and empty toggle (부록6D D4, REA §10)', () => {
  it('click opens and closes (data-open on content and block); the file text does not change', () => {
    const { mount, editor } = editorWith('<toggle>\n토글\n\n안\n</toggle>');
    const content = () => mount.querySelector<HTMLElement>('.nb-toggle')!;
    expect(content().getAttribute('data-open')).toBe('false');
    const marker = content().querySelector('.nb-marker')!;
    click(marker);
    expect(content().getAttribute('data-open')).toBe('true');
    expect(content()).toBe(marker.parentElement); // patched in place so the 0.2s rotation runs
    expect(mount.querySelector<HTMLElement>('.nb-block')!.dataset.open).toBe('true');
    expect(marker.getAttribute('aria-label')).toBe('닫기');
    expect(editor.getMarkdown()).toBe('<toggle>\n토글\n\n안\n</toggle>\n');
  });
  it('closing with the caret inside the children moves the caret to the toggle text end', () => {
    const { mount, view } = editorWith('<toggle>\n토글\n\n안\n</toggle>');
    click(mount.querySelector('.nb-toggle .nb-marker')!);
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, contentPos(view.state.doc, '안') + 1)));
    click(mount.querySelector('.nb-toggle .nb-marker')!);
    expect(view.state.selection.$from.parent.textContent).toBe('토글');
    expect(view.state.selection.$from.parentOffset).toBe(2);
  });
  it('toggle heading triangle works the same', () => {
    const { mount } = editorWith('<toggle heading="h2">\n제목\n\n안\n</toggle>');
    click(mount.querySelector('.nb-heading .nb-marker')!);
    expect(mount.querySelector('.nb-heading')!.getAttribute('data-open')).toBe('true');
  });
  it('click on the empty open toggle line adds a first child and puts the caret in it', () => {
    const { mount, view } = editorWith('<toggle></toggle>');
    click(mount.querySelector('.nb-toggle .nb-marker')!);
    const block = mount.querySelector('.nb-block')!;
    block.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 50 }));
    expect(outline(view.state.doc)).toBe('toggle open=true ""\n  paragraph ""');
    expect(view.state.selection.$from.depth).toBe(4);
  });
});

describe('callout icon (추가측정 §3-8 H-9·H-10, §3-11 D-1·D-5)', () => {
  it('icon button calls hooks.openIconPicker with the block position', () => {
    const openIconPicker = vi.fn();
    const { mount } = editorWith('<callout icon="💡">\n줄\n</callout>', { hooks: { openIconPicker } });
    const icon = mount.querySelector<HTMLElement>('.nb-callout-icon')!;
    expect(icon.textContent).toBe('💡');
    expect(icon.getAttribute('contenteditable')).toBe('false');
    click(icon);
    expect(openIconPicker).toHaveBeenCalledWith(expect.objectContaining({ pos: 0, icon: '💡', anchor: icon }));
  });
  it('no icon → no icon slot; Notion icon path → picture', () => {
    expect(editorWith('<callout>\n줄\n</callout>').mount.querySelector('.nb-callout-icon')).toBeNull();
    document.body.replaceChildren();
    const img = editorWith('<callout icon="/icons/star_yellow.svg">\n줄\n</callout>').mount.querySelector('.nb-callout-icon img');
    expect(img?.getAttribute('src')).toBe('https://www.notion.so/icons/star_yellow.svg');
  });
});

describe('code block (부록6D D2)', () => {
  it('toolbar on hover: language label, language hook, wrap toggle; removed on leave', () => {
    const openCodeLanguage = vi.fn();
    const { mount } = editorWith('```js\nconst a = 1\n```', { hooks: { openCodeLanguage } });
    const code = mount.querySelector<HTMLElement>('.nb-code_block')!;
    expect(code.querySelector('code')!.textContent).toBe('const a = 1');
    expect(code.querySelector('.nb-code-toolbar')).toBeNull();
    expect(code.getAttribute('data-wrap')).toBe('true'); // long lines wrap from the start
    code.dispatchEvent(new MouseEvent('mouseenter'));
    const buttons = [...code.querySelectorAll<HTMLElement>('.nb-code-toolbar button')];
    expect(buttons.map(button => button.getAttribute('aria-label'))).toEqual(['언어 선택', '복사하기', '코드 줄바꿈 중지', '더 보기']);
    expect(buttons[0].textContent).toBe('JavaScript ⌄');
    click(buttons[0]);
    expect(openCodeLanguage).toHaveBeenCalledWith(expect.objectContaining({ pos: 0, language: 'js' }));
    click(buttons[2]);
    expect(code.getAttribute('data-wrap')).toBeNull();
    expect(buttons[2].getAttribute('aria-label')).toBe('코드 줄바꿈');
    click(buttons[2]);
    expect(code.getAttribute('data-wrap')).toBe('true');
    expect(buttons[2].getAttribute('aria-label')).toBe('코드 줄바꿈 중지');
    code.dispatchEvent(new MouseEvent('mouseleave'));
    expect(code.querySelector('.nb-code-toolbar')).toBeNull();
  });
  it('a code block takes no marks', () => {
    const { view } = editorWith('```txt\nabc\n```');
    view.dispatch(view.state.tr.addMark(2, 5, view.state.schema.marks.bold.create()));
    expect(view.state.doc.child(0).firstChild!.firstChild!.marks).toEqual([]);
  });
});

describe('equations (부록6D D6)', () => {
  it('block: KaTeX picture without focus, TeX box while the caret is inside', () => {
    const { mount, view } = editorWith('$$\nx^2\n$$\n\n글');
    const eq = mount.querySelector<HTMLElement>('.nb-equation')!;
    const tex = eq.querySelector<HTMLElement>('.nb-equation-tex')!;
    expect(eq.querySelector('.katex-display')).not.toBeNull();
    expect(tex.style.display).toBe('none'); // the start caret is in the equation, but the editor has no focus
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)).setMeta(placeholderKey, { focused: true }));
    expect(tex.style.display).toBe('');
    expect(eq.getAttribute('data-focused')).toBe('true');
    expect(tex.textContent).toBe('x^2');
    view.dispatch(view.state.tr.insertText('+1', 5));
    expect(eq.getAttribute('data-tex')).toBe('x^2+1');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.doc.content.size - 2)));
    expect(tex.style.display).toBe('none');
    expect(eq.hasAttribute('data-focused')).toBe(false);
  });
  it('click on the picture selects the whole TeX', () => {
    const { mount, view } = editorWith('$$\nx^2\n$$');
    mount.querySelector('.nb-equation-render')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.selection.from).toBe(2);
    expect(view.state.selection.to).toBe(5);
  });
  it('invalid TeX shows the KaTeX error in red; empty shows the add text', () => {
    const { mount } = editorWith('$$\n\\frac{\n$$\n\n$$\n$$');
    expect(mount.querySelector('.nb-equation-error')!.textContent).toMatch(/^KaTeX parse error/);
    expect(mount.querySelectorAll('.nb-equation')[1].textContent).toContain('TeX 수학 공식을 추가하세요');
  });
  it('inline equation renders KaTeX; click asks for the equation editor', () => {
    const openEquationEditor = vi.fn();
    const { mount } = editorWith('a $x^2$ b', { hooks: { openEquationEditor } });
    const token = mount.querySelector<HTMLElement>('.nb-equation-inline')!;
    expect(token.querySelector('.katex')).not.toBeNull();
    expect(token.getAttribute('contenteditable')).toBe('false');
    token.dispatchEvent(new MouseEvent('click', { bubbles: true })); // mousedown is ProseMirror's (node selection; needs layout)
    expect(openEquationEditor).toHaveBeenCalledWith(expect.objectContaining({ tex: 'x^2', inline: true }));
  });
});

describe('image (부록6B §2-1)', () => {
  it('relative src goes through hooks.resolveImage (sync and async); caption shown', async () => {
    const { mount } = editorWith('![캡션](img/a.png)\n\n![](img/b.png)', { hooks: { resolveImage: src => (src.endsWith('a.png') ? `asset://${src}` : Promise.resolve(`async://${src}`)) } });
    const imgs = mount.querySelectorAll('img');
    expect(imgs[0].getAttribute('src')).toBe('asset://img/a.png');
    expect(mount.querySelector('.nb-image-caption')!.textContent).toBe('캡션');
    await Promise.resolve();
    expect(imgs[1].getAttribute('src')).toBe('async://img/b.png');
  });
  it('unresolvable src shows a placeholder box; empty src shows "이미지 추가"', () => {
    const { mount } = editorWith('![설명](x.png)', { hooks: { resolveImage: () => null } });
    expect(mount.querySelector('.nb-image-empty')!.textContent).toBe('설명');
  });
});

describe('table of contents (부록6D D7, 추가측정 D-13)', () => {
  it('lists headings in order (also inside callouts), indents by level, follows edits', () => {
    const { mount, view } = editorWith('<table-of-contents/>\n\n# 하나\n\n<callout icon="💡">\n## 콜아웃 안\n</callout>\n\n### 셋');
    const items = () => [...mount.querySelectorAll('.nb-toc-item')].map(item => `${item.getAttribute('data-level')}:${item.textContent}`);
    expect(items()).toEqual(['1:하나', '2:콜아웃 안', '3:셋']);
    view.dispatch(view.state.tr.insertText('!', contentPos(view.state.doc, '셋') + 2));
    expect(items()).toEqual(['1:하나', '2:콜아웃 안', '3:셋!']);
  });
  it('click selects the heading block (scroll is instant, 64px below the scroll area top)', () => {
    const { mount, view } = editorWith('<table-of-contents/>\n\n문단\n\n## 목표');
    mount.querySelector('.nb-toc-item')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    expect(view.state.selection).toBeInstanceOf(BlockSelection);
    expect((view.state.selection as BlockSelection).positions).toEqual([contentPos(view.state.doc, '목표') - 1]);
  });
});

describe('preserved unknown block', () => {
  it('gray box with the kind and the first source line, not editable', () => {
    const { mount, editor } = editorWith('<database url="https://www.notion.so/x">표</database>');
    const raw = mount.querySelector<HTMLElement>('.nb-raw')!;
    expect(raw.getAttribute('contenteditable')).toBe('false');
    expect(raw.querySelector('.nb-raw-label')!.textContent).toBe('보존된 블록: 데이터베이스');
    expect(raw.textContent).toContain('<database url="https://www.notion.so/x">표</database>');
    expect(editor.getMarkdown()).toBe('<database url="https://www.notion.so/x">표</database>\n');
  });
  it('extended Markdown kept as written (::: blocks, indented code, definitions) shows all of its text', () => {
    const source = '::: note\n첫 줄\n\n둘째 문단\n:::\n\n    코드 1\n    코드 2\n\n[^1]: 각주\n\n[a]: https://a.example';
    const { mount, editor } = editorWith(source);
    const raws = Array.from(mount.querySelectorAll<HTMLElement>('.nb-raw'));
    expect(raws.map(raw => [raw.querySelector('.nb-raw-label')!.textContent, raw.querySelector('.nb-raw-source')!.textContent])).toEqual([
      ['보존된 블록: 확장 블록', '::: note\n첫 줄\n\n둘째 문단\n:::'], ['보존된 블록: 들여쓴 코드', '    코드 1\n    코드 2'],
      ['보존된 블록: 각주 정의', '[^1]: 각주'], ['보존된 블록: 링크 정의', '[a]: https://a.example'],
    ]);
    expect(raws.every(raw => raw.getAttribute('contenteditable') === 'false')).toBe(true);
    expect(editor.getMarkdown()).toBe(source + '\n');
  });
});

describe('table of contents indent', () => {
  it('starts at the highest heading level in the page, so a page without H1 lists its H2 at the left edge (Notion)', () => {
    const { mount } = editorWith('<table-of-contents color="gray" />\n\n## 가\n\n### 나\n\n#### 다\n\n## 라');
    const items = [...mount.querySelectorAll<HTMLElement>('.nb-toc-item')];
    expect(items.map(item => `${item.textContent}:${item.dataset.level}:${item.dataset.depth}`)).toEqual(['가:2:0', '나:3:1', '다:4:2', '라:2:0']);
  });
  it('keeps H1 at depth 0 when the page has one', () => {
    const { mount } = editorWith('<table-of-contents />\n\n# 하나\n\n## 둘');
    expect([...mount.querySelectorAll<HTMLElement>('.nb-toc-item')].map(item => item.dataset.depth)).toEqual(['0', '1']);
  });
});
