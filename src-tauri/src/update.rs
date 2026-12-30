// In-app update. The app reads latest.json from the newest GitHub release at launch and every hour, and every
// window shows the result at its lower right. Nothing is downloaded until the user presses "다운로드".
// The package must carry our signature for exactly the announced version (tauri.conf.json: pubkey, requireSignedVersion).
use crate::{document::is_markdown, linked, tabs, AppState};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, Ordering}, Mutex, MutexGuard, PoisonError},
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

const FIRST_CHECK: Duration = Duration::from_secs(3); // after the first window has drawn
const CHECK_EVERY: Duration = Duration::from_secs(60 * 60);
const REOPEN_FILE: &str = "reopen-after-update.json";
const REOPEN_WITHIN: Duration = Duration::from_secs(10 * 60);

#[cfg_attr(windows, allow(dead_code))] // Installing: macOS only
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase { #[default] None, Available, Downloading, Installing, Ready, Failed }

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct View { phase: Phase, version: String, notes: Option<String>, percent: Option<u8>, message: Option<String> }

#[derive(Default)]
pub struct Updates {
    view: Mutex<View>,
    update: Mutex<Option<Update>>,
    #[cfg(windows)]
    package: Mutex<Option<Vec<u8>>>, // the Windows installer closes the app, so it runs when the app quits
    relaunch: AtomicBool,
    reopen: Mutex<Vec<String>>,
}

// A panic elsewhere must not take the update card or quitting down with it.
fn hold<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> { mutex.lock().unwrap_or_else(PoisonError::into_inner) }

fn change(app: &AppHandle, edit: impl FnOnce(&mut View)) {
    let state = app.state::<AppState>();
    let view = { let mut view = hold(&state.updates.view); let before = view.clone(); edit(&mut view); if *view == before { return; } view.clone() };
    let _ = app.emit("update-state", view);
}

fn fail(app: &AppHandle, message: &str) {
    change(app, |view| { view.phase = Phase::Failed; view.percent = None; view.message = Some(message.into()); });
}

pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CHECK);
        loop { tauri::async_runtime::block_on(check(&app)); std::thread::sleep(CHECK_EVERY); }
    });
}

// Offline, or a release still being uploaded: stay quiet and ask again next time.
async fn check(app: &AppHandle) {
    let waiting = |phase| matches!(phase, Phase::None | Phase::Available | Phase::Failed);
    if !waiting(hold(&app.state::<AppState>().updates.view).phase) { return; }
    let updater = app.updater_builder().timeout(Duration::from_secs(30))
        .configure_client(|client| client.connect_timeout(Duration::from_secs(15)).read_timeout(Duration::from_secs(30))).build();
    let Ok(updater) = updater else { return; };
    let Ok(Some(found)) = updater.check().await else { return; };
    let version = found.version.clone();
    change(app, |view| {
        // A download may have started meanwhile, and a failure message stays until something newer comes out.
        if !waiting(view.phase) || (view.phase == Phase::Failed && view.version == version) { return; }
        let notes = found.body.as_deref().map(|text| text.chars().take(2000).collect());
        *hold(&app.state::<AppState>().updates.update) = Some(found);
        *view = View { phase: Phase::Available, version, notes, ..View::default() };
    });
}

#[tauri::command]
pub fn update_state(app: AppHandle) -> View { hold(&app.state::<AppState>().updates.view).clone() }

