import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { TextSelection, type Command } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronRight, Code, Columns2, Columns3, Columns4, Copy, Eraser, Heading1, Heading2, Heading3, Heading4,
  Lightbulb, List, ListOrdered, MoveHorizontal, Palette, PanelLeft, PanelTop, Quote, Repeat2, Sigma, Smile, SquareCheck, TextQuote, Trash2, Type,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  BlockSelection, deleteSelectedBlocks, duplicateBlocks, fitToWidth, selectedContainers, setHeaderColumn, setHeaderRow, targetContainers, turnInto, turnIntoColumns,
  type TurnTarget,
} from '../commands';
import { blockAt, prevSibling, topMost, type BlockRef } from '../commands/structure';
import type { NotionBridge } from '../editor/bridge';
import { contentOf, type BulletFormat } from '../schema';
import { atPoint, belowBlock, besideHandle, box, rightOf, submenuBeside, toBox, type Box, type Placed } from './drag/geometry';
import { shortcutText } from '../../platform';
import { viewport as visibleArea } from './inlineKit';
import { calloutDefaults, recentColors, rememberCalloutColor, rememberColor } from './prefs';

// Block menu (⋮⋮ click, ⌘/, code toolbar ⋯, right click) with the 전환 / 색 / 목록 형식 / 인용 크기 submenus.
// REA 본문 §3-2·§7, 추가측정 §3-3 T-1~T-15·§3-5 K-4~K-8·§3-8 H-12·§3-11 D-7~D-11, 부록6D D2·D7·D9·D11, 검수3 B1~B10,
// 검수4 블록 종류별 메뉴·우클릭, raw audit_3/t3_blockmenu.json, audit_4/raw/b06_blockmenus.json.
//
// Kept from Notion's menu: 전환, 색, 목록 형식(번호·글머리 목록), 인용 크기, 아이콘 편집, table 너비에 맞추기 and the
// 제목 행 switches (header row, header column: the file stores `<col width>`, header-row, header-column; 부록6D D1-13·D1-14·D1-19),
// 복제 ⌘D, 삭제 Del.
// Left out (no meaning for a local Markdown file): 블록 링크 복사 ⌘⌃L (no block links; brief: skip clipboard of
// links), 옮기기 ⌘⇧P (to another page), 댓글 ⌘⇧M, 편집 내용 제안 ⌘⇧⌥X, 여기에서 발표, AI에게 질문하기 ⌘J,
// 최종 편집 일시·편집자 (no edit history), and the per-type extras that the file cannot store or another UI owns:
// code 캡션·줄바꿈·언어·포맷팅·복사, image 바꾸기·복사·다운로드·캡션·맞춤,
// table 데이터베이스로 전환 (no databases in a Markdown file), 페이지·페이지 위치·동기화 블록 전환 targets.

// ── model (pure) ──────────────────────────────────────────────────

export type SubmenuKind = 'turn' | 'color' | 'listFormat' | 'bulletFormat' | 'quoteSize';
export type MenuAction =
  | { type: 'turn'; target: TurnTarget }
  | { type: 'columns'; count: number }
  | { type: 'color'; value: string | null }
  | { type: 'listFormat'; format: '1' | 'a' | 'i' | null }
  | { type: 'bulletFormat'; format: BulletFormat | null }
  | { type: 'quoteSize'; size: 'default' | 'large' }
  | { type: 'editIcon' }
  | { type: 'fitWidth' }
  | { type: 'headerRow' }
  | { type: 'headerColumn' }
  | { type: 'duplicate' }
  | { type: 'delete' };
/** One menu row. `A` = its action type (the table row/column menu has its own, TableMenu.tsx). */
export type MenuEntry<A = MenuAction> = {
  id: string;
  label: string;
  icon?: IconKey;
  /** Color swatch: text color ("A") or background. */
  swatch?: { value: string | null; background: boolean };
  hint?: string;
  submenu?: SubmenuKind;
  action?: A;
  /** A switch row (제목 행): its state; picking it flips it and the menu stays open (raw t_tabletoggles menuAfterToggle). */
  toggle?: boolean;
};
export type MenuGroup = { label?: string; entries: MenuEntry[] };
export type MenuModel = { title: string; groups: MenuGroup[]; info: string | null };

