mod clipboard;
mod document;
mod shared;
mod linked;
mod tabs;
#[cfg(any(windows, test))]
mod windows_webview;

use document::{DocumentStore, FileError, NativeDocument};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
};
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct AppState {
    documents: Mutex<DocumentStore>,
    pending_paths: Mutex<HashMap<String, Vec<String>>>,
    shared: Mutex<shared::SharedHub>,
    tabs: Mutex<tabs::TabRegistry>,
    next_window: AtomicU64,
    quitting: Mutex<Option<Vec<String>>>,
    allow_exit: AtomicBool,
}

fn lock_error() -> FileError {
    FileError::new(
        "STATE_ERROR",
        "파일 상태를 확인하지 못했습니다. 앱을 다시 열어 주세요.",
    )
}

#[tauri::command]
async fn pick_and_open(app: AppHandle) -> Result<Option<NativeDocument>, FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_title("마크다운 파일 열기")
            .add_filter("Markdown", &["md", "markdown"])
            .blocking_pick_file();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let path = selected
            .into_path()
            .map_err(|_| FileError::new("INVALID_PATH", "로컬 파일을 선택해 주세요."))?;
        let state = app.state::<AppState>();
        let result = state
            .documents
            .lock()
            .map_err(|_| lock_error())?
            .open(&path)?;
        Ok(Some(result))
    })
    .await
    .map_err(|_| lock_error())?
}

#[tauri::command]
async fn open_path(app: AppHandle, path: String) -> Result<NativeDocument, FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let result = state
            .documents
            .lock()
            .map_err(|_| lock_error())?
            .open(Path::new(&path));
        result
    })
    .await
    .map_err(|_| lock_error())?
}

#[tauri::command]
async fn save_document(
    app: AppHandle,
    path: String,
    expected_revision: String,
    content: String,
) -> Result<NativeDocument, FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let result = state.documents.lock().map_err(|_| lock_error())?.save(
            Path::new(&path),
            &expected_revision,
            &content,
        );
        result
    })
    .await
    .map_err(|_| lock_error())?
}

#[tauri::command]
async fn save_document_as(
    app: AppHandle,
    content: String,
    default_path: Option<String>,
) -> Result<Option<NativeDocument>, FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = app
            .dialog()
            .file()
            .set_title("마크다운 저장")
            .add_filter("Markdown", &["md", "markdown"])
            .set_file_name("제목 없음.md");
        if let Some(default) = default_path.as_deref() {
            let path = Path::new(default);
            if let Some(parent) = path.parent().filter(|p| p.is_dir()) {
                dialog = dialog.set_directory(parent);
            }
            if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                dialog = dialog.set_file_name(name);
            }
        }
        let Some(selected) = dialog.blocking_save_file() else {
            return Ok(None);
        };
        let mut path = selected
            .into_path()
            .map_err(|_| FileError::new("INVALID_PATH", "로컬 저장 폴더를 선택해 주세요."))?;
        let appended_extension = path.extension().is_none();
        if appended_extension {
            path.set_extension("md");
        }
        // If we supplied the extension ourselves, the native panel may not have
        // checked that final name. Require an explicit replacement confirmation.
        if appended_extension && path.exists() {
            let approved = app
                .dialog()
                .message("같은 이름의 .md 파일이 있습니다. 이 파일을 덮어쓸까요?")
                .title("파일 교체 확인")
                .kind(tauri_plugin_dialog::MessageDialogKind::Warning)
                .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancelCustom(
                    "덮어쓰기".into(),
                    "취소".into(),
                ))
                .blocking_show();
            if !approved {
                return Ok(None);
            }
        }
        // The native Save dialog obtains user confirmation for replacing an existing
        // destination. Snapshot its bytes immediately; atomic save checks them again.
        let expected = document::existing_revision(&path)?;
        let state = app.state::<AppState>();
        let saved = state.documents.lock().map_err(|_| lock_error())?.save_as(
            &path,
            &content,
            default_path.as_deref().map(Path::new),
            expected.as_deref(),
        )?;
        Ok(Some(saved))
    })
    .await
    .map_err(|_| lock_error())?
}

