import { describe, expect, it } from 'vitest';
import type { Mark, Node as PMNode } from '@milkdown/kit/prose/model';
import { notionSchema as schema } from '../schema';
import { parseInline, parseNotionMarkdown, serializeInline, serializeNotionMarkdown } from '.';
import { inlineOutline, withoutIds } from './outline';

const para = (nodes: PMNode[]) => schema.nodes.paragraph.create(null, nodes);
const read = (text: string) => inlineOutline(para(parseInline(text)));
const write = (text: string) => serializeInline(para(parseInline(text)).content);

describe('부록2 §4-1 인라인 서식 — 읽기', () => {
  it('v2 태그형 (MCP 실제 출력, CL_REA_6A r00 / 6C)', () => {
    expect(read('A 서식 문단: <b>굵게</b> <i>기울임</i> <s>취소선</s> <u>밑줄</u> <code>인라인 코드</code> [링크](https://example.com) <span color="red">빨강 글자</span> <span color="yellow_bg">노랑 배경</span> $E=mc^2$'))
      .toBe('A 서식 문단: {b:굵게} {i:기울임} {s:취소선} {u:밑줄} {code:인라인 코드} {link(https://example.com):링크} {red:빨강 글자} {yellow_bg:노랑 배경} {$:E=mc^2}');
    expect(read('T5 <s>취소선</s> <code>코드</code> $x^2$ 시험 문장입니다.')).toBe('T5 {s:취소선} {code:코드} {$:x^2} 시험 문장입니다.');
    expect(read('I5 인라인 수식 시험: $x^2$ \\$y\\$')).toBe('I5 인라인 수식 시험: {$:x^2} $y$');
  });

  it('Markdown 입력형 **, *, ~~, `, __, _', () => {
    expect(read('**굵게** *기울임* ~~취소~~ `코드` __밑굵게__ _밑기울임_')).toBe('{b:굵게} {i:기울임} {s:취소} {code:코드} {b:밑굵게} {i:밑기울임}');
    expect(read('***둘 다***')).toBe('{b,i:둘 다}');
    expect(read('이것은**굵게**입니다')).toBe('이것은{b:굵게}입니다');
    expect(read('snake_case_word 와 2*3*4')).toBe('snake_case_word 와 2{i:3}4');
    expect(read('~하나~ ~~~셋~~~')).toBe('~하나~ ~~~셋~~~');
  });

  it('중첩 결합 <span color><u> (S1), 링크 안 서식, 앞뒤 공백 태그형', () => {
    expect(read('<span color="orange"><u>word</u></span>')).toBe('{orange,u:word}');
    expect(read('[<b>굵은</b> 링크](https://e.com/a_b)')).toBe('{link(https://e.com/a_b),b:굵은}{link(https://e.com/a_b): 링크}');
    expect(read('<b> 공백 </b>끝')).toBe('{b: 공백 }끝');
  });

  it('줄바꿈: <br />, 줄 끝 \\, 줄바꿈 문자', () => {
    expect(read('첫 줄<br />둘째 줄')).toBe('첫 줄⏎둘째 줄');
    expect(read('a<br>b<br/>c')).toBe('a⏎b⏎c');
    expect(read('a\\\nb\nc')).toBe('a⏎b⏎c');
  });

  it('보존: 멘션·날짜·댓글 표시·모르는 태그는 raw_inline 원문 그대로 (§4-2)', () => {
    const mention = '<mention url="https://app.notion.com/p/x">REA-C 글 편집 서식</mention>';
    expect(read(`I1 페이지 멘션 시험: ${mention} `)).toBe(`I1 페이지 멘션 시험: {raw:${mention}} `);
    expect(read('<date start="2026-12-01" /> 오늘')).toBe('{raw:<date start="2026-12-01" />} 오늘');
    const discussion = '<span discussion-urls="discussion://<page>/<block>/<discussion>">D 마지막 문단입니다.</span>';
    expect(read(discussion)).toBe(`{raw:${discussion}}`);
    expect(read('x<sup>2</sup> <mention url="user://1" /> ![그림](a.png)')).toBe('x{raw:<sup>2</sup>} {raw:<mention url="user://1" />} {raw:![그림](a.png)}');
    expect(read('<!-- 주석 --> 뒤')).toBe('{raw:<!-- 주석 -->} 뒤');
  });

  it('v1 호환: <span underline="true">, $`x`$', () => {
    expect(read('<span underline="true">밑줄</span> $`E=mc^2`$')).toBe('{u:밑줄} {$:E=mc^2}');
  });

  it('수식이 아닌 $, 태그가 아닌 <, 엔티티, 자동 링크', () => {
    expect(read('가격은 $5 이고 $10 까지')).toBe('가격은 $5 이고 $10 까지');
    expect(read('a < b 그리고 <3')).toBe('a < b 그리고 <3');
    expect(read('&lt;tag&gt; &amp; &unknown; &#44608;')).toBe('<tag> & &unknown; 김');
    expect(read('<https://example.com/a>')).toBe('{link(https://example.com/a):https://example.com/a}');
  });

  it('이스케이프 읽기 (§5-2, O1 yellow\\_bg)', () => {
    expect(read('yellow\\_bg \\*별\\* \\[!NOTE\\] \\<tag> \\` a\\\\b C:\\path')).toBe('yellow_bg *별* [!NOTE] <tag> ` a\\b C:\\path');
  });
});

