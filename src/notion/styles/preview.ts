// Static style preview for the Notion block editor. Hand-written DOM follows
// src/notion/schema.ts toDOM output and 설계 §4, so geometry can be measured
// against REA §5 without the editor. Open /src/notion/styles/preview.html on the dev server.
import katex from 'katex';
import '../../styles.css';
import './editor.css';

type Kid = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined>;

function h(tag: string, attrs: Attrs = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'style') el.setAttribute('style', String(value));
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const kid of kids) if (kid != null && kid !== false) el.append(kid);
  return el;
}

const br = () => h('br');
const content = (type: string, attrs: Attrs = {}, ...kids: Kid[]) => h('div', { class: `nb-content nb-${type}`, ...attrs }, ...kids);
const marker = (type: string, attrs: Attrs, text: Kid[], mark?: Kid) =>
  content(type, attrs, h('span', { class: 'nb-marker', contenteditable: 'false' }, mark), h('span', { class: 'nb-text' }, ...(text.length ? text : [br()])));

type BlockOpts = { color?: string; depth?: number; m?: string; kids?: HTMLElement[]; style?: string };
function block(type: string, inner: HTMLElement, opts: BlockOpts = {}): HTMLElement {
  const el = h('div', { class: 'nb-block', 'data-type': type, 'data-depth': opts.depth ?? 0, 'data-color': opts.color, 'data-m': opts.m, style: opts.style }, inner);
  if (opts.kids?.length) el.append(h('div', { class: 'nb-children' }, ...opts.kids));
  return el;
}

const empty = (placeholder: string) => ({ 'data-empty': 'true', 'data-placeholder': placeholder });
const p = (kids: Kid[] | string, opts: BlockOpts & { ph?: string } = {}) =>
  block('paragraph', content('paragraph', opts.ph ? empty(opts.ph) : {}, ...(typeof kids === 'string' ? (kids ? [kids] : [br()]) : kids)), opts);
const heading = (level: number, text: string, opts: BlockOpts & { toggle?: boolean; open?: boolean; ph?: string } = {}) =>
  block('heading', opts.toggle
    ? marker('heading', { 'data-level': level, 'data-toggle': 'true', 'data-open': String(!!opts.open), ...(opts.ph ? empty(opts.ph) : {}) }, text ? [text] : [])
    : content('heading', { 'data-level': level, ...(opts.ph ? empty(opts.ph) : {}) }, text || br()), opts);
const bullet = (text: string, opts: BlockOpts & { ph?: string } = {}) =>
  block('bulleted', marker('bulleted', opts.ph ? empty(opts.ph) : {}, text ? [text] : []), opts);
const numbered = (text: string, num: string, opts: BlockOpts = {}) => block('numbered', marker('numbered', { 'data-number': num }, [text]), opts);
const todo = (text: string, checked: boolean, opts: BlockOpts & { ph?: string } = {}) => {
  const input = h('input', { type: 'checkbox' }) as HTMLInputElement;
  input.checked = checked;
  return block('todo', marker('todo', { 'data-checked': String(checked), ...(opts.ph ? empty(opts.ph) : {}) }, text ? [text] : [], input), opts);
};
const toggle = (text: string, open: boolean, opts: BlockOpts & { ph?: string } = {}) =>
  block('toggle', marker('toggle', { 'data-open': String(open), ...(opts.ph ? empty(opts.ph) : {}) }, text ? [text] : []), opts);
const quote = (kids: Kid[] | string, opts: BlockOpts & { large?: boolean; ph?: string } = {}) =>
  block('quote', content('quote', { 'data-size': opts.large ? 'large' : 'default', ...(opts.ph ? empty(opts.ph) : {}) }, ...(typeof kids === 'string' ? [kids || br()] : kids)), opts);
