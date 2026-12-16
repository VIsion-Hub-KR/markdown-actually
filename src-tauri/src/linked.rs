use crate::{document::{FileError, NativeDocument}, lock_error, shared::{SharedData, SharedHub, SharedSnapshot}, AppState};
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

fn quit_order(mut labels: Vec<String>, hub: &SharedHub) -> Vec<String> {
    labels.sort_by_key(|label| hub.get(label).and_then(|state| state.editor).as_deref() != Some(label.as_str()));
    labels
}

pub fn broadcast(app: &AppHandle, snapshot: &SharedSnapshot) {
    for label in &snapshot.members { let _ = app.emit_to(label, "shared-document", snapshot); }
}

fn mutate(app: &AppHandle, window: &WebviewWindow, operation: impl FnOnce(&mut SharedHub, &str) -> Result<SharedSnapshot, FileError>) -> Result<SharedSnapshot, FileError> {
    let state = app.state::<AppState>();
    let snapshot = {
        let mut hub = state.shared.lock().map_err(|_| lock_error())?;
        operation(&mut hub, window.label())?
    };
    broadcast(app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn shared_snapshot(window: WebviewWindow, app: AppHandle) -> Result<Option<SharedSnapshot>, FileError> {
    Ok(app.state::<AppState>().shared.lock().map_err(|_| lock_error())?.get(window.label()))
}

#[tauri::command]
pub async fn duplicate_window(window: WebviewWindow, app: AppHandle, data: SharedData, editing: bool) -> Result<SharedSnapshot, FileError> {
    let child = format!("linked-{}", app.state::<AppState>().next_window.fetch_add(1, Ordering::SeqCst));
    let snapshot = {
        let state = app.state::<AppState>();
        let result = state.shared.lock().map_err(|_| lock_error())?.duplicate(window.label(), &child, data, editing)?;
        result
    };
    let mut builder = WebviewWindowBuilder::new(&app, &child, WebviewUrl::App("index.html".into()))
        .title("마크다움").inner_size(1180.0, 820.0).min_inner_size(700.0, 500.0);
    #[cfg(target_os = "macos")]
    { builder = builder.hidden_title(true); }
    // Same WebView2 environment as the main window (tauri.conf.json); a different one cannot share its data folder.
    #[cfg(windows)]
    { builder = builder.scroll_bar_style(tauri::webview::ScrollBarStyle::FluentOverlay); }
    if let (Ok(position), Ok(scale)) = (window.outer_position(), window.scale_factor()) {
        builder = builder.position(position.x as f64 / scale + 32.0, position.y as f64 / scale + 32.0);
    }
    let created = builder.build();
    #[cfg(windows)]
    if let Ok(created) = &created { crate::windows_webview::prepare_webview(created); }
    if let Err(error) = created {
        let state = app.state::<AppState>();
        if let Some(remaining) = state.shared.lock().map_err(|_| lock_error())?.detach(&child) { broadcast(&app, &remaining); }
        return Err(FileError::new("WINDOW_ERROR", format!("새 창을 열지 못했습니다: {error}")));
    }
    broadcast(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command]
pub fn shared_update(window: WebviewWindow, app: AppHandle, epoch: u64, draft: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, |hub, label| hub.update(label, epoch, draft))
}
#[tauri::command]
pub fn shared_request_edit(window: WebviewWindow, app: AppHandle) -> Result<SharedSnapshot, FileError> {
    let snapshot = mutate(&app, &window, |hub, label| hub.request(label))?;
    if snapshot.pending.as_deref() == Some(window.label()) {
        if let Some(owner) = &snapshot.editor { let _ = app.emit_to(owner, "shared-yield", ()); }
    }
    Ok(snapshot)
}
#[tauri::command]
pub fn shared_cancel_request(window: WebviewWindow, app: AppHandle) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, |hub, label| hub.cancel_request(label))
}
#[tauri::command]
pub fn shared_yield(window: WebviewWindow, app: AppHandle, epoch: u64, draft: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, |hub, label| hub.yield_editor(label, epoch, draft))
}
#[tauri::command]
pub fn shared_release(window: WebviewWindow, app: AppHandle) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, |hub, label| hub.release(label))
}
#[tauri::command]
pub fn shared_commit(window: WebviewWindow, app: AppHandle, document: NativeDocument, saved_draft: String) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, |hub, label| hub.commit(label, document, &saved_draft))
}
#[tauri::command]
pub fn shared_replace(window: WebviewWindow, app: AppHandle, version: u64, data: SharedData) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, |hub, label| hub.replace(label, version, data))
}
#[tauri::command]
pub fn shared_discard(window: WebviewWindow, app: AppHandle) -> Result<SharedSnapshot, FileError> {
    mutate(&app, &window, |hub, label| hub.discard(label))
}
#[tauri::command]
pub fn shared_detach(window: WebviewWindow, app: AppHandle, discard_approved: bool) -> Result<(), FileError> {
    let snapshot = {
        let state = app.state::<AppState>();
        let mut hub = state.shared.lock().map_err(|_| lock_error())?;
        ensure_last_view(&hub, window.label(), discard_approved)?;
        hub.detach(window.label())
    };
    if let Some(snapshot) = snapshot { broadcast(&app, &snapshot); }
    Ok(())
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
    } else { state.allow_exit.store(true, Ordering::SeqCst); app.exit(0); }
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
pub fn cancel_quit(app: AppHandle) { if let Ok(mut quitting) = app.state::<AppState>().quitting.lock() { *quitting = None; } }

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