#[tauri::command]
pub async fn download_update(app: AppHandle) {
    // Select the package and its displayed notes under the same view lock as check().
    let mut selected = None;
    change(&app, |view| if matches!(view.phase, Phase::Available | Phase::Failed) {
        selected = hold(&app.state::<AppState>().updates.update).clone();
        if selected.is_some() {
            view.phase = Phase::Downloading;
            view.percent = Some(0);
            view.message = None;
        }
    });
    let Some(update) = selected else { return; };
    // Opened straight from the downloads folder, macOS runs a read-only copy that cannot be replaced.
    #[cfg(target_os = "macos")]
    if std::env::current_exe().is_ok_and(|exe| exe.to_string_lossy().contains("/AppTranslocation/")) {
        return fail(&app, "마크다움을 종료하고 응용 프로그램 폴더로 옮긴 뒤 다시 열어 주세요.");
    }
    let mut received = 0u64;
    let bytes = update.download(|chunk, total| {
        received += chunk as u64;
        let percent = percent_of(received, total);
        change(&app, |view| view.percent = percent);
    }, || {}).await;
    match bytes {
        Ok(bytes) => prepare(&app, update, bytes).await,
        Err(error) => fail(&app, download_message(&error)),
    }
}

fn percent_of(received: u64, total: Option<u64>) -> Option<u8> {
    total.filter(|total| *total > 0).map(|total| (received.saturating_mul(100) / total).min(100) as u8)
}

fn download_message(error: &Error) -> &'static str {
    match error {
        Error::Reqwest(_) | Error::Network(_) => "내려받지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.",
        Error::Io(_) => "내려받은 파일을 저장하지 못했습니다. 저장 공간을 확인해 주세요.",
        _ => "내려받은 파일이 마크다움의 정식 파일인지 확인하지 못해 설치하지 않았습니다.",
    }
}

// macOS: the new app takes the old one's place now; the running copy stays usable until it restarts.
#[cfg(not(windows))]
async fn prepare(app: &AppHandle, update: Update, bytes: Vec<u8>) {
    change(app, |view| { view.phase = Phase::Installing; view.percent = None; });
    let done = tauri::async_runtime::spawn_blocking(move || update.install(bytes)).await;
    if matches!(done, Ok(Ok(()))) { change(app, |view| view.phase = Phase::Ready); }
    else { fail(app, "앱을 새 버전으로 바꾸지 못했습니다. 릴리스 페이지에서 직접 내려받아 주세요."); }
}

#[cfg(windows)]
async fn prepare(app: &AppHandle, _update: Update, bytes: Vec<u8>) {
    *hold(&app.state::<AppState>().updates.package) = Some(bytes);
    change(app, |view| { view.phase = Phase::Ready; view.percent = None; });
}

// The usual guarded quit: every unsaved document asks first, and one Cancel keeps the app open (cancelled below).
#[tauri::command]
pub fn restart_to_update(app: AppHandle) {
    let state = app.state::<AppState>();
    if hold(&state.updates.view).phase != Phase::Ready { return; }
    state.updates.relaunch.store(true, Ordering::SeqCst);
    linked::request_quit(&app);
}

pub fn cancelled(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.updates.relaunch.store(false, Ordering::SeqCst);
    hold(&state.updates.reopen).clear();
}

// A window is about to close for the restart: its documents open again in the new version.
pub fn closing(app: &AppHandle, label: &str) {
    let state = app.state::<AppState>();
    if !state.updates.relaunch.load(Ordering::SeqCst) { return; }
    let paths = tabs::paths_of(app, label);
    let mut reopen = hold(&state.updates.reopen);
    for path in paths { if !reopen.contains(&path) { reopen.push(path); } }
}

// The one way out of the app, once every window has agreed to close.
pub fn exit(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.allow_exit.store(true, Ordering::SeqCst);
    let relaunch = state.updates.relaunch.load(Ordering::SeqCst);
    if relaunch {
        if let Ok(dir) = app.path().app_local_data_dir() { let _ = write_reopen(&dir, &hold(&state.updates.reopen)); }
        #[cfg(target_os = "macos")]
        open_after_exit();
    }
    // Starts the installer and ends the process; it comes back only when the installer could not start.
    #[cfg(windows)]
    {
        let (update, bytes) = (hold(&state.updates.update).take(), hold(&state.updates.package).take());
        if let (Some(update), Some(bytes)) = (update, bytes) { let _ = update.restart_after_install(relaunch).install(bytes); }
    }
    app.exit(0);
}