export type IconKey = keyof typeof ICONS;
const ICONS = {
  turn: Repeat2, color: Palette, listFormat: ListOrdered, quoteSize: TextQuote, editIcon: Smile, duplicate: Copy, delete: Trash2,
  text: Type, h1: Heading1, h2: Heading2, h3: Heading3, h4: Heading4, bulleted: List, numbered: ListOrdered, todo: SquareCheck,
  toggle: ChevronRight, code: Code, quote: Quote, callout: Lightbulb, equation: Sigma, col2: Columns2, col3: Columns3, col4: Columns4,
  // table (부록6D D1-10~D1-14, D1-19; Notion's own glyphs were not measured, these are the nearest lucide icons — inference)
  fitWidth: MoveHorizontal, headerRow: PanelTop, headerColumn: PanelLeft, insertAbove: ArrowUp, insertBelow: ArrowDown, insertLeft: ArrowLeft,
  insertRight: ArrowRight, clear: Eraser,
} satisfies Record<string, LucideIcon>;

/** Block type names shown under the search box (raw b06: toggle headings show "제목N" without "토글"). */
export function blockTypeName(block: PMNode): string {
  const content = contentOf(block);
  switch (content.type.name) {
    case 'paragraph': return '텍스트';
    case 'heading': return `제목${content.attrs.level}`;
    case 'bulleted': return '글머리 기호 목록';
    case 'numbered': return '번호 매기기 목록';
    case 'todo': return '할 일 목록';
    case 'toggle': return '토글 목록';
    case 'quote': return '인용';
    case 'callout': return '콜아웃';
    case 'code_block': return '코드';
    case 'equation': return '수학 공식 블록';
    case 'divider': return '구분선';
    case 'image': return '이미지';
    case 'table': return '표';
    case 'toc': return '목차';
    case 'column_list': return '열';
    case 'raw': return String(content.attrs.label || '보존된 블록');
    default: return content.type.name;
  }
}

/** 전환 targets in Notion's order (T-1) without 페이지, 페이지 위치:, 동기화 블록 (Notion server features). */
export const TURN_ENTRIES: MenuEntry[] = [
  { id: 'turn-text', label: '텍스트', icon: 'text', action: { type: 'turn', target: { type: 'paragraph' } } },
  ...([1, 2, 3, 4] as const).map((level): MenuEntry => ({ id: `turn-h${level}`, label: `제목${level}`, icon: `h${level}`, action: { type: 'turn', target: { type: 'heading', level } } })),
  { id: 'turn-bulleted', label: '글머리 기호 목록', icon: 'bulleted', action: { type: 'turn', target: { type: 'bulleted' } } },
  { id: 'turn-numbered', label: '번호 매기기 목록', icon: 'numbered', action: { type: 'turn', target: { type: 'numbered' } } },
  { id: 'turn-todo', label: '할 일 목록', icon: 'todo', action: { type: 'turn', target: { type: 'todo' } } },
  { id: 'turn-toggle', label: '토글 목록', icon: 'toggle', action: { type: 'turn', target: { type: 'toggle' } } },
  { id: 'turn-code', label: '코드', icon: 'code', action: { type: 'turn', target: { type: 'code_block' } } },
  { id: 'turn-quote', label: '인용', icon: 'quote', action: { type: 'turn', target: { type: 'quote' } } },
  { id: 'turn-callout', label: '콜아웃', icon: 'callout', action: { type: 'turn', target: { type: 'callout' } } },
  { id: 'turn-equation', label: '수학 공식 블록', icon: 'equation', action: { type: 'turn', target: { type: 'equation' } } },
  ...([1, 2, 3, 4] as const).map((level): MenuEntry => ({ id: `turn-th${level}`, label: `토글 제목${level}`, icon: `h${level}`, action: { type: 'turn', target: { type: 'heading', level, toggle: true } } })),
  ...[2, 3, 4, 5].map((count): MenuEntry => ({ id: `turn-col${count}`, label: `${count}개의 열`, icon: count === 2 ? 'col2' : count === 3 ? 'col3' : 'col4', action: { type: 'columns', count } })),
];

