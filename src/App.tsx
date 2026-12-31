import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { listen } from '@tauri-apps/api/event';
import { DocumentTab, type TabActions, type WindowShell, type ZoomAction } from './DocumentTab';
import { HoverTip } from './components/HoverTip';
import { TabBar, type StripDrag } from './components/TabBar';
import { UpdateCard } from './components/UpdateCard';
import { clampPanel } from './components/PanelResizer';
import * as native from './native';
import type { NativeDocument } from './native';
import { forgetRecentFile, readRecentFiles, rememberRecentFile, RECENT_FILES_KEY, type RecentFile } from './recent';
import { isWindows } from './platform';
import { inTitleBar } from './titleBar';
import { releaseUrl, useUpdate } from './updates';
import { clearPreview, isHeavy, previewZoom, readingPlace } from './zoomPreview';
import { emptyInfo, insertIndexAt, moveItem, neighborAfterClose, tabIndexForDigit, type TabInfo, type TabSeed } from './tabs';

type Theme = 'system' | 'light' | 'dark';
type Tab = { id: string; seed: TabSeed | null };

function preference<T extends string>(key: string, fallback: T): T {
  try { return (localStorage.getItem(key) as T) ?? fallback; } catch { return fallback; }
}
const PANEL_DEFAULTS = { sidebar: 248, outline: 240 };
const RECENT_PAGE_SIZE = 10;
const ZOOM_SETTLE = 500; // ms without a zoom key before a long document is laid out
function storedWidth(key: string, fallback: number): number {
  try { const value = Number(localStorage.getItem(key)); return value ? clampPanel(value) : fallback; } catch { return fallback; }
}
const fileSeed = (document: NativeDocument): TabSeed => ({ mode: document.reviewBase !== undefined ? 'edit' : 'read', session: { document, name: document.name, original: document.content, draft: document.content, kind: 'file' } });
// What a tab will report once mounted; known at once so back-to-back opens never pick the same tab.
const seedInfo = (seed: TabSeed | null): TabInfo => seed?.session ? { name: seed.session.name, path: seed.session.document?.path ?? null, dirty: seed.session.draft !== seed.session.original, empty: false } : emptyInfo;
const newSeed = (): TabSeed => ({ session: { document: null, name: '제목 없는 문서.md', original: '', draft: '', kind: 'new' }, mode: 'edit' });

