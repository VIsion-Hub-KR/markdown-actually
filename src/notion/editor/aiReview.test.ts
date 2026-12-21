import { it, expect } from 'vitest';
import { parseNotionMarkdown } from '../markdown';
import { reviewRanges } from './aiReview';

function marks(before: string, after: string) {
  const doc = parseNotionMarkdown(after);
  return reviewRanges(parseNotionMarkdown(before), doc).map(r => doc.textBetween(r.from, r.to));
}

it('aligns table cells and nested lists including emoji', () => {
  const base = '| 제목 | 일정 |\n| --- | --- |\n| 유지 | 3일 |\n\n- 🍎 유지\n  - 지난 문장';
  const next = base.replace('3일', '5일').replace('지난', '새로운');
  const text = marks(base, next).join('');
  expect(text).toContain('5');
  expect(text).toContain('새로운');
  expect(text).not.toMatch(/유지|일정|제목|지난/);
});

it('ignores deletions and markup normalization, preserves original marks', () => {
  expect(marks('**진행**\n\n삭제\n', '<b>진행</b>\n')).toEqual([]);
  expect(marks('', '<u>새 제안</u>')).toEqual(['새 제안']);
});

it('keeps common text unmarked at and beyond the long paragraph boundary', () => {
  for (const length of [15998, 15999, 17000]) {
    const prefix = '가'.repeat(length);
    expect(marks(prefix + '다', prefix + '나')).toEqual(['나']);
  }
  const middle = '그대로 '.repeat(3400);
  expect(marks('🍏' + middle + '오전', '🍎' + middle + '오후')).toEqual(['🍎', '후']);
});

it('keeps shared edges when a rewrite exceeds the inline diff budget', () => {
  expect(marks('시작 ' + '가 '.repeat(600) + '끝', '시작 ' + '나 '.repeat(600) + '끝')
    .join('').trim()).toBe('나 '.repeat(600).trim());
});

it.each([2500, 2501])('preserves existing blocks around %i inserted blocks', count => {
  const lines = Array.from({ length: count }, (_, i) => '추가 ' + i);
  const original = ['고정 제목', '같은 문장', '같은 문장', '맺음말'];
  const next = [...original.slice(0, 2), ...lines.slice(0, 1200), original[2], ...lines.slice(1200), original[3]];
  expect(marks(original.join('\n\n'), next.join('\n\n'))).toEqual(lines);
});

it('does not pair a deletion with an insertion across an unchanged block', () => {
  const lines = Array.from({ length: 2502 }, (_, i) => '추가 ' + i);
  const next = ['기준', ...lines, '기준'];
  expect(marks('추가 전\n\n기준', next.join('\n\n'))).toEqual([...lines, '기준']);
});
