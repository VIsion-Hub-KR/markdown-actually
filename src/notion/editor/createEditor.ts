import { selectTextblockEnd, selectTextblockStart } from '@milkdown/kit/prose/commands';
import { history, redo } from '@milkdown/kit/prose/history';
import { keymap } from '@milkdown/kit/prose/keymap';
import { EditorState, Selection, type Command, type Plugin } from '@milkdown/kit/prose/state';
import { EditorView } from '@milkdown/kit/prose/view';
import { backspace, deleteForward } from '../commands/join';
import { notionKeymap } from '../keymap';
import { parseNotionMarkdown, serializeNotionMarkdown } from '../markdown';
import { notionSchema } from '../schema';
import { mentionMenuPlugin } from '../ui/mention/plugin';
import { slashMenuPlugin } from '../ui/slash/plugin';
import { assignBlockIds, blockAttrsPlugin, blockIdPlugin } from './blockAttrs';
import { createBridge, type NotionBridge } from './bridge';
import { notionClipboardPlugin } from './clipboardPlugin';
import type { NotionHooks } from './hooks';
import { notionInputRules, undoShortcut } from './inputRules';
import { nodeViewsPlugin } from './nodeViews';
import { numberingPlugin } from './numbering';
import { placeholderPlugin } from './placeholder';
import { tableRangePlugin } from './tableRange';
import { tableStylePlugin } from './tableStyle';

export type NotionTheme = 'light' | 'dark';

export interface NotionEditorOptions {
  /** Element that becomes the editable `.ProseMirror.nb-doc` root. Put it inside `.nb-editor` next to `.nb-overlay`. */
  mount: HTMLElement;
  /** Notion Markdown v2 (v1 / CommonMark read too). BOM and CRLF should already be removed. */
  source: string;
  editable?: boolean;
  /** Sets `data-theme` on the enclosing `.nb-editor` (or on `mount` when there is none). */
  theme?: NotionTheme;
  hooks?: NotionHooks;
  /** Called with the serialized document after changes. */
  onChange?: (markdown: string) => void;
  /** Debounce for onChange in ms (0 = after every change). */
  changeDelay?: number;
  /** Extra plugins after the built-in ones (e.g. headingAnchorsPlugin of the app reader). */
  plugins?: Plugin[];
}

export interface NotionEditorInstance {
  view: EditorView;
  bridge: NotionBridge;
  /** Current document as Notion Markdown v2 (ends with "\n"). */
  getMarkdown(): string;
  setEditable(editable: boolean): void;
  setTheme(theme: NotionTheme): void;
  /** Deliver a pending debounced onChange now. */
  flush(): void;
  destroy(): void;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iP(?:hone|[oa]d)/.test(navigator.platform);
const rangeOnly = (command: Command): Command => (state, dispatch, view) => !state.selection.empty && command(state, dispatch, view);

/** Keys notionKeymap leaves free. A caret with ⌥/⌘ Backspace keeps the browser's word/line deletion. */
function fallbackKeymap() {
  const keys: Record<string, Command> = {
    'Shift-Backspace': backspace,
    'Mod-Backspace': rangeOnly(backspace),
    'Alt-Backspace': rangeOnly(backspace),
    'Mod-Delete': rangeOnly(deleteForward),
    'Alt-Delete': rangeOnly(deleteForward),
    'Mod-y': redo,
  };
  if (isMac) Object.assign(keys, { 'Ctrl-h': backspace, 'Ctrl-d': deleteForward, 'Ctrl-a': selectTextblockStart, 'Ctrl-e': selectTextblockEnd });
  return keymap(keys);
}

export function createNotionEditor(options: NotionEditorOptions): NotionEditorInstance {
  const { mount, hooks = {}, onChange, changeDelay = 0 } = options;
  let editable = options.editable ?? true;
  const { bridge, plugin: bridgePlugin } = createBridge();
  const frame = (mount.closest('.nb-editor') as HTMLElement | null) ?? mount;
  const setTheme = (theme: NotionTheme) => frame.setAttribute('data-theme', theme);
  if (options.theme || !frame.hasAttribute('data-theme')) setTheme(options.theme ?? 'light');
  if (frame === mount) mount.classList.add('nb-editor');

  const doc = parseNotionMarkdown(options.source, notionSchema);
  let state = EditorState.create({
    doc,
    // A leading atom (the frontmatter property table) would otherwise open as a selected block.
    selection: Selection.findFrom(doc.resolve(0), 1, true) ?? Selection.atStart(doc),
    plugins: [
      notionClipboardPlugin(),
      notionInputRules(),
      keymap({ 'Mod-z': undoShortcut }), // before keymap.ts: its undoInputRule leaves the caret after the text (L-14)
      tableRangePlugin(), // cell range (부록6D D1-15): its Esc / Backspace / Delete / ⌘C come before keymap.ts
      notionKeymap(notionSchema, hooks),
      fallbackKeymap(),
      history(),
      numberingPlugin(),
      tableStylePlugin(), // column widths, row/column colors on cells (부록6D D1-09, D1-17)
      placeholderPlugin(() => editable),
      slashMenuPlugin(), // after placeholderPlugin: the `+` guide text wins over the normal one (W5)
      mentionMenuPlugin(), // `@` menu (W16)
      blockAttrsPlugin(),
      blockIdPlugin(),
      nodeViewsPlugin(hooks),
      bridgePlugin,
      ...(options.plugins ?? []),
    ],
  });
  const ids = assignBlockIds(state.tr);
  if (ids.docChanged) state = state.apply(ids.setMeta('addToHistory', false));

  let timer: ReturnType<typeof setTimeout> | undefined, pending = false;
  const getMarkdown = () => serializeNotionMarkdown(view.state.doc);
  const emit = () => { pending = false; clearTimeout(timer); onChange?.(getMarkdown()); };
  const schedule = () => {
    if (!onChange) return;
    if (changeDelay <= 0) { emit(); return; }
    pending = true;
    clearTimeout(timer);
    timer = setTimeout(emit, changeDelay);
  };

  const view: EditorView = new EditorView({ mount }, {
    state,
    editable: () => editable,
    attributes: () => ({ class: 'nb-doc', role: 'textbox', 'aria-multiline': 'true', 'aria-label': '문서 시각 편집', 'aria-readonly': String(!editable), translate: 'no' }),
    dispatchTransaction(tr) {
      const previous = view.state.doc;
      view.updateState(view.state.apply(tr));
      if (view.state.doc !== previous) schedule();
    },
  });

  return {
    view,
    bridge,
    getMarkdown,
    setEditable(next) { editable = next; view.setProps({}); },
    setTheme,
    flush() { if (pending) emit(); },
    destroy() {
      if (pending) emit();
      clearTimeout(timer);
      view.destroy();
    },
  };
}
