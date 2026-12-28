use crate::{document::{FileError, NativeDocument}, lock_error, shared::{SharedData, SharedHub, SharedSnapshot}, AppState};
use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub fn target_label(windows: &[(String, bool)]) -> Option<String> {
    windows.iter().find(|(_, focused)| *focused)
        .or_else(|| windows.iter().find(|(label, _)| label == "main"))
        .or_else(|| windows.first()).map(|(label, _)| label.clone())
}

pub fn active_label(app: &AppHandle) -> Option<String> {
    let mut windows: Vec<_> = app.webview_windows().into_iter().map(|(label, window)| (label, window.is_focused().unwrap_or(false))).collect();
    windows.sort();
    target_label(&windows)
}

// A document view is one tab: "<window label>/<tab id>". Shared groups track views, events go to their window.
pub fn window_of(view: &str) -> &str { view.split_once('/').map_or(view, |(window, _)| window) }

fn own_view(window: &WebviewWindow, view: &str) -> Result<(), FileError> {
    if window_of(view) == window.label() && view.len() > window.label().len() + 1 { Ok(()) }
    else { Err(FileError::new("INVALID_VIEW", "이 창의 탭이 아닙니다.")) }
}

fn quit_order(mut labels: Vec<String>, hub: &SharedHub) -> Vec<String> {
    let edits = |label: &String| hub.views_of(label).iter().any(|view| hub.get(view).and_then(|state| state.editor).as_deref() == Some(view.as_str()));
    labels.sort_by_key(|label| !edits(label));
    labels
}

#[derive(Clone, Serialize)]
struct SharedEvent<'a> { view: &'a str, snapshot: &'a SharedSnapshot }

pub fn broadcast(app: &AppHandle, snapshot: &SharedSnapshot) {
    for view in &snapshot.members { let _ = app.emit_to(window_of(view), "shared-document", SharedEvent { view, snapshot }); }
}

