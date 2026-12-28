import katex from 'katex';
import { DOMSerializer, type Node as PMNode } from '@milkdown/kit/prose/model';
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state';
import type { Decoration, EditorView, NodeView, NodeViewConstructor, ViewMutationRecord } from '@milkdown/kit/prose/view';
import { notionLanguage } from '../clipboard/notionJson';
import { BlockSelection } from '../commands/selection';
import { createBlock, isBlock, rawInlineDOM } from '../schema';
import type { NotionHooks } from './hooks';
import { orderProperties, parseFrontmatter, propertiesOpen, setPropertiesOpen, type Property } from './properties';

// Node views for the DOM contract of 설계 §4 and the click behaviors of REA 부록6D.

type GetPos = () => number | undefined;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...kids);
  return node;
};
const setAttr = (node: HTMLElement, name: string, value: string | null) => {
  if (value == null) node.removeAttribute(name);
  else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
};
const inside = (root: Element | null, target: EventTarget | null) => !!root && target instanceof Node && root.contains(target);
const isToggleLike = (content: PMNode) => content.type.name === 'toggle' || (content.type.name === 'heading' && !!content.attrs.toggle);
/** Mutations outside the editable hole are ours (toolbars, renders, attributes). */
const ownMutation = (contentDOM: HTMLElement | null) => (m: ViewMutationRecord) => m.type !== 'selection' && !(contentDOM && contentDOM.contains(m.target) && !(m.type === 'attributes' && m.target === contentDOM));

// ── block container ──────────────────────────────────────────────

const blockPositions = new WeakMap<Element, GetPos>();
/** Position of the block container drawn by `dom` (`.nb-block`), or null. Used by bridge.ts. */
export function blockPosFromDOM(dom: Element): number | null {
  return blockPositions.get(dom)?.() ?? null;
}

/** `.nb-block`: data-type/id/color/open follow the content node; data-depth = nesting level (0 = page top). */
class BlockView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  constructor(private node: PMNode, private view: EditorView, private getPos: GetPos) {
    this.dom = this.contentDOM = el('div', { class: 'nb-block' });
    blockPositions.set(this.dom, getPos);
    this.sync();
    this.dom.addEventListener('mousedown', this.onMouseDown);
  }
  private sync() {
    const content = this.node.firstChild!, dom = this.dom, pos = this.getPos();
    // A view is only reused under the same parent, and update() runs on reuse, so the level stays right.
    if (pos != null) setAttr(dom, 'data-depth', String(this.view.state.doc.resolve(pos).depth / 2));
    setAttr(dom, 'data-type', content.type.name);
    setAttr(dom, 'data-id', this.node.attrs.id || null);
    setAttr(dom, 'data-color', content.attrs.color ?? null);
    setAttr(dom, 'data-open', isToggleLike(content) ? String(!!content.attrs.open) : null);
    if (content.type.name === 'column' && content.attrs.ratio != null) dom.style.setProperty('--nb-ratio', String(content.attrs.ratio)); // editor.css flex ratio
    else dom.style.removeProperty('--nb-ratio');
    if (!dom.getAttribute('style')) dom.removeAttribute('style');
  }
  /** Click on the empty open toggle line (drawn by editor.css ::after) adds a first child. REA §10 "빈 토글입니다. 클릭하거나…" */
  private onMouseDown = (event: MouseEvent) => {
    const content = this.node.firstChild!;
    if (event.target !== this.dom || !this.view.editable || !isToggleLike(content) || !content.attrs.open || this.node.childCount > 1) return;
    const line = this.dom.firstElementChild;
    if (line && event.clientY < line.getBoundingClientRect().bottom) return;
    const pos = this.getPos();
    if (pos == null) return;
    event.preventDefault();
    const { state } = this.view;
    const at = pos + 1 + content.nodeSize;
    const tr = state.tr.insert(at, state.schema.nodes.children.create(null, createBlock(state.schema.nodes.paragraph.create())));
    this.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 3)).scrollIntoView());
    this.view.focus();
  };
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.sync();
    return true;
  }
  ignoreMutation(m: ViewMutationRecord) { return m.type === 'attributes' && m.target === this.dom; }
  destroy() { this.dom.removeEventListener('mousedown', this.onMouseDown); }
}