/** Color names in Notion's order (본문 §3-2). */
export const COLOR_NAMES: readonly (readonly [string | null, string])[] = [
  [null, '기본'], ['gray', '회색'], ['brown', '갈색'], ['orange', '주황색'], ['yellow', '노란색'], ['green', '초록색'], ['blue', '파란색'],
  ['purple', '보라색'], ['pink', '분홍색'], ['red', '빨간색'],
];
/** "빨간색 텍스트", "노란색 배경", "기본 배경". */
export function colorLabel(key: string | null, background: boolean): string {
  return `${COLOR_NAMES.find(([name]) => name === key)?.[1] ?? '기본'} ${background ? '배경' : '텍스트'}`;
}
/** `key` = base color name (null = 기본); the applied value is "red" or "red_bg" (null clears the block color). */
const colorEntry = (key: string | null, background: boolean, prefix = 'color'): MenuEntry => {
  const value = key ? `${key}${background ? '_bg' : ''}` : null;
  return { id: `${prefix}-${key ?? 'default'}${background ? '_bg' : ''}`, label: colorLabel(key, background), swatch: { value, background }, action: { type: 'color', value } };
};

/** 색: 최근 사용 1 (⌘⇧H), 텍스트 색상 10, 배경 색상 10 (본문 §3-2, 검수3 B8). */
export function colorGroups(recent: string | null): MenuGroup[] {
  const groups: MenuGroup[] = [];
  if (recent) groups.push({ label: '최근 사용', entries: [{ ...colorEntry(recent.replace(/_bg$/, ''), recent.endsWith('_bg'), 'recent'), hint: '⌘⇧H' }] });
  groups.push({ label: '텍스트 색상', entries: COLOR_NAMES.map(([key]) => colorEntry(key, false)) });
  groups.push({ label: '배경 색상', entries: COLOR_NAMES.map(([key]) => colorEntry(key, true)) });
  return groups;
}

export const LIST_FORMAT_ENTRIES: MenuEntry[] = [
  { id: 'format-default', label: '기본', action: { type: 'listFormat', format: null } },
  { id: 'format-1', label: '숫자', action: { type: 'listFormat', format: '1' } },
  { id: 'format-a', label: '글자', action: { type: 'listFormat', format: 'a' } },
  { id: 'format-i', label: '로마 숫자', action: { type: 'listFormat', format: 'i' } },
];
/** 글머리 목록 형식 in Notion's order. [측정 2026-12-02 메인 세션 M2], 부록6D D11 */
export const BULLET_FORMAT_ENTRIES: MenuEntry[] = [
  { id: 'bullet-default', label: '기본', action: { type: 'bulletFormat', format: null } },
  { id: 'bullet-disc', label: '속이 찬 원', action: { type: 'bulletFormat', format: 'disc' } },
  { id: 'bullet-circle', label: '속이 빈 원', action: { type: 'bulletFormat', format: 'circle' } },
  { id: 'bullet-square', label: '정사각형', action: { type: 'bulletFormat', format: 'square' } },
];
export const QUOTE_SIZE_ENTRIES: MenuEntry[] = [
  { id: 'quote-default', label: '기본', action: { type: 'quoteSize', size: 'default' } },
  { id: 'quote-large', label: '크게', action: { type: 'quoteSize', size: 'large' } },
];

const TURNABLE = new Set(['paragraph', 'heading', 'bulleted', 'numbered', 'todo', 'toggle', 'quote', 'callout', 'code_block', 'equation']);
// 색 is missing on equation and code (raw b06, 부록6D D12) and on blocks without a color attribute in the file format.
const COLORABLE = new Set(['paragraph', 'heading', 'bulleted', 'numbered', 'todo', 'toggle', 'quote', 'callout', 'toc']);

function refsOf(doc: PMNode, targets: readonly number[]): BlockRef[] {
  return topMost(targets.map(pos => blockAt(doc, pos)).filter((ref): ref is BlockRef => !!ref));
}

/** "N개의 단어, M자" over the block and its children (spaces count: raw lists_menu "D 번호 1" → 3개의 단어, 6자). */
export function wordInfo(blocks: PMNode[]): string {
  let words = 0, chars = 0;
  for (const block of blocks) {
    block.descendants(node => {
      if (!node.isTextblock) return true;
      const text = node.textContent;
      words += text.split(/\s+/).filter(Boolean).length;
      chars += Array.from(text).length;
      return false;
    });
  }
  return `${words}개의 단어, ${chars}자`;
}

