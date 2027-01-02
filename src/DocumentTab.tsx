import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type CSSProperties, type UIEvent } from 'react';
import { ArrowDown, ArrowUp, ArrowUpToLine, Braces, Check, ClipboardCopy, Copy, CopyPlus, FilePlus2, FileText, FolderOpen, List, Moon, MoreHorizontal, PanelLeft, PencilLine, RefreshCw, Save, Search, Sun, Trash2, X } from 'lucide-react';
import { ProposalBar, ProposalDialog, type Prompt } from './components/ProposalPanel';
import { FindBar } from './components/FindBar';
import { hoverTip } from './components/HoverTip';
import { ImageViewer, type ViewerImage } from './components/ImageViewer';
import { OutlineList } from './components/OutlineList';
import { PanelResizer } from './components/PanelResizer';
import { applyUserEdit, editorText, isMarkdownPath, resolveLocalLink, richEditLimitations } from './markdown/document';
import { writePlainClipboard } from './notion/clipboard/native';
import type { DocumentHeading } from './notion/editor/headingAnchors';
import { EXAMPLE_MARKDOWN } from './fixtures/example';
import { headingTop, sectionBox, type SectionBox } from './outlineSection';
import { isNative, openPath, saveDocument, saveDocumentAs, type NativeDocument } from './native';
import * as native from './native';
import { showReviewStop, type ReviewStop } from './reviewNav';
import type { SharedSnapshot } from './shared';
import { captureOutline, restoreOutline, type OutlinePosition } from './outlinePosition';
import { capturePosition, restorePosition, type ReadingPosition } from './readingPosition';
import { slideTo } from './slide';
import { folderLabel, parentFolder, pathCrumbs, type RecentFile } from './recent';
import type { SettleTitle } from './notion/ui/PageTitle';
import type { TabInfo, TabSeed } from './tabs';
import { pageTitle, renamedFile } from './title';
import { ariaShortcut, isWindows, shortcutText } from './platform';
import { dragRegion } from './titleBar';

type Mode = 'read' | 'edit' | 'source';
export type ZoomAction = 'zoom-in' | 'zoom-out' | 'zoom-reset';
type Session = { key: number; document: NativeDocument | null; name: string; original: string; draft: string; kind: 'file' | 'new' | 'example' };
type Notice = { kind: 'info' | 'error'; message: string };
const modeNames: Record<Mode, string> = { read: '읽기', edit: '편집', source: '고급 편집' };
// One Notion-style editor for reading (editable=false) and editing; lazy so the app shell loads first. 설계 §2 읽기 화면
const NotionEditor = lazy(() => import('./notion/NotionEditor').then(module => ({ default: module.NotionEditor })));
const ignoreReadChange = () => {};

function errorMessage(error: unknown): string {
  if (typeof error === 'object' && error && 'message' in error) return String(error.message);
  return String(error);
}
function isConflict(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'CONFLICT';
}