pub fn destroyed(app: &AppHandle, label: &str) {
    let state = app.state::<AppState>();
    if let Ok(mut hub) = state.shared.lock() { if let Some(snapshot) = hub.detach(label) { broadcast(app, &snapshot); } }
    let advance = if let Ok(mut quitting) = state.quitting.lock() {
        if let Some(queue) = quitting.as_mut() { let before = queue.len(); queue.retain(|item| item != label); queue.len() != before } else { false }
    } else { false };
    if advance { next_quit(app); }
}

#[tauri::command]
pub fn confirm_close(window: WebviewWindow, app: AppHandle, discard_approved: bool) -> Result<(), FileError> {
    let state = app.state::<AppState>();
    let snapshot = {
        let mut hub = state.shared.lock().map_err(|_| lock_error())?;
        ensure_last_view(&hub, window.label(), discard_approved)?;
        hub.detach(window.label())
    };
    if let Some(snapshot) = snapshot { broadcast(&app, &snapshot); }
    if app.webview_windows().len() <= 1 { state.allow_exit.store(true, Ordering::SeqCst); app.exit(0); return Ok(()); }
    let quitting = {
        let mut quitting = state.quitting.lock().map_err(|_| lock_error())?;
        if let Some(queue) = quitting.as_mut() { queue.retain(|label| label != window.label()); true } else { false }
    };
    window.destroy().map_err(|error| FileError::new("WINDOW_ERROR", error.to_string()))?;
    if quitting { next_quit(&app); }
    Ok(())
}

fn ensure_last_view(hub: &SharedHub, window: &str, discard_approved: bool) -> Result<(), FileError> {
    if !discard_approved && hub.get(window).is_some_and(|state| state.members.len() == 1 && state.data.draft != state.data.original) {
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
        hub.duplicate("main", "linked-1", SharedData { document: None, name: "new.md".into(), original: "".into(), draft: "unsaved".into(), kind: "new".into() }, true).unwrap();
        assert!(ensure_last_view(&hub, "main", false).is_ok());
        hub.detach("main");
        assert_eq!(ensure_last_view(&hub, "linked-1", false).unwrap_err().code, "UNSAVED_SHARED");
        assert!(ensure_last_view(&hub, "linked-1", true).is_ok());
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
        hub.duplicate("main", "linked-1", SharedData { document: None, name: "new.md".into(), original: "".into(), draft: "draft".into(), kind: "new".into() }, true).unwrap();
        let order = quit_order(vec!["linked-1".into(), "main".into()], &hub);
        assert_eq!(order, vec!["main", "linked-1"]);
    }
}
