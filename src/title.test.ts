import { afterEach, describe, expect, it, vi } from 'vitest';
import { renamedFile } from './title';
import { replaceTitle } from './notion/editor/properties';

const windows = vi.hoisted(() => ({ on: false }));
vi.mock('./platform', async original => ({ ...await original<typeof import('./platform')>(), isWindows: () => windows.on }));
afterEach(() => { windows.on = false; });

describe('file name from an edited title', () => {
  it.each([
    ['문서.md', '새 제목', '새 제목.md'],
    ['문서.markdown', '새 제목', '새 제목.markdown'], // the extension stays
    ['문서.MD', '새 제목.md', '새 제목.MD'], // typed by habit
    ['문서.md', '  두 줄\n제목  ', '두 줄 제목.md'],
    ['문서.md', '1.2판 정리', '1.2판 정리.md'],
    ['문서.md', '가'.normalize('NFD'), '가.md'],
    ['문서.md', '   ', '문서.md'], // an emptied title goes back
    ['문서.md', '.md', '문서.md'],
    ['문서.md'.normalize('NFD'), '문서', '문서.md'.normalize('NFD')], // unchanged on screen: the file keeps its form
  ])('%s + "%s" → %s', (name, text, expected) => { expect(renamedFile(name, text)).toEqual({ name: expected }); });

  it('explains what a file name cannot hold on this system', () => {
    for (const text of ['a/b', '오전 9:30', '.숨김', 'a\u0007b']) expect(renamedFile('문서.md', text)).toHaveProperty('error');
    expect(renamedFile('문서.md', '왜?')).toEqual({ name: '왜?.md' });
    windows.on = true;
    for (const text of ['왜?', 'a\\b', '"인용"', '<b>', 'a|b', '별*', 'CON', 'com1.기록']) expect(renamedFile('문서.md', text)).toHaveProperty('error');
    expect(renamedFile('문서.md', 'Console')).toEqual({ name: 'Console.md' });
  });
});

describe('title in the metadata', () => {
  const front = (line: string) => `---\ntype: note\n${line}\ntags: [a]\n---`;
  it.each([
    ['title: 문서', 'title: 새 제목'],
    ['title: "문서"', 'title: "새 제목"'],
    ["title: '문서'", "title: '새 제목'"],
    ['Title:   문서  # 메모', 'Title:   새 제목  # 메모'],
  ])('%s', (from, to) => { expect(replaceTitle(front(from), '문서', '새 제목')).toBe(front(to)); });

  it.each([
    ['title: 문서', '1부: 시작', 'title: "1부: 시작"'],
    ['title: 문서', '2026', 'title: "2026"'],
    ['title: 문서', '[초안] 글', 'title: "[초안] 글"'],
    ['title: 문서', 'C# 입문', 'title: C# 입문'],
    ['title: 문서', '글 #1', 'title: "글 #1"'],
    ['title: 문서', 'yes', 'title: "yes"'],
    ['title: "문서"', '"큰" \\ 글', 'title: "\\"큰\\" \\\\ 글"'],
    ["title: '문서'", "it's", "title: 'it''s'"],
  ])('stays valid YAML: %s → %s', (from, title, to) => { expect(replaceTitle(front(from), '문서', title)).toBe(front(to)); });

  it('leaves any other title alone', () => {
    for (const line of ['title: 다른 제목', 'subtitle: 문서', 'title:', '  title: 문서', 'title: [문서]', 'title: |\n  문서']) expect(replaceTitle(front(line), '문서', '새 제목')).toBeNull();
  });
});