// ── to-do, toggle, heading: marker + text hole ───────────────────

function specAttrs(node: PMNode): Record<string, string> {
  const spec = node.type.spec.toDOM!(node) as readonly unknown[];
  const attrs = spec[1];
  return attrs && typeof attrs === 'object' && !Array.isArray(attrs) && !(attrs instanceof Node) ? attrs as Record<string, string> : {};
}

/** Open or close a toggle / toggle heading (content node at `pos`). Not an undo step; open state is not saved (설계 §8). */
export function setToggleOpen(view: EditorView, pos: number, open: boolean) {
  const { state } = view;
  const content = state.doc.nodeAt(pos), block = state.doc.nodeAt(pos - 1);
  if (!content || !block || !isToggleLike(content) || !!content.attrs.open === open) return;
  const tr = state.tr.setNodeAttribute(pos, 'open', open).setMeta('addToHistory', false);
  const hiddenFrom = pos + content.nodeSize, hiddenTo = pos - 1 + block.nodeSize;
  // Closing over the caret: the caret goes to the end of the toggle's own text (추론).
  if (!open && state.selection.from >= hiddenFrom && state.selection.to <= hiddenTo) tr.setSelection(TextSelection.create(tr.doc, hiddenFrom - 1));
  view.dispatch(tr);
}

/** to-do checkbox (click toggles `checked`, not the text) and toggle triangle (click toggles `open`). 부록6D D3·D4 */
class MarkerView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private marker: HTMLElement | null;
  private attrs: Record<string, string>;
  constructor(private node: PMNode, private view: EditorView, private getPos: GetPos) {
    const rendered = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node));
    this.dom = rendered.dom as HTMLElement;
    this.contentDOM = (rendered.contentDOM ?? rendered.dom) as HTMLElement;
    this.attrs = specAttrs(node);
    this.marker = this.dom.querySelector(':scope > .nb-marker');
    if (node.type.name === 'todo' || isToggleLike(node)) this.marker?.setAttribute('role', 'button');
    this.marker?.addEventListener('mousedown', this.onMouseDown);
    this.marker?.addEventListener('click', this.onClick);
    this.syncAria();
  }
  private syncAria() {
    if (this.node.type.name === 'todo') this.marker?.querySelector('input')?.setAttribute('aria-label', this.node.attrs.checked ? '완료' : '미완료');
    else if (isToggleLike(this.node)) this.marker?.setAttribute('aria-label', this.node.attrs.open ? '닫기' : '열기'); // REA §5-3 aria "열기/닫기"
  }
  private onMouseDown = (event: MouseEvent) => { event.preventDefault(); }; // keep caret and focus where they are
  private onClick = (event: MouseEvent) => {
    const pos = this.getPos();
    if (pos == null) return;
    if (this.node.type.name === 'todo') {
      // The native checkbox flip matches the new document state; a canceled click would flip it back afterwards.
      if (this.view.editable) this.view.dispatch(this.view.state.tr.setNodeAttribute(pos, 'checked', !this.node.attrs.checked));
      else event.preventDefault();
    } else if (isToggleLike(this.node)) setToggleOpen(this.view, pos, !this.node.attrs.open); // also in read-only view
  };
  update(node: PMNode) {
    if (node.type !== this.node.type || (node.type.name === 'heading' && !!node.attrs.toggle !== !!this.node.attrs.toggle)) return false;
    this.node = node;
    // Patch attributes in place so the triangle's 0.2s rotation runs (부록6D D4) instead of redrawing.
    const next = specAttrs(node);
    for (const key of Object.keys(this.attrs)) if (!(key in next)) this.dom.removeAttribute(key);
    for (const [key, value] of Object.entries(next)) setAttr(this.dom, key, value);
    this.attrs = next;
    const input = this.marker?.querySelector('input');
    if (input) input.checked = !!node.attrs.checked;
    this.syncAria();
    return true;
  }
  stopEvent(event: Event) { return inside(this.marker, event.target); }
  ignoreMutation(m: ViewMutationRecord) {
    return m.type !== 'selection' && (inside(this.marker, m.target) || (m.type === 'attributes' && m.target === this.dom));
  }
  destroy() {
    this.marker?.removeEventListener('mousedown', this.onMouseDown);
    this.marker?.removeEventListener('click', this.onClick);
  }
}