// `open` on a running app only brings it forward, so a small shell waits for this process to end (10 s at most).
#[cfg(target_os = "macos")]
fn open_after_exit() {
    let Ok(exe) = std::env::current_exe() else { return; };
    let Some(bundle) = exe.ancestors().nth(3).filter(|path| path.extension().is_some_and(|ext| ext == "app")) else { return; };
    let _ = std::process::Command::new("/bin/sh")
        .args(["-c", "i=0; while kill -0 \"$1\" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done; exec /usr/bin/open \"$2\"", "sh"])
        .arg(std::process::id().to_string()).arg(bundle).spawn();
}

fn write_reopen(dir: &Path, paths: &[String]) -> std::io::Result<()> {
    if paths.is_empty() { return Ok(()); }
    std::fs::create_dir_all(dir)?;
    std::fs::write(dir.join(REOPEN_FILE), serde_json::to_vec(paths)?)
}

// Read once. An old list (the restart never happened) is dropped instead of surprising a later launch.
fn take_reopen(dir: &Path, now: SystemTime) -> Vec<PathBuf> {
    let file = dir.join(REOPEN_FILE);
    let fresh = std::fs::metadata(&file).and_then(|meta| meta.modified()).is_ok_and(|at| now.duration_since(at).map_or(true, |age| age < REOPEN_WITHIN));
    let bytes = std::fs::read(&file).unwrap_or_default();
    let _ = std::fs::remove_file(&file);
    if !fresh { return Vec::new(); }
    let paths: Vec<PathBuf> = serde_json::from_slice(&bytes).unwrap_or_default();
    paths.into_iter().filter(|path| path.is_absolute() && is_markdown(path) && path.is_file()).collect()
}

pub fn documents_to_reopen(app: &AppHandle) -> Vec<PathBuf> {
    app.path().app_local_data_dir().map(|dir| take_reopen(&dir, SystemTime::now())).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn documents_open_again_once_after_the_restart() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("새 폴더");
        let (first, second, gone) = (dir.path().join("나 '문서'.md"), dir.path().join("가.md"), dir.path().join("없음.md"));
        std::fs::write(&first, "1").unwrap();
        std::fs::write(&second, "2").unwrap();
        let list: Vec<String> = [&first, &second, &gone].iter().map(|path| path.to_str().unwrap().to_owned()).collect();
        write_reopen(&data, &list).unwrap();
        assert_eq!(take_reopen(&data, SystemTime::now()), vec![first, second]);
        assert!(take_reopen(&data, SystemTime::now()).is_empty());
    }

    #[test]
    fn an_old_or_broken_list_is_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let doc = dir.path().join("a.md");
        std::fs::write(&doc, "1").unwrap();
        write_reopen(dir.path(), &[doc.to_str().unwrap().to_owned()]).unwrap();
        assert!(take_reopen(dir.path(), SystemTime::now() + REOPEN_WITHIN * 2).is_empty());
        assert!(!dir.path().join(REOPEN_FILE).exists());
        std::fs::write(dir.path().join(REOPEN_FILE), "{").unwrap();
        assert!(take_reopen(dir.path(), SystemTime::now()).is_empty());
    }

    #[test]
    fn progress_is_a_whole_percent_or_unknown() {
        assert_eq!(percent_of(0, Some(200)), Some(0));
        assert_eq!(percent_of(199, Some(200)), Some(99));
        assert_eq!(percent_of(300, Some(200)), Some(100));
        assert_eq!(percent_of(10, None), None);
        assert_eq!(percent_of(10, Some(0)), None);
    }

    #[test]
    fn an_unsigned_package_is_not_blamed_on_the_network() {
        assert!(download_message(&Error::Network("404".into())).contains("인터넷"));
        assert!(download_message(&Error::MissingSignedVersion).contains("정식 파일"));
    }
}
