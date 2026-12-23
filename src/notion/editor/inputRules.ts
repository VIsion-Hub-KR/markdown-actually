import { InputRule, inputRules } from '@milkdown/kit/prose/inputrules';
import type { MarkType, Node as PMNode } from '@milkdown/kit/prose/model';
import { EditorState, TextSelection, type Command, type Plugin, type Transaction } from '@milkdown/kit/prose/state';
import type { Step } from '@milkdown/kit/prose/transform';
import { turnInto, type TurnTarget } from '../commands/turnInto';
import { createBlock, isBlock } from '../schema';

// Markdown shortcuts. REA 본문 §4-1·§4-2, 추가측정 MD18 (§3-1 C-16, §3-2 Q-11), 검수3 M14·M15·M17, t5d_inline_ascii.json.
// - Block shortcuts fire only at the block start (offset 0). Typed in the middle they stay text (M17).
// - At offset 0 of a block with text: lists, to-dos, toggles, callout lines and toggle children change kind in place
//   (depth and children kept, C-16); a quote keeps itself and moves its text into a new first child (Q-11);
//   a heading takes `# `–`#### ` (another level) and `> ` (toggle heading, M16), and keeps the rest as text (`1. ` in 제목3, MD18).
// - Kind changes reuse the turn-into rules (children, absorption): commands/turnInto.ts.
// - ⌘Z right after a shortcut gives the typed symbol back with the caret after it: undoShortcut (L-14).

type Shortcut = { target: TurnTarget; format?: 'a' | 'i' };