describe('부록2 §4-1 인라인 서식 — 쓰기(태그형)', () => {
  it('Markdown 입력형은 v2 태그로 쓴다', () => {
    expect(write('**굵게** *기울임* ~~취소~~ `코드` [링크](https://e.com)')).toBe('<b>굵게</b> <i>기울임</i> <s>취소</s> <code>코드</code> [링크](https://e.com)');
    expect(write('<span color="red"><b>x</b></span>')).toBe('<span color="red"><b>x</b></span>');
    expect(write('<b><span color="red">x</span></b>')).toBe('<span color="red"><b>x</b></span>'); // fixed nesting order
    expect(write('<span underline="true">u</span>')).toBe('<u>u</u>');
  });

  it('특수 문자는 이스케이프, 코드 안은 그대로 (§5-2)', () => {
    expect(write('yellow\\_bg \\$y\\$ \\[x\\] \\<p /> \\*a\\* \\\\')).toBe('yellow\\_bg \\$y\\$ \\[x\\] \\<p /> \\*a\\* \\\\');
    expect(write('<code><b>a_b*</b></code>')).toBe('<code><b>a_b*</b></code>');
    expect(write('3\\~5분 \\~\\~')).toBe('3~5분 \\~\\~');
    expect(write('&amp;lt; 와 & 기호')).toBe('\\&lt; 와 & 기호');
  });

  it('</code>를 품은 코드는 백틱형', () => {
    const node = schema.text('a</code>b', [schema.marks.code.create()]);
    expect(serializeInline([node])).toBe('`a</code>b`');
    expect(read(serializeInline([node]))).toBe('{code:a</code>b}');
  });

  it('줄 첫머리 블록 기호는 이스케이프 (추가측정 KX24: \\- 1\\. \\[\\] \\> \\#)', () => {
    for (const [text, out] of [['- 목록', '\\- 목록'], ['1. 번호', '1\\. 번호'], ['[] 할 일', '\\[\\] 할 일'], ['> 인용', '\\> 인용'], ['# 제목', '\\# 제목'], ['---', '\\---'], ['+ 더하기', '\\+ 더하기'], ['+REA', '+REA']]) {
      expect(serializeInline([schema.text(text)])).toBe(out);
      expect(serializeInline([schema.text(text)], 'inline')).toBe(out.replace(/^\\(?=[-#>+])|(?<=^\d)\\/, ''));
    }
  });
});

// Seeded fuzz: random text with special characters and random marks must survive text → model → text → model.
function rng(seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
}
describe('인라인 왕복 안정성 (무작위 300건)', () => {
  it('model → serialize → parse 가 같은 모델', () => {
    const random = rng(20261202);
    const alphabet = ['가', '나', 'a', ' ', '*', '_', '`', '~', '$', '[', ']', '(', ')', '<', '>', '&', '#', '-', '1', '.', '\\', '|', '!', '{', 'color=', 'amp;', 'x', ' '];
    const markSets: Mark[][] = [
      [], [schema.marks.bold.create()], [schema.marks.italic.create(), schema.marks.strike.create()], [schema.marks.code.create()],
      [schema.marks.color.create({ value: 'red_bg' }), schema.marks.underline.create()], [schema.marks.link.create({ href: 'https://e.com/a b(c)' })],
      [schema.marks.link.create({ href: 'https://e.com' }), schema.marks.bold.create(), schema.marks.code.create()],
    ];
    for (let n = 0; n < 300; n++) {
      const nodes: PMNode[] = [];
      const parts = 1 + Math.floor(random() * 4);
      for (let k = 0; k < parts; k++) {
        const r = random();
        if (r < 0.08) { nodes.push(schema.nodes.hard_break.create()); continue; }
        if (r < 0.14) { nodes.push(schema.nodes.equation_inline.create({ tex: 'x^2' })); continue; }
        let text = '';
        const len = 1 + Math.floor(random() * 6);
        for (let c = 0; c < len; c++) text += alphabet[Math.floor(random() * alphabet.length)];
        const marks = markSets[Math.floor(random() * markSets.length)];
        nodes.push(schema.text(text, marks.reduce<readonly Mark[]>((set, mark) => mark.addToSet(set), [])));
      }
      if (nodes.every(node => node.isText && !node.text!.trim())) continue; // whitespace-only paragraph: see compat.test.ts
      // Leading/trailing spaces force the <p> form at block level; compare inside a doc so that path is covered.
      const doc = schema.nodes.doc.create(null, [schema.nodes.block.create(null, [para(nodes)]), schema.nodes.block.create(null, [schema.nodes.paragraph.create(null, schema.text('끝'))])]);
      const text = serializeNotionMarkdown(doc);
      const back = parseNotionMarkdown(text);
      expect(withoutIds(back), text).toEqual(withoutIds(doc));
      expect(serializeNotionMarkdown(back)).toBe(text);
    }
  });
});

describe('굵은 인용문 바로 뒤의 한글 조사', () => {
  it.each(['“확인”', '‘수정’', '"검토"', "'완료'", '「안내」', '『책』'])('%s의 따옴표까지만 굵게 표시한다', quoted => {
    const source = `**${quoted}**을 누르세요.`;
    expect(read(source)).toBe(`{b:${quoted}}을 누르세요.`);
    expect(read(write(source))).toBe(read(source));
  });

  it('한 줄에 여러 인용문이 있어도 조사를 포함하지 않는다', () => {
    expect(read('**“가”**는 **“나”**와 다릅니다.')).toBe('{b:“가”}는 {b:“나”}와 다릅니다.');
    const doc = parseNotionMarkdown('- **“기록”** 또는 **“일정”**을 읽습니다.');
    expect(doc.textContent).toBe('“기록” 또는 “일정”을 읽습니다.');
    expect(parseNotionMarkdown(serializeNotionMarkdown(doc)).textContent).toBe(doc.textContent);
  });

  it('코드, 이스케이프, 불완전한 표기와 다른 언어의 경계를 보존한다', () => {
    expect(read('`**“가”**는`')).toBe('{code:**“가”**는}');
    expect(read('\\*\\*“가”\\*\\*는')).toBe('**“가”**는');
    expect(read('**“가”는')).toBe('**“가”는');
    expect(read('**“A”**s')).toBe('**“A”**s');
    expect(read('**가**는')).toBe('{b:가}는');
  });
});
