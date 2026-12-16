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

export async function saveDocument(doc: NativeDocument, content: string): Promise<NativeDocument> {
  requireNative();
  return invoke('save_document', { path: doc.path, expectedRevision: doc.revision, content });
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
  return isNative() ? invoke('existing_paths', { paths }) : paths.map(() => true);
}

export async function onWindowFocus(callback: () => void): Promise<() => void> {
  return isNative() ? getCurrentWindow().onFocusChanged(event => { if (event.payload) callback(); }) : () => {};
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
export async function sharedSnapshot(): Promise<SharedSnapshot | null> { return isNative() ? invoke('shared_snapshot') : null; }
export async function duplicateWindow(data: SharedData, editing: boolean): Promise<SharedSnapshot> { requireNative(); return invoke('duplicate_window', { data, editing }); }
export async function sharedUpdate(epoch: number, draft: string): Promise<SharedSnapshot> { return invoke('shared_update', { epoch, draft }); }
export async function sharedRequestEdit(): Promise<SharedSnapshot> { return invoke('shared_request_edit'); }
export async function sharedCancelRequest(): Promise<SharedSnapshot> { return invoke('shared_cancel_request'); }
export async function sharedYield(epoch: number, draft: string): Promise<SharedSnapshot> { return invoke('shared_yield', { epoch, draft }); }
export async function sharedRelease(): Promise<SharedSnapshot> { return invoke('shared_release'); }
export async function sharedCommit(document: NativeDocument, savedDraft: string): Promise<SharedSnapshot> { return invoke('shared_commit', { document, savedDraft }); }
export async function sharedReplace(version: number, data: SharedData): Promise<SharedSnapshot> { return invoke('shared_replace', { version, data }); }
export async function sharedDiscard(): Promise<SharedSnapshot> { return invoke('shared_discard'); }
export async function sharedDetach(discardApproved = false): Promise<void> { return invoke('shared_detach', { discardApproved }); }
export async function cancelQuit(): Promise<void> { if (isNative()) await invoke('cancel_quit'); }
export async function onSharedDocument(callback: (snapshot: SharedSnapshot) => void, yieldEditor: () => void): Promise<() => void> {
  if (!isNative()) return () => {};
  const stopDocument = await listen<SharedSnapshot>('shared-document', event => callback(event.payload), { target: windowLabel() });
  const stopYield = await listen('shared-yield', yieldEditor, { target: windowLabel() });
  const stopFocus = await getCurrentWindow().onFocusChanged(event => {
    if (event.payload) void sharedSnapshot().then(snapshot => { if (snapshot) callback(snapshot); }).catch(() => {});
  });
  return () => { stopDocument(); stopYield(); stopFocus(); };
}

export async function openExternal(url: string): Promise<void> {
  if (!/^https?:|^mailto:/i.test(url)) throw new Error('웹 주소와 이메일 링크만 열 수 있습니다.');
  if (isNative()) await invoke('open_external', { url });
  else window.open(url, '_blank', 'noopener,noreferrer');
}

export async function setWindowTheme(theme: 'light' | 'dark' | null): Promise<void> {
  if (isNative()) await getCurrentWindow().setTheme(theme);
}

// Page zoom preserves the live editor DOM, selection and document source.
export async function setPageZoom(factor: number): Promise<void> {
  if (isNative()) await getCurrentWebview().setZoom(factor);
  else document.documentElement.style.zoom = String(factor);
}