const callout = (icon: string, kids: HTMLElement[], opts: BlockOpts = {}) =>
  block('callout', content('callout', { 'data-icon': icon }, icon ? h('span', { class: 'nb-callout-icon', contenteditable: 'false' }, icon) : null), { ...opts, kids });
const code = (text: string, opts: BlockOpts & { toolbar?: boolean } = {}) =>
  block('code_block', content('code_block', { 'data-language': 'javascript' },
    h('pre', { spellcheck: 'false' }, h('code', {}, ...highlight(text))),
    opts.toolbar ? h('div', { class: 'nb-code-toolbar', contenteditable: 'false' }, h('button', {}, 'JavaScript ⌄'), h('button', {}, '⧉'), h('button', {}, '↵'), h('button', {}, '⋯')) : null), opts);
const divider = (opts: BlockOpts = {}) => block('divider', content('divider', {}, h('hr')), opts);
function equation(tex: string, opts: BlockOpts = {}) {
  const el = content('equation', { 'data-tex': tex });
  katex.render(tex, el, { displayMode: true, throwOnError: false });
  return block('equation', el, opts);
}
const image = (src: string, caption: string, opts: BlockOpts & { width?: number } = {}) =>
  block('image', content('image', { 'data-src': src, 'data-caption': caption, 'data-width': opts.width },
    h('img', { src, alt: caption, width: opts.width }), caption ? h('div', { class: 'nb-image-caption' }, caption) : null,
    h('span', { class: 'nb-image-resize', 'data-side': 'left', contenteditable: 'false' }), h('span', { class: 'nb-image-resize', 'data-side': 'right', contenteditable: 'false' })), opts);
const imageEmpty = (opts: BlockOpts = {}) =>
  block('image', content('image', { 'data-src': '' }, h('img', { src: '' }),
    h('div', { class: 'nb-image-empty', contenteditable: 'false' }, svgIcon('M4 5h16v14H4zM7 15l3-3 3 3 2-2 3 3', 25), '이미지 추가')), opts);
function table(rows: string[][], opts: BlockOpts & { headerRow?: boolean; headerColumn?: boolean; colors?: Record<string, string> } = {}) {
  const body = h('tbody', {}, ...rows.map((row, r) => h('tr', {}, ...row.map((cell, c) => h('td', { 'data-color': opts.colors?.[`${r},${c}`] }, cell || br())))));
  return block('table', content('table', { 'data-header-row': String(opts.headerRow ?? true), 'data-header-column': String(!!opts.headerColumn) }, h('table', {}, body)), opts);
}
const toc = (items: [number, string][], opts: BlockOpts = {}) =>
  block('toc', content('toc', { contenteditable: 'false' }, ...items.map(([level, text]) => h('div', { class: 'nb-toc-item', 'data-level': level }, h('span', {}, text)))), opts);
function columns(cols: HTMLElement[][], opts: BlockOpts & { ratios?: number[] } = {}) {
  const colBlocks = cols.map((kids, i) => block('column', content('column', { 'data-ratio': opts.ratios?.[i] }), { kids, style: opts.ratios ? `--nb-ratio: ${opts.ratios[i]}` : undefined }));
  return block('column_list', content('column_list'), { ...opts, kids: colBlocks });
}
const raw = (label: string, source: string, opts: BlockOpts = {}) =>
  block('raw', content('raw', { 'data-label': label, 'data-source': source }, h('span', { class: 'nb-raw-label' }, label)), opts);

