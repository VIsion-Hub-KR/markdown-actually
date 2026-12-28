// Tabs that move between windows. Each window reports its open file paths and where its tab strip is;
// a drag asks here, with the real cursor position, which window's strip lies under the pointer.
use crate::{document::FileError, linked, lock_error, AppState};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, PhysicalPosition, WebviewWindow};

#[derive(Default)]
pub struct TabRegistry {
    seeds: HashMap<String, Vec<Value>>, // moved tabs waiting for their window to take them
    windows: HashMap<String, WindowTabs>,
    focus: Vec<String>, // most recently focused window first
    drag: Option<Drag>,
    next_tab: u64,
}

#[derive(Default)]
struct WindowTabs { paths: Vec<String>, strip: (f64, f64) } // strip top and bottom, logical px from the webview top

// A tab being dragged (Chrome's TabDragController, simplified). Native code follows the real cursor and
// mouse button, so the drag goes on across windows: while the tab sits in a strip it is "attached";
// pulled off, it rides in a one-tab "floating" window that follows the cursor; reaching another strip,
// it attaches there at once and the floating window hides (destroyed when the drag ends).
struct Drag {
    seed: Value,                     // the tab's whole state, taken when the drag starts
    view: Option<String>,            // its shared-document view, renamed as it moves
    anchor: (f64, f64),              // logical point in a new window's webview that sits under the cursor
    attached: Option<(String, String)>, // (window, tab id) whose strip holds the tab
    floating: Option<(String, String)>, // (window, tab id) carrying only this tab
    grab: Option<(f64, f64)>,        // offset (screen space) from the floating window's outer origin to the cursor
    space: Space,
}

#[derive(Clone, Serialize)]
struct DragMove<'a> { tab: &'a str, x: f64, grab: f64 }
#[derive(Clone, Serialize)]
struct Incoming<'a> { x: f64, drag: Option<&'a str> }

// Chrome: kVerticalDetachMagnetism = 15 around the strip; a little more here for a calmer pull-out.
const MAGNETISM: f64 = 18.0;
const STRIP_PAD: f64 = 12.0; // .tab-strip left padding: where a new window's first tab starts

fn registry(app: &AppHandle) -> Result<std::sync::MutexGuard<'_, TabRegistry>, FileError> {
    app.state::<AppState>().inner().tabs.lock().map_err(|_| lock_error())
}

pub fn focused(app: &AppHandle, label: &str) {
    if let Ok(mut tabs) = app.state::<AppState>().tabs.lock() { tabs.focus.retain(|item| item != label); tabs.focus.insert(0, label.to_owned()); }
}

pub fn forget_window(app: &AppHandle, label: &str) {
    if let Ok(mut tabs) = app.state::<AppState>().tabs.lock() { tabs.focus.retain(|item| item != label); tabs.windows.remove(label); tabs.seeds.remove(label); }
}

pub fn paths_of(app: &AppHandle, label: &str) -> Vec<String> {
    registry(app).ok().and_then(|tabs| tabs.windows.get(label).map(|window| window.paths.clone())).unwrap_or_default()
}

// The window that already shows this file, so a second open goes to that tab.
pub fn owner_of(app: &AppHandle, path: &str, except: Option<&str>) -> Option<String> {
    let tabs = app.state::<AppState>().inner().tabs.lock().ok()?;
    let mut owners: Vec<_> = tabs.windows.iter().filter(|(label, window)| Some(label.as_str()) != except && window.paths.iter().any(|item| item == path)).map(|(label, _)| label.clone()).collect();
    owners.sort_by_key(|label| tabs.focus.iter().position(|item| item == label).unwrap_or(usize::MAX));
    owners.into_iter().next()
}

