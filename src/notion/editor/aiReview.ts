import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { Plugin } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { diffArrays, diffChars } from 'diff';
import { parseNotionMarkdown } from '../markdown';
import { editorText } from '../../markdown/document';

type Block = { text: string; from: number };

// Compare rendered text (including nested list items and table cells), not Markdown delimiters.
// A non-text inline atom occupies one ProseMirror position.
function blocks(doc: PMNode): Block[] {
  const result: Block[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, '', '\uFFFC');
    if (text) result.push({ text, from: pos + 1 });
    return false;
  });
  return result;
}

// If Myers reaches its edit budget, match equal blocks in order. Consume each
// occurrence once so adding a duplicate still produces a highlight.
function largeBlockChanges(old: Block[], current: Block[]) {
  const positions = new Map<string, number[]>();
  for (let i = old.length - 1; i >= 0; i--) {
    const key = old[i].text;
    if (!positions.has(key)) positions.set(key, []);
    positions.get(key)!.push(i);
  }
  const changes: { value: Block[]; removed?: boolean; added?: boolean }[] = [];
  let left = 0, right = 0;
  function gap(i: number, j: number) {
    if (right < j) {
      if (left < i) changes.push({ removed: true, value: old.slice(left, i) });
      changes.push({ added: true, value: current.slice(right, j) });
    }
    left = i + 1;
    right = j + 1;
  }
  current.forEach(({ text }, j) => {
    const matches = positions.get(text);
    while (matches?.length) {
      const i = matches.pop()!;
      if (i >= left) { gap(i, j); break; }
    }
  });
  gap(old.length, current.length);
  return changes;
}

export function reviewRanges(before: PMNode, after: PMNode) {
  const old = blocks(before), current = blocks(after);
  const ranges: Decoration[] = [];
  const add = (from: number, text: string) => {
    if (text.trim()) ranges.push(Decoration.inline(from, from + text.length, { class: 'ai-change' }));
  };
  function compare(previous: string | undefined, { text, from }: Block) {
    if (!previous) return add(from, text);
    // Compare code points, then advance by UTF-16 length for ProseMirror.
    const parts = diffChars(previous, text, { maxEditLength: 512 });
    if (parts) {
      for (const part of parts) {
        if (part.removed) continue;
        if (part.added) add(from, part.value);
        from += part.value.length;
      }
      return;
    }
    // Even a complete rewrite can share a heading or trailing sentence.
    const a = Array.from(previous), b = Array.from(text);
    let start = 0, end = 0;
    const limit = Math.min(a.length, b.length);
    while (start < limit && a[start] === b[start]) start++;
    while (start + end < limit && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
    add(from + b.slice(0, start).join('').length, b.slice(start, b.length - end).join(''));
  }
  const maxEditLength = 2500;
  const changes = Math.abs(old.length - current.length) > maxEditLength
    ? largeBlockChanges(old, current)
    : diffArrays(old, current, { comparator: (a, b) => a.text === b.text, maxEditLength })
      ?? largeBlockChanges(old, current);
  let removed: Block[] = [];
  for (const change of changes) {
    if (change.removed) { removed = change.value; continue; }
    if (change.added) change.value.forEach((block, i) => compare(removed[i]?.text, block));
    removed = [];
  }
  return ranges;
}

// Decorations never enter the document, clipboard or undo history. Map, don't
// recompute, while typing: a reviewer's new text isn't a second AI proposal.
export function aiReviewPlugin(base: string) {
  return new Plugin<DecorationSet>({
    state: {
      init: (_, state) => DecorationSet.create(state.doc, reviewRanges(parseNotionMarkdown(editorText(base)), state.doc)),
      apply: (tr, set) => tr.docChanged ? set.map(tr.mapping, tr.doc) : set,
    },
    props: { decorations(state) { return this.getState(state); } },
  });
}
