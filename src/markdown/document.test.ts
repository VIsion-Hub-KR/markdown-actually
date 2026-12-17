import { Fragment } from '@milkdown/kit/prose/model';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_MARKDOWN } from '../fixtures/example';
import { parseNotionMarkdown, serializeNotionMarkdown } from '../notion/markdown';
import { createBlock, notionSchema } from '../notion/schema';
import { applyUserEdit, editorText, preserveTextFormat, resolveDocumentLink, resolveLocalLink, richEditLimitations } from './document';

describe('canonical source and user edits', () => {
  const original = '\uFEFF# 한글\r\n\r\n원본  \r\n';
  it('preserves BOM, CRLF and spacing byte-for-byte when no edit occurred', () => {
    expect(applyUserEdit(original, original, editorText(original))).toBe(original);
    expect(applyUserEdit(original, original, original)).toBe(original);
  });
  it('keeps original BOM and newline convention after a real user edit', () => {
    expect(applyUserEdit(original, original, '# 한글\n\n새 문장\n')).toBe('\uFEFF# 한글\r\n\r\n새 문장\r\n');
    expect(preserveTextFormat('plain\n', '다음\n')).toBe('다음\n');
  });
});

/** What the Notion editor writes after an unrelated edit (one new last paragraph). */
function saveAfterEdit(source: string): string {
  const doc = parseNotionMarkdown(editorText(source));
  const extra = createBlock(notionSchema.nodes.paragraph.create(null, notionSchema.text('수정한 문장')));
  return serializeNotionMarkdown(doc.copy(doc.content.append(Fragment.from(extra))));
}
const fixtures = import.meta.glob<string>('../notion/markdown/fixtures/*.md', { query: '?raw', import: 'default', eager: true });