// ── callout icon ─────────────────────────────────────────────────

function iconContent(icon: string): Node {
  // Notion icon `/icons/<이름>_<색>.svg` → 23px picture (D-5). Upload `attachment:…` is kept as text in the file (D-6);
  // its picture is not available locally, so a paperclip stands in (추론).
  if (/^(?:https?:|data:image\/|\/icons\/)/.test(icon)) return el('img', { src: icon.startsWith('/icons/') ? `https://www.notion.so${icon}` : icon, alt: '' });
  return document.createTextNode(icon.startsWith('attachment:') ? '📎' : icon);
}

/** Callout icon button 24×24 that opens the icon picker (H-9, H-10). No icon = no slot (D-1). */
class CalloutView implements NodeView {
  dom: HTMLElement;
  private icon: HTMLElement | null = null;
  constructor(private node: PMNode, private view: EditorView, private getPos: GetPos, private hooks: NotionHooks) {
    this.dom = el('div', { class: 'nb-content nb-callout' });
    this.render();
  }
  private render() {
    const icon = String(this.node.attrs.icon ?? '');
    this.dom.setAttribute('data-icon', icon);
    this.dom.replaceChildren();
    this.icon = null;
    if (!icon) return;
    this.icon = el('span', { class: 'nb-callout-icon', contenteditable: 'false', role: 'button', 'aria-label': '아이콘 변경' }, iconContent(icon));
    this.icon.addEventListener('mousedown', event => event.preventDefault());
    this.icon.addEventListener('click', () => {
      const pos = this.getPos();
      if (pos != null && this.view.editable && this.icon) this.hooks.openIconPicker?.({ view: this.view, pos: pos - 1, anchor: this.icon, icon });
    });
    this.dom.append(this.icon);
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    const changed = node.attrs.icon !== this.node.attrs.icon;
    this.node = node;
    if (changed) this.render();
    return true;
  }
  stopEvent(event: Event) { return inside(this.icon, event.target); }
  ignoreMutation() { return true; }
}

// ── code block ───────────────────────────────────────────────────