fn mutate(app: &AppHandle, window: &WebviewWindow, view: &str, operation: impl FnOnce(&mut SharedHub, &str) -> Result<SharedSnapshot, FileError>) -> Result<SharedSnapshot, FileError> {
    own_view(window, view)?;
    let state = app.state::<AppState>();
    let snapshot = {
        let mut hub = state.shared.lock().map_err(|_| lock_error())?;
        operation(&mut hub, view)?
    };
    broadcast(app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn shared_snapshot(window: WebviewWindow, app: AppHandle, view: String) -> Result<Option<SharedSnapshot>, FileError> {
    own_view(&window, &view)?;
    Ok(app.state::<AppState>().shared.lock().map_err(|_| lock_error())?.get(&view))
}

// New document windows. A position is the outer top-left in logical points; None cascades from `near`.
pub fn build_window(app: &AppHandle, label: &str, near: Option<&WebviewWindow>, position: Option<(f64, f64)>) -> Result<WebviewWindow, FileError> {
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("마크다움").inner_size(1180.0, 820.0).min_inner_size(700.0, 500.0);
    #[cfg(target_os = "macos")]
    { builder = builder.hidden_title(true).title_bar_style(tauri::TitleBarStyle::Overlay).traffic_light_position(tauri::LogicalPosition::new(15.0, 24.0)); } // as in tauri.conf.json
    // Same WebView2 environment as the main window (tauri.conf.json); a different one cannot share its data folder.
    #[cfg(windows)]
    { builder = builder.scroll_bar_style(tauri::webview::ScrollBarStyle::FluentOverlay); }
    if let Some(near) = near {
        if let (Ok(size), Ok(scale)) = (near.inner_size(), near.scale_factor()) {
            builder = builder.inner_size(size.width as f64 / scale, size.height as f64 / scale);
        }
        if position.is_none() {
            if let (Ok(at), Ok(scale)) = (near.outer_position(), near.scale_factor()) {
                builder = builder.position(at.x as f64 / scale + 32.0, at.y as f64 / scale + 32.0);
            }
        }
    }
    if let Some((x, y)) = position { builder = builder.position(x, y); }
    let created = builder.build().map_err(|error| FileError::new("WINDOW_ERROR", format!("새 창을 열지 못했습니다: {error}")))?;
    #[cfg(windows)]
    crate::windows_webview::prepare_webview(&created);
    Ok(created)
}

pub fn next_label(app: &AppHandle) -> String {
    format!("linked-{}", app.state::<AppState>().next_window.fetch_add(1, Ordering::SeqCst))
}

#[tauri::command]
pub async fn duplicate_window(window: WebviewWindow, app: AppHandle, view: String, data: SharedData, editing: bool) -> Result<SharedSnapshot, FileError> {
    own_view(&window, &view)?;
    let child = next_label(&app);
    let child_view = format!("{child}/1"); // the new window's first tab
    let snapshot = {
        let state = app.state::<AppState>();
        let result = state.shared.lock().map_err(|_| lock_error())?.duplicate(&view, &child_view, data, editing)?;
        result
    };
    if let Err(error) = build_window(&app, &child, Some(&window), None) {
        let state = app.state::<AppState>();
        if let Some(remaining) = state.shared.lock().map_err(|_| lock_error())?.detach(&child_view) { broadcast(&app, &remaining); }
        return Err(error);
    }
    broadcast(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn shared_update(window: WebviewWindow, app: AppHandle, view: String, epoch: u64, draft: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, &view, |hub, view| hub.update(view, epoch, draft))
}
#[tauri::command]
pub fn shared_request_edit(window: WebviewWindow, app: AppHandle, view: String) -> Result<SharedSnapshot, FileError> {
    let snapshot = mutate(&app, &window, &view, |hub, view| hub.request(view))?;
    if snapshot.pending.as_deref() == Some(view.as_str()) {
        if let Some(owner) = &snapshot.editor { let _ = app.emit_to(window_of(owner), "shared-yield", owner); }
    }
    Ok(snapshot)
}
#[tauri::command]
pub fn shared_cancel_request(window: WebviewWindow, app: AppHandle, view: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, &view, |hub, view| hub.cancel_request(view))
}
#[tauri::command]
pub fn shared_yield(window: WebviewWindow, app: AppHandle, view: String, epoch: u64, draft: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, &view, |hub, view| hub.yield_editor(view, epoch, draft))
}
#[tauri::command]
pub fn shared_release(window: WebviewWindow, app: AppHandle, view: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, &view, |hub, view| hub.release(view))
}
#[tauri::command]
pub fn shared_commit(window: WebviewWindow, app: AppHandle, view: String, document: NativeDocument, saved_draft: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, &view, |hub, view| hub.commit(view, document, &saved_draft))
}
#[tauri::command]
pub fn shared_replace(window: WebviewWindow, app: AppHandle, view: String, version: u64, data: SharedData) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, &view, |hub, view| hub.replace(view, version, data))
}
#[tauri::command]
pub fn shared_discard(window: WebviewWindow, app: AppHandle, view: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, &view, |hub, view| hub.discard(view))
}
#[tauri::command]
pub fn shared_detach(window: WebviewWindow, app: AppHandle, view: String, discard_approved: bool) -> Result<(), FileError> {
    own_view(&window, &view)?;
    let snapshot = {
        let state = app.state::<AppState>();
        let mut hub = state.shared.lock().map_err(|_| lock_error())?;
        ensure_last_view(&hub, &view, discard_approved)?;
        hub.detach(&view)
    };
    if let Some(snapshot) = snapshot { broadcast(&app, &snapshot); }
    Ok(())
}

pub fn rename_view(app: &AppHandle, from: &str, to: &str) {
    let snapshot = app.state::<AppState>().shared.lock().ok().and_then(|mut hub| hub.rename(from, to));
    if let Some(snapshot) = snapshot { broadcast(app, &snapshot); }
}

pub fn request_close(app: &AppHandle, label: &str) {
    let quitting = app.state::<AppState>().quitting.lock().map(|state| state.is_some()).unwrap_or(false);
    let _ = app.emit_to(label, "close-requested", quitting);
}

fn next_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    let next = {
        let Ok(mut queue) = state.quitting.lock() else { return; };
        let Some(queue) = queue.as_mut() else { return; };
        queue.retain(|label| app.get_webview_window(label).is_some());
        queue.first().cloned()
    };
    if let Some(label) = next {
        if let Some(window) = app.get_webview_window(&label) { let _ = window.show(); let _ = window.set_focus(); }
        request_close(app, &label);
    } else { crate::update::exit(app); }
}

pub fn request_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    {
        let Ok(mut queue) = state.quitting.lock() else { return; };
        if queue.is_some() { return; }
        let mut labels: Vec<_> = app.webview_windows().into_keys().collect(); labels.sort();
        let Ok(hub) = state.shared.lock() else { return; };
        *queue = Some(quit_order(labels, &hub));
    }
    next_quit(app);
}