// One window: a strip of tabs (like Chrome), each tab one document. Tabs move between windows by dragging.
export default function App() {
  const label = useRef(native.windowLabel()).current;
  const nextId = useRef(2);
  // A window made for moved tabs waits for them instead of showing an empty tab first.
  const [ready, setReady] = useState(() => !native.isNative() || label === 'main');
  const [tabs, setTabs] = useState<Tab[]>([{ id: '1', seed: null }]);
  const [activeId, setActiveId] = useState('1');
  const [infos, setInfos] = useState<Record<string, TabInfo>>({});
  const [theme, setTheme] = useState<Theme>(() => preference('markdown:theme', 'system'));
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [zoomShown, setZoomShown] = useState(100); // what the status bar says: the scale asked for, also while only a preview shows it
  const [fullscreen, setFullscreen] = useState(false);
  const [recentFiles, setRecentFiles] = useState(readRecentFiles);
  const [recentLimit, setRecentLimit] = useState(RECENT_PAGE_SIZE);
  const [sidebarOpen, setSidebarOpen] = useState(() => preference<'open' | 'closed'>('markdown:sidebar', 'open') !== 'closed');
  // Side panel widths (px), shared by the tabs and kept across launches.
  const [panelWidths, setPanelWidths] = useState(() => ({ sidebar: storedWidth('markdown:sidebar-width', PANEL_DEFAULTS.sidebar), outline: storedWidth('markdown:outline-width', PANEL_DEFAULTS.outline) }));
  const [outlineFolded, setOutlineFolded] = useState(() => preference<'open' | 'folded'>('markdown:outline-pins', 'open') === 'folded');
  const [missingPaths, setMissingPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [focusCount, setFocusCount] = useState(0);
  const [dragging, setDragging] = useState<StripDrag | null>(null);
  const { update, download, restart } = useUpdate(label);
  const tabsRef = useRef(tabs); tabsRef.current = tabs;
  const activeRef = useRef(activeId); activeRef.current = activeId;
  const infosRef = useRef(infos); infosRef.current = infos;
  const actions = useRef(new Map<string, TabActions>());
  const zoomValue = useRef(100);
  const zoomTarget = useRef(100); // the scale asked for; zoomValue is the one on screen
  const zooming = useRef(false);
  const zoomTimer = useRef(0);
  const closedPaths = useRef<string[]>([]);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const closing = useRef(false);
  const opening = useRef<Promise<void>>(Promise.resolve());
  const dark = theme === 'dark' || (theme === 'system' && systemDark);
  const view = (id: string) => `${label}/${id}`;
  const activeActions = () => actions.current.get(activeRef.current);
  const info = (id: string) => infosRef.current[id] ?? emptyInfo;

  const onInfo = useCallback((id: string, next: TabInfo) => setInfos(previous => ({ ...previous, [id]: next })), []);
  const register = useCallback((id: string, tab: TabActions | null) => { if (tab) actions.current.set(id, tab); else actions.current.delete(id); }, []);

  // Known at once (ref) and kept on the next render (state), before the tab mounts and reports itself.
  function presetInfo(id: string, seed: TabSeed | null) {
    const value = seedInfo(seed);
    infosRef.current = { ...infosRef.current, [id]: value };
    setInfos(previous => ({ ...previous, [id]: value }));
  }
  function activate(id: string) { activeRef.current = id; setActiveId(id); }
  // Opening a file that is already open shows its tab and still counts as a recent open.
  function showOpen(id: string) {
    activate(id);
    const { path, name } = info(id);
    if (path && name) setRecentFiles(rememberRecentFile({ path, name }));
    actions.current.get(id)?.checkReview();
  }
  function addTabs(seeds: TabSeed[], index = tabsRef.current.length) {
    if (!seeds.length) return;
    const added = seeds.map(seed => ({ id: seed.tabId ?? String(nextId.current++), seed }));
    for (const tab of added) presetInfo(tab.id, tab.seed);
    const next = tabsRef.current.slice(); next.splice(index, 0, ...added);
    tabsRef.current = next; setTabs(next);
    activate(added[0].id);
  }
  function removeTab(id: string) {
    const ids = tabsRef.current.map(tab => tab.id);
    const next = neighborAfterClose(ids, id, activeRef.current);
    const rest = tabsRef.current.filter(tab => tab.id !== id);
    tabsRef.current = rest; setTabs(rest);
    setInfos(previous => { const copy = { ...previous }; delete copy[id]; return copy; });
    if (next) activate(next);
    return rest.length;
  }
  // A document goes to the tab that already shows it, else into the visible empty tab, else a new tab.
  function place(seed: TabSeed) {
    const path = seed.session?.document?.path;
    const existing = path && tabsRef.current.find(tab => info(tab.id).path === path);
    if (existing) { showOpen(existing.id); return; }
    const current = activeActions();
    if (current && info(activeRef.current).empty) { presetInfo(activeRef.current, seed); current.install(seed); }
    else addTabs([seed]);
  }
  function showError(error: unknown) { activeActions()?.showError(error); }

  // Serialized so two quick opens cannot both claim the same empty tab.
  const openPaths = (paths: string[]) => (opening.current = opening.current.then(async () => {
    for (const path of paths) {
      const existing = tabsRef.current.find(tab => info(tab.id).path === path);
      if (existing) { showOpen(existing.id); continue; }
      try {
        if (await native.focusOpenPath(path)) continue;
        const document = await native.openPath(path);
        if (document.path !== path && await native.focusOpenPath(document.path)) continue;
        place(fileSeed(document));
      } catch (error) { showError(error); }
    }
  }).catch(showError));
  const open = async () => {
    if (!native.isNative()) { activeActions()?.pickBrowserFile(); return; }
    try {
      const document = await native.pickAndOpen();
      if (document && !await native.focusOpenPath(document.path)) place(fileSeed(document));
    } catch (error) { showError(error); }
  };
  const newDocument = () => place(newSeed());

  async function closeTab(id: string) {
    const tab = actions.current.get(id);
    if (!tab || closing.current) return;
    if (info(id).dirty) activate(id); // its save question shows in that tab
    if (!await tab.close(false)) return;
    const path = info(id).path;
    if (path) closedPaths.current = [path, ...closedPaths.current.filter(item => item !== path)].slice(0, 20);
    if (removeTab(id) === 0) await native.confirmClose(true).catch(showError);
  }
  function onTrashed(id: string, path: string) {
    setRecentFiles(forgetRecentFile(path));
    closedPaths.current = closedPaths.current.filter(item => item !== path);
    if (removeTab(id) === 0) addTabs([{ session: null }]);
  }
  // Window close and quit: every tab answers its own save question; one Cancel keeps the window.
  async function closeWindow(quitting: boolean) {
    if (closing.current) return;
    closing.current = true;
    try {
      for (const tab of tabsRef.current.slice()) {
        const tabActions = actions.current.get(tab.id);
        if (!tabActions) continue;
        if (info(tab.id).dirty) activate(tab.id);
        if (!await tabActions.close(quitting)) { if (quitting) await native.cancelQuit(); return; }
      }
      await native.confirmClose(true);
    } catch (error) { showError(error); if (quitting) await native.cancelQuit(); }
    finally { closing.current = false; }
  }
  function reopenTab() {
    const [path, ...rest] = closedPaths.current;
    closedPaths.current = rest;
    if (path) void openPaths([path]);
  }
  function cycle(step: number) {
    const ids = tabsRef.current.map(tab => tab.id);
    const index = ids.indexOf(activeRef.current);
    if (ids.length > 1) activate(ids[(index + step + ids.length) % ids.length]);
  }
  function goToDigit(digit: number) {
    const index = tabIndexForDigit(digit, tabsRef.current.length);
    if (index !== null) activate(tabsRef.current[index].id);
  }
  const zoom = (action: ZoomAction) => {
    if (activeActions()?.composing()) return;
    zoomTarget.current = action === 'zoom-reset' ? 100 : Math.min(200, Math.max(50, zoomTarget.current + (action === 'zoom-in' ? 10 : -10)));
    if (!zooming.current) followZoom();
  };
  // Brings the window to the scale asked for: at once, or for a long document as a scaled picture until the keys stop.
  function followZoom() {
    window.clearTimeout(zoomTimer.current); zoomTimer.current = 0;
    if (zoomValue.current === zoomTarget.current) { clearPreview(); setZoomShown(zoomTarget.current); return; }
    if (!isHeavy() || !previewZoom(zoomTarget.current / zoomValue.current)) { void applyZoom(); return; }
    setZoomShown(zoomTarget.current);
    settleZoom();
  }
  function settleZoom() {
    window.clearTimeout(zoomTimer.current);
    zoomTimer.current = window.setTimeout(() => { zoomTimer.current = 0; void applyZoom(); }, ZOOM_SETTLE);
  }
  // One scale at a time, so an older one is never applied last. Keys pressed meanwhile are joined into the next one.
  async function applyZoom() {
    zooming.current = true;
    const next = zoomTarget.current, width = window.innerWidth;
    let place: (() => void) | null = null;
    let landed = false;
    // The preview must go in the very frame that first shows the new layout; the resize event comes just before that frame.
    const land = () => {
      if (landed) return;
      landed = true;
      zoomValue.current = next;
      flushSync(() => { setZoomPercent(next); setZoomShown(zoomTarget.current); });
      clearPreview();
      place?.();
    };
    const resized = () => { if (window.innerWidth !== width) land(); };
    window.addEventListener('resize', resized, true);
    try {
      if (isHeavy()) place = readingPlace(next / zoomValue.current);
      // Until they come forward (React then writes their class again), documents in back tabs are not laid out for the new scale.
      for (const tab of document.querySelectorAll('.tab-page.inactive')) tab.classList.add('resting');
      await native.setPageZoom(next / 100);
      if (place && !landed && window.innerWidth === width) await new Promise<void>(resolve => { window.addEventListener('resize', () => resolve(), { once: true }); window.setTimeout(resolve, 300); });
      land();
    } catch (error) {
      zoomTarget.current = zoomValue.current;
      showError(error);
    } finally { zooming.current = false; window.removeEventListener('resize', resized, true); }
    followZoom();
  }
  const toggleSidebar = () => { if (!info(activeRef.current).empty) setSidebarOpen(value => !value); };

  const handlers = useRef({ openPaths, closeWindow, closeTab, newDocument, reopenTab, cycle, goToDigit, zoom, toggleSidebar, open, addTabs, onTrashed });
  handlers.current = { openPaths, closeWindow, closeTab, newDocument, reopenTab, cycle, goToDigit, zoom, toggleSidebar, open, addTabs, onTrashed };
  const trashed = useCallback((id: string, path: string) => handlers.current.onTrashed(id, path), []); // one function, so a tab is drawn again only for its own changes

  // Moved tabs: a new window takes its first tabs; an open window takes tabs dropped on its strip.
  // The dragged tab sits at the cursor; its slot among the others follows the cursor's x.
  function dragMove(id: string, x: number, grab: number) {
    if (!tabsRef.current.some(tab => tab.id === id)) return;
    setDragging({ id, x, grab });
    if (!stripRef.current) return;
    const scale = zoomValue.current / 100;
    const rects = Array.from(stripRef.current.querySelectorAll<HTMLElement>('[data-tab-id]')).filter(element => element.dataset.tabId !== id).map(element => ({ left: element.offsetLeft * scale, width: element.offsetWidth * scale }));
    const index = insertIndexAt(x, rects);
    const from = tabsRef.current.findIndex(tab => tab.id === id);
    if (from !== index) { const next = moveItem(tabsRef.current, from, index); tabsRef.current = next; setTabs(next); }
  }
  async function startDrag(id: string, anchor: { x: number; y: number }) {
    const seed = await actions.current.get(id)?.seed();
    if (!seed) return;
    setDragging({ id, x: null, grab: anchor.x - 12 });
    await native.tabDragStart(id, seed, anchor.x, anchor.y, tabsRef.current.length === 1).catch(error => { setDragging(null); showError(error); });
  }

  async function takeIncoming(x: number | null, drag: string | null = null) {
    const seeds = await native.takeTabSeeds<TabSeed>();
    if (!seeds.length) return;
    let index = tabsRef.current.length;
    if (x !== null && stripRef.current) {
      const scale = zoomValue.current / 100;
      const rects = Array.from(stripRef.current.querySelectorAll<HTMLElement>('[data-tab-id]')).map(element => ({ left: element.offsetLeft * scale, width: element.offsetWidth * scale }));
      index = insertIndexAt(x, rects);
    }
    // A window still showing only its first empty tab gives that place to the moved tabs.
    const pristine = tabsRef.current.length === 1 && info(tabsRef.current[0].id).empty && !infosRef.current[tabsRef.current[0].id]?.dirty;
    if (pristine && x === null) {
      const added = seeds.map(seed => ({ id: seed.tabId ?? String(nextId.current++), seed }));
      for (const tab of added) presetInfo(tab.id, tab.seed);
      tabsRef.current = added; setTabs(added); activate(added[0].id); return;
    }
    addTabs(seeds, index);
    if (drag && x !== null) setDragging({ id: drag, x, grab: 0 });
  }

  useEffect(() => {
    let disposed = false;
    const unlisten: (() => void)[] = [];
    const keep = (stop: () => void) => { if (disposed) stop(); else unlisten.push(stop); };
    const togglePanel = (panel: 'sidebar' | 'outline') => {
      const tab = activeActions();
      if (!tab || tab.composing() || tab.blocked()) return;
      if (panel === 'sidebar') handlers.current.toggleSidebar();
      else tab.toggleOutline();
    };
    async function registerEvents() {
      try {
        keep(await native.onOpenPaths(paths => { void handlers.current.openPaths(paths); }));
        keep(await native.onCloseRequested(quitting => { void handlers.current.closeWindow(quitting); }));
        if (native.isNative()) {
          keep(await listen<string>('menu-action', event => {
            const action = event.payload, h = handlers.current, tab = activeActions();
            if (action === 'new') h.newDocument();
            else if (action === 'new-window') void native.newWindow().catch(showError);
            else if (action === 'close-tab') void h.closeTab(activeRef.current);
            else if (action === 'reopen-tab') h.reopenTab();
            else if (action === 'next-tab') h.cycle(1);
            else if (action === 'previous-tab') h.cycle(-1);
            else if (action === 'open') void h.open();
            else if (action === 'save') void tab?.save();
            else if (action === 'save-as') void tab?.save(true);
            else if (action === 'toggle-edit') void tab?.toggleEditing();
            else if (action === 'reload') void tab?.reload();
            else if (action === 'duplicate') void tab?.duplicate();
            else if (action === 'find') tab?.find();
            else if (action === 'sidebar' || action === 'outline') togglePanel(action);
            else if (action === 'zoom-in' || action === 'zoom-out' || action === 'zoom-reset') h.zoom(action);
          }, { target: label }));
          keep(await native.onWindowEvent<string>('focus-path', path => {
            const tab = tabsRef.current.find(item => info(item.id).path === path);
            if (tab) showOpen(tab.id);
          }));
          // A dragged tab: native code reports where the cursor is, when the tab leaves, lands here, or the drag ends.
          keep(await native.onWindowEvent<{ x: number; drag: string | null }>('tabs-incoming', payload => { void takeIncoming(payload.x, payload.drag); }));
          keep(await native.onWindowEvent<{ tab: string; x: number; grab: number }>('tab-drag-move', payload => dragMove(payload.tab, payload.x, payload.grab)));
          keep(await native.onWindowEvent<string>('tab-drag-leave', tab => { setDragging(null); if (tabsRef.current.some(item => item.id === tab)) removeTab(tab); }));
          keep(await native.onWindowEvent<string>('tab-drag-end', () => setDragging(null)));
          if (label !== 'main') { await takeIncoming(null); if (!disposed) setReady(true); }
        }
        const paths = await native.takePendingPaths();
        if (!disposed && paths.length) await handlers.current.openPaths(paths);
      } catch (error) { if (!disposed) { setReady(true); showError(error); } }
    }
    void registerEvents();
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (Object.values(infosRef.current).some(item => item.dirty)) { event.preventDefault(); event.returnValue = ''; }
    };
    const keyDown = (event: KeyboardEvent) => {
      const tab = activeActions(), h = handlers.current;
      const command = event.metaKey !== event.ctrlKey && !event.altKey;
      const composing = event.isComposing || !!tab?.composing();
      const own = () => { event.preventDefault(); event.stopImmediatePropagation(); };
      const zoomAction = command
        ? (event.key === '+' || event.key === '=') ? 'zoom-in'
          : event.key === '-' && !event.shiftKey ? 'zoom-out'
          : event.key === '0' && !event.shiftKey ? 'zoom-reset' : null
        : null;
      if (zoomAction) {
        // Consume WKWebView's menu fallback; menu-first events use the same action.
        own();
        if (!composing) h.zoom(zoomAction);
        return;
      }
      // ⌘1–⌘9 pick a tab; Ctrl+Tab and ⌘⇧] / ⌘⇧[ step through tabs (as in Chrome).
      // The key position first (any layout); its character when a key arrives without one (some IMEs, injected keys).
      const digit = /^Digit([1-9])$/.exec(event.code) ?? (event.code ? null : /^([1-9])$/.exec(event.key));
      if (command && !event.shiftKey && digit) { own(); if (!event.repeat) h.goToDigit(Number(digit[1])); return; }
      if (event.key === 'Tab' && event.ctrlKey && !event.metaKey && !event.altKey) { own(); h.cycle(event.shiftKey ? -1 : 1); return; }
      if (command && event.shiftKey && (event.code === 'BracketRight' || event.code === 'BracketLeft')) { own(); h.cycle(event.code === 'BracketRight' ? 1 : -1); return; }
      // While a draft is under review ⌘G / ⌘B go up / down through its changed screens (B lies below G); bold is then on the toolbar only.
      const letter = (code: string, key: string) => event.code === code || (!event.code && event.key.toLowerCase() === key);
      // With Shift, in any document: its very top / bottom.
      const vertical = !command ? 0 : letter('KeyG', 'g') ? -1 : letter('KeyB', 'b') ? 1 : 0;
      if (vertical && tab && (event.shiftKey || tab.hasReview())) {
        own();
        if (!event.repeat && !composing && event.keyCode !== 229 && !tab.blocked()) (event.shiftKey ? tab.scrollToEnd : tab.moveReview)(vertical);
        return;
      }
      const commandFind = event.key.toLowerCase() === 'f' && command && !event.shiftKey;
      if (commandFind) { own(); if (!event.repeat && !composing) tab?.find(); return; }
      // The Mac outline uses ⌘⇧T. Add Option to reopen a tab; Windows keeps Ctrl+Shift+T.
      const macShift = event.metaKey && event.shiftKey && !event.ctrlKey && !isWindows();
      if (macShift && event.altKey && letter('KeyT', 't')) {
        own();
        if (!event.repeat && !composing && event.keyCode !== 229 && !tab?.blocked()) h.reopenTab();
        return;
      }
      const macPanel = macShift && !event.altKey;
      const sidebar = (command && !event.shiftKey && event.code === 'Backslash') || (macPanel && letter('KeyR', 'r'));
      if (sidebar || (macPanel && letter('KeyT', 't'))) {
        own();
        if (!event.repeat && !event.isComposing && event.keyCode !== 229) togglePanel(sidebar ? 'sidebar' : 'outline');
        return;
      }
      // In a reviewable draft only, ⌘E takes precedence over the editor's inline code mark.
      if (event.metaKey && command && !event.shiftKey && (event.code === 'KeyE' || (!event.code && event.key.toLowerCase() === 'e'))
        && !event.defaultPrevented && !(event.target instanceof HTMLInputElement) && tab?.hasApprovalShortcut()) {
        own();
        if (!event.repeat && !composing && event.keyCode !== 229 && !tab.blocked()) void tab.toggleEditing();
        return;
      }
      const commandEnter = event.key === 'Enter' && command && !event.shiftKey;
      const commandReload = event.key.toLowerCase() === 'r' && command && !event.shiftKey;
      if (commandEnter || commandReload) {
        // Own this chord before editor keymaps and WKWebView's menu fallback.
        // Native-menu events consumed before reaching the DOM use the same
        // action separately; cancelling this DOM event prevents that fallback.
        own();
        if (!event.repeat && !composing) {
          if (commandReload) void tab?.reload();
          else void tab?.toggleEditing();
        }
        return;
      }
      const windowsApp = native.isNative() && isWindows();
      if (native.isNative() && !windowsApp) return; // macOS menu accelerators own desktop shortcuts; Windows has no app menu.
      if (event.defaultPrevented || event.repeat || composing || !command) return;
      const key = event.key.toLowerCase();
      if (key === 'o' && !event.shiftKey) { event.preventDefault(); void h.open(); }
      else if (key === 's') { event.preventDefault(); void tab?.save(event.shiftKey); }
      else if (key === 't' && !event.shiftKey) { event.preventDefault(); h.newDocument(); }
      else if (key === 't' && event.shiftKey) { event.preventDefault(); h.reopenTab(); }
      else if (key === 'n' && !event.shiftKey) { event.preventDefault(); if (windowsApp) void native.newWindow().catch(showError); else h.newDocument(); }
      else if (windowsApp && key === 'w' && !event.shiftKey) { event.preventDefault(); void h.closeTab(activeRef.current); }
      else if (windowsApp && key === 'w' && event.shiftKey) { event.preventDefault(); void native.windowShortcut('close').catch(showError); }
      else if (windowsApp && key === 'q' && !event.shiftKey) { event.preventDefault(); void native.windowShortcut('quit').catch(showError); }
      // Like the macOS menu, a handled chord never reaches the editor (Ctrl+Shift+S must not also strike the selection).
      if (windowsApp && event.defaultPrevented) event.stopImmediatePropagation();
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('keydown', keyDown, true);
    return () => { disposed = true; unlisten.forEach(stop => stop()); window.removeEventListener('beforeunload', beforeUnload); window.removeEventListener('keydown', keyDown, true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The layout a preview stands in for waits for the end of a scroll, but not for a change of tabs.
  useEffect(() => {
    const scrolled = () => { if (zoomTimer.current) settleZoom(); };
    window.addEventListener('scroll', scrolled, true);
    return () => { window.removeEventListener('scroll', scrolled, true); window.clearTimeout(zoomTimer.current); clearPreview(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!zoomTimer.current) return;
    window.clearTimeout(zoomTimer.current); zoomTimer.current = 0;
    void applyZoom();
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Native code routes a file to the window that shows it and finds this window's strip during a drag.
  useEffect(() => {
    const report = () => {
      const box = stripRef.current?.getBoundingClientRect(), scale = zoomValue.current / 100;
      const paths = tabs.map(tab => infos[tab.id]?.path).filter((path): path is string => !!path);
      void native.reportTabs(paths, (box?.top ?? 0) * scale, (box?.bottom ?? 0) * scale).catch(() => {});
    };
    report();
    window.addEventListener('resize', report);
    return () => window.removeEventListener('resize', report);
  }, [tabs, infos, zoomPercent, activeId, ready]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.appearance = dark ? 'dark' : 'light';
    try { localStorage.setItem('markdown:theme', theme); } catch { /* Preference is optional. */ }
  }, [theme, dark]);
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media) return;
    const changed = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  useEffect(() => {
    void native.setWindowTheme(theme === 'system' ? null : theme).catch(() => {
      activeActions()?.notify('문서 화면의 테마를 변경했습니다. 창 제목 표시줄의 테마는 적용하지 못했지만 문서 편집은 계속할 수 있습니다.');
    });
  }, [theme]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    try { localStorage.setItem('markdown:sidebar', sidebarOpen ? 'open' : 'closed'); } catch { /* Preference is optional. */ }
  }, [sidebarOpen]);
  useEffect(() => {
    const changed = (event: StorageEvent) => { if (event.key === RECENT_FILES_KEY || event.key === null) setRecentFiles(readRecentFiles()); };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);
  useEffect(() => {
    let stop: (() => void) | undefined, disposed = false;
    void native.onWindowFocus(() => {
      setFocusCount(value => value + 1);
      actions.current.get(activeRef.current)?.checkReview();
    }).then(unlisten => { if (disposed) unlisten(); else stop = unlisten; }).catch(() => {});
    return () => { disposed = true; stop?.(); };
  }, []);
  useEffect(() => {
    if (!inTitleBar()) return;
    let stop: (() => void) | undefined, disposed = false;
    void native.onFullscreen(setFullscreen).then(unlisten => { if (disposed) unlisten(); else stop = unlisten; }).catch(() => {});
    return () => { disposed = true; stop?.(); };
  }, []);
  const sidebarVisible = sidebarOpen && !(infos[activeId] ?? emptyInfo).empty;
  const visibleRecentFiles = useMemo(() => recentFiles.slice(0, recentLimit), [recentFiles, recentLimit]);
  const hasMoreRecentFiles = recentFiles.length > recentLimit;
  useEffect(() => {
    if (!sidebarVisible) return;
    let stale = false;
    const paths = visibleRecentFiles.map(file => file.path);
    void native.existingPaths(paths).then(found => { if (!stale) setMissingPaths(new Set(paths.filter((_, index) => found[index] === false))); }).catch(() => {});
    return () => { stale = true; };
  }, [sidebarVisible, visibleRecentFiles, focusCount]);

  const shell: WindowShell = useMemo(() => ({
    dark, toggleTheme: () => setTheme(dark ? 'light' : 'dark'),
    recentFiles: visibleRecentFiles, hasMoreRecentFiles, missingPaths, sidebarOpen, panelWidths, outlineFolded,
    showMoreRecentFiles: () => setRecentLimit(limit => limit + RECENT_PAGE_SIZE),
    foldOutline: folded => {
      setOutlineFolded(folded);
      try { localStorage.setItem('markdown:outline-pins', folded ? 'folded' : 'open'); } catch { /* Preference is optional. */ }
    },
    resizePanel: (panel, width, done) => {
      const value = width ?? PANEL_DEFAULTS[panel];
      setPanelWidths(previous => ({ ...previous, [panel]: value }));
      if (done) { try { if (width === null) localStorage.removeItem(`markdown:${panel}-width`); else localStorage.setItem(`markdown:${panel}-width`, String(value)); } catch { /* Preference is optional. */ } }
    },
    forgetRecent: path => setRecentFiles(forgetRecentFile(path)),
    rememberRecent: (file: RecentFile) => setRecentFiles(rememberRecentFile(file)),
    renamed: (from, to) => {
      setRecentFiles(forgetRecentFile(from));
      closedPaths.current = closedPaths.current.map(path => path === from ? to : path); // ⌘⌥⇧T
    },
    toggleSidebar: () => handlers.current.toggleSidebar(),
    openPaths: paths => handlers.current.openPaths(paths), open: () => handlers.current.open(), newDocument: () => handlers.current.newDocument(),
  }), [dark, visibleRecentFiles, hasMoreRecentFiles, missingPaths, sidebarOpen, panelWidths, outlineFolded]);

  // One strip for the window, laid over every tab's reserved row, so a click or drag never remounts it.
  const tabBar = <TabBar
    tabs={tabs.map(tab => ({ id: tab.id, info: infos[tab.id] ?? emptyInfo }))}
    activeId={activeId} dragging={dragging} zoom={zoomPercent / 100} stripRef={stripRef}
    onActivate={activate} onClose={id => void closeTab(id)} onNew={newDocument} onDragStart={(id, anchor) => void startDrag(id, anchor)}
  />;

  if (!ready) return <div className="app-shell" />;
  return <div className={`tab-host${inTitleBar() && !fullscreen ? ' in-title-bar' : ''}`}>
    {tabs.map(tab => <DocumentTab key={tab.id} tabId={tab.id} view={view(tab.id)} active={tab.id === activeId} zoomPercent={zoomPercent} zoomShown={zoomShown} seed={tab.seed} shell={shell} onInfo={onInfo} onTrashed={trashed} register={register} />)}
    {tabBar}
    <UpdateCard update={update} onDownload={download} onRestart={restart} onReleaseNotes={version => void native.openExternal(releaseUrl(version)).catch(showError)} />
    <HoverTip />
  </div>;
}
