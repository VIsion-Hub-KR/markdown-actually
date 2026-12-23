import { useEffect, useRef, useState } from 'react';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { setTextColor } from '../commands/marks';
import type { NotionBridge } from '../editor/bridge';
import type { NotionHooks } from '../editor/hooks';
import { DatePopover, type DateRequest } from './DatePopover';
import { EmojiMenu } from './EmojiMenu';
import { EquationPopover, type EquationRequest } from './EquationPopover';
import { IconPicker, type IconRequest } from './IconPicker';
import { clearFormatting, inlineEquationTr, linkTarget, type Box } from './inline';
import { boxOf, isMac, modKey, rangeBox } from './inlineKit';
import { LinkPopover, LinkPreview, useLinkPreview, type LinkRequest } from './LinkPopover';
import { MentionMenu } from './MentionMenu';
import { recentColors } from './prefs';
import { SelectionToolbar, type ToolbarActions } from './SelectionToolbar';
import './inlineMenus.css';

// Selection toolbar, link popover, color menu, inline equation editor, callout icon picker, `:` emoji menu, `@` menu and
// date mention editor,
// rendered into `.nb-overlay` by NotionEditor. Wiring:
//   const inline = useInlineMenus();
//   createNotionEditor({ …, hooks: inline.with({ …other hooks }) });   // ⌘K, callout icon, inline equation click
//   <div className="nb-overlay"><InlineMenus controller={inline} bridge={bridge} /></div>
// Extra keys handled here (not in keymap.ts): ⌘⇧H recent color, ⌘⇧E inline equation, ⌘⌥\ 형식 초기화 (부록6C §3).

type Request = LinkRequest | IconRequest | EquationRequest | DateRequest;

export type InlineMenusController = {
  /** The hooks this UI answers: openLinkPopover (⌘K), openIconPicker (callout icon), openEquationEditor (inline), openDateEditor (date mention). */
  readonly hooks: Required<Pick<NotionHooks, 'openLinkPopover' | 'openIconPicker' | 'openEquationEditor' | 'openDateEditor'>>;
  /** Adds `hooks` to the editor's hooks object and keeps it (the toolbar "…" uses its openBlockMenu, the link preview its copyText). */
  with<T extends NotionHooks>(base: T): T;
  /** Used by <InlineMenus>: the mounted UI receives open requests here. */
  connect(open: ((request: Request) => void) | null): void;
  /** The editor's whole hooks object given to `with`. */
  editorHooks(): NotionHooks | null;
};

/** ⌘K / toolbar link button: edit the link under the selection, or add one to the selected text. 부록6C §2-6 */
function linkRequest(view: EditorView, button?: Box): LinkRequest | null {
  const target = linkTarget(view.state);
  if (!target) return null;
  if (target.mode === 'edit') {
    const box = rangeBox(view, target.from, target.to);
    return box && { kind: 'link', target, anchor: box, gap: 8.5, align: 'center' };
  }
  if (button) return { kind: 'link', target, anchor: button, gap: 4.5, align: 'left' };
  const box = rangeBox(view, target.from, target.to);
  return box && { kind: 'link', target, anchor: box, gap: 8, align: 'center' };
}

export function createInlineMenusController(): InlineMenusController {
  // State lives on the controller object itself, so it also survives a module hot reload.
  const internal: { open: ((request: Request) => void) | null; hooks: NotionHooks | null } = { open: null, hooks: null };
  const controller: InlineMenusController = {
    hooks: {
      openLinkPopover(view) {
        const request = internal.open && view.editable ? linkRequest(view) : null;
        if (!request) return false; // nothing to link (bare caret): let ⌘K through
        internal.open!(request);
        return true;
      },
      openIconPicker({ pos, anchor }) {
        // From the callout icon → 3-tab size; from another anchor (block menu "아이콘 편집") → 2-tab size. H-10, H-12
        internal.open?.({ kind: 'icon', pos, anchor: boxOf(anchor), tabs: anchor.closest('.nb-callout-icon') ? 3 : 2 });
      },
      openEquationEditor({ pos, tex, inline }) {
        if (inline) internal.open?.({ kind: 'equation', pos, created: false, startTex: tex, original: null });
      },
      openDateEditor({ pos, anchor, source }) {
        internal.open?.({ kind: 'date', pos, anchor: boxOf(anchor), source });
      },
    },
    with(base) {
      Object.assign(base, controller.hooks);
      internal.hooks = base;
      return base;
    },
    connect(open) { internal.open = open; },
    editorHooks: () => internal.hooks,
  };
  return controller;
}