function CopyPathButton({ path, onError }: { path: string; onError: (message: string) => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copyPath() {
    setCopied(false);
    try {
      await writePlainClipboard(path);
      setCopied(true);
    } catch (error) {
      onError(`파일 경로를 복사하지 못했습니다. ${errorMessage(error)}`);
    }
  }

  const label = copied ? '파일 경로 복사됨' : '파일 경로 복사';
  return <button type="button" className={`icon-button status-copy${copied ? ' active' : ''}`}
    title={label} aria-label={label} onClick={copyPath}>
    {copied ? <Check size={14} /> : <Copy size={14} />}
  </button>;
}

// What the window (App) shares with every tab: theme, zoom, recent files, the sidebar and where documents open.
export type WindowShell = {
  dark: boolean; toggleTheme: () => void;
  recentFiles: RecentFile[]; hasMoreRecentFiles: boolean; showMoreRecentFiles: () => void;
  missingPaths: ReadonlySet<string>; forgetRecent: (path: string) => void; rememberRecent: (file: RecentFile) => void;
  /** An open file got another path (#124). */
  renamed: (from: string, to: string) => void;
  sidebarOpen: boolean; toggleSidebar: () => void;
  /** Headings kept at the top of the outline shown as one row, in every tab. */
  outlineFolded: boolean; foldOutline: (folded: boolean) => void;
  panelWidths: { sidebar: number; outline: number }; resizePanel: (panel: 'sidebar' | 'outline', width: number | null, done: boolean) => void;
  openPaths: (paths: string[]) => Promise<void>; open: () => Promise<void>; newDocument: () => void;
};
// What the window asks of a tab. The window owns shortcuts and menus and routes them to the active tab.
export type TabActions = {
  save: (as?: boolean) => Promise<boolean>; toggleEditing: () => Promise<void>; reload: () => Promise<void>; duplicate: () => Promise<void>; find: () => void;
  close: (quitting?: boolean) => Promise<boolean>; install: (seed: TabSeed) => void; pickBrowserFile: () => void;
  notify: (message: string) => void; showError: (error: unknown) => void; composing: () => boolean; blocked: () => boolean;
  toggleOutline: () => void;
  checkReview: () => void;
  hasApprovalShortcut: () => boolean;
  hasReview: () => boolean; moveReview: (direction: 1 | -1) => void; scrollToEnd: (direction: 1 | -1) => void;
  seed: () => Promise<TabSeed | null>;
};
type Props = { tabId: string; view: string; active: boolean; zoomPercent: number; zoomShown: number; seed: TabSeed | null; shell: WindowShell; onInfo: (tabId: string, info: TabInfo) => void; onTrashed: (tabId: string, path: string) => void; register: (tabId: string, actions: TabActions | null) => void };

function sessionFromSeed(seed: TabSeed | null): Session | null {
  return seed?.session ? { ...seed.session, key: Date.now() + Math.random() } : null;
}

function DocumentTabView({ tabId, view, active, zoomPercent, zoomShown, seed, shell, onInfo, onTrashed, register }: Props) {
  const { dark, recentFiles, missingPaths, sidebarOpen } = shell;
  const [session, setSession] = useState<Session | null>(() => sessionFromSeed(seed));
  const [mode, setMode] = useState<Mode>(() => (seed?.session ? seed.mode ?? 'read' : 'read'));
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; start: number } | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [headings, setHeadings] = useState<DocumentHeading[]>([]);
  // The outline keeps the heading the reader was looking at when its rows are replaced.
  const outlineRef = useRef<HTMLElement>(null);
  const outlineAt = useRef<OutlinePosition | null>(null);
  const showHeadings = useCallback((next: DocumentHeading[]) => { outlineAt.current = captureOutline(outlineRef.current); setHeadings(next); }, []);
  useLayoutEffect(() => {
    const saved = outlineAt.current; outlineAt.current = null;
    if (saved && outlineRef.current) restoreOutline(outlineRef.current, saved);
  }, [headings]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const proposal = session?.document?.proposal;
  const approvalDisabled = !!proposal?.conflict || proposal?.status === 'returned';
  const approvalShortcut = !!proposal && !approvalDisabled && mode !== 'read' && !isWindows();
  const editLabel = mode === 'read' ? '문서 편집' : proposal ? '승인하고 원본에 반영' : '저장하고 읽기로 돌아가기';
  const [guardOpen, setGuardOpen] = useState(false);
  const [conflictPath, setConflictPath] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const current = useRef(session);
  const busyRef = useRef(false);
  const guardResolver = useRef<((proceed: boolean) => void) | null>(null);
  const editorSnapshot = useRef<(() => string | null) | null>(null);
  const pageCopy = useRef<(() => Promise<void>) | null>(null); // toolbar "페이지 전체 복사", from the mounted editor
  const applyTitle = useRef<SettleTitle | null>(null); // the title field while editing
  const onTitleReady = useCallback((settle: SettleTitle | null) => { applyTitle.current = settle; }, []);
  const [pageCopyReady, setPageCopyReady] = useState(false);
  const pendingScroll = useRef<ReadingPosition | null>(seed?.scrollTop === undefined ? null : { top: seed.scrollTop });
  const stopRestoring = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => stopRestoring.current?.(), []);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const activeRef = useRef(active); activeRef.current = active;
  const compositionActive = useRef(false);
  const shared = useRef<SharedSnapshot | null>(null);
  const [sharedInfo, setSharedInfo] = useState<SharedSnapshot | null>(null);
  const self = useRef(view); self.current = view;
  const modeRef = useRef(mode); modeRef.current = mode;
  const publishQueue = useRef<Promise<void>>(Promise.resolve());
  const publishFailure = useRef<unknown>(null);
  const receiveShared = useRef<(snapshot: SharedSnapshot, replaceLocal?: boolean) => void>(() => {});
  const detachedGroups = useRef(new Set<string>());
  const yieldRequested = useRef(false);
  const handingOff = useRef(false);
  const firstDuplicate = useRef(false);
  const requestedMode = useRef<Mode>('edit');
  const requestTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actionRef = useRef<(TabActions & { yieldEditor: () => Promise<void> }) | null>(null);
  current.current = session;
  const dirty = session !== null && session.draft !== session.original;

  // Draft review: move by screens that hold changes, not by sentence.
  const reviewing = mode === 'edit' && session?.document?.reviewBase !== undefined;
  const [reviewStop, setReviewStop] = useState<ReviewStop | null>(null);
  useEffect(() => { setReviewStop(null); }, [session?.key, reviewing]);
  const moveReview = (direction: 1 | -1) => {
    if (!reviewing || !scrollRef.current) return;
    const stop = showReviewStop(scrollRef.current, direction);
    setReviewStop(stop);
    if (!stop) setNotice({ kind: 'info', message: '표시할 수정이 없습니다. 글자를 지우기만 한 곳과 서식만 바꾼 곳은 표시하지 않습니다.' });
  };
  /** Top (-1) or bottom (1) of the document; the caret stays where it is. In source mode the text field scrolls itself. */
  const scrollToEnd = (direction: 1 | -1) => {
    const scroll = scrollRef.current;
    if (!scroll || viewer) return;
    for (const area of [scroll, scroll.querySelector('.source-editor')]) area?.scrollTo({ top: direction < 0 ? 0 : area.scrollHeight, behavior: 'instant' });
    setReviewStop(null); // no longer at a stop
  };
  const [flash, setFlash] = useState<{ key: number; page: string; box: SectionBox } | null>(null);
  /**
   * Picked in the outline: slide there, then flash its section, so the eye finds it without comparing titles.
   * The flash is drawn over the page, not on the blocks (the editor would read a changed block as an edit).
   * The caret stays where it is (the outline buttons keep the focus in the editor).
   */
  const showHeading = (id: string) => {
    const scroll = scrollRef.current;
    const heading = Array.from(scroll?.querySelectorAll('[id]') ?? []).find(element => element.id === id);
    if (!scroll || !heading || !session) return;
    setReviewStop(null); // no longer at a stop
    setFlash(null);
    const page = `${session.key}-${mode}`;
    slideTo(scroll, () => headingTop(heading, scroll), () => {
      const box = sectionBox(heading, scroll);
      setFlash(box && { key: Date.now() + Math.random(), page, box });
    });
  };
  // The "top" button shows once the document (or the source text field) is scrolled down.
  const [scrolledDown, setScrolledDown] = useState(false);
  const checkScrolled = () => {
    const scroll = scrollRef.current;
    setScrolledDown(Math.max(scroll?.scrollTop ?? 0, scroll?.querySelector('.source-editor')?.scrollTop ?? 0) > 200);
  };
  // A tab behind another one is not laid out. When it comes forward, what follows the layout catches up at once.
  const shownBefore = useRef(active);
  useLayoutEffect(() => {
    if (active && !shownBefore.current) {
      // The browser scales scroll positions with the page zoom, but not those of a page it does not lay out.
      if (scrolledAt.current.zoom !== zoomPercent) for (const [area, { top, left }] of scrolledAt.current.areas) if (area.isConnected) area.scrollTo({ top, left, behavior: 'instant' });
      window.dispatchEvent(new Event('resize'));
    }
    if (active) scrolledAt.current.zoom = zoomPercent;
    shownBefore.current = active;
  }, [active, zoomPercent]);
  // Where the reader left every scrolled part of this tab: the document, a wide table or code block, the side lists.
  const scrolledAt = useRef({ zoom: zoomPercent, areas: new Map<Element, { top: number; left: number }>() });
  const rememberScrolled = (event: UIEvent) => {
    if (activeRef.current && event.target instanceof Element) scrolledAt.current.areas.set(event.target, { top: event.target.scrollTop, left: event.target.scrollLeft });
  };
  useEffect(() => { for (const area of scrolledAt.current.areas.keys()) if (!area.isConnected) scrolledAt.current.areas.delete(area); }, [active, mode, session?.key]); // do not hold replaced pages
  useLayoutEffect(checkScrolled, [mode, session?.key]); // a replaced view may be at its top without a scroll event

  const revealLabel = isWindows() ? '파일 탐색기' : 'Finder';
  // Status-bar path opens only with ⌘ (Windows: Ctrl) + click, so a plain click can select the text (#34).
  const revealKey = isWindows() ? 'Ctrl' : '⌘';
  const withRevealKey = (event: { metaKey: boolean; ctrlKey: boolean }) => isWindows() ? event.ctrlKey : event.metaKey;
  const [pathKeyHeld, setPathKeyHeld] = useState(false);
  const pathHovered = useRef(false);
  useEffect(() => {
    const update = (event: KeyboardEvent) => { if (pathHovered.current) setPathKeyHeld(withRevealKey(event)); };
    window.addEventListener('keydown', update); window.addEventListener('keyup', update);
    return () => { window.removeEventListener('keydown', update); window.removeEventListener('keyup', update); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const showError = useCallback((error: unknown) => setNotice({ kind: 'error', message: errorMessage(error) }), []);
  const publishShared = useCallback((draft: string) => {
    const link = shared.current;
    if (!link || link.editor !== self.current) return;
    publishQueue.current = publishQueue.current.then(async () => {
      const snapshot = await native.sharedUpdate(self.current, link.epoch, draft);
      receiveShared.current(snapshot);
      publishFailure.current = null;
    }).catch(error => { publishFailure.current = error; showError(error); });
  }, [showError]);
  async function flushShared() { await publishQueue.current; if (publishFailure.current) throw publishFailure.current; }
  const updateContent = useCallback((text: string) => {
    const active = current.current;
    if (!active || (shared.current && shared.current.editor !== self.current)) return;
    const draft = applyUserEdit(active.original, active.draft, text);
    if (active.draft === draft) return;
    const next = { ...active, draft }; current.current = next; setSession(next);
    publishShared(draft);
  }, [publishShared]);
  const restoreDocumentScroll = useCallback(() => {
    const saved = pendingScroll.current;
    if (!saved || !scrollRef.current) return;
    pendingScroll.current = null;
    stopRestoring.current?.();
    stopRestoring.current = restorePosition(scrollRef.current, saved);
  }, []);
  useLayoutEffect(() => {
    if (mode === 'source') restoreDocumentScroll();
  }, [mode, session?.key, restoreDocumentScroll]);
  const rememberDocumentScroll = () => { pendingScroll.current = capturePosition(scrollRef.current); };
  const onPageCopyReady = useCallback((copy: (() => Promise<void>) | null) => { pageCopy.current = copy; setPageCopyReady(!!copy); }, []);
  // The whole page in the copy formats (Notion's blocks JSON with the app heading colors), to paste into Notion at once.
  const copyPage = () => { void pageCopy.current?.().catch(error => showError(`클립보드에 복사하지 못했습니다. ${errorMessage(error)}`)); };
  const onEditorSnapshotReady = useCallback((read: (() => string | null) | null) => {
    editorSnapshot.current = read;
    if (read) restoreDocumentScroll();
  }, [restoreDocumentScroll]);
  const collectEditorChanges = useCallback(() => {
    const active = current.current;
    const text = editorSnapshot.current?.();
    if (!active || text === null || text === undefined) return;
    updateContent(text);
  }, [updateContent]);

  /** Before saving, leaving or handing the document over: a title still being typed counts. False = it was refused. */
  const settleTitle = async () => !applyTitle.current || applyTitle.current();
  /** The title is the file name: changing it renames the file at once (#124). A document without a file only takes the name. */
  async function rename(text: string): Promise<string | null> {
    while (busyRef.current) await new Promise(resolve => setTimeout(resolve, 20)); // a save that is still writing the old path
    const before = current.current;
    if (!before) return null;
    const next = renamedFile(before.name, text);
    if ('error' in next) { showError(next.error); return null; }
    if (next.name === before.name) return pageTitle(before.name);
    try {
      const moved = before.document && await native.renameDocument(before.document.path, next.name);
      const active = current.current; // typing went on meanwhile
      if (active?.key !== before.key) return null;
      const document = moved && active.document ? { ...active.document, ...moved } : active.document;
      const after = { ...active, document, name: moved?.name ?? next.name };
      if (moved) shell.renamed(before.document!.path, moved.path);
      current.current = after; setSession(after); setNotice(null);
      if (document && shared.current) { await flushShared(); receiveShared.current(await native.sharedCommit(self.current, document, active.original)); }
      return pageTitle(after.name);
    } catch (error) { showError(error); return null; }
  }
  useEffect(() => { if (!active) void settleTitle(); }, [active]); // a tab sent to the back loses the focus without a blur

  const chooseMode = useCallback((next: Mode, content = current.current?.draft ?? '') => {
    if (next === 'edit') {
      const reasons = richEditLimitations(content);
      if (reasons.length) {
        modeRef.current = 'read'; setMode('read');
        setNotice({ kind: 'info', message: `문서 편집으로 저장하면 바뀌는 형식이 있습니다: ${reasons.join(', ')}. 형식을 보존하도록 읽기 화면을 유지했습니다. 더 보기의 ‘고급: Markdown 원문 편집’에서 고칠 수 있습니다.` });
        return;
      }
    }
    setNotice(null);
    modeRef.current = next; setMode(next);
  }, []);

  receiveShared.current = (snapshot, replaceLocal = false) => {
    const previous = shared.current;
    if (detachedGroups.current.has(snapshot.id) || (previous && (snapshot.id !== previous.id || snapshot.version < previous.version || (snapshot.version === previous.version && !replaceLocal)))) return;
    const wasOwner = previous?.editor === self.current;
    const owner = snapshot.editor === self.current;
    shared.current = snapshot; setSharedInfo(snapshot);
    if (owner || snapshot.pending !== self.current) { if (requestTimeout.current) clearTimeout(requestTimeout.current); requestTimeout.current = null; }
    const active = current.current;
    const keepDraft = !replaceLocal && (wasOwner || firstDuplicate.current) && owner && modeRef.current !== 'read';
    if (replaceLocal) editorSnapshot.current = null;
    const next: Session = { ...snapshot.data, draft: keepDraft && active ? active.draft : snapshot.data.draft, key: replaceLocal ? Date.now() + Math.random() : active?.key ?? Date.now() + Math.random() };
    if (active?.draft !== next.draft || wasOwner !== owner || replaceLocal) rememberDocumentScroll();
    current.current = next; setSession(next);
    if (!owner && modeRef.current !== 'read') { editorSnapshot.current = null; chooseMode('read'); }
    else if (owner && !wasOwner && !firstDuplicate.current) chooseMode(requestedMode.current, next.draft);
  };

  async function leaveShared(discardApproved = false) {
    if (!shared.current) return true;
    collectEditorChanges();
    await flushShared();
    try { await native.sharedDetach(self.current, discardApproved); }
    catch (error) {
      if (!(typeof error === 'object' && error && 'code' in error && error.code === 'UNSAVED_SHARED')) throw error;
      const wasBusy = busyRef.current;
      busyRef.current = false; setBusy(false);
      try {
        const latest = await native.sharedSnapshot(self.current); if (latest) receiveShared.current(latest);
        if (!await guardChanges()) return false;
        await native.sharedDetach(self.current, true);
      } finally { busyRef.current = wasBusy; setBusy(wasBusy); }
    }
    detachedGroups.current.add(shared.current.id);
    shared.current = null; setSharedInfo(null); publishFailure.current = null;
    return true;
  }

  async function requestEditing(next: Mode = 'edit') {
    if (!await settleTitle()) return;
    collectEditorChanges();
    if (next === 'edit' && richEditLimitations(current.current?.draft ?? '').length) { chooseMode(next); return; }
    requestedMode.current = next;
    if (!shared.current) { rememberDocumentScroll(); chooseMode(next); return; }
    if (shared.current.editor === self.current) { rememberDocumentScroll(); chooseMode(next); return; }
    receiveShared.current(await native.sharedRequestEdit(self.current));
    if (shared.current.editor !== self.current) {
      setNotice({ kind: 'info', message: '마지막 입력을 반영한 뒤 편집 위치를 옮깁니다.' });
      requestTimeout.current = setTimeout(() => {
        void native.sharedCancelRequest(self.current).then(snapshot => { receiveShared.current(snapshot); showError('편집 창의 응답을 받지 못했습니다. 기존 내용은 유지했습니다.'); }).catch(showError);
      }, 15000);
    }
  }

  async function yieldEditor() {
    if (!shared.current || shared.current.editor !== self.current) return;
    yieldRequested.current = true;
    await settleTitle();
    if (busyRef.current || guardResolver.current || conflictPath || compositionActive.current || handingOff.current) return;
    handingOff.current = true; yieldRequested.current = false;
    try {
      collectEditorChanges(); await flushShared(); collectEditorChanges(); await flushShared();
      const link = shared.current, active = current.current;
      if (link && active) receiveShared.current(await native.sharedYield(self.current, link.epoch, active.draft));
    } catch (error) { showError(error); }
    finally { handingOff.current = false; }
  }

  async function duplicate() {
    if (!await settleTitle()) return;
    if (current.current?.document?.proposal) return;
    if (!current.current || busyRef.current || guardResolver.current || conflictPath || compositionActive.current) return;
    collectEditorChanges(); busyRef.current = true; setBusy(true);
    firstDuplicate.current = !shared.current;
    requestedMode.current = modeRef.current;
    try {
      await flushShared();
      receiveShared.current(await native.duplicateWindow(self.current, current.current!, modeRef.current !== 'read'));
      // Window creation can take time. Publish input collected after registration.
      collectEditorChanges();
      if (firstDuplicate.current && current.current && shared.current?.data.draft !== current.current.draft) publishShared(current.current.draft);
      await flushShared();
    } catch (error) { showError(error); }
    finally { firstDuplicate.current = false; busyRef.current = false; setBusy(false); }
  }

  function installDocument(document: NativeDocument | null, content: string, name: string, kind: Session['kind'], preferredMode?: Mode, position?: ReadingPosition) {
    setFindOpen(false);
    setPrompt(null);
    editorSnapshot.current = null;
    stopRestoring.current?.();
    pendingScroll.current = position ?? { top: 0 };
    compositionActive.current = false;
    const next = { key: Date.now() + Math.random(), document, name, original: content, draft: content, kind };
    current.current = next;
    setSession(next);
    if (!position) setHeadings([]); // the same document again: its rows stay until the new page reports its own, or the panel would go back to its top
    setNotice(null);
    setConflictPath(null);
    setSettingsOpen(false);
    chooseMode(document?.reviewBase !== undefined ? 'edit' : preferredMode ?? 'read', content);
  }

  async function decide(action: Exclude<Prompt, 'preview'>, author: string) {
    setPrompt(null);
    if (!await settleTitle()) return;
    if (busyRef.current || compositionActive.current || shared.current) return;
    collectEditorChanges();
    const snapshot = current.current;
    if (!snapshot?.document) return;
    if (action === 'start' && snapshot.draft !== snapshot.original) {
      showError('편집 중인 문서를 저장한 다음 시작해 주세요.'); return;
    }
    if (action === 'request' && snapshot.draft === (snapshot.document.proposal?.preservedOriginal ?? snapshot.document.reviewBase)) {
      showError('원본과 다른 부분이 없습니다. 수정한 뒤 검토를 요청해 주세요.'); return;
    }
    busyRef.current = true; setBusy(true);
    try {
      const saved = await native.changeProposal(snapshot.document, action, snapshot.draft, author);
      installDocument(saved, saved.content, saved.name, 'file', undefined, capturePosition(scrollRef.current));
      if (action === 'approve') setNotice({ kind: 'info', message: '승인한 내용을 원본에 반영했습니다.' });
    } catch (error) {
      if (isConflict(error)) setConflictPath(snapshot.document.path);
      else showError(error);
    } finally { busyRef.current = false; setBusy(false); }
  }

  async function save(as = false, done = false): Promise<boolean> {
    if (prompt) return false;
    if (!await settleTitle()) return false;
    if (shared.current?.editor && shared.current.editor !== self.current) {
      setNotice({ kind: 'info', message: '편집을 누른 뒤 공유 문서를 저장해 주세요.' }); return false;
    }
    collectEditorChanges();
    const snapshot = current.current;
    if (!snapshot || busyRef.current) return false;
    if (!isNative()) {
      setNotice({ kind: 'info', message: '브라우저 미리보기에서는 컴퓨터 파일을 저장하지 않습니다. 마크다움 앱에서 저장해 주세요.' });
      return false;
    }
    const reviewing = snapshot.document?.reviewBase !== undefined;
    if (!as && snapshot.document && snapshot.draft === snapshot.original && !(done && reviewing)) return true;
    busyRef.current = true;
    setBusy(true);
    const releaseAfterSave = !!shared.current && !shared.current.editor;
    try {
      if (releaseAfterSave) {
        requestedMode.current = modeRef.current;
        receiveShared.current(await native.sharedRequestEdit(self.current));
        if (shared.current?.editor !== self.current) return false;
      }
      await flushShared();
      const saved = as || !snapshot.document
        ? await saveDocumentAs(snapshot.draft, snapshot.document?.path ?? `${snapshot.name.replace(/\.(md|markdown)$/i, '')}.md`)
        : reviewing ? await saveDocument(snapshot.document, snapshot.draft, done)
        : await saveDocument(snapshot.document, snapshot.draft);
      if (!saved) return false;
      collectEditorChanges();
      const latest = current.current;
      const safeToLeave = latest?.key === snapshot.key && latest.draft === snapshot.draft;
      if (latest?.key === snapshot.key) current.current = { ...latest, document: saved, name: saved.name, kind: 'file', original: saved.content, draft: safeToLeave ? saved.content : latest.draft };
      setSession(previous => {
        if (!previous || previous.key !== snapshot.key) return previous;
        const next = { ...previous, document: saved, name: saved.name, kind: 'file' as const, original: saved.content, draft: previous.draft === snapshot.draft ? saved.content : previous.draft };
        current.current = next;
        return next;
      });
      setNotice({ kind: 'info', message: saved.proposal && safeToLeave ? '드래프트에 저장했습니다. 원본은 그대로입니다.' : safeToLeave ? '파일에 저장했습니다.' : '파일에 저장했습니다. 저장 중 추가한 변경 사항은 아직 저장하지 않았습니다.' });
      setConflictPath(null);
      if (shared.current) {
        await flushShared(); receiveShared.current(await native.sharedCommit(self.current, saved, snapshot.draft));
        collectEditorChanges(); await flushShared();
        if (releaseAfterSave) receiveShared.current(await native.sharedRelease(self.current));
      }
      return safeToLeave && current.current?.draft === current.current?.original;
    } catch (error) {
      if (isConflict(error) && snapshot.document) setConflictPath(snapshot.document.path);
      else showError(error);
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  }

  async function trash() {
    const snapshot = current.current;
    if (!snapshot?.document || modeRef.current !== 'read' || snapshot.draft !== snapshot.original
      || busyRef.current || guardResolver.current || conflictPath || handingOff.current
      || (shared.current && shared.current.members.length > 1)) return;
    busyRef.current = true; setBusy(true);
    try {
      if (!await leaveShared()) return;
      await native.trashDocument(snapshot.document);
      onTrashed(tabId, snapshot.document.path);
    } catch (error) { showError(error); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function guardChanges(keepInOtherViews = false): Promise<boolean> {
    collectEditorChanges();
    if (keepInOtherViews && shared.current && shared.current.members.length > 1) return true;
    const active = current.current;
    if (!active || active.draft === active.original) return true;
    if (guardResolver.current) return false;
    setGuardOpen(true);
    return new Promise(resolve => { guardResolver.current = resolve; });
  }

  function answerGuard(proceed: boolean) {
    setGuardOpen(false);
    guardResolver.current?.(proceed);
    guardResolver.current = null;
  }

  // Documents open in tabs: the window decides between this empty tab, an existing tab or a new tab.
  const open = () => shell.open();
  const openPaths = (paths: string[]) => shell.openPaths(paths);
  const newDocument = () => shell.newDocument();

  function install(next: TabSeed) {
    if (!next.session) return;
    installDocument(next.session.document, next.session.original, next.session.name, next.session.kind, next.mode, next.scrollTop === undefined ? undefined : { top: next.scrollTop });
    if (next.session.draft !== next.session.original) { const changed = { ...current.current!, draft: next.session.draft }; current.current = changed; setSession(changed); }
  }

  // The whole tab, to move it to another window. Input still in the editor and links are settled first.
  async function tabSeed(): Promise<TabSeed | null> {
    if (!await settleTitle()) return null;
    if (busyRef.current || guardResolver.current || conflictPath || compositionActive.current || handingOff.current) return null;
    collectEditorChanges();
    await flushShared();
    const active = current.current;
    const { key: _key, ...data } = active ?? { key: 0 };
    return { session: active ? data as Omit<Session, 'key'> : null, mode: modeRef.current, scrollTop: scrollRef.current?.scrollTop ?? 0, view: shared.current ? self.current : undefined };
  }

  async function replaceFromDisk(path: string): Promise<boolean> {
    const snapshot = current.current;
    if (!snapshot || busyRef.current) return false;
    busyRef.current = true; setBusy(true);
    try {
      await flushShared();
      const link = shared.current;
      const document = await openPath(path);
      collectEditorChanges();
      if (current.current?.key !== snapshot.key || current.current.draft !== snapshot.draft) {
        setNotice({ kind: 'info', message: '새 입력을 보호하도록 새로고침을 중단했습니다. 편집을 마친 뒤 다시 눌러 주세요.' });
        return false;
      }
      if (link) {
        // Freeze input only during the atomic hub replacement, after disk IO.
        handingOff.current = true;
        receiveShared.current(await native.sharedReplace(self.current, link.version, { document, name: document.name, original: document.content, draft: document.content, kind: 'file' }), true);
      } else installDocument(document, document.content, document.name, 'file', modeRef.current, capturePosition(scrollRef.current));
      setConflictPath(null);
      setNotice(null);
      return true;
    } catch (error) { showError(error); setConflictPath(null); return false; }
    finally { handingOff.current = false; busyRef.current = false; setBusy(false); }
  }

  // Finder may ask for a document already displayed in this window. Never
  // replace a live editing session or interrupt a shared editor.
  async function checkReview() {
    const snapshot = current.current;
    const safe = () => current.current === snapshot && modeRef.current === 'read'
      && !busyRef.current && !guardResolver.current && !shared.current && !conflictPath;
    if (!snapshot?.document || snapshot.document.proposal || prompt || snapshot.draft !== snapshot.original || !safe()) return;
    try {
      const doc = await native.openPendingReview(snapshot.document.path);
      if (doc && safe()) installDocument(doc, doc.content, doc.name, 'file', undefined, capturePosition(scrollRef.current));
    } catch (error) { if (safe()) showError(error); }
  }

  async function reload() {
    if (prompt) return;
    if (!await settleTitle()) return;
    if (!current.current?.document || busyRef.current || guardResolver.current || conflictPath || compositionActive.current) return;
    if (shared.current?.editor && shared.current.editor !== self.current) { setNotice({ kind: 'info', message: '편집 중인 창에서 새로고침해 주세요.' }); return; }
    if (!await guardChanges() || busyRef.current) return;
    const path = current.current?.document?.path;
    if (path) await replaceFromDisk(path);
  }

  async function toggleEditing() {
    if (prompt) return;
    if (!await settleTitle()) return;
    if (!current.current || busyRef.current || guardResolver.current || conflictPath || compositionActive.current || handingOff.current) return;
    if (mode === 'read') { try { await requestEditing(); } catch (error) { showError(error); } return; }
    collectEditorChanges();
    if (!isNative()) {
      rememberDocumentScroll();
      chooseMode('read');
      setNotice({ kind: 'info', message: '브라우저 미리보기에서는 파일을 저장하지 않습니다. 편집한 내용은 현재 화면에 남아 있습니다.' });
      return;
    }
    if (current.current.document?.proposal) {
      if (!current.current.document.proposal.conflict && current.current.document.proposal.status !== 'returned' && !shared.current) setPrompt('approve');
      return;
    }
    if (await save(false, true)) {
      if (shared.current) { try { receiveShared.current(await native.sharedRelease(self.current)); } catch (error) { showError(error); return; } }
      rememberDocumentScroll(); chooseMode('read');
    }
  }

  async function close(quitting = false): Promise<boolean> {
    if (prompt) return false;
    if (!await settleTitle()) return false;
    const approved = quitting || !shared.current || shared.current.members.length <= 1;
    if (busyRef.current || !await guardChanges(!quitting)) return false;
    busyRef.current = true; setBusy(true);
    try {
      await flushShared();
      if (quitting && shared.current && current.current?.draft !== current.current?.original) receiveShared.current(await native.sharedDiscard(self.current), true);
      return await leaveShared(approved);
    } catch (error) { showError(error); return false; }
    finally { busyRef.current = false; setBusy(false); }
  }

  const find = () => {
    if (!current.current || guardResolver.current || conflictPath) return;
    setFindOpen(true);
    const field = rootRef.current?.querySelector<HTMLInputElement>('[aria-label="문서에서 찾기"]');
    field?.focus({ preventScroll: true }); field?.select();
  };
  // Document images open large: one click while reading, a double click while editing (one click selects the block).
  function viewImage(target: EventTarget, editing: boolean) {
    if ((mode === 'edit') !== editing || mode === 'source') return false;
    const picked = (target as Element).closest?.('.nb-block[data-type="image"] img');
    const all = Array.from(scrollRef.current?.querySelectorAll<HTMLImageElement>('.nb-block[data-type="image"] img') ?? []).filter(img => img.getAttribute('src'));
    const start = all.indexOf(picked as HTMLImageElement);
    if (start === -1) return false;
    setViewer({ images: all.map(img => ({ src: img.getAttribute('src')!, caption: img.closest<HTMLElement>('.nb-image')?.dataset.caption ?? '' })), start });
    return true;
  }
  const toggleSidebar = shell.toggleSidebar;
  const toggleOutline = () => { if (current.current) setOutlineOpen(value => !value); };
  actionRef.current = {
    find, toggleOutline, save, close, toggleEditing, reload, checkReview, duplicate, yieldEditor, install, seed: tabSeed,
    hasApprovalShortcut: () => approvalShortcut && !viewer && !settingsOpen && !shared.current,
    hasReview: () => reviewing && !viewer, moveReview, scrollToEnd,
    pickBrowserFile: () => input.current?.click(),
    notify: message => setNotice({ kind: 'info', message }), showError,
    composing: () => compositionActive.current, blocked: () => !!prompt || busyRef.current || !!guardResolver.current || !!conflictPath,
  };
  useEffect(() => {
    const call = <K extends keyof TabActions>(name: K) => ((...args: unknown[]) => (actionRef.current![name] as (...values: unknown[]) => unknown)(...args)) as TabActions[K];
    register(tabId, { save: call('save'), toggleEditing: call('toggleEditing'), hasApprovalShortcut: call('hasApprovalShortcut'), hasReview: call('hasReview'), moveReview: call('moveReview'), scrollToEnd: call('scrollToEnd'), reload: call('reload'), checkReview: call('checkReview'), duplicate: call('duplicate'), find: call('find'), toggleOutline: call('toggleOutline'), close: call('close'), install: call('install'), pickBrowserFile: call('pickBrowserFile'), notify: call('notify'), showError: call('showError'), composing: call('composing'), blocked: call('blocked'), seed: call('seed') });
    return () => register(tabId, null);
  }, [tabId, register]);
  useEffect(() => { onInfo(tabId, { name: session?.name ?? null, path: session?.document?.path ?? null, dirty, empty: session === null }); }, [tabId, onInfo, session?.name, session?.document?.path, dirty, session === null]);

  useEffect(() => { if (!busy && !guardOpen && !conflictPath && yieldRequested.current) void actionRef.current?.yieldEditor(); }, [busy, guardOpen, conflictPath]);


  useEffect(() => {
    const file = session?.document;
    if (file) shell.rememberRecent({ path: file.path, name: file.name });
  }, [session?.key, session?.document?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (active) document.title = session ? `${dirty ? '● ' : ''}${session.name} — 마크다움` : '마크다움';
  }, [active, session?.name, dirty]);

  useEffect(() => {
    let disposed = false;
    const unlisten: (() => void)[] = [];
    async function register() {
      try {
        const stopShared = await native.onSharedDocument(view, snapshot => receiveShared.current(snapshot), () => { void actionRef.current?.yieldEditor(); });
        if (disposed) { stopShared(); return; } unlisten.push(stopShared);
        const sharedInitial = await native.sharedSnapshot(view);
        if (!disposed && sharedInitial) receiveShared.current(sharedInitial);
      } catch (error) { if (!disposed) showError(error); }
    }
    void register();
    // Composition belongs to the visible tab; hidden tabs are inert.
    const compositionStart = () => { if (activeRef.current) compositionActive.current = true; };
    const compositionEnd = () => { compositionActive.current = false; if (yieldRequested.current) requestAnimationFrame(() => { void actionRef.current?.yieldEditor(); }); };
    window.addEventListener('compositionstart', compositionStart, true);
    window.addEventListener('compositionend', compositionEnd, true);
    return () => { disposed = true; if (requestTimeout.current) clearTimeout(requestTimeout.current); unlisten.forEach(stop => stop()); window.removeEventListener('compositionstart', compositionStart, true); window.removeEventListener('compositionend', compositionEnd, true); };
  }, [showError, view]);

  useEffect(() => {
    if (!guardOpen && !conflictPath) return;
    const dialog = rootRef.current?.querySelector<HTMLElement>(conflictPath ? '.conflict-backdrop .dialog' : '.dialog');
    const buttons = () => Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    buttons()[0]?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (conflictPath) setConflictPath(null); else answerGuard(false);
      }
      if (event.key !== 'Tab') return;
      const items = buttons();
      const first = items[0], last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    window.addEventListener('keydown', trap, true);
    return () => window.removeEventListener('keydown', trap, true);
  }, [guardOpen, conflictPath]);

  async function browserFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const bytes = await file.arrayBuffer();
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      installDocument(null, content, file.name, 'file');
      setNotice({ kind: 'info', message: '브라우저 미리보기입니다. 파일 저장과 Finder에서 열기는 마크다움 앱에서 사용할 수 있습니다.' });
    } catch { showError('UTF-8 마크다운 파일을 읽을 수 없습니다. 파일 형식과 문자 인코딩을 확인해 주세요.'); }
  }

  async function followLink(href: string) {
    if (/^(https?:|mailto:)/i.test(href)) {
      if (isNative()) {
        try { await native.openExternal(href); } catch (error) { showError(error); }
      } else window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    const path = current.current?.document?.path;
    const target = path ? resolveLocalLink(path, href) : null;
    if (target && isNative()) {
      // Markdown opens in a tab; any other local file or folder in its default app.
      if (isMarkdownPath(target.path)) await openPaths([target.path]);
      else await native.openLocal(target.path, target.fragment).catch(showError);
    } else setNotice({ kind: 'info', message: `이 링크는 현재 화면에서 열 수 없습니다: ${href}` });
  }

  const trashUnavailable = proposal ? '드래프트를 먼저 검토해 주세요.' : sharedInfo && sharedInfo.members.length > 1 ? '같은 문서를 연 다른 탭을 먼저 닫아 주세요.'
    : mode !== 'read' || dirty ? '편집을 마친 뒤 휴지통으로 이동할 수 있습니다.' : null;
  const moreRecent = shell.hasMoreRecentFiles && <button className="button quiet recent-more" aria-label="최근 파일 더 보기" onClick={shell.showMoreRecentFiles}>더 보기</button>;

  return <div ref={rootRef} className={`app-shell tab-page${active ? '' : ' inactive'}`} inert={!active} aria-hidden={active ? undefined : true} onScrollCapture={rememberScrolled}>
    <input ref={input} className="sr-only" type="file" accept=".md,.markdown,text/markdown,text/plain" onChange={browserFile} aria-label="마크다운 파일 선택" />
    <div className="app-content" inert={guardOpen || !!conflictPath || !!prompt || (busy && !!proposal)}>
    <header className="toolbar" style={{ '--zoom': zoomPercent / 100 } as CSSProperties} {...dragRegion('deep')}>
      <div className="toolbar-start">
        {session && <button className={`icon-button sidebar-toggle ${sidebarOpen ? 'active' : ''}`} aria-label="사이드바 열기 또는 닫기" {...hoverTip('사이드바', isWindows() ? '⌘\\' : '⌘⇧R, ⌘\\')} aria-keyshortcuts={isWindows() ? 'Control+\\' : 'Meta+Shift+R Meta+\\'} aria-pressed={sidebarOpen} onClick={toggleSidebar}><PanelLeft size={18} /></button>}
        <button className="button quiet new-button" {...hoverTip('새로 만들기', '⌘T', busy)} onClick={() => void newDocument()} disabled={busy}><FilePlus2 size={17} /><span>새로 만들기</span></button>
        <button className="button quiet open-button" {...hoverTip('열기', '⌘O', busy)} onClick={() => void open()} disabled={busy}><FolderOpen size={17} /><span>열기</span></button>
        {session && <button className="button quiet save-button" {...hoverTip('저장하기', '⌘S', busy)} onClick={() => void save()} disabled={busy}><Save size={17} /><span>저장하기</span>{dirty && <span className="dirty-dot" aria-label="저장하지 않은 변경 사항" />}</button>}
        {session?.document && isNative() && session.document.reviewBase === undefined && (mode === 'read' || !dirty) &&
          <button className="button proposal-start" disabled={busy || dirty || !!sharedInfo} {...hoverTip(sharedInfo ? '같은 문서의 다른 창을 닫고 시작하세요.' : '원본을 유지한 채 수정하기', '', busy || dirty || !!sharedInfo)} onClick={() => setPrompt('start')}>드래프트 시작</button>}
        {reviewing && <div className="review-nav" role="group" aria-label="수정한 화면 이동">
          <span>수정 {reviewStop && <span className="review-stop" role="status">{reviewStop.index}/{reviewStop.total}</span>}</span>
          <button aria-label="이전 수정 화면으로 이동" onClick={() => moveReview(-1)} aria-keyshortcuts={ariaShortcut('Meta+G')} {...hoverTip('이전 수정 화면으로 이동', '⌘G')}><ArrowUp size={15} /></button>
          <button aria-label="다음 수정 화면으로 이동" onClick={() => moveReview(1)} aria-keyshortcuts={ariaShortcut('Meta+B')} {...hoverTip('다음 수정 화면으로 이동', '⌘B')}><ArrowDown size={15} /></button>
        </div>}
      </div>
      <div className="toolbar-end">
        {session && <button className="icon-button" aria-label="페이지 전체 복사" {...hoverTip('페이지 전체 복사', '', !pageCopyReady)} disabled={!pageCopyReady} onClick={copyPage}><ClipboardCopy size={18} /></button>}
        {session && <button className="icon-button" aria-label="찾기" {...hoverTip('찾기', '⌘F')} onClick={find}><Search size={18} /></button>}
        {session && <button className="icon-button duplicate-button" aria-label="같은 문서 새 창" {...hoverTip('같은 문서 새 창', '', busy || !!proposal || !isNative())} disabled={busy || !!proposal || !isNative()} onClick={() => void duplicate()}><CopyPlus size={18} /></button>}
        {session && <button className="icon-button reload-button" aria-label="새로고침" {...hoverTip('새로고침', '⌘R', busy || !session.document || !!(sharedInfo?.editor && sharedInfo.editor !== self.current))} aria-keyshortcuts={ariaShortcut('Meta+R')} disabled={busy || !session.document || !!(sharedInfo?.editor && sharedInfo.editor !== self.current)} onClick={() => void reload()}><RefreshCw size={18} /></button>}
        {session && <button className={`icon-button outline-toggle ${outlineOpen ? 'active' : ''}`} {...hoverTip('목차', isWindows() ? '' : '⌘⇧T')} aria-keyshortcuts={isWindows() ? undefined : 'Meta+Shift+T'} aria-label="목차 열기 또는 닫기" aria-pressed={outlineOpen} onClick={toggleOutline}><List size={19} /></button>}
        {session?.document && isNative() && !isWindows() && <button className="icon-button" aria-label="휴지통으로 이동" {...hoverTip(trashUnavailable ?? '휴지통으로 이동', '', busy || !!trashUnavailable)} disabled={busy || !!trashUnavailable} onClick={() => void trash()}><Trash2 size={18} /></button>}
        {session && <button className={`button edit-toggle ${mode !== 'read' ? 'editing' : ''}`} aria-label={editLabel}
          {...hoverTip(editLabel, approvalShortcut ? '⌘E, ⌘↵' : '⌘↵', busy || approvalDisabled)}
          aria-keyshortcuts={approvalShortcut ? 'Meta+E Meta+Enter' : ariaShortcut('Meta+Enter')}
          aria-pressed={mode !== 'read'} disabled={busy || approvalDisabled} onClick={() => void toggleEditing()}>
          {mode === 'read' ? <PencilLine size={16} /> : <Check size={16} />}<span>{busy ? '처리 중…' : mode === 'read' ? '편집' : proposal ? '승인' : '완료'}</span>
        </button>}
        <button className="icon-button theme-toggle" aria-label={dark ? '밝은 모드로 전환' : '다크모드 켜기'} {...hoverTip(dark ? '밝은 모드로 전환' : '다크모드 켜기')} aria-pressed={dark} onClick={shell.toggleTheme}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
        <div className="settings-anchor" {...dragRegion('false')}>
          <button className="icon-button" aria-label="더 보기" {...hoverTip('더 보기')} aria-expanded={settingsOpen} onClick={() => setSettingsOpen(value => !value)}><MoreHorizontal size={21} /></button>
          {settingsOpen && <><button className="menu-backdrop" aria-label="메뉴 닫기" onClick={() => setSettingsOpen(false)} /><div className="settings-menu">
            <button disabled={!session || busy} onClick={() => { setSettingsOpen(false); void save(true); }}><Save size={16} />다른 이름으로 저장<span className="shortcut">{shortcutText('⇧⌘S')}</span></button>
            <div className="menu-rule" />
            <button disabled={!session || busy} onClick={() => { setSettingsOpen(false); void requestEditing('source').catch(showError); }}><Braces size={16} />고급: Markdown 원문 편집</button>
          </div></>}
        </div>
      </div>
    </header>
    <div className="tab-strip-space" aria-hidden="true" />{/* the window's one tab strip sits here */}
    {proposal && <ProposalBar info={proposal} disabled={busy} prompt={setPrompt} />}
    {session && <FindBar open={findOpen} documentKey={session.key} onClose={() => setFindOpen(false)} />}

    {notice && <div className={`notice ${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}><span>{notice.message}</span><button className="icon-button" aria-label="안내 닫기" onClick={() => setNotice(null)}><X size={16} /></button></div>}

    {!session ? <main className="empty-state with-recent"><div className="empty-file"><FileText size={43} strokeWidth={1.15} /><span>md</span></div><h1>마크다운 파일을 열어 주세요</h1><p>내 컴퓨터의 문서를 편안하게 읽고 편집합니다.</p><button className="button primary" onClick={() => void open()}><FolderOpen size={18} />파일 열기<span className="keycap">{shortcutText('⌘O')}</span></button><div className="empty-links"><button onClick={() => void newDocument()}>새 문서</button><span>·</span><button onClick={() => installDocument(null, EXAMPLE_MARKDOWN, '마크다운 예시.md', 'example')}>예시 문서 둘러보기</button></div><section className="recent-files" aria-label="최근 파일"><h2>최근 파일</h2>{recentFiles.length === 0 && <p className="recent-empty">최근에 연 파일이 없습니다.<br />파일을 열면 여기에 표시합니다.</p>}{recentFiles.map(file => <button key={file.path} className="recent-file" title={file.path} disabled={busy} onClick={() => void openPaths([file.path])}><FileText size={18} /><span><strong>{file.name}</strong><small>{parentFolder(file.path)}</small></span></button>)}{moreRecent}</section><small className="empty-hint">.md 또는 .markdown 파일을 이 창으로 끌어올 수도 있습니다.</small></main> : <div className="workspace">
      {sidebarOpen && <aside className="recent-sidebar" aria-label="최근 연 파일" style={{ width: shell.panelWidths.sidebar }}><div className="recent-sidebar-label">최근 연 파일</div>{recentFiles.length === 0 && <p className="recent-sidebar-empty">최근에 연 파일이 없습니다.</p>}{recentFiles.map(file => {
        const isCurrent = file.path === session.document?.path, missing = !isCurrent && missingPaths.has(file.path);
        return <div key={file.path} className={`recent-row ${isCurrent ? 'current' : ''} ${missing ? 'missing' : ''}`}><button className="recent-open" title={missing ? '파일을 찾을 수 없습니다. 옮겼거나 지웠을 수 있습니다.' : file.path} aria-current={isCurrent ? 'true' : undefined} disabled={missing} onClick={() => { if (!isCurrent) void openPaths([file.path]); }}><FileText size={16} /><span><span className="recent-name">{file.name}</span><small>{missing ? '파일을 찾을 수 없음' : folderLabel(file.path)}</small></span></button>{!isCurrent && <button className="icon-button recent-forget" aria-label={`${file.name} 목록에서 빼기`} title="목록에서 빼기" onClick={() => shell.forgetRecent(file.path)}><X size={14} /></button>}</div>;
      })}{moreRecent}</aside>}
      {sidebarOpen && <PanelResizer side="left" width={shell.panelWidths.sidebar} label="최근 파일 칸 너비" onResize={(width, done) => shell.resizePanel('sidebar', width, done)} onReset={() => shell.resizePanel('sidebar', null, true)} />}
      <main ref={scrollRef} className={`document-scroll ${outlineOpen ? 'with-outline' : ''}`} id={active ? 'document-scroll' : undefined} onScrollCapture={checkScrolled} onClick={event => { if (viewImage(event.target, false)) event.preventDefault(); }} onDoubleClick={event => { if (viewImage(event.target, true)) event.preventDefault(); }} onBeforeInputCapture={event => { if (handingOff.current) { event.preventDefault(); event.stopPropagation(); } }}>
        {mode === 'read' && <article className="notion-page" aria-label="마크다운 읽기 화면"><Suspense fallback={<div className="document-body editor-loading" role="status">문서를 여는 중…</div>}><NotionEditor key={`${session.key}-read`} title={pageTitle(session.name)} source={session.draft} editable={false} theme={dark ? 'dark' : 'light'} documentPath={session.document?.path} onHeadings={showHeadings} onReady={restoreDocumentScroll} onLink={href => void followLink(href)} onChange={ignoreReadChange} onError={showError} onCopyPageReady={onPageCopyReady} /></Suspense></article>}
        {mode === 'edit' && <div className="notion-page"><Suspense fallback={<div className="document-body editor-loading" role="status">편집기를 여는 중…</div>}><NotionEditor key={`${session.key}-edit`} hideCodeShortcut={approvalShortcut} reviewBase={session.document?.reviewBase} title={pageTitle(session.name)} onRename={sharedInfo && !session.document ? undefined : rename} onTitleReady={onTitleReady} source={session.draft} theme={dark ? 'dark' : 'light'} documentPath={session.document?.path} onHeadings={showHeadings} onChange={updateContent} onSnapshotReady={onEditorSnapshotReady} onCopyPageReady={onPageCopyReady} onError={message => { collectEditorChanges(); setMode('read'); showError(message); }} /></Suspense></div>}
        {mode === 'source' && <div className="source-wrapper"><div className="source-label"><Braces size={15} />Markdown 원문<span>문법과 확장 블록을 그대로 편집합니다.</span></div><textarea key={`${session.key}-source`} aria-label="마크다운 원문 편집" className="source-editor" spellCheck={false} value={editorText(session.draft)} placeholder="# 새로운 문서" onChange={event => updateContent(event.target.value)} /></div>}
        {flash?.page === `${session.key}-${mode}` && <div key={flash.key} className="section-flash" style={flash.box} aria-hidden="true" onAnimationEnd={() => setFlash(null)} />}
      </main>
      {/* Pressing it keeps the focus, so the caret stays in the editor. */}
      {scrolledDown && <div className="scroll-top-corner"><button className="scroll-top" aria-label="맨 위로 이동" aria-keyshortcuts={ariaShortcut('Meta+Shift+G')} {...hoverTip('맨 위로 이동', '⌘⇧G')} onMouseDown={event => event.preventDefault()} onClick={() => scrollToEnd(-1)}><ArrowUpToLine size={18} /></button></div>}
      {outlineOpen && <PanelResizer side="right" width={shell.panelWidths.outline} label="목차 칸 너비" onResize={(width, done) => shell.resizePanel('outline', width, done)} onReset={() => shell.resizePanel('outline', null, true)} />}
      {outlineOpen && <aside ref={outlineRef} className="outline" aria-label="문서 목차" style={{ width: shell.panelWidths.outline }}><div className="outline-label">목차<button className="icon-button" aria-label="목차 닫기" onClick={() => setOutlineOpen(false)}><X size={14} /></button></div>{mode !== 'source' && headings.length ? <OutlineList headings={headings} onPick={showHeading} folded={shell.outlineFolded} onFold={shell.foldOutline} /> : <p className="outline-empty">{mode === 'source' ? '원문 편집을 마치면 목차가 표시됩니다.' : '제목을 추가하면 목차가 표시됩니다.'}</p>}</aside>}
    </div>}
    <footer className="status-bar">
      <span className="status-left">
        <span className="status-state">{session ? (dirty ? '저장하지 않은 변경 사항' : proposal ? '드래프트 저장됨' : session.document ? '모든 변경 사항 저장됨' : session.kind === 'example' ? '예시 문서 · 저장하면 새 파일이 됩니다' : session.kind === 'file' ? '브라우저 미리보기 · 저장할 수 없음' : '새 문서 · 아직 저장하지 않음') : '마크다운'}</span>
        {session?.document?.path && <>
          <nav className={`status-path${pathKeyHeld ? ' reveal-ready' : ''}`} aria-label="파일 위치" title={session.document.path} onMouseMove={event => { pathHovered.current = true; setPathKeyHeld(withRevealKey(event)); }} onMouseLeave={() => { pathHovered.current = false; setPathKeyHeld(false); }}>
            {pathCrumbs(session.document.path).map((crumb, index) =>
              <span key={crumb.path} className="status-crumb">
                {index > 0 && <span className="status-crumb-separator" aria-hidden="true">›</span>}
                <span className={`status-crumb-name${crumb.file ? ' file' : ''}`} title={isNative() ? `${crumb.path}\n${revealKey}+클릭: ${revealLabel}에서 ${crumb.file ? '이 파일 보기' : '이 폴더 열기'}` : crumb.path} onClick={event => { if (isNative() && withRevealKey(event)) { event.preventDefault(); void native.revealPath(crumb.path).catch(showError); } }}>{crumb.label}</span>
              </span>)}
          </nav>
          <CopyPathButton key={session.document.path} path={session.document.path} onError={showError} />
        </>}
      </span>
      <span className="status-right">{session && <>{session.draft.length.toLocaleString()}자<span className="status-separator">·</span>{modeNames[mode]}<span className="status-separator">·</span></>}<span aria-label="확대 비율" title={shortcutText('⌘+ 확대 · ⌘− 축소 · ⌘0 원래 크기')}>{zoomShown}%</span></span>
    </footer>
    </div>

    {prompt && session?.document && <ProposalDialog action={prompt} document={session.document} active={active && !guardOpen && !conflictPath && !viewer} onCancel={() => setPrompt(null)} onConfirm={(action, author) => void decide(action, author)} />}
    {viewer && <ImageViewer images={viewer.images} start={viewer.start} onClose={() => setViewer(null)} />}
    {guardOpen && <div className="dialog-backdrop" {...dragRegion('')}><section className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title" aria-describedby="unsaved-description"><div className="dialog-icon"><FileText size={25} /></div><h2 id="unsaved-title">변경 사항을 저장할까요?</h2><p id="unsaved-description">‘{current.current?.name}’에 저장하지 않은 변경 사항이 있습니다.</p><div className="dialog-actions"><button className="button" onClick={() => answerGuard(false)} autoFocus>취소</button><button className="button" onClick={() => answerGuard(true)}>저장하지 않음</button><button className="button primary" disabled={busy} onClick={async () => { if (await save()) answerGuard(true); }}>저장</button></div></section></div>}
    {conflictPath && <div className="dialog-backdrop conflict-backdrop" {...dragRegion('')}><section className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="conflict-title"><h2 id="conflict-title">파일이 다른 곳에서 변경됐습니다</h2><p>편집 중인 내용은 그대로 남아 있습니다. 다른 이름으로 저장하거나, 현재 편집을 버리고 디스크의 파일을 다시 열 수 있습니다.</p><div className="dialog-actions conflict-actions"><button className="button" disabled={busy} onClick={() => setConflictPath(null)}>계속 편집</button><button className="button" disabled={busy} onClick={async () => { if (await replaceFromDisk(conflictPath) && guardResolver.current) answerGuard(false); }}>디스크 파일 다시 열기</button><button className="button primary" disabled={busy} onClick={async () => { if (await save(true)) { setConflictPath(null); if (guardResolver.current) answerGuard(true); } }}>다른 이름으로 저장</button></div></section></div>}
  </div>;
}

// A tab behind another one keeps its last scale until it comes forward: drawing it again would measure its hidden document.
export const DocumentTab = memo(DocumentTabView, (before, after) =>
  (Object.keys(after) as (keyof Props)[]).every(key => before[key] === after[key] || ((key === 'zoomPercent' || key === 'zoomShown') && !after.active)));