#[tauri::command]
fn take_pending_paths(window: WebviewWindow, state: State<'_, AppState>) -> Result<Vec<String>, FileError> {
    Ok(state.pending_paths.lock().map_err(|_| lock_error())?.remove(window.label()).unwrap_or_default())
}

#[tauri::command]
async fn resolve_local_image(
    app: AppHandle,
    document_path: String,
    image_path: String,
) -> Result<Option<String>, FileError> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let result = state
            .documents
            .lock()
            .map_err(|_| lock_error())?
            .resolve_image(Path::new(&document_path), &image_path);
        result
    })
    .await
    .map_err(|_| lock_error())?
}

// Recent-file list check: existence only, never content or metadata. Off the main thread.
#[tauri::command(async)]
fn existing_paths(paths: Vec<String>) -> Vec<bool> {
    paths
        .iter()
        .take(50)
        .map(|path| {
            let path = Path::new(path);
            path.is_absolute() && document::is_markdown(path) && path.is_file()
        })
        .collect()
}

#[tauri::command]
async fn open_external(url: String) -> Result<(), FileError> {
    let parsed = tauri::Url::parse(&url)
        .map_err(|_| FileError::new("INVALID_URL", "올바른 웹 링크가 아닙니다."))?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
        return Err(FileError::new(
            "INVALID_URL",
            "웹 주소와 이메일 링크만 열 수 있습니다.",
        ));
    }
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg(parsed.as_str())
            .status()
            .map_err(|e| FileError::new("OPEN_ERROR", format!("링크를 열지 못했습니다: {e}")))?;
        if !status.success() {
            return Err(FileError::new("OPEN_ERROR", "링크를 열지 못했습니다."));
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{UI::Shell::ShellExecuteW, UI::WindowsAndMessaging::SW_SHOWNORMAL};
        let wide = |text: &str| text.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let (verb, target) = (wide("open"), wide(parsed.as_str()));
        // ShellExecuteW reports success with a value greater than 32.
        let result = unsafe {
            ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), target.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL)
        };
        if result as usize <= 32 {
            return Err(FileError::new("OPEN_ERROR", "링크를 열지 못했습니다."));
        }
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    Err(FileError::new(
        "UNSUPPORTED_PLATFORM",
        "이 앱은 macOS용입니다.",
    ))
}

// A file already open in a tab goes to that tab (in whichever window); the rest open in the active window.
fn queue_paths(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    let mut rest = Vec::new();
    for path in paths {
        // Tabs report canonical paths (the form open_path returns).
        let canonical = dunce::canonicalize(&path).unwrap_or_else(|_| path.clone());
        match canonical.to_str().and_then(|text| tabs::owner_of(app, text, None).map(|owner| (owner, text.to_owned()))) {
            Some((owner, text)) => tabs::focus_path(app, &owner, &text),
            None => rest.push(path),
        }
    }
    if let Some(label) = linked::active_label(app) { queue_paths_to(app, &label, rest); }
}

