import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { Plugin } from '@milkdown/kit/prose/state';
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view';
import { diffArrays, diffWordsWithSpace } from 'diff';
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

export function reviewRanges(before: PMNode, after: PMNode) {
  const old = blocks(before), current = blocks(after);
  const ranges: Decoration[] = [];
  const add = (from: number, text: string) => {
    if (text.trim()) ranges.push(Decoration.inline(from, from + text.length, { class: 'ai-change' }));
  };
  // Anchor on identical blocks first; limit quadratic work for large rewrites.
  const changes = diffArrays(old, current, { comparator: (a, b) => a.text === b.text, maxEditLength: 2500 });
  if (!changes) {
    for (const block of current) add(block.from, block.text);
    return ranges;
  }
  let removed: Block[] = [];
  for (const change of changes) {
    if (change.removed) { removed = change.value; continue; }
    if (change.added) {
      change.value.forEach(({ text, from }, index) => {
        const previous = removed[index]?.text;
        const words = previous && text.length + previous.length < 32000
          ? diffWordsWithSpace(previous, text, { maxEditLength: 512 }) : null;
        if (!words) { add(from, text); return; }
        for (const part of words) {
          if (part.removed) continue;
          if (part.added) add(from, part.value);
          from += part.value.length;
        }
      });
    }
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