/** Monospaced text only (schema: marks ""). Toolbar on hover: language ⌄ | copy, wrap, ⋯ (부록6D D2-01). */
class CodeView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private toolbar: HTMLElement | null = null;
  private wrap = true; // long lines wrap from the start; the toolbar button turns it off for this view
  constructor(private node: PMNode, private view: EditorView, private getPos: GetPos, private hooks: NotionHooks) {
    this.contentDOM = el('code');
    this.dom = el('div', { class: 'nb-content nb-code_block', 'data-language': String(node.attrs.language ?? ''), 'data-wrap': 'true' }, el('pre', { spellcheck: 'false' }, this.contentDOM));
    this.dom.addEventListener('mouseenter', this.show);
    this.dom.addEventListener('mouseleave', this.hide);
  }
  private button(label: string, text: string, action: (anchor: HTMLElement) => void) {
    const button = el('button', { type: 'button', 'aria-label': label, title: label }, text);
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', event => { event.preventDefault(); action(button); });
    return button;
  }
  private show = () => {
    if (this.toolbar) return;
    const pos = () => (this.getPos() ?? 1) - 1;
    const language = String(this.node.attrs.language ?? '');
    const wrapLabel = () => (this.wrap ? '코드 줄바꿈 중지' : '코드 줄바꿈');
    const wrapButton = this.button(wrapLabel(), '↵', anchor => {
      this.wrap = !this.wrap; // view only; not saved to Markdown (D2-04)
      setAttr(this.dom, 'data-wrap', this.wrap ? 'true' : null);
      anchor.setAttribute('aria-label', wrapLabel());
      anchor.title = wrapLabel();
    });
    this.toolbar = el('div', { class: 'nb-code-toolbar', contenteditable: 'false', role: 'toolbar', 'aria-label': '코드 블록 작업 표시줄' },
      this.button('언어 선택', `${notionLanguage(language)} ⌄`, anchor => { if (this.view.editable) this.hooks.openCodeLanguage?.({ view: this.view, pos: pos(), anchor, language: String(this.node.attrs.language ?? '') }); }),
      el('span', { 'aria-hidden': 'true', style: 'width:1px;height:16px;background:var(--nb-menu-sep)' }),
      this.button('복사하기', '⧉', () => this.hooks.copyText?.(this.node.textContent, '코드 복사 완료')),
      wrapButton,
      this.button('더 보기', '⋯', anchor => { this.hooks.openBlockMenu?.(this.view, { pos: pos(), anchor }); }));
    this.dom.append(this.toolbar);
  };
  private hide = () => { this.toolbar?.remove(); this.toolbar = null; };
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    const languageChanged = node.attrs.language !== this.node.attrs.language;
    this.node = node;
    if (languageChanged) {
      this.dom.setAttribute('data-language', String(node.attrs.language ?? ''));
      if (this.toolbar) { this.hide(); this.show(); }
    }
    return true;
  }
  stopEvent(event: Event) { return inside(this.toolbar, event.target); }
  /** Mutations inside <code> are text edits; everything else (toolbar, data-wrap) is ours. */
  ignoreMutation(m: ViewMutationRecord) { return ownMutation(this.contentDOM)(m); }
  destroy() {
    this.dom.removeEventListener('mouseenter', this.show);
    this.dom.removeEventListener('mouseleave', this.hide);
  }
}

// ── equations ────────────────────────────────────────────────────

const focusedBy = (decorations: readonly Decoration[]) => decorations.some(deco => (deco.spec as { focused?: boolean }).focused);

/** Block equation: KaTeX picture; TeX text box only while the caret is in it. Errors red like Notion (부록6D D6). */
class EquationView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private picture: HTMLElement;
  private tex: string | null = null;
  constructor(private node: PMNode, private view: EditorView, private getPos: GetPos, decorations: readonly Decoration[]) {
    this.picture = el('div', { class: 'nb-equation-render', contenteditable: 'false' });
    this.contentDOM = el('div', { class: 'nb-equation-tex', spellcheck: 'false' });
    this.dom = el('div', { class: 'nb-content nb-equation' }, this.picture, this.contentDOM);
    this.picture.addEventListener('mousedown', this.onMouseDown);
    this.paint(decorations);
  }
  private paint(decorations: readonly Decoration[]) {
    const tex = this.node.textContent;
    this.contentDOM.style.display = focusedBy(decorations) ? '' : 'none';
    if (tex === this.tex) return;
    this.tex = tex;
    this.dom.setAttribute('data-tex', tex);
    if (!tex.trim()) {
      // Empty equation box (D6: "TeX 수학 공식을 추가하세요", same box as an empty media block).
      this.picture.replaceChildren(el('div', { class: 'nb-image-empty nb-equation-empty' }, el('span', { 'aria-hidden': 'true' }, '√x'), 'TeX 수학 공식을 추가하세요'));
      return;
    }
    try {
      katex.render(tex, this.picture, { displayMode: true, throwOnError: true });
    } catch (error) {
      this.picture.replaceChildren(el('div', { class: 'nb-equation-error' }, error instanceof Error ? error.message : String(error)));
    }
  }
  /** Click on the picture: caret into the TeX with the whole TeX selected (D6 "TeX 전체가 선택된 상태로 열림"). */
  private onMouseDown = (event: MouseEvent) => {
    const pos = this.getPos();
    if (pos == null || !this.view.editable) return;
    event.preventDefault();
    const tr = this.view.state.tr.setSelection(TextSelection.create(this.view.state.doc, pos + 1, pos + 1 + this.node.content.size));
    this.view.dispatch(tr);
    this.view.focus();
  };
  update(node: PMNode, decorations: readonly Decoration[]) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.paint(decorations);
    return true;
  }
  stopEvent(event: Event) { return inside(this.picture, event.target); }
  ignoreMutation(m: ViewMutationRecord) { return ownMutation(this.contentDOM)(m); }
  destroy() { this.picture.removeEventListener('mousedown', this.onMouseDown); }
}