/** Items for the block(s) at `targets`, in Notion's order: [전환, 색, extra] | [복제, 삭제] | footer. */
export function blockMenuModel(doc: PMNode, targets: readonly number[]): MenuModel {
  const refs = refsOf(doc, targets);
  const types = refs.map(ref => contentOf(ref.node).type.name);
  const first = refs[0];
  const firstGroup: MenuEntry[] = [];
  if (refs.length && types.every(type => TURNABLE.has(type))) firstGroup.push({ id: 'turn', label: '전환', icon: 'turn', submenu: 'turn' });
  if (refs.length && types.every(type => COLORABLE.has(type))) firstGroup.push({ id: 'color', label: '색', icon: 'color', submenu: 'color' });
  if (refs.length === 1) {
    const type = types[0];
    // 목록 형식 only on the first item of a numbered or bulleted run (부록6D D11, [측정 2026-12-02 메인 세션 M2]).
    const prev = prevSibling(doc, first);
    const runStart = !prev || contentOf(prev.node).type.name !== type;
    if (type === 'numbered' && runStart) firstGroup.push({ id: 'listFormat', label: '목록 형식', icon: 'listFormat', submenu: 'listFormat' });
    if (type === 'bulleted' && runStart) firstGroup.push({ id: 'bulletFormat', label: '목록 형식', icon: 'listFormat', submenu: 'bulletFormat' });
    if (type === 'quote') firstGroup.push({ id: 'quoteSize', label: '인용 크기', icon: 'quoteSize', submenu: 'quoteSize' });
    if (type === 'callout') firstGroup.push({ id: 'editIcon', label: '아이콘 편집', icon: 'editIcon', action: { type: 'editIcon' } }); // H-12
    if (type === 'table') {
      // 부록6D D1-19 order without 데이터베이스로 전환: 너비에 맞추기, 제목 행 (header row), 제목 행 (header column; the Korean UI names both "제목 행").
      const table = contentOf(first.node);
      firstGroup.push(
        { id: 'fitWidth', label: '너비에 맞추기', icon: 'fitWidth', action: { type: 'fitWidth' } },
        { id: 'headerRow', label: '제목 행', icon: 'headerRow', action: { type: 'headerRow' }, toggle: !!table.attrs.headerRow },
        { id: 'headerColumn', label: '제목 행', icon: 'headerColumn', action: { type: 'headerColumn' }, toggle: !!table.attrs.headerColumn },
      );
    }
  }
  const groups: MenuGroup[] = [];
  if (refs.length) {
    groups.push({ label: blockTypeName(first.node), entries: firstGroup });
    groups.push({ entries: [
      { id: 'duplicate', label: '복제', icon: 'duplicate', hint: '⌘D', action: { type: 'duplicate' } },
      { id: 'delete', label: '삭제', icon: 'delete', hint: 'Del', action: { type: 'delete' } },
    ] });
  }
  // No word count on equation and divider (raw b06, 검수4 divider); image, table, raw, columns have no text (inference).
  const counted = refs.length && !types.some(type => ['equation', 'divider', 'image', 'table', 'raw', 'column_list'].includes(type));
  return { title: refs.length ? blockTypeName(first.node) : '', groups, info: counted ? wordInfo(refs.map(ref => ref.node)) : null };
}

/** Entries of a submenu. 목록 형식 shows no check mark on the current value (no svg, no aria-checked). [측정 2026-12-02 메인 세션 M3] */
export function submenuGroups(kind: SubmenuKind, recent: string | null): MenuGroup[] {
  if (kind === 'turn') return [{ entries: TURN_ENTRIES }];
  if (kind === 'color') return colorGroups(recent);
  if (kind === 'listFormat') return [{ label: '목록 형식', entries: LIST_FORMAT_ENTRIES }];
  if (kind === 'bulletFormat') return [{ label: '목록 형식', entries: BULLET_FORMAT_ENTRIES }];
  return [{ label: '인용 크기', entries: QUOTE_SIZE_ENTRIES }];
}

const normalize = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, '');
const ALIASES: Record<string, string> = {
  turn: 'turn into convert 변환', color: 'color colour', duplicate: 'duplicate copy', delete: 'delete remove', listFormat: 'list format', bulletFormat: 'list format bullet',
  quoteSize: 'quote size', editIcon: 'icon emoji', 'turn-text': 'text paragraph', 'turn-code': 'code', 'turn-quote': 'quote', 'turn-callout': 'callout',
  'turn-equation': 'equation math', 'turn-bulleted': 'bullet list', 'turn-numbered': 'numbered list', 'turn-todo': 'todo to-do check', 'turn-toggle': 'toggle',
  fitWidth: 'fit width', headerRow: 'header row', headerColumn: 'header column',
};

