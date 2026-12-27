import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { aiReviewPlugin } from './editor/aiReview';
import { editorText } from '../markdown/document';
import { resolveLocalImage } from '../native';
import { clipboardFlavors, copyRichClipboard, writePlainClipboard } from './clipboard/native';
import { createNotionEditor, type NotionEditorInstance, type NotionTheme } from './editor/createEditor';
import { headingAnchorsPlugin, type DocumentHeading } from './editor/headingAnchors';
import { replaceTitle } from './editor/properties';
import { parseNotionMarkdown } from './markdown';
import { SlashMenu } from './ui/SlashMenu';
import { BlockControls, openBlockMenu } from './ui/BlockControls';
import { PageTitle, type SettleTitle } from './ui/PageTitle';
import { InlineMenus, useInlineMenus } from './ui/InlineMenus';
import { PinnedHead } from './ui/PinnedHead';
import { StickyTableHeader } from './ui/StickyTableHeader';
import './styles/editor.css';

type Props = {
  source: string;
  reviewBase?: string;
  hideCodeShortcut?: boolean;
  onChange: (source: string) => void;
  onError: (message: string) => void;
  onSnapshotReady?: (read: (() => string | null) | null) => void;
  editable?: boolean;
  theme?: NotionTheme;
  /** File path of the document; relative image paths resolve against its folder. */
  documentPath?: string;
  /** Headings with the DOM ids set on their blocks (app outline). Called on mount and whenever they change. */
  onHeadings?: (headings: DocumentHeading[]) => void;
  /** Called after the document is drawn: on mount and after a read-only view takes a new `source`. */
  onReady?: () => void;
  /** Read-only view: a link click other than `#제목` goes here instead of navigating the window. */
  onLink?: (href: string) => void;
  /** Page title above the document (the file name), outside the editable document and never saved in it. */
  title?: string;
  /** Lets the title be edited: takes the typed text, answers the title the page has now, or null when it was refused. */
  onRename?: (text: string) => Promise<string | null>;
  /** Hands the app "apply a title still being typed", to run before saving or leaving. null on unmount. */
  onTitleReady?: (settle: SettleTitle | null) => void;
  /** Hands the app "copy the whole page" (toolbar): every block in the copy formats, then the bottom toast. null on unmount. */
  onCopyPageReady?: (copy: (() => Promise<void>) | null) => void;
};