function highlight(text: string): Kid[] {
  const rules: [RegExp, string][] = [[/^\/\/.*/, 'comment'], [/^"[^"]*"/, 'string'], [/^\b(const|let|function|return|null)\b/, 'keyword'], [/^\b\d+\b/, 'number'], [/^[(){};,]/, 'punctuation'], [/^[=+]/, 'operator']];
  const out: Kid[] = [];
  let rest = text;
  while (rest) {
    const hit = rules.map(([re, cls]) => [rest.match(re), cls] as const).find(([m]) => m);
    if (hit && hit[0]) { out.push(h('span', { class: `token ${hit[1]}` }, hit[0][0])); rest = rest.slice(hit[0][0].length); }
    else { out.push(rest[0]); rest = rest.slice(1); }
  }
  return out;
}

function svgIcon(d: string, size = 20): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

const sampleImage = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#cfd8e3"/><stop offset="1" stop-color="#8aa1b8"/></linearGradient></defs><rect width="800" height="600" fill="url(#g)"/><text x="400" y="310" font-size="48" text-anchor="middle" fill="#fff" font-family="sans-serif">800 × 600</text></svg>')}`;

const inlineSample = (): Kid[] => [
  '본문 문단입니다. ', h('strong', {}, '굵게'), ', ', h('em', {}, '기울임'), ', ', h('u', {}, '밑줄'), ', ', h('s', {}, '취소선'), ', ',
  h('code', { class: 'nb-inline-code' }, '코드'), ', ', h('a', { class: 'nb-link', href: 'https://example.com' }, '링크'), ', ',
  h('span', { class: 'nb-color', 'data-color': 'red' }, '빨간 글자'), ', ', h('span', { class: 'nb-color', 'data-color': 'yellow_bg' }, '노란 배경'), '.',
];

// Order mirrors the Notion measurement page (CL_REA_notion_all_light.json / cq_light.json).
function documentBlocks(): HTMLElement[] {
  return [
    p('이 페이지는 마크다움 앱의 Notion식 편집기 모양을 재는 미리보기입니다. 줄이 길어지면 두 줄로 넘어가므로 같은 문단 안의 줄 간격도 함께 확인할 수 있습니다.', { m: 'intro' }),
    toc([[1, '제목 1'], [2, '제목 2'], [3, '제목 3'], [4, '제목 4']], { m: 'toc' }),
    heading(1, '제목 1', { m: 'h1' }),
    heading(2, '제목 2', { m: 'h2' }),
    heading(3, '제목 3', { m: 'h3' }),
    heading(4, '제목 4', { m: 'h4' }),
    p(inlineSample(), { m: 'p-inline' }),
    bullet('글머리 목록 1', { m: 'ul1' }),
    bullet('글머리 목록 2', { m: 'ul2', kids: [bullet('하위 글머리', { m: 'ul2-child' })] }),
    numbered('번호 목록 1', '1.', { m: 'ol1' }),
    numbered('번호 목록 2', '2.', { m: 'ol2' }),
    todo('할 일 1', false, { m: 'todo1' }),
    todo('할 일 2(완료)', true, { m: 'todo2' }),
    toggle('토글 목록', false, { m: 'toggle-closed', kids: [p('숨은 자식')] }),
    heading(2, '토글 제목 2', { m: 'th2', toggle: true, open: false, kids: [p('숨은 자식')] }),
    quote('인용 블록입니다.', { m: 'quote' }),
    callout('💡', [p('콜아웃 블록입니다.', { m: 'callout-line' })], { m: 'callout', color: 'gray_bg' }),
    divider({ m: 'divider' }),
    code('const hello = "notion"; // 인사', { m: 'code', toolbar: true }),
    equation('E = mc^2', { m: 'equation' }),
    table([['열 1', '열 2'], ['칸 가', '칸 나']], { m: 'table' }),
    columns([[p('왼쪽 열', { m: 'col2-a' })], [p('오른쪽 열', { m: 'col2-b' })]], { m: 'cols2' }),

    heading(2, '간격 측정 구역', { m: 'gap-h2' }),
    p('간격 문단 A입니다.', { m: 'pA' }),
    p('간격 문단 B입니다.', { m: 'pB' }),
    heading(1, '문단 뒤 제목 1', { m: 'p-h1' }),
    p('간격 문단 C입니다.', { m: 'pC' }),
    heading(2, '문단 뒤 제목 2', { m: 'p-h2' }),
    p('간격 문단 D입니다.', { m: 'pD' }),
    heading(3, '문단 뒤 제목 3', { m: 'p-h3' }),
    p('간격 문단 E입니다.', { m: 'pE' }),
    heading(4, '문단 뒤 제목 4', { m: 'p-h4' }),
    bullet('문단 뒤 목록 1', { m: 'nest1', kids: [bullet('둘째 단계', { m: 'nest2', kids: [bullet('셋째 단계', { m: 'nest3' })] })] }),
    p('목록 뒤 문단입니다.', { m: 'after-list' }),
    quote('인용 1', { m: 'q1' }),
    quote('인용 2', { m: 'q2' }),
    toggle('열린 토글', true, { m: 'toggle-open', kids: [p('토글 자식 문단 1', { m: 'toggle-child' }), p('토글 자식 문단 2')] }),
    callout('💡', [p('콜아웃 첫 줄', { m: 'cb-line1' }), p('콜아웃 자식 문단', { m: 'cb-line2' })], { m: 'callout-blue', color: 'blue_bg' }),
    p('블록 배경 노란 문단', { m: 'p-yellow', color: 'yellow_bg' }),
    heading(3, '블록 배경 파란 제목 3', { m: 'h3-blue', color: 'blue_bg' }),
    heading(1, '토글 제목 1', { m: 'th1', toggle: true, open: false, kids: [p('숨은 자식')] }),
    heading(3, '토글 제목 3', { m: 'th3', toggle: true, open: true, kids: [p('토글 제목 자식', { m: 'th3-child' })] }),
    numbered('알파 번호', 'a.', { m: 'alpha1' }),
    numbered('알파 번호 2', 'b.', { m: 'alpha2' }),
    numbered('로마 번호', 'iii.', { m: 'roman' }),
    columns([[p('열 A', { m: 'col3-a' })], [p('열 B', { m: 'col3-b' })], [p('열 C', { m: 'col3-c' })]], { m: 'cols3' }),

    heading(2, '콜아웃·인용 구역', { m: 'cq-h2' }),
    p('기준 문단입니다.', { m: 'cq-p1' }),
    quote('인용 한 줄입니다.', { m: 'cq-q1' }),
    p('사이 문단입니다.', { m: 'cq-p2' }),
    quote('인용 여러 줄 첫 줄이 길어서 다음 줄로 넘어가는지 확인합니다. 인용 여러 줄 첫 줄이 길어서 다음 줄로 넘어갑니다.', { m: 'cq-qmulti' }),
    quote('인용 자식 부모', { m: 'cq-qkids', kids: [p('인용 자식 문단', { m: 'cq-qkid-p' }), bullet('인용 자식 목록', { m: 'cq-qkid-ul' })] }),
    quote('빨간 글자 인용', { m: 'cq-qred', color: 'red' }),
    quote('보라 배경 인용', { m: 'cq-qpurple', color: 'purple_bg' }),
    quote('크게 인용', { m: 'cq-qlarge', large: true, kids: [p('크게 인용 자식', { m: 'cq-qlarge-kid' })] }),
    p('콜아웃 앞 문단', { m: 'pre-callout' }),
    callout('💡', [p('콜아웃 색 없음', { m: 'cq-c0-line' })], { m: 'cq-c0' }),
    callout('', [p('아이콘 없는 콜아웃', { m: 'cq-cnoicon-line' })], { m: 'cq-cnoicon' }),
    callout('🔥', [p('빨간 글자 콜아웃', { m: 'cq-cred-line' })], { m: 'cq-cred', color: 'red' }),
    callout('💡', [heading(3, '콜아웃 안 제목 3', { m: 'cq-c-h3' }), bullet('콜아웃 안 목록 1', { m: 'cq-c-ul1' }), bullet('콜아웃 안 목록 2'), quote('콜아웃 안 인용', { m: 'cq-c-q' })], { m: 'cq-ckids', color: 'gray_bg' }),
    p('부모 문단', { m: 'p-parent', kids: [p('자식 문단', { m: 'p-child' }), quote('문단 자식 인용', { m: 'p-child-q' })] }),
    quote('인용 다음 콜아웃', { m: 'q-before-callout' }),
    callout('💡', [p('인용 뒤 콜아웃 첫 줄', { m: 'q-callout-line' })], { m: 'q-callout' }),
    todo('할 일 자식 부모', false, { m: 'todo-parent', kids: [todo('하위 할 일', false, { m: 'todo-child' })] }),

    heading(2, '안내 글·미디어 구역', { m: 'ph-h2' }),
    p('', { m: 'ph-p', ph: '/를 눌러 블록을 삽입하세요' }),
    heading(1, '', { m: 'ph-h1', ph: '제목1' }),
    bullet('', { m: 'ph-ul', ph: '리스트' }),
    todo('', false, { m: 'ph-todo', ph: '@를 입력하여 담당자를 지정하거나 마감일을 추가하세요' }),
    toggle('', true, { m: 'ph-toggle', ph: '토글' }),
    heading(2, '', { m: 'ph-th2', toggle: true, open: true, ph: '제목2' }),
    quote('', { m: 'ph-q', ph: '비어 있는 인용' }),
    p([h('span', { class: 'nb-slash-query', 'data-hint': '검색어를 입력하세요' }, '/')], { m: 'slash-mark' }),
    image(sampleImage, '이미지 캡션입니다', { m: 'image' }),
    image(sampleImage, '', { m: 'image-small', width: 272 }),
    imageEmpty({ m: 'image-empty' }),
    table([['이름', '상태', '비고'], ['가', '완료', ''], ['나', '진행', '긴 글은 칸 안에서 줄바꿈됩니다']], { m: 'table3', headerColumn: true, colors: { '1,1': 'blue_bg', '2,2': 'red' } }),
    raw('보존된 블록: 데이터베이스', '<database url="…"/>', { m: 'raw' }),
    columns([[p('넓은 열', { m: 'colr-a' })], [p('좁은 열', { m: 'colr-b' })]], { m: 'cols-ratio', ratios: [56.25, 50] }),
    p('끝 문단입니다.', { m: 'last' }),
  ];
}

const item = (icon: Kid, text: string, hint?: string, active = false) =>
  h('div', { class: 'nb-menu-item', role: 'option', 'aria-selected': active ? 'true' : null }, h('span', { class: 'nb-menu-icon' }, icon), h('span', { class: 'nb-menu-text' }, text), hint ? h('span', { class: 'nb-menu-hint' }, hint) : null);
const glyph = (text: string) => h('span', { style: 'font-size:13px;font-weight:600' }, text);
const swatch = (color: string, bg: boolean) => h('span', { class: 'nb-color-swatch', style: bg ? `background:var(--nb-${color}-block-bg)` : `color:var(--nb-${color})` }, bg ? '' : 'A');
const COLORS = [['gray', '회색'], ['brown', '갈색'], ['orange', '주황색'], ['yellow', '노란색'], ['green', '초록색'], ['blue', '파란색'], ['purple', '보라색'], ['pink', '분홍색'], ['red', '빨간색']];

function overlays(): HTMLElement {
  const stage = h('div', { class: 'preview-stage' });
  const target = block('paragraph', content('paragraph', {}, '손잡이·선택 덮개·표시선 기준 문단'), { m: 'ov-target' });
  stage.append(h('div', { class: 'nb-doc preview-overlay-doc' }, target));
  const ov = h('div', { class: 'nb-overlay' });
  stage.append(ov);
  const at = (el: HTMLElement, left: number, top: number, extra = '') => { el.setAttribute('style', `left:${left}px;top:${top}px;${extra}`); el.setAttribute('data-ov', el.className.split(' ')[0]); ov.append(el); return el; };

  // 손잡이: ⋮⋮ 왼쪽 = 블록 −28, + = 그 왼쪽(−52). 세로 = 블록 위 + 8 (REA §3-1, 추가측정 H-4)
  at(h('div', { class: 'nb-handle' }, h('button', { class: 'nb-handle-plus', 'aria-label': '블록 추가' }), h('button', { class: 'nb-handle-drag', 'aria-label': '블록 메뉴' })), 96 - 52, 8);
  at(h('div', { class: 'nb-tooltip' }, '드래그해서 옮기기', h('span', { class: 'nb-tooltip-sub' }, '클릭하거나 ', h('span', { class: 'nb-tooltip-key' }, '⌘/'), '로 메뉴 열기')), 20, -50);
  at(h('div', { class: 'nb-selection' }), 96 + 2, 2, 'width:716px;height:36px');
  at(h('div', { class: 'nb-drop-line' }), 96, 40 - 2, 'width:720px');
  at(h('div', { class: 'nb-drop-line', 'data-orientation': 'vertical' }), 96 + 724, 0, 'height:40px');

  // `/` 메뉴
  at(h('div', { class: 'nb-slash-menu', role: 'listbox' },
    h('div', { class: 'nb-menu-scroll' },
      h('div', { class: 'nb-menu-group' }, h('div', { class: 'nb-menu-label' }, '추천'),
        item(glyph('💡'), '콜아웃', undefined, true), item(glyph('T'), '텍스트'), item(glyph('H2'), '제목2', '##')),
      h('div', { class: 'nb-menu-sep' }),
      h('div', { class: 'nb-menu-group' }, h('div', { class: 'nb-menu-label' }, '기본 블록'),
        item(glyph('T'), '텍스트'), item(glyph('H1'), '제목1', '#'), item(glyph('H2'), '제목2', '##'), item(glyph('H3'), '제목3', '###'), item(glyph('H4'), '제목4', '####'),
        item(glyph('•'), '글머리 기호 목록', '-'), item(glyph('1.'), '번호 매기기 목록', '1.'), item(glyph('☐'), '할 일 목록', '[]'), item(glyph('▸'), '토글 목록', '>'), item(glyph('❝'), '인용', '"'))),
    h('div', { class: 'nb-menu-footer' }, h('div', { class: 'nb-menu-item' }, h('span', { class: 'nb-menu-text' }, '메뉴 닫기'), h('span', { class: 'nb-menu-hint' }, 'esc')))), 96, 80, 'max-height:347px');

  // 블록 메뉴 + 전환 하위 메뉴
  at(h('div', { class: 'nb-block-menu' },
    h('div', { class: 'nb-menu-search' }, h('label', { class: 'nb-menu-search-box' }, h('input', { placeholder: '작업을 검색하세요' }))),
    h('div', { class: 'nb-menu-scroll' },
      h('div', { class: 'nb-menu-group' }, h('div', { class: 'nb-menu-label' }, '텍스트'),
        h('div', { class: 'nb-menu-item', 'data-active': '' }, h('span', { class: 'nb-menu-icon' }, glyph('⇄')), h('span', { class: 'nb-menu-text' }, '전환'), h('span', { class: 'nb-menu-arrow' }, '›')),
        h('div', { class: 'nb-menu-item' }, h('span', { class: 'nb-menu-icon' }, glyph('🎨')), h('span', { class: 'nb-menu-text' }, '색'), h('span', { class: 'nb-menu-arrow' }, '›'))),
      h('div', { class: 'nb-menu-sep' }),
      h('div', { class: 'nb-menu-group' }, item(glyph('🔗'), '블록 링크 복사', '⌘⌃L'), item(glyph('⧉'), '복제', '⌘D'), item(glyph('↗'), '옮기기', '⌘⇧P'), item(glyph('🗑'), '삭제', 'Del'))),
    h('div', { class: 'nb-menu-sep' }),
    h('div', { class: 'nb-menu-info' }, '12개의 단어, 48자')), 470, 80);
  at(h('div', { class: 'nb-submenu', 'data-ov-sub': 'turn' },
    h('div', { class: 'nb-menu-scroll' }, h('div', { class: 'nb-menu-group' },
      ...['텍스트', '제목1', '제목2', '제목3', '제목4', '글머리 기호 목록', '번호 매기기 목록', '할 일 목록', '토글 목록', '코드', '인용', '콜아웃'].map((name, i) =>
        h('div', { class: 'nb-menu-item' }, h('span', { class: 'nb-menu-icon' }, glyph(name.slice(0, 1))), h('span', { class: 'nb-menu-text' }, name), i === 0 ? h('span', { class: 'nb-menu-check' }, '✓') : null))))), 470 + 265 - 4, 80);
  at(h('div', { class: 'nb-submenu', 'data-ov-sub': 'color' },
    h('div', { class: 'nb-menu-scroll' },
      h('div', { class: 'nb-menu-group' }, h('div', { class: 'nb-menu-label' }, '텍스트 색상'),
        h('div', { class: 'nb-menu-item' }, h('span', { class: 'nb-color-swatch' }, 'A'), h('span', { class: 'nb-menu-text' }, '기본 텍스트')),
        ...COLORS.slice(0, 4).map(([c, name]) => h('div', { class: 'nb-menu-item' }, swatch(c, false), h('span', { class: 'nb-menu-text' }, `${name} 텍스트`)))),
      h('div', { class: 'nb-menu-group' }, h('div', { class: 'nb-menu-label' }, '배경 색상'),
        ...COLORS.slice(4, 8).map(([c, name]) => h('div', { class: 'nb-menu-item' }, swatch(c, true), h('span', { class: 'nb-menu-text' }, `${name} 배경`)))))), 96, 620);

  // 선택 도구(앱 범위 3줄)
  const btn = (text: string, extra: Attrs = {}) => h('button', { class: 'nb-toolbar-btn', ...extra }, text);
  at(h('div', { class: 'nb-toolbar' },
    h('div', { class: 'nb-toolbar-row' }, h('button', { class: 'nb-toolbar-btn is-wide' }, '일반 텍스트', h('span', { style: 'margin-left:auto' }, '›'))),
    h('div', { class: 'nb-toolbar-sep' }),
    h('div', { class: 'nb-toolbar-row' }, btn('A'), btn('B', { 'aria-pressed': 'true', style: 'font-weight:700' }), btn('I', { style: 'font-style:italic' }), btn('U', { style: 'text-decoration:underline' }), btn('Tx', { class: 'nb-toolbar-btn is-narrow' })),
    h('div', { class: 'nb-toolbar-row' }, btn('🔗'), btn('S', { style: 'text-decoration:line-through' }), btn('</>'), btn('√x'), btn('⋯', { 'aria-disabled': 'true' }))), 96, 460);
  at(h('div', { class: 'nb-tooltip' }, '굵게', h('span', { class: 'nb-tooltip-sub' }, '⌘B')), 96 + 8 + 36 - 6, 460 - 40);

  // 링크 창
  at(h('div', { class: 'nb-link-popover' },
    h('div', { class: 'nb-menu-search' }, h('label', { class: 'nb-menu-search-box' }, h('input', { placeholder: '링크 붙여넣기 또는 페이지 검색' }))),
    h('div', { class: 'nb-menu-group' },
      h('div', { class: 'nb-menu-item is-two-line', 'data-active': '' }, h('span', { class: 'nb-menu-icon' }, glyph('🌐')), h('span', { class: 'nb-menu-text' }, 'https://notion.so', h('span', { class: 'nb-menu-subtext' }, '웹 페이지 링크'))),
      h('div', { class: 'nb-menu-item' }, h('span', { class: 'nb-menu-icon' }, glyph('🗑')), h('span', { class: 'nb-menu-text' }, '링크 제거')))), 340, 460);
  at(h('div', { class: 'nb-link-preview' }, '🌐 https://example.com', h('button', { class: 'nb-toolbar-btn is-narrow' }, '⧉'), h('button', { class: 'nb-toolbar-btn' }, '편집')), 340, 640);

  // 아이콘 선택 창
  const emojis = '😀😃😄😁😆😅🤣😂🙂🙃🫠😉😊😇🥰😍🤩😘😗☺️😚😙🥲😋😛😜🤪😝🤑🤗🤭🫢🫣🤫🤔🫡🤐🤨😐😑😶🫥😏😒🙄😬🤥😌😔😪🤤😴😷🤒🤕🤢🤮💡🔥⭐️📌✅❗️❓📝📎🔗🗂️📁'.match(/\p{Extended_Pictographic}️?/gu) ?? [];
  at(h('div', { class: 'nb-icon-picker' },
    h('div', { class: 'nb-icon-picker-tabs', role: 'tablist' }, h('button', { class: 'nb-icon-picker-tab', 'aria-selected': 'true' }, '이모지'), h('button', { class: 'nb-icon-picker-tab' }, '아이콘'), h('button', { class: 'nb-icon-picker-tab is-end' }, '제거')),
    h('div', { class: 'nb-icon-picker-search' }, h('label', { class: 'nb-menu-search-box' }, h('input', { placeholder: '필터' })), h('button', { class: 'nb-icon-picker-btn', title: '랜덤' }, '🔀'), h('button', { class: 'nb-icon-picker-btn', title: '피부색' }, '✋')),
    h('div', { class: 'nb-icon-picker-body' }, h('div', { class: 'nb-menu-label' }, '최근 사용한 항목'),
      h('div', { class: 'nb-icon-picker-grid' }, ...emojis.map((e, i) => h('button', { class: 'nb-icon-picker-cell', 'data-active': i === 0 ? '' : null }, e))))), 700, 460);
  return stage;
}

function panel(theme: 'light' | 'dark'): HTMLElement {
  const doc = h('div', { class: 'ProseMirror nb-doc', contenteditable: 'true', spellcheck: 'false', translate: 'no' }, ...documentBlocks());
  for (const el of doc.querySelectorAll<HTMLElement>('.nb-block')) {
    let depth = 0;
    for (let up = el.parentElement?.closest('.nb-block'); up; up = up.parentElement?.closest('.nb-block')) depth++;
    el.dataset.depth = String(depth);
  }
  const editor = h('div', { class: 'nb-editor', 'data-theme': theme, 'data-panel': theme }, doc, overlays());
  return h('section', { class: `preview-panel preview-${theme}` }, h('h2', { class: 'preview-title' }, theme === 'light' ? '밝은 화면(고대비)' : '어두운 화면(고대비)'), editor);
}

const style = document.createElement('style');
style.textContent = `
  html, body { height: auto; overflow: auto; }
  body { background: #d9d9d6; }
  .preview-panel { width: 912px; margin: 24px auto 48px; }
  .preview-title { font: 600 14px/1.4 -apple-system, sans-serif; color: #444; margin: 0 0 8px 96px; }
  .preview-dark { --heading-h2-background: #403a25; --heading-h3-background: #263b4e; --heading-h4-background: #333732; }
  .preview-light { --heading-h2-background: #fdf6d2; --heading-h3-background: #e1effe; --heading-h4-background: #f1f1ef; }
  .nb-editor { --nb-doc-pad-bottom: 40px; }
  .preview-stage { position: relative; height: 1000px; max-width: 720px; margin: 40px auto 0; }
  .preview-stage > .nb-overlay { inset: 0 -200px 0 -96px; }
  .preview-overlay-doc { padding: 0; }
`;
document.head.append(style);
document.getElementById('preview')!.append(panel('light'), panel('dark'));