/** Inline equation token: KaTeX, not editable as text; click asks the UI for the equation editor (D6-06). */
class InlineEquationView implements NodeView {
  dom: HTMLElement;
  constructor(private node: PMNode, private view: EditorView, private getPos: GetPos, private hooks: NotionHooks) {
    this.dom = el('span', { class: 'nb-equation-inline', contenteditable: 'false' });
    this.dom.addEventListener('click', () => {
      const pos = this.getPos();
      if (pos != null && this.view.editable) this.hooks.openEquationEditor?.({ view: this.view, pos, anchor: this.dom, tex: this.node.attrs.tex, inline: true });
    });
    this.render();
  }
  private render() {
    const tex = String(this.node.attrs.tex ?? '');
    this.dom.setAttribute('data-tex', tex);
    if (tex.trim()) katex.render(tex, this.dom, { throwOnError: false }); // invalid TeX is drawn in red by KaTeX
    else this.dom.replaceChildren(el('span', { style: 'color:var(--nb-placeholder)' }, 'E = mc^2')); // editor hint text, D6-06
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    const changed = node.attrs.tex !== this.node.attrs.tex;
    this.node = node;
    if (changed) this.render();
    return true;
  }
  ignoreMutation() { return true; }
}

// ── raw inline: mentions, wiki links, footnotes ──────────────────

/** schema `rawInlineDOM`; a click on a date mention asks the UI for the date editor (부록6C C49). Read-only: nothing. */
// Date mentions show a label relative to today ("@오늘", "@어제"): redraw them when the local date changes, so the label is
// always relative to the current day (one timer for all views, set to the next local midnight).
const dateViews = new Set<RawInlineView>();
let midnightTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleMidnight() {
  if (midnightTimer || !dateViews.size) return;
  const now = new Date(), next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  midnightTimer = setTimeout(() => {
    midnightTimer = null;
    for (const view of dateViews) view.redraw();
    scheduleMidnight();
  }, next.getTime() - now.getTime());
}

class RawInlineView implements NodeView {
  dom: HTMLElement;
  constructor(private node: PMNode, private view: EditorView, private getPos: GetPos, private hooks: NotionHooks) {
    this.dom = DOMSerializer.renderSpec(document, rawInlineDOM(String(node.attrs.source ?? ''))).dom as HTMLElement;
    if (this.dom.classList.contains('nb-mention-date')) {
      this.dom.addEventListener('click', this.onClick);
      dateViews.add(this);
      scheduleMidnight();
    }
  }
  /** Draw the label again for the current day (midnight). */
  redraw() {
    const fresh = DOMSerializer.renderSpec(document, rawInlineDOM(String(this.node.attrs.source ?? ''))).dom as HTMLElement;
    this.dom.replaceChildren(...fresh.childNodes);
  }
  private onClick = () => {
    const pos = this.getPos();
    if (pos != null && this.view.editable) this.hooks.openDateEditor?.({ view: this.view, pos, anchor: this.dom, source: String(this.node.attrs.source) });
  };
  update(node: PMNode) { return node.type === this.node.type && node.attrs.source === this.node.attrs.source; }
  ignoreMutation() { return true; }
  destroy() {
    this.dom.removeEventListener('click', this.onClick);
    dateViews.delete(this);
    if (!dateViews.size && midnightTimer) { clearTimeout(midnightTimer); midnightTimer = null; }
  }
}