/**
 * Search box "작업을 검색하세요": the menu's own actions plus the 전환 targets and colors they open (search results
 * are not in the REA; Notion lists matching actions — inference). One flat list.
 */
export function searchEntries(model: MenuModel, query: string): MenuEntry[] {
  const q = normalize(query);
  if (!q) return model.groups.flatMap(group => group.entries);
  const own = model.groups.flatMap(group => group.entries);
  const pool = [...own];
  if (own.some(entry => entry.submenu === 'turn')) pool.push(...TURN_ENTRIES);
  if (own.some(entry => entry.submenu === 'color')) pool.push(...colorGroups(null).flatMap(group => group.entries));
  return pool.filter(entry => normalize(entry.label).includes(q) || (ALIASES[entry.id] ?? '').includes(q));
}

// ── actions ───────────────────────────────────────────────────────

/** Make the menu's targets the editor selection when commands need a block selection. */
function selectTargets(view: EditorView, targets: readonly number[]) {
  const { state } = view;
  const current = selectedContainers(state).map(ref => ref.pos);
  if (current.length === targets.length && current.every((pos, i) => pos === targets[i])) return;
  view.dispatch(state.tr.setSelection(BlockSelection.create(state.doc, [...targets])));
}

export type MenuEnv = { editIcon?: (pos: number) => void };

/** Run a menu action on the target blocks. Returns false when nothing applied. */
export function runMenuAction(view: EditorView, targets: readonly number[], action: MenuAction, env: MenuEnv = {}): boolean {
  const run = (command: Command) => command(view.state, view.dispatch, view);
  switch (action.type) {
    case 'turn': {
      // Block menu path: the result is block-selected, no caret (T-13). Callout uses the user's defaults (T-6, D-10).
      const target = action.target.type === 'callout' ? { ...action.target, ...calloutDefaults() } : action.target;
      if (!(view.state.selection instanceof TextSelection)) selectTargets(view, targets);
      return run(turnInto(target, { select: 'block' }));
    }
    case 'columns':
      if (!(view.state.selection instanceof TextSelection)) selectTargets(view, targets);
      return run(turnIntoColumns(action.count)); // T-12: caret at the start of column 1
    case 'duplicate':
      if (!(view.state.selection instanceof TextSelection)) selectTargets(view, targets);
      return run(duplicateBlocks); // K-4~K-7: copies block-selected
    case 'delete':
      selectTargets(view, targets);
      return run(deleteSelectedBlocks);
    case 'editIcon':
      env.editIcon?.(targets[0]);
      return !!env.editIcon;
    case 'fitWidth': {
      // Notion: page body 720 → 4 × 176.75 = 707 = body − 13 (부록6D D1-14, raw t_tabletoggles afterFit). The table block
      // spans its column (px 0), so its width stands for the body; nested tables use their own block width (inference).
      // No layout (jsdom, hidden editor) → the measured 720 page (inference).
      const width = (view.nodeDOM(targets[0]) as HTMLElement | null)?.getBoundingClientRect?.().width ?? 0;
      return run((state, dispatch) => { const tr = fitToWidth(state, targets[0], (width > 0 ? width : 720) - 13); if (tr) dispatch?.(tr); return !!tr; });
    }
    case 'headerRow':
    case 'headerColumn': {
      const block = view.state.doc.nodeAt(targets[0]);
      if (!block || contentOf(block).type.name !== 'table') return false;
      const set = action.type === 'headerRow' ? setHeaderRow : setHeaderColumn;
      return run((state, dispatch) => { const tr = set(state, targets[0], !contentOf(block).attrs[action.type]); if (tr) dispatch?.(tr); return !!tr; });
    }
    default: {
      const { state } = view;
      const tr = state.tr;
      for (const ref of refsOf(state.doc, targets)) {
        const content = contentOf(ref.node), type = content.type.name;
        if (action.type === 'color' && COLORABLE.has(type)) tr.setNodeMarkup(ref.pos + 1, undefined, { ...content.attrs, color: action.value });
        // 목록 형식 is stored only on the target (the run's first item); the rest of the run shows it (numbering.ts). [측정 2026-12-02 메인 세션 M3]
        if (action.type === 'listFormat' && type === 'numbered') tr.setNodeMarkup(ref.pos + 1, undefined, { ...content.attrs, format: action.format });
        if (action.type === 'bulletFormat' && type === 'bulleted') tr.setNodeMarkup(ref.pos + 1, undefined, { ...content.attrs, format: action.format });
        if (action.type === 'quoteSize' && type === 'quote') tr.setNodeMarkup(ref.pos + 1, undefined, { ...content.attrs, size: action.size });
      }
      if (!tr.docChanged) return false;
      view.dispatch(tr);
      if (action.type === 'color') {
        if (action.value) rememberColor(action.value); // 최근 사용 (부록6C §2-4)
        // 콜아웃 블록 메뉴 "색" sets the default color of new callouts (D-8); other blocks do not.
        if (refsOf(state.doc, targets).some(ref => contentOf(ref.node).type.name === 'callout')) rememberCalloutColor(action.value);
      }
      return true;
    }
  }
}

