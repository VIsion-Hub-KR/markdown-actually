import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { SharedData, SharedSnapshot } from './shared';

export interface NativeDocument {
  path: string;
  name: string;
  content: string;
  revision: string;
  reviewBase?: string;
  proposal?: ProposalInfo;
}

export interface ProposalInfo {
  token: string;
  author: string;
  ai: boolean;
  status: 'private' | 'requested' | 'returned';
  updated: number;
  conflict: boolean;
  preservedOriginal?: string;
}

export type ProposalAction = 'start' | 'save' | 'request' | 'approve' | 'return' | 'discard';

export function changeProposal(doc: NativeDocument, action: ProposalAction, content: string, author = ''): Promise<NativeDocument> {
  requireNative();
  return invoke('change_proposal', {
    path: doc.path, base: doc.revision, token: doc.proposal?.token ?? null, action, content, author,
  });
}

export function isNative(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function requireNative(): void {
  if (!isNative()) throw new Error('파일 열기와 저장은 마크다움 앱에서 사용할 수 있습니다.');
}

export async function pickAndOpen(): Promise<NativeDocument | null> {
  requireNative();
  return invoke('pick_and_open');
}

export async function openPath(path: string): Promise<NativeDocument> {
  requireNative();
  return invoke('open_path', { path });
}

export function openPendingReview(path: string): Promise<NativeDocument | null> {
  return invoke('open_pending_review', { path });
}

export async function saveDocument(doc: NativeDocument, content: string, reviewDone = false): Promise<NativeDocument> {
  requireNative();
  if (doc.proposal) return changeProposal(doc, 'save', content);
  return invoke('save_document', { path: doc.path, expectedRevision: doc.revision, content,
    ...(doc.reviewBase !== undefined && { reviewDone }) });
}

// The text on disk stays as it is; drafts kept for the file move along. Another file is never replaced.
export async function renameDocument(path: string, name: string): Promise<{ path: string; name: string }> {
  requireNative();
  return invoke('rename_document', { path, name });
}

export async function trashDocument(doc: NativeDocument): Promise<void> {
  requireNative();
  await invoke('trash_document', { path: doc.path, expectedRevision: doc.revision });
}

export async function saveDocumentAs(content: string, defaultPath?: string): Promise<NativeDocument | null> {
  requireNative();
  return invoke('save_document_as', { content, defaultPath });
}

export async function takePendingPaths(): Promise<string[]> {
  return isNative() ? invoke('take_pending_paths') : [];
}

// Subscribe before taking the initial queue. Events are notifications; draining the
// native queue ensures a startup event and the initial fetch cannot open twice.
export async function onOpenPaths(callback: (paths: string[]) => void): Promise<() => void> {
  if (!isNative()) return () => {};
  return listen<string[]>('open-paths', async () => {
    const paths = await takePendingPaths();
    if (paths.length) callback(paths);
  }, { target: windowLabel() });
}

// Existence only (no content or metadata); the browser preview treats every path as present.
export async function existingPaths(paths: string[]): Promise<boolean[]> {
  if (!isNative()) return paths.map(() => true);
  const batchSize = 50; // existing_paths checks up to 50 paths per call.
  const found: boolean[] = [];
  for (let offset = 0; offset < paths.length; offset += batchSize) {
    const batch = await invoke<boolean[]>('existing_paths', { paths: paths.slice(offset, offset + batchSize) });
    found.push(...batch);
  }
  return found;
}

export async function onWindowFocus(callback: () => void): Promise<() => void> {
  return isNative() ? getCurrentWindow().onFocusChanged(event => { if (event.payload) callback(); }) : () => {};
}

/** Tells whether the window is in full screen, now and at every change. */
export async function onFullscreen(callback: (full: boolean) => void): Promise<() => void> {
  if (!isNative()) return () => {};
  const appWindow = getCurrentWindow();
  const check = () => { void appWindow.isFullscreen().then(callback).catch(() => {}); };
  check();
  return appWindow.onResized(check);
}

export async function resolveLocalImage(documentPath: string, imagePath: string): Promise<string | null> {
  if (!isNative()) return null;
  return invoke('resolve_local_image', { documentPath, imagePath });
}

export async function onCloseRequested(callback: (quitting: boolean) => void): Promise<() => void> {
  return isNative() ? listen<boolean>('close-requested', event => callback(event.payload), { target: windowLabel() }) : () => {};
}

// Call after the UI has protected the draft. Native code checks the last shared
// view again, then closes this window without another close-requested cycle.
export async function confirmClose(discardApproved = false): Promise<void> {
  if (isNative()) await invoke('confirm_close', { discardApproved });
}

// Windows has no app menu: Ctrl+W / Ctrl+Q reach the same guarded close and quit as the macOS menu items.
export async function windowShortcut(action: 'close' | 'quit'): Promise<void> {
  if (isNative()) await invoke('window_shortcut', { action });
}

export function windowLabel(): string { return isNative() ? getCurrentWindow().label : 'browser'; }
// Shared-document commands name the tab ("view", "<window label>/<tab id>") they act for.
export async function sharedSnapshot(view: string): Promise<SharedSnapshot | null> { return isNative() ? invoke('shared_snapshot', { view }) : null; }
export async function duplicateWindow(view: string, data: SharedData, editing: boolean): Promise<SharedSnapshot> { requireNative(); return invoke('duplicate_window', { view, data, editing }); }
export async function sharedUpdate(view: string, epoch: number, draft: string): Promise<SharedSnapshot> { return invoke('shared_update', { view, epoch, draft }); }
export async function sharedRequestEdit(view: string): Promise<SharedSnapshot> { return invoke('shared_request_edit', { view }); }
export async function sharedCancelRequest(view: string): Promise<SharedSnapshot> { return invoke('shared_cancel_request', { view }); }
export async function sharedYield(view: string, epoch: number, draft: string): Promise<SharedSnapshot> { return invoke('shared_yield', { view, epoch, draft }); }
export async function sharedRelease(view: string): Promise<SharedSnapshot> { return invoke('shared_release', { view }); }
export async function sharedCommit(view: string, document: NativeDocument, savedDraft: string): Promise<SharedSnapshot> { return invoke('shared_commit', { view, document, savedDraft }); }
export async function sharedReplace(view: string, version: number, data: SharedData): Promise<SharedSnapshot> { return invoke('shared_replace', { view, version, data }); }
export async function sharedDiscard(view: string): Promise<SharedSnapshot> { return invoke('shared_discard', { view }); }
export async function sharedDetach(view: string, discardApproved = false): Promise<void> { return invoke('shared_detach', { view, discardApproved }); }
export async function cancelQuit(): Promise<void> { if (isNative()) await invoke('cancel_quit'); }
export async function onSharedDocument(view: string, callback: (snapshot: SharedSnapshot) => void, yieldEditor: () => void): Promise<() => void> {
  if (!isNative()) return () => {};
  const stopDocument = await listen<{ view: string; snapshot: SharedSnapshot }>('shared-document', event => { if (event.payload.view === view) callback(event.payload.snapshot); }, { target: windowLabel() });
  const stopYield = await listen<string>('shared-yield', event => { if (event.payload === view) yieldEditor(); }, { target: windowLabel() });
  const stopFocus = await getCurrentWindow().onFocusChanged(event => {
    if (event.payload) void sharedSnapshot(view).then(snapshot => { if (snapshot) callback(snapshot); }).catch(() => {});
  });
  return () => { stopDocument(); stopYield(); stopFocus(); };
}

// Tabs. A seed is a tab's whole state, handed to another window when the tab moves there.
export async function reportTabs(paths: string[], stripTop: number, stripBottom: number): Promise<void> { if (isNative()) await invoke('report_tabs', { paths, stripTop, stripBottom }); }
export async function takeTabSeeds<T>(): Promise<T[]> { return isNative() ? invoke('take_tab_seeds') : []; }
// True when another window already shows the file; that window comes forward with the tab.
export async function focusOpenPath(path: string): Promise<boolean> { return isNative() ? invoke('focus_open_path', { path }) : false; }
export async function newWindow(): Promise<void> { requireNative(); await invoke('new_window'); }
// Native code takes over the drag (as Chrome does): it follows the real cursor and mouse button across windows.
// anchor: where the cursor sits on the tab, as a point in a fresh window's page (CSS px).
export async function tabDragStart(tab: string, seed: unknown, anchorX: number, anchorY: number, onlyTab: boolean): Promise<void> {
  if (isNative()) await invoke('tab_drag_start', { tab, seed, anchorX, anchorY, onlyTab });
}
export async function onWindowEvent<T>(name: 'focus-path' | 'tabs-incoming' | 'tab-drag-move' | 'tab-drag-leave' | 'tab-drag-end', callback: (payload: T) => void): Promise<() => void> {
  return isNative() ? listen<T>(name, event => callback(event.payload), { target: windowLabel() }) : () => {};
}

export async function openExternal(url: string): Promise<void> {
  if (!/^https?:|^mailto:/i.test(url)) throw new Error('웹 주소와 이메일 링크만 열 수 있습니다.');
  if (isNative()) await invoke('open_external', { url });
  else window.open(url, '_blank', 'noopener,noreferrer');
}

// A linked local file or folder (not Markdown) in the system's default app; programs are only shown in Finder.
export async function openLocal(path: string, fragment: string | null): Promise<void> {
  requireNative();
  await invoke('open_local', { path, fragment });
}

// Status-bar path: a folder opens in Finder / Explorer; a file is shown selected in its folder.
export async function revealPath(path: string): Promise<void> {
  requireNative();
  await invoke('reveal_path', { path });
}

export async function setWindowTheme(theme: 'light' | 'dark' | null): Promise<void> {
  if (isNative()) await getCurrentWindow().setTheme(theme);
}

// Page zoom preserves the live editor DOM, selection and document source.
export async function setPageZoom(factor: number): Promise<void> {
  if (isNative()) await getCurrentWebview().setZoom(factor);
  else document.documentElement.style.zoom = String(factor);
}