// ── image ────────────────────────────────────────────────────────

const imageIcon = () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M4 5h16v14H4zM7 15l3-3 3 3 2-2 3 3');
  svg.append(path);
  return svg;
};

/** Image with caption; relative src resolved by hooks.resolveImage. Empty src = "이미지 추가" box (부록6B §2-1). */
class ImageView implements NodeView {
  dom: HTMLElement;
  private disposed = false;
  constructor(private node: PMNode, private view: EditorView, private getPos: GetPos, private hooks: NotionHooks) {
    const { src, caption, width } = node.attrs as { src: string; caption: string; width: number | null };
    this.dom = el('div', { class: 'nb-content nb-image', 'data-src': src, 'data-caption': caption });
    if (width) this.dom.setAttribute('data-width', String(width));
    if (!src) { this.dom.append(this.box('이미지 추가', true)); return; }
    const img = el('img', { alt: caption });
    if (width) img.setAttribute('width', String(width));
    this.dom.append(img);
    if (caption) this.dom.append(el('div', { class: 'nb-image-caption' }, caption));
    const resolved = hooks.resolveImage ? hooks.resolveImage(src) : src;
    const apply = (url: string | null) => {
      if (this.disposed) return;
      if (url) img.src = url;
      else img.replaceWith(this.box(caption || src, false));
    };
    if (resolved instanceof Promise) resolved.then(apply, () => apply(null));
    else apply(resolved);
  }
  private box(text: string, picker: boolean) {
    const box = el('div', { class: 'nb-image-empty', contenteditable: 'false' }, imageIcon(), text);
    if (!picker) box.title = '이미지를 찾을 수 없거나 지원하지 않는 형식입니다.';
    else box.addEventListener('click', () => {
      const pos = this.getPos();
      if (pos != null && this.view.editable) this.hooks.openImagePicker?.({ view: this.view, pos: pos - 1, anchor: box });
    });
    return box;
  }
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    return node.attrs.src === this.node.attrs.src && node.attrs.caption === this.node.attrs.caption && node.attrs.width === this.node.attrs.width;
  }
  ignoreMutation() { return true; }
  destroy() { this.disposed = true; }
}

// ── table of contents ────────────────────────────────────────────

type TocItem = { pos: number; level: number; text: string };
/** Headings in document order, also inside callouts and toggles; indent by heading level only (D-13, 부록6D D7). */
export function tocItems(doc: PMNode): TocItem[] {
  const items: TocItem[] = [];
  doc.descendants((node, pos) => {
    if (!isBlock(node)) return true;
    const content = node.firstChild!;
    const text = content.textContent.trim();
    if (content.type.name === 'heading' && text) items.push({ pos, level: Math.min(Math.max(Number(content.attrs.level) || 1, 1), 4), text });
    return true;
  });
  return items;
}

function scrollParent(node: HTMLElement): HTMLElement {
  for (let up = node.parentElement; up; up = up.parentElement) {
    const { overflowY } = getComputedStyle(up);
    if (/(auto|scroll)/.test(overflowY) && up.scrollHeight > up.clientHeight) return up;
  }
  return (document.scrollingElement ?? document.documentElement) as HTMLElement;
}