// ── opening (⌘/ hook) ─────────────────────────────────────────────

export type MenuAnchor =
  | { kind: 'handle'; rect: Box }
  | { kind: 'block' }
  | { kind: 'button'; rect: Box }
  | { kind: 'point'; x: number; y: number };
export type BlockMenuRequest = { targets: number[]; anchor: MenuAnchor; doc: PMNode };

const openers = new WeakMap<EditorView, (at?: { pos: number; anchor: HTMLElement }) => boolean>();
/** Register the mounted menu host of an editor view; returns the unregister function. */
export function registerBlockMenu(view: EditorView, open: (at?: { pos: number; anchor: HTMLElement }) => boolean) {
  openers.set(view, open);
  return () => { if (openers.get(view) === open) openers.delete(view); };
}
/** NotionHooks.openBlockMenu / keymap ⌘/ (K-8): returns false when no menu host is mounted (the key then passes). */
export function openBlockMenu(view: EditorView, at?: { pos: number; anchor: HTMLElement }): boolean {
  return openers.get(view)?.(at) ?? false;
}

// ── component ─────────────────────────────────────────────────────

type SubState = { kind: SubmenuKind; row: number; active: number };
const STAYS_OPEN = new Set<MenuAction['type']>(['fitWidth', 'headerRow', 'headerColumn']);

function Icon({ name }: { name?: IconKey }) {
  if (!name) return null;
  const Glyph = ICONS[name];
  return <span className="nb-menu-icon" aria-hidden="true"><Glyph size={20} strokeWidth={1.5} /></span>;
}

function Swatch({ value, background }: { value: string | null; background: boolean }) {
  const name = value?.replace(/_bg$/, '');
  const style: CSSProperties = background
    ? { background: name ? `var(--nb-${name}-block-bg)` : 'transparent' }
    : { color: name ? `var(--nb-${name})` : 'var(--nb-text)' };
  return <span className="nb-menu-icon" aria-hidden="true"><span className="nb-color-swatch" style={style}>{background ? '' : 'A'}</span></span>;
}

/** One menu row: icon or color swatch, label, shortcut hint, submenu arrow or switch. Also used by TableMenu.tsx. */
export function Row({ entry, active, onHover, onPick, rowRef }: { entry: MenuEntry<unknown>; active: boolean; onHover: () => void; onPick: () => void; rowRef?: (el: HTMLDivElement | null) => void }) {
  return <div
    ref={rowRef}
    className="nb-menu-item"
    role="option"
    aria-selected={active}
    data-active={active ? '' : undefined}
    onMouseEnter={onHover}
    onMouseDown={event => event.preventDefault()}
    onClick={onPick}
  >
    {entry.swatch ? <Swatch {...entry.swatch} /> : <Icon name={entry.icon} />}
    <span className="nb-menu-text">{entry.label}</span>
    {entry.hint && <span className="nb-menu-hint">{shortcutText(entry.hint)}</span>}
    {entry.submenu && <span className="nb-menu-arrow" aria-hidden="true">›</span>}
    {entry.toggle !== undefined && <span className="nb-switch" role="switch" aria-checked={entry.toggle} aria-label={entry.label} />}
  </div>;
}

