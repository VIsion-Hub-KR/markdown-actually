import { afterEach, describe, expect, it } from 'vitest';
import { createNotionEditor } from './createEditor';
import { parseFrontmatter } from './properties';

const FRONT = [
  '---',
  'id: 64d5-manual',
  'title: "비전허브 AX 매뉴얼"',
  'version: "1.2"',
  'audience:',
  '  - 대표 (설계 검토)',
  '  - "전 직원"',
  'derived_from: []',
  'tags: [a, "b"]',
  'empty:',
  'note: |',
  '  첫 줄',
  '  둘째 줄',
  'meta:',
  '  owner: 나',
  '---',
].join('\n');

afterEach(() => { document.body.replaceChildren(); localStorage.clear(); });

describe('parseFrontmatter', () => {
  it('reads text, lists, flow lists, block text and nested maps', () => {
    expect(parseFrontmatter(FRONT)).toEqual([
      { key: 'id', value: { kind: 'text', text: '64d5-manual' } },
      { key: 'title', value: { kind: 'text', text: '비전허브 AX 매뉴얼' } },
      { key: 'version', value: { kind: 'text', text: '1.2' } },
      { key: 'audience', value: { kind: 'list', items: ['대표 (설계 검토)', '전 직원'] } },
      { key: 'derived_from', value: { kind: 'list', items: [] } },
      { key: 'tags', value: { kind: 'list', items: ['a', 'b'] } },
      { key: 'empty', value: { kind: 'text', text: '' } },
      { key: 'note', value: { kind: 'text', text: '첫 줄\n둘째 줄' } },
      { key: 'meta', value: { kind: 'raw', text: 'owner: 나' } },
    ]);
  });
});

describe('property panel', () => {
  function mount(source: string) {
    const frame = document.createElement('div');
    frame.className = 'nb-editor';
    const host = document.createElement('div');
    frame.append(host);
    document.body.append(frame);
    const editor = createNotionEditor({ mount: host, source });
    return { host, editor };
  }

  it('shows the top frontmatter as rows, folds on click, remembers the choice and saves the YAML unchanged', () => {
    const source = `${FRONT}\n\n# 제목\n`;
    const { host, editor } = mount(source);
    const panel = host.querySelector<HTMLElement>('.nb-props')!;
    expect(panel.dataset.open).toBe('true');
    const rows = [...panel.querySelectorAll('.nb-props-row')].map(row => row.querySelector('.nb-props-key')!.textContent);
    expect(rows).toEqual(['title', 'tags', 'version', 'id', 'audience', 'derived_from', 'empty', 'note', 'meta']);
    expect(panel.querySelector('.nb-props-toggle')!.textContent).toBe('메타데이터9');
    expect([...panel.querySelectorAll('.nb-props-chip')].map(chip => chip.textContent)).toEqual(['a', 'b', '대표 (설계 검토)', '전 직원']);
    expect(panel.hasAttribute('title')).toBe(false);

    panel.querySelector<HTMLButtonElement>('.nb-props-toggle')!.click();
    expect(panel.dataset.open).toBe('false');
    expect(editor.getMarkdown()).toBe(source);

    editor.destroy();
    document.body.replaceChildren();
    expect(mount(source).host.querySelector<HTMLElement>('.nb-props')!.dataset.open).toBe('false');
  });
});

describe('opening a file with frontmatter', () => {
  it('does not start with the property table selected', () => {
    const frame = document.createElement('div');
    frame.className = 'nb-editor';
    const host = document.createElement('div');
    frame.append(host);
    document.body.append(frame);
    const editor = createNotionEditor({ mount: host, source: `${FRONT}\n\n본문\n` });
    expect(editor.view.state.selection.constructor.name).toBe('TextSelection');
  });
});