describe('visual editing limits (Notion editor, 설계 §2 모르는 블록 = raw 보존)', () => {
  it('opens HTML, Notion tags, colors, frontmatter and equations in the editor because a save keeps them', () => {
    const kept: [string, string][] = [
      ['---\ntitle: 문서\n---\n본문', '---\ntitle: 문서\n---'],
      ['<aside>콜아웃</aside>', '<callout>\n콜아웃\n</callout>'],
      ['<details><summary>제목</summary>내용</details>', '<toggle>\n제목\n\n내용\n</toggle>'],
      ['# 제목 {color="blue"}', '<h1 color="blue">\n제목\n</h1>'],
      ['<span color="red">빨강</span>', '<span color="red">빨강</span>'],
      ['<div class="note">\n<b>HTML</b> 블록\n</div>', '<div class="note">\n<b>HTML</b> 블록\n</div>'],
      ['<!-- 주석 -->', '<!-- 주석 -->'],
      ['앞<br>뒤 <br onclick="alert(1)"> <kbd>⌘</kbd>', '앞<br />뒤 <br onclick="alert(1)"> <kbd>⌘</kbd>'],
      ['$$\nx+y\n$$', '$$\nx+y\n$$'],
      ['값은 $x+y$ 입니다', '값은 $x+y$ 입니다'],
      ['![그림](그림%20예제.png)', '![그림](그림%20예제.png)'],
      ['문단 {width=50%} {align="center"} {#id}', '문단 {width=50%} {align="center"} {#id}'],
      ['- 상위\n    - 하위\n        - 손자\n\n1. 번호\n\n    이어지는 문단', '- 상위\n  - 하위\n    - 손자'],
    ];
    for (const [source, written] of kept) {
      expect(richEditLimitations(source), source).toEqual([]);
      expect(saveAfterEdit(source), source).toContain(written);
    }
  });
  it('opens wiki links, footnotes, reference links, titles, ::: blocks and indented code: a save writes them back byte for byte', () => {
    // These six forms used to keep the reading view (each was lost on save). Now they are kept as written. extended.test.ts
    for (const source of [
      '[[다른 문서]] 와 ![[그림.png]]',
      '각주[^1]\n\n[^1]: 설명',
      '[설명][ref] ![그림][img]\n\n[ref]: https://example.com\n[img]: 그림.png',
      '[링크](https://example.com "링크 제목") ![그림](a.png \'그림 제목\')',
      '::: note\n내용\n:::',
      '문단\n\n    function f() {\n        return 1;\n    }',
    ]) {
      expect(richEditLimitations(source), source).toEqual([]);
      expect(saveAfterEdit(source), source).toBe(`${source}\n\n수정한 문장\n`);
    }
  });
  it('the same text inside code, escaped text and list content stays what it was', () => {
    const literal: [string, string][] = [
      ['```markdown\n[[링크]] [^1] [a]: b ![x](y "t")\n:::\n내용\n```', '```markdown\n[[링크]] [^1] [a]: b ![x](y "t")\n:::\n내용\n```'],
      ['- 목록\n\n  ```js\n      const x = [[1]];\n  ```', '- 목록\n  ```js\n      const x = [[1]];\n  ```'],
      ['`[[링크]]`와 `[^1]`는 코드', '<code>[[링크]]</code>와 <code>[^1]</code>는 코드'],
      ['\\[\\[이미 글\\]\\] \\[^1\\] \\[ref\\]: 주소', '\\[\\[이미 글\\]\\] \\[^1\\] \\[ref\\]: 주소'],
      [':::\n\n뒤 문단', ':::\n\n뒤 문단'],
      ['<callout>\n:::\n</callout>', '<callout>\n:::\n</callout>'],
      ['- 부모\n\n    - 자식\n\n        둘째 문단', '- 부모\n  - 자식\n    <p>\n    둘째 문단\n    </p>'], // list content, not indented code
      ['10. 열\n\n    자식 문단', '1. 열\n   <p>\n   자식 문단\n   </p>'],
    ];
    for (const [source, written] of literal) {
      expect(richEditLimitations(source), source).toEqual([]);
      expect(saveAfterEdit(source), source).toBe(`${written}\n\n수정한 문장\n`);
    }
  });
  it('a document saved by the Notion editor can always be edited again', () => {
    expect(Object.keys(fixtures).length).toBeGreaterThan(5);
    for (const [name, source] of Object.entries({ ...fixtures, example: EXAMPLE_MARKDOWN, deep: '1. 하나\n   1. 둘\n      1. 셋\n         ```js\n         x\n         ```\n\n         둘째 문단\n- a\n  - b\n    - c\n      - d\n\n        e\n\n:::' })) {
      const saved = saveAfterEdit(source);
      expect(richEditLimitations(saved), name).toEqual([]);
      expect(serializeNotionMarkdown(parseNotionMarkdown(saved)), name).toBe(saved);
    }
  });
});