function anchorPlacement(bridge: NotionBridge, request: BlockMenuRequest, size: { width: number; height: number }): Placed | null {
  const { anchor } = request;
  const viewport = visibleArea(bridge.overlay()); // x: the visible editor area (sidebar, outline)
  if (anchor.kind === 'handle') return besideHandle(anchor.rect, size, viewport);
  if (anchor.kind === 'button') return rightOf(anchor.rect, size, viewport);
  if (anchor.kind === 'point') return atPoint(anchor.x, anchor.y, size, viewport);
  const rects = request.targets.map(pos => bridge.blockAt(pos)?.dom.getBoundingClientRect()).filter((rect): rect is DOMRect => !!rect);
  if (!rects.length) return null;
  const first = rects[0], last = rects[rects.length - 1];
  return belowBlock(box(first.left, first.top, first.width, last.bottom - first.top), size, viewport);
}

export function BlockMenu({ bridge, request, onClose, env }: {
  bridge: NotionBridge;
  request: BlockMenuRequest;
  onClose: (refocus: boolean) => void;
  env?: MenuEnv;
}) {
  const view = bridge.view!;
  const cardRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowEls = useRef<(HTMLDivElement | null)[]>([]);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const [sub, setSub] = useState<SubState | null>(null);
  const [place, setPlace] = useState<Placed | null>(null);
  const [subPlace, setSubPlace] = useState<Placed | null>(null);
  const acting = useRef(false);
  // The document the menu shows: request.doc, then the result of its own switch / 너비에 맞추기 (the menu stays open).
  const [doc, setDoc] = useState(request.doc);
  const docRef = useRef(request.doc);
  const recent = useMemo(() => recentColors()[0] ?? null, []);
  const model = useMemo(() => blockMenuModel(doc, request.targets), [doc, request]);
  const rows = useMemo(() => searchEntries(model, query), [model, query]);
  const subGroups = sub ? submenuGroups(sub.kind, recent) : [];
  const subRows = subGroups.flatMap(group => group.entries);

  const overlayOrigin = () => { const rect = bridge.overlay()?.getBoundingClientRect(); return { x: rect?.left ?? 0, y: rect?.top ?? 0 }; };

  // Position before paint: needs the card's own size.
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const next = anchorPlacement(bridge, request, { width: card.offsetWidth, height: card.offsetHeight });
    if (next) setPlace(next); else onClose(false);
  }, [bridge, request]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!sub || !subRef.current || !cardRef.current) { setSubPlace(null); return; }
    const row = rowEls.current[sub.row];
    if (!row) return;
    setSubPlace(submenuBeside(toBox(cardRef.current.getBoundingClientRect()), toBox(row.getBoundingClientRect()), { width: subRef.current.offsetWidth, height: subRef.current.offsetHeight }, visibleArea(bridge.overlay())));
  }, [sub?.kind, sub?.row, place]); // eslint-disable-line react-hooks/exhaustive-deps

  // 검수3 B4: the search box has the focus at once (after placement: a hidden card cannot take focus).
  const placed = place !== null;
  useEffect(() => { if (placed) inputRef.current?.focus({ preventScroll: true }); }, [placed]);
  useEffect(() => setActive(query ? 0 : -1), [query]);

  // Outside press closes (the block stays selected, 검수3); any document change made elsewhere closes too.
  useEffect(() => {
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (cardRef.current?.contains(target) || subRef.current?.contains(target)) return;
      onClose(false);
    };
    // Esc also closes when the focus left the search box (e.g. a click on the card's padding).
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !cardRef.current?.contains(document.activeElement)) { event.preventDefault(); event.stopPropagation(); onClose(true); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    const stop = bridge.subscribe(event => { if (event === 'update' && !acting.current && bridge.view?.state.doc !== docRef.current) onClose(false); });
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey, true); stop(); };
  }, [bridge, request, onClose]);

  const pick = (entry: MenuEntry, row: number) => {
    if (entry.submenu) { setSub({ kind: entry.submenu, row, active: 0 }); return; }
    if (!entry.action) return;
    if (STAYS_OPEN.has(entry.action.type)) {
      // Table 제목 행 switches and 너비에 맞추기 leave the menu open (raw t_tabletoggles menuAfterToggle, menuAfterFit).
      acting.current = true;
      runMenuAction(view, request.targets, entry.action, env);
      acting.current = false;
      docRef.current = view.state.doc;
      setDoc(view.state.doc);
      return;
    }
    acting.current = true;
    const editIcon = entry.action.type === 'editIcon';
    if (editIcon) onClose(false); // the icon picker takes the focus
    runMenuAction(view, request.targets, entry.action, env);
    if (!editIcon) onClose(true);
  };
  const openSub = (row: number, viaKeyboard: boolean) => {
    const entry = rows[row];
    if (entry?.submenu) setSub({ kind: entry.submenu, row, active: viaKeyboard ? 0 : -1 });
    else setSub(null);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const key = event.key;
    if (event.nativeEvent.isComposing) return;
    if (key === 'Escape') { event.preventDefault(); if (sub) setSub(null); else onClose(true); return; } // closes at once (§7)
    if (sub) {
      if (key === 'ArrowDown' || key === 'ArrowUp') { event.preventDefault(); const n = subRows.length; setSub({ ...sub, active: (sub.active + (key === 'ArrowDown' ? 1 : -1) + n) % n }); return; }
      if (key === 'ArrowLeft') { event.preventDefault(); setSub(null); return; }
      if (key === 'Enter') { event.preventDefault(); const entry = subRows[sub.active]; if (entry) pick(entry, sub.row); return; }
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      const n = rows.length;
      if (n) setActive(current => (current < 0 ? (key === 'ArrowDown' ? 0 : n - 1) : (current + (key === 'ArrowDown' ? 1 : -1) + n) % n));
      return;
    }
    if (key === 'ArrowRight' && active >= 0 && rows[active]?.submenu) { event.preventDefault(); openSub(active, true); return; }
    if (key === 'Enter') { event.preventDefault(); const entry = rows[active]; if (entry) pick(entry, active); }
  };

  const origin = overlayOrigin();
  const cardStyle: CSSProperties = place ? { left: place.left - origin.x, top: place.top - origin.y } : { left: 0, top: 0, visibility: 'hidden' };
  // Groups as shown: the model's groups, or one flat result list while searching.
  const shown: MenuGroup[] = query ? [{ entries: rows }] : model.groups;
  let index = 0;
  return <>
    <div ref={cardRef} className="nb-block-menu" role="dialog" aria-label="블록 메뉴" data-placement={place?.placement === 'top-start' || place?.placement === 'point-top' ? 'top-start' : 'bottom-start'} style={cardStyle} onKeyDown={onKeyDown}>
      <div className="nb-menu-search">
        <div className="nb-menu-search-box">
          <input ref={inputRef} value={query} placeholder="작업을 검색하세요" aria-label="작업을 검색하세요" onChange={event => { setQuery(event.target.value); setSub(null); }} />
        </div>
      </div>
      <div className="nb-menu-scroll" role="listbox">
        {shown.map((group, g) => <div key={g}>
          {g > 0 && <div className="nb-menu-sep" />}
          <div className="nb-menu-group">
            {group.label && !query && <div className="nb-menu-label">{group.label}</div>}
            {group.entries.map(entry => {
              const row = index++;
              return <Row
                key={entry.id}
                entry={entry}
                active={row === active || sub?.row === row}
                rowRef={el => { rowEls.current[row] = el; }}
                onHover={() => { setActive(row); openSub(row, false); }}
                onPick={() => pick(entry, row)}
              />;
            })}
            {query && !group.entries.length && <div className="nb-menu-empty">결과 없음</div>}
          </div>
        </div>)}
      </div>
      {model.info && !query && <><div className="nb-menu-sep" /><div className="nb-menu-info">{model.info}</div></>}
    </div>
    {sub && <div
      ref={subRef}
      className="nb-submenu"
      role="listbox"
      data-placement={subPlace?.placement === 'left' ? 'left' : 'right'}
      style={subPlace ? { left: subPlace.left - origin.x, top: subPlace.top - origin.y } : { left: 0, top: 0, visibility: 'hidden' }}
      onMouseDown={event => event.preventDefault()}
    >
      <div className="nb-menu-scroll">
        {(() => {
          let subIndex = 0;
          return subGroups.map((group, g) => <div key={g}>
            {g > 0 && <div className="nb-menu-sep" />}
            <div className="nb-menu-group">
              {group.label && <div className="nb-menu-label">{group.label}</div>}
              {group.entries.map(entry => {
                const row = subIndex++;
                return <Row key={entry.id} entry={entry} active={row === sub.active} onHover={() => setSub(current => (current ? { ...current, active: row } : current))} onPick={() => pick(entry, sub.row)} />;
              })}
            </div>
          </div>);
        })()}
      </div>
    </div>}
  </>;
}

/** Targets of a menu opened from the editor: the selected blocks, else the caret / range blocks (K-8). */
export function menuTargets(view: EditorView): number[] {
  return topMost(targetContainers(view.state)).map(ref => ref.pos);
}