pub fn focus_path(app: &AppHandle, label: &str, path: &str) {
    let _ = app.emit_to(label, "focus-path", path);
    if let Some(window) = app.get_webview_window(label) {
        #[cfg(windows)]
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
pub fn report_tabs(window: WebviewWindow, app: AppHandle, paths: Vec<String>, strip_top: f64, strip_bottom: f64) -> Result<(), FileError> {
    registry(&app)?.windows.insert(window.label().to_owned(), WindowTabs { paths, strip: (strip_top, strip_bottom) });
    Ok(())
}

#[tauri::command]
pub fn take_tab_seeds(window: WebviewWindow, app: AppHandle) -> Result<Vec<Value>, FileError> {
    Ok(registry(&app)?.seeds.remove(window.label()).unwrap_or_default())
}

#[tauri::command]
pub fn focus_open_path(window: WebviewWindow, app: AppHandle, path: String) -> bool {
    let Some(owner) = owner_of(&app, &path, Some(window.label())) else { return false; };
    focus_path(&app, &owner, &path);
    true
}

// Window creation must not run in a synchronous command (it can deadlock on Windows).
#[tauri::command]
pub async fn new_window(window: WebviewWindow, app: AppHandle) -> Result<(), FileError> {
    let label = linked::next_label(&app);
    linked::build_window(&app, &label, Some(&window), None).map(|_| ())
}

// Screen space for drag math. macOS: points, because tao scales the cursor by the primary display but each
// window by its own display (a 1x external monitor next to a 2x MacBook would double every move).
// Windows: physical pixels, one space for the whole virtual desktop.
#[derive(Clone, Copy)]
struct Space { cursor_scale: f64 }

fn space(app: &AppHandle) -> Space {
    #[cfg(target_os = "macos")]
    { Space { cursor_scale: app.primary_monitor().ok().flatten().map_or(1.0, |monitor| monitor.scale_factor()) } }
    #[cfg(not(target_os = "macos"))]
    { let _ = app; Space { cursor_scale: 1.0 } }
}
fn window_unit(window: &WebviewWindow) -> f64 { if cfg!(target_os = "macos") { window.scale_factor().unwrap_or(1.0) } else { 1.0 } }
// Space units per CSS px of a page at 100%.
fn css_unit(window: &WebviewWindow) -> f64 { if cfg!(target_os = "macos") { 1.0 } else { window.scale_factor().unwrap_or(1.0) } }
fn cursor(app: &AppHandle, space: Space) -> Option<(f64, f64)> {
    let point = app.cursor_position().ok()?;
    Some((point.x / space.cursor_scale, point.y / space.cursor_scale))
}
fn outer_of(window: &WebviewWindow) -> Option<(f64, f64)> {
    let (at, unit) = (window.outer_position().ok()?, window_unit(window));
    Some((at.x as f64 / unit, at.y as f64 / unit))
}
fn set_outer(window: &WebviewWindow, (x, y): (f64, f64)) {
    if cfg!(target_os = "macos") { let _ = window.set_position(LogicalPosition::new(x, y)); }
    else { let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32)); }
}
// The cursor in a window's page (CSS px at 100%), if it is inside the window.
fn local_point(window: &WebviewWindow, cursor: (f64, f64)) -> Option<(f64, f64)> {
    let (inner, size, unit) = (window.inner_position().ok()?, window.inner_size().ok()?, window_unit(window));
    let (x, y) = (cursor.0 - inner.x as f64 / unit, cursor.1 - inner.y as f64 / unit);
    if x < 0.0 || y < 0.0 || x >= size.width as f64 / unit || y >= size.height as f64 / unit { return None; }
    let css = css_unit(window);
    Some((x / css, y / css))
}

#[derive(Clone)]
struct Strips { focus: Vec<String>, strips: HashMap<String, (f64, f64)> }

fn strips(app: &AppHandle) -> Option<Strips> {
    let tabs = app.state::<AppState>().inner().tabs.lock().ok()?;
    Some(Strips { focus: tabs.focus.clone(), strips: tabs.windows.iter().map(|(label, window)| (label.clone(), window.strip)).collect() })
}

// The topmost window (other than `skip`) under the cursor, if the cursor is on its tab strip: (label, x in its webview).
// Call without holding the registry lock: window geometry is read on the main thread.
fn strip_target(app: &AppHandle, strips: &Strips, skip: Option<&str>, cursor: (f64, f64)) -> Option<(String, f64)> {
    let mut labels: Vec<String> = app.webview_windows().into_keys().filter(|label| Some(label.as_str()) != skip).collect();
    labels.sort_by_key(|label| (strips.focus.iter().position(|item| item == label).unwrap_or(usize::MAX), label.clone()));
    for label in labels {
        let Some(window) = app.get_webview_window(&label) else { continue };
        if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) { continue; }
        let Some((x, y)) = local_point(&window, cursor) else { continue };
        let strip = *strips.strips.get(&label)?;
        return (y >= strip.0 - MAGNETISM && y <= strip.1 + MAGNETISM).then_some((label, x));
    }
    None
}

