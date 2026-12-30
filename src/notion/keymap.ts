import { chainCommands } from '@milkdown/kit/prose/commands';
import { redo, undo } from '@milkdown/kit/prose/history';
import { undoInputRule } from '@milkdown/kit/prose/inputrules';
import { keydownHandler } from '@milkdown/kit/prose/keymap';
import type { Schema } from '@milkdown/kit/prose/model';
import { Plugin, type Command } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { isWindows } from '../platform';
import { toggleAllToggles, toggleBlockState } from './commands/blockState';
import { duplicateBlocks } from './commands/duplicate';
import { indent, outdent } from './commands/indent';
import { backspace, deleteForward } from './commands/join';
import { toggleBold, toggleInlineCode, toggleItalic, toggleStrike, toggleUnderline } from './commands/marks';
import { moveBlockDown, moveBlockUp } from './commands/move';
import { BlockSelection, extendBlockSelection, moveBlockSelection, NoCaretSelection, selectAll, selectAllKey, selectAllState, selectBlock } from './commands/selection';
import { softBreak, splitBlock } from './commands/split';
import { cellArrow } from './commands/table';
import { turnIntoForShortcut } from './commands/turnInto';
import { notionSchema } from './schema';

// Every editing key of the Notion-style editor. REA §4-3, §4-4, 추가측정 §3-1~§3-6, 부록6C §3, 부록6D.
// Put this plugin before any base keymap; keys it does not handle fall through.

export type NotionKeymapHooks = {
  /** ⌘K: open the link popover for the selection (owned by the UI). Return false to let the key through. */
  openLinkPopover?: (view: EditorView) => boolean | void;
  /** ⌘/: open the block menu for `targetContainers(view.state)`. K-8 */
  openBlockMenu?: (view: EditorView) => boolean | void;
};

const isMac = typeof navigator !== 'undefined' && /Mac|iP(?:hone|[oa]d)/.test(navigator.platform);

function hook(fn: ((view: EditorView) => boolean | void) | undefined): Command {
  return (_state, _dispatch, view) => !!fn && !!view && fn(view) !== false;
}

export function notionKeymap(schema: Schema = notionSchema, hooks: NotionKeymapHooks = {}): Plugin {
  void schema; // commands read node types from the editor state's schema
  const bindings: Record<string, Command> = {
    Enter: splitBlock,
    'Shift-Enter': softBreak,
    Backspace: backspace,
    Delete: deleteForward,
    Tab: indent,
    'Shift-Tab': outdent,
    Escape: selectBlock,
    'Mod-a': selectAll,
    'Shift-ArrowUp': extendBlockSelection(-1),
    'Shift-ArrowDown': extendBlockSelection(1),
    ArrowUp: chainCommands(moveBlockSelection(-1), cellArrow(-1)),
    ArrowDown: chainCommands(moveBlockSelection(1), cellArrow(1)),
    'Mod-d': duplicateBlocks,
    'Mod-Shift-ArrowUp': moveBlockUp,
    'Mod-Shift-ArrowDown': moveBlockDown,
    'Mod-Enter': toggleBlockState,
    'Mod-b': toggleBold,
    'Mod-i': toggleItalic,
    'Mod-u': toggleUnderline,
    'Mod-Shift-s': toggleStrike,
    'Mod-Shift-x': toggleStrike,
    'Mod-e': toggleInlineCode,
    'Mod-k': hook(hooks.openLinkPopover),
    'Mod-/': hook(hooks.openBlockMenu),
    'Mod-z': chainCommands(undoInputRule, undo), // right after a Markdown shortcut ⌘Z gives the typed symbol back. L-14
    // Always consumed: otherwise prosemirror-keymap retries Shift+⌘Z as ⌘Z and undoes when there is nothing to redo.
    'Mod-Shift-z': (state, dispatch) => { redo(state, dispatch); return true; },
  };
  // The Mac app reserves ⌘⌥T for the document outline.
  if (!isWindows()) bindings['Meta-Alt-Shift-t'] = toggleAllToggles;
  if (!isMac) bindings['Ctrl-Alt-t'] = toggleAllToggles;
  // ⌘⌥0~8 turn the block into another kind; ⌘⌥9 (new page) is intentionally not mapped. K-1, K-3
  for (let digit = 0; digit <= 8; digit++) bindings[`Mod-Alt-${digit}`] = turnIntoForShortcut(digit);
  const handleKeyDown = keydownHandler(bindings);
  // No caret (block equation turn, T-10/T-14): ⌘Z, ⇧⌘Z and ⌘A act; other ⌘ shortcuts, arrows, page keys and modifiers go on
  // to ProseMirror, the app and the browser (an arrow brings a caret back); every other key does nothing.
  const noCaretKeyDown = keydownHandler({ 'Mod-z': bindings['Mod-z'], 'Mod-Shift-z': bindings['Mod-Shift-z'], 'Mod-a': selectAll });
  const noCaretKey = (view: EditorView, event: KeyboardEvent) => {
    if (noCaretKeyDown(view, event)) return true;
    if (event.metaKey || (event.ctrlKey && !isMac)) return false;
    return !/^(?:Arrow\w+|Page\w+|Home|End|Shift|Meta|Control|Alt|CapsLock|Process|Dead)$/.test(event.key);
  };
  // With whole blocks selected, typed characters do nothing (Notion behavior unmeasured, KX79; nothing is lost). Same without a caret.
  const blockSelected = (view: EditorView) => view.state.selection instanceof BlockSelection || view.state.selection instanceof NoCaretSelection;
  return new Plugin({
    key: selectAllKey,
    state: selectAllState,
    props: {
      handleKeyDown: (view, event) => (view.state.selection instanceof NoCaretSelection ? noCaretKey(view, event) : handleKeyDown(view, event)),
      handleKeyPress: blockSelected,
      handleTextInput: blockSelected,
    },
  });
}