/** Same image policy as the reader: https and inline data images directly, relative paths through the app. */
function imageResolver(path: () => string | undefined) {
  return (src: string): string | null | Promise<string | null> => {
    const documentPath = path();
    if (/^https:\/\//i.test(src) || /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i.test(src)) return src;
    if (!documentPath || !src || /^[a-z][\w+.-]*:/i.test(src) || src.startsWith('//')) return null;
    return resolveLocalImage(documentPath, src).catch(() => null);
  };
}

/** Notion-style block editor with the props of components/VisualEditor; `editable={false}` is the reading view. */
export function NotionEditor({ source, reviewBase, hideCodeShortcut, onChange, onError, onSnapshotReady, editable = true, theme = 'light', documentPath, onHeadings, onReady, onLink, title, onRename, onTitleReady, onCopyPageReady }: Props) {
  const docRef = useRef<HTMLDivElement>(null);
  const editor = useRef<NotionEditorInstance | null>(null);
  const onChangeRef = useRef(onChange);
  const onErrorRef = useRef(onError);
  // Bottom toast after the code toolbar copy (부록6D D2-03 "코드 복사 완료", bottom centre). 2 s: inference (not measured).
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(null), 2000); return () => clearTimeout(timer); }, [toast]);
  const copyText = (text: string, notice?: string) => {
    writePlainClipboard(text).then(
      () => { if (notice) setToast({ id: Date.now(), text: notice }); },
      error => onErrorRef.current(`클립보드에 복사하지 못했습니다. ${String(error)}`));
  };
  const onHeadingsRef = useRef(onHeadings);
  const onReadyRef = useRef(onReady);
  const onLinkRef = useRef(onLink);
  const documentPathRef = useRef(documentPath); documentPathRef.current = documentPath; // a rename changes it while the editor stays
  const armed = useRef(false);
  // Parse → serialize normalizes Markdown, so an untouched document is recognized by comparing against the
  // serialization of the original (baseline) and then hands back the original bytes (BOM, CRLF, spacing kept).
  const text = useRef({ original: source, baseline: '', latest: '' });
  const [bridge, setBridge] = useState<NotionEditorInstance['bridge'] | null>(null); // overlay UI re-renders once the editor exists
  const inline = useInlineMenus(); // selection toolbar, link popover, icon picker, inline equation, `:` menu
  onChangeRef.current = onChange;
  onErrorRef.current = onError;
  onHeadingsRef.current = onHeadings;
  onReadyRef.current = onReady;
  onLinkRef.current = onLink;

  useEffect(() => {
    if (!docRef.current) return;
    let disposed = false;
    const current = text.current;
    armed.current = false;
    try {
      const instance = createNotionEditor({
        mount: docRef.current,
        source: editorText(current.original),
        editable,
        theme,
        changeDelay: 120,
        hooks: inline.with({ resolveImage: imageResolver(() => documentPathRef.current), openBlockMenu, copyText }),
        plugins: [headingAnchorsPlugin(headings => onHeadingsRef.current?.(headings)),
          ...(editable && reviewBase !== undefined ? [aiReviewPlugin(reviewBase)] : [])],
        onChange: markdown => {
          if (disposed || !armed.current || markdown === current.latest) return;
          current.latest = markdown;
          onChangeRef.current(markdown === current.baseline ? current.original : markdown);
        },
      });
      editor.current = instance;
      setBridge(instance.bridge);
      current.baseline = current.latest = instance.getMarkdown();
      // The change callback is debounced; Done/Save/Close read the latest document synchronously here.
      onSnapshotReady?.(() => {
        if (!armed.current) return null;
        const markdown = instance.getMarkdown();
        return markdown === current.baseline ? current.original : markdown;
      });
      // The page title is the file name, not document content: only the blocks are copied. The toast text: inference.
      onCopyPageReady?.(() => copyRichClipboard(clipboardFlavors(instance.view.state.doc))
        .then(() => { if (!disposed) setToast({ id: Date.now(), text: '페이지 복사 완료' }); }));
      onReadyRef.current?.();
    } catch (error) {
      onErrorRef.current(`편집기를 열지 못했습니다. 기존 내용은 그대로 유지했습니다. ${String(error)}`);
    }
    return () => {
      onSnapshotReady?.(null);
      onCopyPageReady?.(null);
      setBridge(null);
      editor.current?.destroy(); // delivers a pending change first
      editor.current = null;
      disposed = true;
    };
    // Each file/mode mount owns an independent editor. Opening a file never writes anything back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { editor.current?.setEditable(editable); }, [editable]);

  // An editable view owns its document (`source` only echoes its own changes). A read-only view follows `source`,
  // e.g. the draft of another window that shares the document; the new text is the new untouched baseline.
  const shown = useRef(source);
  useEffect(() => {
    const instance = editor.current, current = text.current;
    if (!instance || source === shown.current) return;
    shown.current = source;
    if (editable) return;
    const { view } = instance;
    const doc = parseNotionMarkdown(editorText(source), view.state.schema);
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content).setMeta('addToHistory', false));
    armed.current = false;
    current.original = source;
    current.baseline = current.latest = instance.getMarkdown();
    onReadyRef.current?.();
  }, [source, editable]);

  // Reading view links (same rules as the old reader): `#제목` scrolls to the heading id, others go to onLink.
  // While editing, a link is text to edit; contenteditable does not follow it. A wiki link is an atom
  // (contenteditable=false) that the browser would follow, so a click there must never navigate the window.
  const followLink = (event: MouseEvent) => {
    const anchor = (event.target as Element | null)?.closest?.('a[href]');
    if (!anchor || !docRef.current?.contains(anchor)) return;
    if (editable) { if (anchor.closest('[contenteditable="false"]')) event.preventDefault(); return; }
    const href = anchor.getAttribute('href')!;
    if (href.startsWith('#')) {
      event.preventDefault();
      let id = href.slice(1);
      try { id = decodeURIComponent(id); } catch { /* A malformed fragment remains literal. */ }
      // Look only inside this page: other tabs keep their own pages (and heading ids) mounted.
      Array.from(docRef.current.querySelectorAll('[id]')).find(element => element.id === id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (onLinkRef.current) {
      event.preventDefault();
      onLinkRef.current(href);
    }
  };

  const rename = async (text: string) => {
    const next = await onRename!(text);
    if (next !== null && next !== title) followTitle(title!, next);
    return next;
  };
  /** A metadata `title` that repeated the old name follows the new one. It is a change of the document, saved with it. */
  const followTitle = (from: string, to: string) => {
    const view = editor.current?.view, metadata = view?.state.doc.firstChild?.firstChild;
    if (!view || metadata?.type.name !== 'raw' || metadata.attrs.label !== '문서 속성') return;
    const source = replaceTitle(metadata.attrs.source, from, to);
    if (source === null) return;
    arm();
    view.dispatch(view.state.tr.setNodeAttribute(1, 'source', source).setMeta('addToHistory', false)); // undo in the text cannot rename the file back
  };

  // Only real user input arms change reporting (same rule as VisualEditor).
  const arm = () => { if (editor.current) armed.current = true; };
  const imageFiles = (files: FileList) => Array.from(files).some(file => file.type.startsWith('image/'));
  const imageNotice = () => onErrorRef.current('이미지 파일 추가는 아직 지원하지 않습니다. 기존 내용은 그대로 유지했습니다.');
  return <div
    className="nb-editor"
    data-theme={theme}
    onClick={followLink}
    onBeforeInputCapture={arm}
    onPasteCapture={event => { if (imageFiles(event.clipboardData.files)) { event.preventDefault(); event.stopPropagation(); imageNotice(); } else arm(); }}
    onCutCapture={arm}
    onDropCapture={event => { if (imageFiles(event.dataTransfer.files)) { event.preventDefault(); event.stopPropagation(); imageNotice(); } else arm(); }}
    onPointerDownCapture={arm}
    onKeyDownCapture={event => { if (!['Shift', 'Meta', 'Control', 'Alt', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) arm(); }}
  >
    {title !== undefined && <PinnedHead bridge={bridge} title={title} />}
    {title !== undefined && <h1 className="nb-page-title">{editable && onRename ? <PageTitle title={title} onRename={rename} onReady={onTitleReady} onEnter={() => editor.current?.view.focus()} /> : title}</h1>}
    <div ref={docRef} className="nb-doc" />
    <div className="nb-overlay"><StickyTableHeader bridge={bridge} /><SlashMenu bridge={bridge} /><BlockControls bridge={bridge} onEditIcon={inline.hooks.openIconPicker} /><InlineMenus controller={inline} bridge={bridge} hideCodeShortcut={hideCodeShortcut} hideBoldShortcut={reviewBase !== undefined} /></div>
    {toast && <div key={toast.id} className="nb-toast" role="status" aria-live="assertive">{toast.text}</div>}
  </div>;
}