fn next_tab(app: &AppHandle) -> Option<String> {
    let mut tabs = app.state::<AppState>().inner().tabs.lock().ok()?;
    tabs.next_tab += 1;
    Some(format!("m{}", tabs.next_tab))
}

fn mouse_down() -> bool {
    #[cfg(target_os = "macos")]
    { objc2_app_kit::NSEvent::pressedMouseButtons() & 1 == 1 }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::{Input::KeyboardAndMouse::GetAsyncKeyState, WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON}};
        let button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 { 0x02 } else { 0x01 }; // VK_RBUTTON when buttons are swapped
        (unsafe { GetAsyncKeyState(button) } as u16 & 0x8000) != 0
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    { false }
}

fn with_tab(seed: &Value, tab: &str) -> Value {
    let mut seed = seed.clone();
    if let Some(fields) = seed.as_object_mut() { fields.insert("tabId".into(), Value::String(tab.to_owned())); fields.remove("view"); }
    seed
}

fn move_view(app: &AppHandle, drag: &mut Drag, window: &str, tab: &str) {
    if let Some(old) = drag.view.take() {
        let new = format!("{window}/{tab}");
        linked::rename_view(app, &old, &new);
        drag.view = Some(new);
    }
}

// The window's only tab: the window itself follows the cursor until it reaches another strip.
// More tabs: the tab stays in its strip until pulled off. `anchor` is where the cursor sits on the tab
// in a fresh window's webview (logical px); `view` is set for a tab linked to another window.
#[tauri::command]
pub fn tab_drag_start(window: WebviewWindow, app: AppHandle, tab: String, seed: Value, anchor_x: f64, anchor_y: f64, only_tab: bool) -> Result<(), FileError> {
    let space = space(&app);
    let window_error = || FileError::new("WINDOW_ERROR", "창 위치를 읽지 못했습니다.");
    let cursor = cursor(&app, space).ok_or_else(window_error)?;
    let outer = outer_of(&window).ok_or_else(window_error)?;
    let view = seed.get("view").and_then(Value::as_str).map(str::to_owned);
    let label = window.label().to_owned();
    let drag = Drag {
        seed, view, anchor: (anchor_x, anchor_y),
        attached: (!only_tab).then(|| (label.clone(), tab.clone())),
        floating: only_tab.then(|| (label.clone(), tab.clone())),
        grab: only_tab.then(|| (cursor.0 - outer.0, cursor.1 - outer.1)),
        space,
    };
    {
        let mut tabs = registry(&app)?;
        if tabs.drag.is_some() { return Ok(()); }
        tabs.drag = Some(drag);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        while mouse_down() {
            if !drag_step(&app) { break; }
            std::thread::sleep(std::time::Duration::from_millis(8));
        }
        drag_finish(&app);
    });
    Ok(())
}

// One frame of the drag. The registry lock is never held across window calls (they run on the main thread).
fn drag_step(app: &AppHandle) -> bool {
    let Some(mut drag) = registry(app).ok().and_then(|mut tabs| tabs.drag.take()) else { return false };
    let Some(cursor) = cursor(app, drag.space) else { if let Ok(mut tabs) = registry(app) { tabs.drag = Some(drag); } return true };
    let Some(strips) = strips(app) else { return false };
    if let Some((window, tab)) = drag.attached.clone() {
        let inside = app.get_webview_window(&window).and_then(|target| local_point(&target, cursor));
        let strip = strips.strips.get(&window).copied().unwrap_or((0.0, 0.0));
        match inside {
            Some((x, y)) if y >= strip.0 - MAGNETISM && y <= strip.1 + MAGNETISM => { let _ = app.emit_to(&window, "tab-drag-move", DragMove { tab: &tab, x, grab: (drag.anchor.0 - STRIP_PAD).max(0.0) }); }
            _ => detach(app, &mut drag, &window, &tab, cursor),
        }
    } else if let Some((window, _)) = drag.floating.clone() {
        if let (Some(grab), Some(floating)) = (drag.grab, app.get_webview_window(&window)) {
            set_outer(&floating, (cursor.0 - grab.0, cursor.1 - grab.1));
        }
        if let Some((target, x)) = strip_target(app, &strips, Some(&window), cursor) { attach(app, &mut drag, &target, x); }
    }
    let mut tabs = match registry(app) { Ok(tabs) => tabs, Err(_) => return false };
    tabs.drag = Some(drag);
    true
}