#[tauri::command]
pub fn cancel_quit(app: AppHandle) {
    if let Ok(mut quitting) = app.state::<AppState>().quitting.lock() { *quitting = None; }
    crate::update::cancelled(&app);
}

// Ctrl+W / Ctrl+Q on Windows, where there is no app menu to carry them.
#[tauri::command]
pub fn window_shortcut(window: WebviewWindow, app: AppHandle, action: String) -> Result<(), FileError> {
    match action.as_str() {
        "close" => request_close(&app, window.label()),
        "quit" => request_quit(&app),
        _ => return Err(FileError::new("INVALID_ACTION", "지원하지 않는 창 명령입니다.")),
    }
    Ok(())
}

fn detach_window(app: &AppHandle, label: &str) {
    let state = app.state::<AppState>();
    let snapshots: Vec<_> = match state.shared.lock() {
        Ok(mut hub) => hub.views_of(label).iter().filter_map(|view| hub.detach(view)).collect(),
        Err(_) => Vec::new(),
    };
    for snapshot in &snapshots { broadcast(app, snapshot); }
}

pub fn destroyed(app: &AppHandle, label: &str) {
    let state = app.state::<AppState>();
    detach_window(app, label);
    crate::tabs::forget_window(app, label);
    let advance = if let Ok(mut quitting) = state.quitting.lock() {
        if let Some(queue) = quitting.as_mut() { let before = queue.len(); queue.retain(|item| item != label); queue.len() != before } else { false }
    } else { false };
    if advance { next_quit(app); }
}

// The window's tabs have each been guarded (or moved away); native code checks unsaved last views again.
#[tauri::command]
pub fn confirm_close(window: WebviewWindow, app: AppHandle, discard_approved: bool) -> Result<(), FileError> {
    let state = app.state::<AppState>();
    {
        let hub = state.shared.lock().map_err(|_| lock_error())?;
        for view in hub.views_of(window.label()) { ensure_last_view(&hub, &view, discard_approved)?; }
    }
    crate::update::closing(&app, window.label());
    detach_window(&app, window.label());
    if app.webview_windows().len() <= 1 { crate::update::exit(&app); return Ok(()); }
    let quitting = {
        let mut quitting = state.quitting.lock().map_err(|_| lock_error())?;
        if let Some(queue) = quitting.as_mut() { queue.retain(|label| label != window.label()); true } else { false }
    };
    window.destroy().map_err(|error| FileError::new("WINDOW_ERROR", error.to_string()))?;
    if quitting { next_quit(&app); }
    Ok(())
}

fn ensure_last_view(hub: &SharedHub, view: &str, discard_approved: bool) -> Result<(), FileError> {
    if !discard_approved && hub.get(view).is_some_and(|state| state.members.len() == 1 && state.data.draft != state.data.original) {
        return Err(FileError::new("UNSAVED_SHARED", "마지막 창에 저장하지 않은 변경 사항이 있습니다."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_last_view_is_guarded_after_another_view_detaches() {
        let mut hub = SharedHub::default();
        hub.duplicate("main/1", "linked-1/1", SharedData { document: None, name: "new.md".into(), original: "".into(), draft: "unsaved".into(), kind: "new".into() }, true).unwrap();
        assert!(ensure_last_view(&hub, "main/1", false).is_ok());
        hub.detach("main/1");
        assert_eq!(ensure_last_view(&hub, "linked-1/1", false).unwrap_err().code, "UNSAVED_SHARED");
        assert!(ensure_last_view(&hub, "linked-1/1", true).is_ok());
    }
    #[test]
    fn menu_targets_only_the_focused_window() {
        assert_eq!(target_label(&[("main".into(), false), ("linked-1".into(), true)]).as_deref(), Some("linked-1"));
        assert_eq!(target_label(&[("linked-1".into(), false)]).as_deref(), Some("linked-1"));
        assert_eq!(target_label(&[]), None);
    }
    #[test]
    fn quit_asks_editors_before_reference_views() {
        let mut hub = SharedHub::default();
        hub.duplicate("main/1", "linked-1/1", SharedData { document: None, name: "new.md".into(), original: "".into(), draft: "draft".into(), kind: "new".into() }, true).unwrap();
        let order = quit_order(vec!["linked-1".into(), "main".into()], &hub);
        assert_eq!(order, vec!["main", "linked-1"]);
    }
    #[test]
    fn views_belong_to_their_window() {
        assert_eq!(window_of("linked-3/m2"), "linked-3");
        assert_eq!(window_of("main"), "main");
    }
}