describe('document links', () => {
  it('resolves a percent-encoded relative Markdown document without accepting schemes', () => {
    expect(resolveDocumentLink('/a/한글/문서.md', '../새%20문서.md#제목')).toBe('/a/새 문서.md');
    expect(resolveDocumentLink('/a/문서.md', 'javascript:alert(1)')).toBeNull();
    expect(resolveDocumentLink('/a/문서.md', 'https://example.com/doc.md')).toBeNull();
    expect(resolveDocumentLink('/a/문서.md', 'bad%ZZ.md')).toBeNull();
  });
  it('keeps POSIX resolution: root clamp, absolute href, backslash as a file name character', () => {
    expect(resolveDocumentLink('/a/b/문서.md', '../../../x.md')).toBe('/x.md');
    expect(resolveDocumentLink('/a/문서.md', '/root/./x.md?q=1')).toBe('/root/x.md');
    expect(resolveDocumentLink('/a/문서.md', 'sub\\x.md')).toBe('/a/sub\\x.md');
    // Other local files and folders: path plus the fragment to pass on (a .html page keeps its #section).
    expect(resolveDocumentLink('/a/b/문서.md', '../../300%20Outputs/트리.html#corporate')).toBeNull();
    expect(resolveLocalLink('/a/b/문서.md', '../../300%20Outputs/%ED%8A%B8%EB%A6%AC.html#corporate')).toEqual({ path: '/300 Outputs/트리.html', fragment: 'corporate' });
    expect(resolveLocalLink('/a/문서.md', './그림/')).toEqual({ path: '/a/그림', fragment: null });
    expect(resolveLocalLink('/a/문서.md', '#제목')).toBeNull();
    expect(resolveLocalLink('/a/문서.md', 'https://example.com/a.html')).toBeNull();
    expect(resolveLocalLink('/a/문서.md', 'file:///etc/passwd')).toBeNull();
    expect(resolveLocalLink('C:\\문서\\a.md', '..\\b.pdf#page=2')).toEqual({ path: 'C:\\b.pdf', fragment: 'page=2' });
    expect(resolveDocumentLink('/a/문서.md', '//host/x.md')).toBeNull();
    expect(resolveDocumentLink('/a/문서.md', 'x.txt')).toBeNull();
  });
  it('resolves links in a Windows document against its folder, joined with \\ and kept on its drive or share', () => {
    const doc = 'C:\\Users\\User\\문서\\a.md';
    expect(resolveDocumentLink(doc, 'b.md')).toBe('C:\\Users\\User\\문서\\b.md');
    expect(resolveDocumentLink(doc, './하위/b.md#제목')).toBe('C:\\Users\\User\\문서\\하위\\b.md');
    expect(resolveDocumentLink(doc, '../다른/b.md')).toBe('C:\\Users\\User\\다른\\b.md');
    expect(resolveDocumentLink(doc, '..\\다른\\b.md')).toBe('C:\\Users\\User\\다른\\b.md');
    expect(resolveDocumentLink(doc, '../%EC%83%88%20%EB%AC%B8%EC%84%9C.md')).toBe('C:\\Users\\User\\새 문서.md');
    expect(resolveDocumentLink(doc, '..%5C%EB%8B%A4%EB%A5%B8%5Cb.md')).toBe('C:\\Users\\User\\다른\\b.md');
    expect(resolveDocumentLink(doc, '../../../../../x.md')).toBe('C:\\x.md');
    expect(resolveDocumentLink(doc, '/notes/x.md')).toBe('C:\\notes\\x.md');
    expect(resolveDocumentLink(doc, '\\notes\\x.md')).toBe('C:\\notes\\x.md');
    expect(resolveDocumentLink('C:\\a.md', '../b.md')).toBe('C:\\b.md');
    expect(resolveDocumentLink('d:/notes/a.md', 'b.md')).toBe('d:\\notes\\b.md');
  });
  it('keeps a UNC document on its share', () => {
    const doc = '\\\\server\\share\\팀\\a.md';
    expect(resolveDocumentLink(doc, 'b.md')).toBe('\\\\server\\share\\팀\\b.md');
    expect(resolveDocumentLink(doc, '../../../x.md')).toBe('\\\\server\\share\\x.md');
    expect(resolveDocumentLink(doc, '/x.md')).toBe('\\\\server\\share\\x.md');
  });
  it('returns null on Windows for schemes, other drives or shares, stream names and bad input', () => {
    const doc = 'C:\\Users\\User\\문서\\a.md';
    for (const href of ['javascript:alert(1)', 'https://example.com/doc.md', 'D:\\x.md', 'D:/x.md', './a.md:b.md', 'a%3Ab.md', '\\\\other\\share\\x.md', '%5C%5Cother%5Cx.md', '//host/x.md', 'bad%ZZ.md', 'x.txt']) {
      expect(resolveDocumentLink(doc, href), href).toBeNull();
    }
    expect(resolveDocumentLink('\\\\server\\a.md', 'b.md')).toBeNull(); // no share name
  });
});