/** Shortcut text (without the final space) → block kind. */
function shortcutOf(text: string): Shortcut | null {
  const heading = /^(#{1,4})$/.exec(text);
  if (heading) return { target: { type: 'heading', level: heading[1].length as 1 | 2 | 3 | 4 } };
  if (/^[-*+]$/.test(text)) return { target: { type: 'bulleted' } };
  if (text === '1.') return { target: { type: 'numbered' } };
  if (text === 'a.' || text === 'i.') return { target: { type: 'numbered' }, format: text[0] as 'a' | 'i' }; // A3M09·A3M10 <ol type="a|i">
  if (text === '[]') return { target: { type: 'todo' } };
  if (text === '>') return { target: { type: 'toggle' } }; // toggle, not quote; starts open (L-18)
  if (text === '"') return { target: { type: 'quote' } };
  return null;
}

/** Kinds whose text start accepts shortcuts in place. Code and equation never see rules (code nodes). */
const IN_PLACE = new Set(['paragraph', 'bulleted', 'numbered', 'todo', 'toggle', 'quote']);
/** Shortcut kinds that a quote with text turns into a first child (Q-11 measured `- `·`[] `·`# `·`1. `; toggle and 제목2~4 추론). */
const QUOTE_CHILD = new Set(['bulleted', 'numbered', 'todo', 'heading', 'toggle']);

/** Container around the textblock at `$pos` and its position. */
function containerAt(doc: PMNode, pos: number): { block: PMNode; blockPos: number; content: PMNode } | null {
  const $pos = doc.resolve(pos);
  if ($pos.depth < 2 || !isBlock($pos.node($pos.depth - 1))) return null;
  return { block: $pos.node($pos.depth - 1), blockPos: $pos.before($pos.depth - 1), content: $pos.parent };
}

/** Run `command` on the document of `tr` and append its steps and selection to `tr`. */
function runAfter(tr: Transaction, command: Command): boolean {
  const temp = EditorState.create({ doc: tr.doc, selection: tr.selection });
  let result: Transaction | null = null;
  if (!command(temp, next => { result = next; }) || !result) return false;
  const done: Transaction = result;
  for (const step of done.steps) tr.step(step);
  tr.setSelection(done.selection.getBookmark().resolve(tr.doc));
  return true;
}

function sameKind(content: PMNode, shortcut: Shortcut): boolean {
  const { target } = shortcut;
  if (content.type.name !== target.type) return false;
  if (target.type === 'numbered') return (content.attrs.format ?? null) === (shortcut.format ?? null);
  return true;
}

/** Q-11: the quote stays; its text moves into a new block put first among the quote's children. Caret at its start. */
function quoteToChild(tr: Transaction, blockPos: number, shortcut: Shortcut): Transaction {
  const { schema } = tr.doc.type;
  const quote = tr.doc.nodeAt(blockPos + 1)!;
  const { target } = shortcut;
  const attrs = target.type === 'heading' ? { level: target.level } : target.type === 'toggle' ? { open: true } : target.type === 'numbered' ? { format: shortcut.format ?? null } : null;
  const child = createBlock(schema.nodes[target.type].create(attrs, quote.content));
  tr.delete(blockPos + 2, blockPos + 2 + quote.content.size);
  const block = tr.doc.nodeAt(blockPos)!;
  const childrenPos = blockPos + 1 + block.firstChild!.nodeSize;
  if (block.childCount > 1) tr.insert(childrenPos + 1, child);
  else tr.insert(childrenPos, schema.nodes.children.create(null, child));
  return tr.setSelection(TextSelection.create(tr.doc, childrenPos + 3)).scrollIntoView();
}

function blockShortcut(state: EditorState, match: RegExpMatchArray, start: number, end: number): Transaction | null {
  const shortcut = shortcutOf(match[1]);
  const at = containerAt(state.doc, start);
  if (!shortcut || !at) return null;
  const { content, blockPos } = at;
  const kind = content.type.name;
  const hasText = content.content.size > end - start;
  if (kind === 'heading') {
    // Another `#` count changes only the level; a toggle heading keeps its children and open state. The same level stays text.
    if (shortcut.target.type === 'heading') {
      const { level } = shortcut.target;
      return level === content.attrs.level ? null : state.tr.delete(start, end).setNodeAttribute(blockPos + 1, 'level', level).scrollIntoView();
    }
    // `> `: toggle heading of the same level (absorbs following blocks, T-9). MD18: `1. ` stays text.
    if (shortcut.target.type !== 'toggle' || content.attrs.toggle) return null;
    shortcut.target = { type: 'heading', level: content.attrs.level, toggle: true };
  } else if (!IN_PLACE.has(kind) || sameKind(content, shortcut)) return null;
  const tr = state.tr.delete(start, end);
  if (kind === 'quote' && (hasText || at.block.childCount > 1) && QUOTE_CHILD.has(shortcut.target.type)) return quoteToChild(tr, blockPos, shortcut);
  if (!runAfter(tr, turnInto(shortcut.target, { select: 'keep' }))) return null;
  const converted = shortcut.format ? containerAt(tr.doc, tr.selection.from) : null; // caret stays in the block ('keep')
  if (converted) tr.setNodeAttribute(converted.blockPos + 1, 'format', shortcut.format);
  return tr.scrollIntoView();
}

/** ``` at the block start: code block (Plain Text, saved ```txt). The next space is the first code character. M14, 부록6D D2-02 */
function codeShortcut(state: EditorState, _match: RegExpMatchArray, start: number, end: number): Transaction | null {
  const at = containerAt(state.doc, start);
  if (!at || !IN_PLACE.has(at.content.type.name)) return null;
  const tr = state.tr.delete(start, end);
  return runAfter(tr, turnInto({ type: 'code_block', language: 'txt' }, { select: 'keep' })) ? tr.scrollIntoView() : null;
}

/** `---` (after `--` became `—`) in an otherwise empty block: divider, caret in a new empty text block below. M15 */
function dividerShortcut(state: EditorState, _match: RegExpMatchArray, start: number, end: number): Transaction | null {
  const at = containerAt(state.doc, start);
  if (!at || !IN_PLACE.has(at.content.type.name) || at.content.content.size !== end - start) return null;
  const { schema } = state;
  const { blockPos, block } = at;
  const tr = state.tr.delete(start, end).setNodeMarkup(blockPos + 1, schema.nodes.divider, { color: null });
  const kids = block.childCount > 1 ? block.child(1) : null;
  const dividerEnd = blockPos + 1 + tr.doc.nodeAt(blockPos + 1)!.nodeSize;
  if (kids) tr.delete(dividerEnd, dividerEnd + kids.nodeSize); // divider has no children: they follow as siblings (T-3)
  const after = blockPos + tr.doc.nodeAt(blockPos)!.nodeSize;
  tr.insert(after, kids ? [createBlock(schema.nodes.paragraph.create()), ...childList(kids)] : createBlock(schema.nodes.paragraph.create()));
  return tr.setSelection(TextSelection.create(tr.doc, after + 2)).scrollIntoView();
}

const childList = (children: PMNode) => { const out: PMNode[] = []; children.forEach(child => out.push(child)); return out; };

/** `**a**`, `*a*`, `~a~`, `` `a` `` → mark. Match groups: 1 = text before the opening marker, 2 = inner text. */
function markRule(pattern: RegExp, markName: string, size: number): InputRule {
  return new InputRule(pattern, (state, match, start, end) => {
    const type: MarkType | undefined = state.schema.marks[markName];
    if (!type) return null;
    const open = start + match[1].length, inner = open + size, close = end - (size - 1);
    const tr = state.tr;
    if (close < end) tr.delete(close, end);
    tr.addMark(inner, close, type.create()).delete(open, inner);
    return tr.removeStoredMark(type); // typing after the closing marker is plain again
  }, { inCodeMark: false });
}

// Inner text may not start or end with a space (추론: keeps `2 * 3 * 4` as text).
const inner = (c: string) => `([^${c}\\s](?:[^${c}]*[^${c}\\s])?)`;

export function notionInputRules(): Plugin {
  return inputRules({
    rules: [
      new InputRule(/^(#{1,4}|[-*+]|1\.|a\.|i\.|\[\]|>|") $/, blockShortcut),
      new InputRule(/^```$/, codeShortcut),
      new InputRule(/^(?:—|--)-$/, dividerShortcut),
      new InputRule(/--$/, '—', { inCodeMark: false }), // 자동 고침 `--` → `—` (M15: the second `-` of `---` shows `—`)
      new InputRule(/\.\.\.$/, '…', { inCodeMark: false }), // 자동 고침 `...` → `…` (REA 본문 §4-3, 관찰); ⌘Z gives `...` back like `--`
      markRule(new RegExp(`(^|[^*])\\*\\*${inner('*')}\\*\\*$`), 'bold', 2),
      markRule(new RegExp(`(^|[^*])\\*${inner('*')}\\*$`), 'italic', 1),
      // `~a~` (one tilde) is strikethrough; `~~a~~` stays text. t5d_inline_ascii.json
      markRule(new RegExp(`(^|[^~])~${inner('~')}~$`), 'strike', 1),
      markRule(/(^|[^`])`([^`]+)`$/, 'code', 1),
      // `$$tex$$` → inline equation; a single `$y^2$` stays text. t5c_inline_methods.json, t5d
      new InputRule(/(^|[^$])\$\$([^$￼]+)\$\$$/, (state, match, start, end) => {
        const type = state.schema.nodes.equation_inline;
        return type ? state.tr.replaceWith(start + match[1].length, end, type.create({ tex: match[2] })) : null;
      }, { inCodeMark: false }),
    ],
  });
}

type Undoable = { transform: Transaction; from: number; to: number; text: string };

/**
 * ⌘Z right after a shortcut: the typed symbols come back as text and the caret sits after them (L-14, KX24).
 * Like prosemirror undoInputRule, which leaves the caret wherever the conversion's mapping put it.
 */
export const undoShortcut: Command = (state, dispatch) => {
  const plugin = state.plugins.find(candidate => (candidate.spec as { isInputRules?: boolean }).isInputRules);
  const undoable = plugin?.getState(state) as Undoable | null | undefined;
  if (!undoable) return false;
  if (dispatch) {
    const tr = state.tr, done = undoable.transform;
    for (let i = done.steps.length - 1; i >= 0; i--) tr.step((done.steps[i] as Step).invert(done.docs[i]));
    tr.replaceWith(undoable.from, undoable.to, state.schema.text(undoable.text, tr.doc.resolve(undoable.from).marks()));
    dispatch(tr.setSelection(TextSelection.create(tr.doc, undoable.from + undoable.text.length)).scrollIntoView());
  }
  return true;
};