/** Stable controller for one NotionEditor. */
export function useInlineMenus(): InlineMenusController {
  return useState(createInlineMenusController)[0];
}

export function InlineMenus({ controller, bridge, hideCodeShortcut, hideBoldShortcut }: { controller: InlineMenusController; bridge: NotionBridge | null; hideCodeShortcut?: boolean; hideBoldShortcut?: boolean }) {
  const [request, setRequest] = useState<Request | null>(null);
  const preview = useLinkPreview(bridge);

  useEffect(() => {
    controller.connect(setRequest);
    return () => controller.connect(null);
  }, [controller]);

  const insertEquation = () => {
    const view = bridge?.view;
    if (!view?.editable) return;
    const made = inlineEquationTr(view.state);
    if (!made) return;
    view.dispatch(made.tr);
    setRequest({ kind: 'equation', pos: made.pos, created: true, startTex: made.tex, original: made.original });
  };

  const insertEquationRef = useRef(insertEquation);
  insertEquationRef.current = insertEquation;
  // ⌘⇧H, ⌘⇧E, ⌘⌥\ (부록6C §3). keymap.ts leaves these keys free; key codes keep them working with a Korean layout.
  useEffect(() => {
    const view = bridge?.view;
    if (!view) return;
    const onKey = (event: KeyboardEvent) => {
      if (!view.editable || event.isComposing || event.defaultPrevented || !modKey(event)) return;
      if (event.shiftKey && !event.altKey && event.code === 'KeyH') {
        const [color] = recentColors(); // 최근 사용 맨 앞 색. 선택이 없으면 다음 입력 글자에 붙음
        if (color) bridge!.run(setTextColor(color));
      } else if (event.shiftKey && !event.altKey && event.code === 'KeyE') insertEquationRef.current();
      else if (event.altKey && !event.shiftKey && event.code === 'Backslash') bridge!.run(clearFormatting);
      else return;
      event.preventDefault();
    };
    view.dom.addEventListener('keydown', onKey);
    return () => view.dom.removeEventListener('keydown', onKey);
  }, [bridge]);

  if (!bridge?.view) return null;
  const view = bridge.view;
  const close = () => setRequest(null);
  const actions: ToolbarActions = {
    openLink(button) {
      const next = linkRequest(view, button);
      if (next) setRequest(next);
    },
    insertEquation,
    openBlockMenu(anchor, pos) {
      const hooks = controller.editorHooks();
      if (hooks?.openBlockMenu) hooks.openBlockMenu(view, { pos, anchor });
      else view.someProp('handleKeyDown', handle => handle(view, new KeyboardEvent('keydown', { key: '/', metaKey: isMac, ctrlKey: !isMac }))); // ⌘/ path (K-8)
    },
  };
  const editPreviewLink = () => {
    const link = preview.preview;
    preview.close();
    if (!link) return;
    try {
      const pos = view.posAtDOM(link.element, 0);
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
      const next = linkRequest(view);
      if (next) setRequest(next);
    } catch { /* link left the document */ }
  };
  const copyText = controller.editorHooks()?.copyText;

  return <>
    <SelectionToolbar bridge={bridge} actions={actions} hideCodeShortcut={hideCodeShortcut} hideBoldShortcut={hideBoldShortcut} />
    {request?.kind === 'link' ? <LinkPopover key={`${request.target.from}:${request.target.mode}`} bridge={bridge} request={request} onClose={close} /> : null}
    {request?.kind === 'icon' ? <IconPicker key={request.pos} bridge={bridge} request={request} onClose={close} /> : null}
    {request?.kind === 'equation' ? <EquationPopover key={request.pos} bridge={bridge} request={request} onClose={close} /> : null}
    {request?.kind === 'date' ? <DatePopover key={`${request.pos}:${request.source}`} bridge={bridge} request={request} onClose={close} /> : null}
    <EmojiMenu bridge={bridge} />
    <MentionMenu bridge={bridge} />
    {preview.preview && !request ? <LinkPreview
      bridge={bridge} href={preview.preview.href} box={preview.preview.box}
      onEdit={editPreviewLink} onCopy={copyText ? () => { copyText(preview.preview!.href); preview.close(); } : undefined}
      onEnter={preview.hold} onLeave={preview.release}
    /> : null}
  </>;
}