/** Jump to a heading: instant scroll, heading 64px below the scroll area top (or its own margin, under a fixed title), heading block selected (D7, 검수1 C06). */
export function goToBlock(view: EditorView, pos: number) {
  const target = view.nodeDOM(pos) as HTMLElement | null;
  if (target) {
    const parent = scrollParent(target);
    const top = parent === document.scrollingElement || parent === document.documentElement ? 0 : parent.getBoundingClientRect().top;
    parent.scrollTop += target.getBoundingClientRect().top - top - (parseFloat(getComputedStyle(target).scrollMarginTop) || 64);
  }
  if (isBlock(view.state.doc.nodeAt(pos))) view.dispatch(view.state.tr.setSelection(BlockSelection.create(view.state.doc, [pos])));
}

const tocViews = new WeakMap<EditorView, Set<TocView>>();

/** Live list of headings; refreshed by nodeViewsPlugin after every document change. */
class TocView implements NodeView {
  dom: HTMLElement;
  private signature = '';
  constructor(private node: PMNode, private view: EditorView) {
    this.dom = el('div', { class: 'nb-content nb-toc', contenteditable: 'false' });
    this.dom.addEventListener('mousedown', this.onMouseDown);
    let set = tocViews.get(view);
    if (!set) tocViews.set(view, (set = new Set()));
    set.add(this);
    this.refresh(view.state.doc);
  }
  refresh(doc: PMNode) {
    const items = tocItems(doc);
    const signature = JSON.stringify(items);
    if (signature === this.signature) return;
    this.signature = signature;
    // No headings: guide line (wording not measured in REA — 추론).
    if (!items.length) { this.dom.replaceChildren(el('div', { class: 'nb-toc-empty' }, '목차를 만들려면 제목을 추가하세요.')); return; }
    // Indent from the highest heading level present (Notion): a page without H1 starts its H2 items at the left edge.
    const top = Math.min(...items.map(item => item.level));
    this.dom.replaceChildren(...items.map(item => el('div', { class: 'nb-toc-item', 'data-level': String(item.level), 'data-depth': String(item.level - top), 'data-pos': String(item.pos), role: 'link' }, el('span', {}, item.text))));
  }
  private onMouseDown = (event: MouseEvent) => {
    const item = (event.target as Element | null)?.closest?.('.nb-toc-item');
    if (!item) return;
    event.preventDefault();
    goToBlock(this.view, Number(item.getAttribute('data-pos')));
  };
  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    return true;
  }
  stopEvent(event: Event) { return event.type === 'mousedown' && !!(event.target as Element | null)?.closest?.('.nb-toc-item'); }
  ignoreMutation() { return true; }
  destroy() {
    this.dom.removeEventListener('mousedown', this.onMouseDown);
    tocViews.get(this.view)?.delete(this);
  }
}

// ── preserved unknown block ──────────────────────────────────────

/** Extended Markdown kept as written (markdown/extended.ts) is text the reader needs: all of it is shown. */
const FULL_TEXT_RAW = new Set(['확장 블록', '들여쓴 코드', '각주 정의', '링크 정의']);

/** Gray, non-editable box with the block kind and the first source line (설계 §2 "모르는 블록"). */
class RawView implements NodeView {
  dom: HTMLElement;
  constructor(node: PMNode) {
    const { source, label } = node.attrs as { source: string; label: string };
    if (FULL_TEXT_RAW.has(label)) {
      this.dom = el('div', { class: 'nb-content nb-raw', contenteditable: 'false', 'data-label': label, 'data-source': source, 'data-full': 'true' },
        el('span', { class: 'nb-raw-label' }, `보존된 블록: ${label}`),
        el('div', { class: 'nb-raw-source', style: 'margin-top:4px;white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--nb-mono);font-size:85%;color:var(--nb-text)' }, source));
      return;
    }
    const first = source.split('\n').find(line => line.trim())?.trim() ?? '';
    this.dom = el('div', { class: 'nb-content nb-raw', contenteditable: 'false', 'data-label': label, 'data-source': source, title: source.slice(0, 500) },
      el('span', { class: 'nb-raw-label' }, label ? `보존된 블록: ${label}` : '보존된 블록'),
      el('span', { class: 'nb-raw-source', style: 'margin-left:8px;opacity:0.8' }, first));
  }
  update() { return false; }
  ignoreMutation() { return true; }
}

