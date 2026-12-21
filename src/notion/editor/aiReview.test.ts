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