fn detach(app: &AppHandle, drag: &mut Drag, window: &str, tab: &str, cursor: (f64, f64)) {
    let _ = app.emit_to(window, "tab-drag-leave", tab);
    drag.attached = None;
    let source = app.get_webview_window(window);
    if let Some((floating, floating_tab)) = drag.floating.clone() {
        // Back out of a strip: the hidden floating window comes back under the cursor.
        move_view(app, drag, &floating, &floating_tab);
        if let (Some(grab), Some(win)) = (drag.grab, app.get_webview_window(&floating)) {
            set_outer(&win, (cursor.0 - grab.0, cursor.1 - grab.1));
            let _ = win.show(); let _ = win.set_focus();
        }
        return;
    }
    // First pull-out: a new window with just this tab, placed so the tab stays under the cursor.
    let label = linked::next_label(app);
    let Some(new_tab) = next_tab(app) else { return };
    move_view(app, drag, &label, &new_tab);
    // Keep the cursor on the same spot of the tab: title bar inset + anchor in the page, in screen space.
    let (inset, css, logical) = source.as_ref().and_then(|source| {
        let (outer, inner, unit) = (source.outer_position().ok()?, source.inner_position().ok()?, window_unit(source));
        let logical = if cfg!(target_os = "macos") { 1.0 } else { source.scale_factor().ok()? }; // space units per logical px
        Some((((inner.x - outer.x) as f64 / unit, (inner.y - outer.y) as f64 / unit), css_unit(source), logical))
    }).unwrap_or(((0.0, 0.0), 1.0, 1.0));
    let grab = (inset.0 + drag.anchor.0 * css, inset.1 + drag.anchor.1 * css);
    let at = (cursor.0 - grab.0, cursor.1 - grab.1);
    if let Ok(mut tabs) = registry(app) { tabs.seeds.insert(label.clone(), vec![with_tab(&drag.seed, &new_tab)]); }
    if let Ok(created) = linked::build_window(app, &label, source.as_ref(), Some((at.0 / logical, at.1 / logical))) {
        set_outer(&created, at); // exact, whatever display the builder measured against
        drag.floating = Some((label, new_tab));
        drag.grab = Some(grab);
    }
}

fn attach(app: &AppHandle, drag: &mut Drag, target: &str, x: f64) {
    let Some(tab) = next_tab(app) else { return };
    move_view(app, drag, target, &tab);
    if let Ok(mut tabs) = registry(app) { tabs.seeds.entry(target.to_owned()).or_default().push(with_tab(&drag.seed, &tab)); }
    let _ = app.emit_to(target, "tabs-incoming", Incoming { x, drag: Some(&tab) });
    if let Some((floating, _)) = &drag.floating { if let Some(win) = app.get_webview_window(floating) { let _ = win.hide(); } }
    if let Some(win) = app.get_webview_window(target) { let _ = win.set_focus(); }
    drag.attached = Some((target.to_owned(), tab));
}

// Mouse up: a tab in a strip stays there and its floating window goes; a floating window stays where it is.
fn drag_finish(app: &AppHandle) {
    let Some(drag) = registry(app).ok().and_then(|mut tabs| tabs.drag.take()) else { return };
    if let Some((window, tab)) = &drag.attached {
        let _ = app.emit_to(window, "tab-drag-end", tab);
        if let Some((floating, _)) = &drag.floating {
            if floating != window { if let Some(win) = app.get_webview_window(floating) { let _ = win.destroy(); } }
        }
    } else if let Some((window, tab)) = &drag.floating {
        let _ = app.emit_to(window, "tab-drag-end", tab);
        if let Some(win) = app.get_webview_window(window) { let _ = win.set_focus(); }
    }
}