/** Top frontmatter as a folding "메타데이터" table (like Obsidian's properties); falls back to RawView when no key is read. */
class PropertiesView implements NodeView {
  dom: HTMLElement;
  constructor(source: string, properties: Property[]) {
    const open = propertiesOpen();
    const rows = el('div', { class: 'nb-props-rows', role: 'table' }, ...orderProperties(properties).map(({ key, value }) => {
      const cell = el('div', { class: 'nb-props-value', role: 'cell' });
      if (value.kind === 'list') cell.append(...value.items.map(item => el('span', { class: 'nb-props-chip' }, item)));
      else if (value.kind === 'raw') cell.append(el('pre', { class: 'nb-props-raw' }, value.text));
      else if (value.text) cell.append(value.text);
      else cell.append(el('span', { class: 'nb-props-empty' }, '비어 있음'));
      return el('div', { class: 'nb-props-row', role: 'row' }, el('div', { class: 'nb-props-key', role: 'rowheader' }, key), cell);
    }));
    const toggle = el('button', { type: 'button', class: 'nb-props-toggle', 'aria-expanded': String(open) },
      el('span', { class: 'nb-props-arrow', 'aria-hidden': 'true' }), '메타데이터', el('span', { class: 'nb-props-count' }, String(properties.length)));
    this.dom = el('div', { class: 'nb-content nb-raw nb-props', contenteditable: 'false', 'data-label': '문서 속성', 'data-source': source, 'data-open': String(open) }, toggle, rows);
    toggle.addEventListener('click', () => {
      const next = this.dom.dataset.open !== 'true';
      this.dom.dataset.open = String(next);
      toggle.setAttribute('aria-expanded', String(next));
      setPropertiesOpen(next);
    });
  }
  update() { return false; }
  ignoreMutation() { return true; }
  /** The panel handles its own clicks and text selection; the block handle still moves or deletes the whole block. */
  stopEvent(event: Event) { return event.type !== 'dragstart' && event.type !== 'drop'; }
}

const rawView = (node: PMNode): NodeView => {
  const { source, label } = node.attrs as { source: string; label: string };
  const properties = label === '문서 속성' ? parseFrontmatter(source) : null;
  return properties ? new PropertiesView(source, properties) : new RawView(node);
};

// ── registration ─────────────────────────────────────────────────

export function notionNodeViews(hooks: NotionHooks = {}): Record<string, NodeViewConstructor> {
  return {
    block: (node, view, getPos) => new BlockView(node, view, getPos),
    todo: (node, view, getPos) => new MarkerView(node, view, getPos),
    toggle: (node, view, getPos) => new MarkerView(node, view, getPos),
    heading: (node, view, getPos) => new MarkerView(node, view, getPos),
    callout: (node, view, getPos) => new CalloutView(node, view, getPos, hooks),
    code_block: (node, view, getPos) => new CodeView(node, view, getPos, hooks),
    equation: (node, view, getPos, decorations) => new EquationView(node, view, getPos, decorations),
    equation_inline: (node, view, getPos) => new InlineEquationView(node, view, getPos, hooks),
    raw_inline: (node, view, getPos) => new RawInlineView(node, view, getPos, hooks),
    image: (node, view, getPos) => new ImageView(node, view, getPos, hooks),
    toc: (node, view) => new TocView(node, view),
    raw: node => rawView(node),
  };
}

/** Node views plus live table-of-contents refresh. */
export function nodeViewsPlugin(hooks: NotionHooks = {}): Plugin {
  return new Plugin({
    key: new PluginKey('notionNodeViews'),
    props: { nodeViews: notionNodeViews(hooks) },
    view: () => ({
      update(view, prev) {
        if (view.state.doc === prev.doc) return;
        for (const toc of tocViews.get(view) ?? []) toc.refresh(view.state.doc);
      },
    }),
  });
}