fn queue_paths_to(app: &AppHandle, label: &str, paths: impl IntoIterator<Item = PathBuf>) {
    let paths: Vec<String> = paths
        .into_iter()
        .filter(|p| document::is_markdown(p))
        .filter_map(|p| p.to_str().map(str::to_owned))
        .collect();
    if paths.is_empty() {
        return;
    }
    let state = app.state::<AppState>();
    if let Ok(mut pending) = state.pending_paths.lock() {
        let pending = pending.entry(label.to_owned()).or_default();
        for path in &paths {
            if !pending.contains(path) {
                pending.push(path.clone());
            }
        }
    }
    let _ = app.emit_to(label, "open-paths", paths);
    if let Some(window) = app.get_webview_window(label) {
        #[cfg(windows)]
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

// A second launch (file double-click, CLI) forwards its arguments here and exits.
#[cfg(windows)]
fn open_from_second_instance(app: &AppHandle, argv: Vec<String>, cwd: String) {
    let paths: Vec<PathBuf> = argv
        .into_iter()
        .skip(1)
        .map(|arg| Path::new(&cwd).join(arg))
        .filter(|path| document::is_markdown(path))
        .collect();
    if !paths.is_empty() {
        queue_paths(app, paths);
    } else if let Some(window) = linked::active_label(app).and_then(|label| app.get_webview_window(&label)) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(target_os = "macos")]
fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let application = Submenu::with_items(
        app,
        "마크다움",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("마크다움에 관하여"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some("서비스"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("마크다움 가리기"))?,
            &PredefinedMenuItem::hide_others(app, Some("기타 가리기"))?,
            &PredefinedMenuItem::show_all(app, Some("모두 보기"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "quit", "마크다움 종료", true, Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "파일",
        true,
        &[
            &MenuItem::with_id(app, "new", "새 탭", true, Some("CmdOrCtrl+T"))?,
            &MenuItem::with_id(app, "new-window", "새 창", true, Some("CmdOrCtrl+N"))?,
            &MenuItem::with_id(app, "open", "열기…", true, Some("CmdOrCtrl+O"))?,
            &MenuItem::with_id(app, "reload", "새로고침", true, Some("CmdOrCtrl+R"))?,
            &MenuItem::with_id(app, "duplicate", "같은 문서 새 창", true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "save", "저장", true, Some("CmdOrCtrl+S"))?,
            &MenuItem::with_id(
                app,
                "save-as",
                "다른 이름으로 저장…",
                true,
                Some("CmdOrCtrl+Shift+S"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "close-tab", "탭 닫기", true, Some("CmdOrCtrl+W"))?,
            &MenuItem::with_id(app, "close", "창 닫기", true, Some("CmdOrCtrl+Shift+W"))?,
            &MenuItem::with_id(app, "reopen-tab", "닫은 탭 다시 열기", true, Some("CmdOrCtrl+Shift+T"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "편집",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("실행 취소"))?,
            &PredefinedMenuItem::redo(app, Some("다시 실행"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("오려두기"))?,
            &PredefinedMenuItem::copy(app, Some("복사하기"))?,
            &PredefinedMenuItem::paste(app, Some("붙여넣기"))?,
            &PredefinedMenuItem::select_all(app, Some("모두 선택"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "find", "문서에서 찾기…", true, Some("CmdOrCtrl+F"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(
                app,
                "toggle-edit",
                "편집/완료 전환",
                true,
                Some("CmdOrCtrl+Enter"),
            )?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "보기",
        true,
        &[
            &MenuItem::with_id(app, "sidebar", "사이드바", true, Some("CmdOrCtrl+Backslash"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "zoom-in", "확대", true, Some("CmdOrCtrl+="))?,
            &MenuItem::with_id(app, "zoom-out", "축소", true, Some("CmdOrCtrl+-"))?,
            &MenuItem::with_id(app, "zoom-reset", "원래 크기 (100%)", true, Some("CmdOrCtrl+0"))?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "윈도우",
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some("최소화"))?,
            &PredefinedMenuItem::maximize(app, Some("확대/축소"))?,
            &PredefinedMenuItem::fullscreen(app, Some("전체 화면 시작"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "next-tab", "다음 탭", true, Some("CmdOrCtrl+Shift+]"))?,
            &MenuItem::with_id(app, "previous-tab", "이전 탭", true, Some("CmdOrCtrl+Shift+["))?,
        ],
    )?;
    Menu::with_items(app, &[&application, &file, &edit, &view, &window])
}

pub fn run() {
    let builder = tauri::Builder::default();
    // Must be the first plugin so a second instance exits before creating windows.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(open_from_second_instance));
    let app = builder
        .manage(AppState::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            pick_and_open,
            open_path,
            save_document,
            save_document_as,
            take_pending_paths,
            resolve_local_image,
            existing_paths,
            linked::confirm_close,
            linked::cancel_quit,
            linked::shared_snapshot,
            linked::duplicate_window,
            linked::shared_update,
            linked::shared_request_edit,
            linked::shared_cancel_request,
            linked::shared_yield,
            linked::shared_release,
            linked::shared_commit,
            linked::shared_replace,
            linked::shared_discard,
            linked::shared_detach,
            linked::window_shortcut,
            tabs::report_tabs,
            tabs::take_tab_seeds,
            tabs::focus_open_path,
            tabs::new_window,
            tabs::tab_drag_start,
            open_external,
            clipboard::clipboard_write_rich,
            clipboard::clipboard_read_rich,
        ])
        .setup(|app| {
            // Windows keeps the Mac look: no in-window menu bar; the frontend handles shortcuts.
            #[cfg(target_os = "macos")]
            app.set_menu(build_menu(app.handle())?)?;
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                windows_webview::prepare_webview(&window);
            }
            // CLI/direct binary launches may supply paths; Finder launches arrive
            // via RunEvent::Opened and are retained until the frontend subscribes.
            queue_paths(app.handle(), std::env::args_os().skip(1).map(PathBuf::from));
            Ok(())
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "quit" => linked::request_quit(app),
            "close" => { if let Some(label) = linked::active_label(app) { linked::request_close(app, &label); } },
            action @ ("new" | "new-window" | "close-tab" | "reopen-tab" | "next-tab" | "previous-tab" | "open" | "reload" | "duplicate" | "find" | "save" | "save-as" | "toggle-edit" | "sidebar" | "zoom-in" | "zoom-out" | "zoom-reset") => {
                if let Some(label) = linked::active_label(app) { let _ = app.emit_to(&label, "menu-action", action); }
            }
            _ => {}
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                linked::request_close(window.app_handle(), window.label());
            }
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                queue_paths_to(window.app_handle(), window.label(), paths.clone());
            }
            tauri::WindowEvent::Focused(true) => tabs::focused(window.app_handle(), window.label()),
            tauri::WindowEvent::Destroyed => linked::destroyed(window.app_handle(), window.label()),
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("마크다움 앱을 초기화하지 못했습니다");
    app.run(|app, event| match event {
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Opened { urls } => {
            queue_paths(
                app,
                urls.into_iter().filter_map(|url| url.to_file_path().ok()),
            );
        }
        tauri::RunEvent::ExitRequested { api, .. } => {
            if !app.state::<AppState>().allow_exit.load(Ordering::SeqCst) {
                api.prevent_exit();
                linked::request_quit(app);
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::existing_paths;
    use std::{fs, path::Path};

    fn text(path: &Path) -> String {
        path.to_str().unwrap().to_owned()
    }

    #[test]
    fn existing_paths_accepts_only_absolute_existing_markdown_files() {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("있는 문서.md");
        let markdown = dir.path().join("NOTE.Markdown");
        let plain = dir.path().join("note.txt");
        let folder = dir.path().join("folder.md");
        fs::write(&md, "# 문서").unwrap();
        fs::write(&markdown, "본문").unwrap();
        fs::write(&plain, "본문").unwrap();
        fs::create_dir(&folder).unwrap();
        let result = existing_paths(vec![
            text(&md),
            text(&markdown),
            text(&dir.path().join("없는 문서.md")),
            text(&plain),
            text(&folder),
            String::new(),
        ]);
        assert_eq!(result, vec![true, true, false, false, false, false]);
    }

    // Builds a POSIX "../" path from the filesystem root.
    #[cfg(unix)]
    #[test]
    fn existing_paths_rejects_a_relative_path_even_when_it_resolves_to_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("문서.md");
        fs::write(&md, "# 문서").unwrap();
        let depth = std::env::current_dir().unwrap().components().count();
        let relative = format!("{}{}", "../".repeat(depth), text(&md).trim_start_matches('/'));
        assert!(Path::new(&relative).is_file());
        assert_eq!(existing_paths(vec![relative, "문서.md".into()]), vec![false, false]);
    }

    #[test]
    fn existing_paths_checks_only_the_first_fifty_paths() {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("문서.md");
        fs::write(&md, "# 문서").unwrap();
        let mut paths = vec![text(&md); 60];
        paths[49] = text(&dir.path().join("없는 문서.md"));
        let mut expected = vec![true; 49];
        expected.push(false);
        assert_eq!(existing_paths(paths), expected);
    }
}
