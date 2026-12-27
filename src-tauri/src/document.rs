use base64::{engine::general_purpose::STANDARD, Engine};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::Write,
    path::{Component, Path, PathBuf},
};

const MAX_DOCUMENT_BYTES: u64 = 32 * 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct FileError {
    pub code: &'static str,
    pub message: String,
}

impl FileError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub(crate) fn io(error: std::io::Error) -> Self {
        Self::new("IO_ERROR", format!("파일을 처리하지 못했습니다: {error}"))
    }

    fn conflict() -> Self {
        Self::new("CONFLICT", "다른 프로그램에서 파일이 바뀌었습니다. 현재 편집 내용은 보존되어 있습니다. 원본을 다시 열거나 다른 이름으로 저장해 주세요.")
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct NativeDocument {
    pub path: String,
    pub name: String,
    pub content: String,
    pub revision: String,
    #[serde(default, rename = "reviewBase", skip_serializing_if = "Option::is_none")]
    pub review_base: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proposal: Option<crate::proposal::Info>,
}

/// Where a renamed document is now.
#[derive(Debug, Serialize)]
pub struct Renamed {
    pub path: String,
    pub name: String,
}

#[derive(Clone)]
struct Snapshot {
    document: NativeDocument,
    has_bom: bool,
    crlf: bool,
}

impl Snapshot {
    fn from_bytes(path: &Path, bytes: &[u8]) -> Result<Self, FileError> {
        let text = std::str::from_utf8(bytes).map_err(|_| {
            FileError::new(
                "NOT_UTF8",
                "UTF-8로 저장된 마크다운 파일을 열어 주세요. 원본 파일은 변경하지 않았습니다.",
            )
        })?;
        let has_bom = text.starts_with('\u{feff}');
        let content = text.strip_prefix('\u{feff}').unwrap_or(text).to_owned();
        // A uniform CRLF file keeps its original newline convention after editing.
        // Mixed newline files are left as supplied rather than silently normalized.
        let crlf = content.contains("\r\n") && !content.replace("\r\n", "").contains('\n');
        Ok(Self {
            document: NativeDocument {
                path: path
                    .to_str()
                    .ok_or_else(|| {
                        FileError::new("INVALID_PATH", "표시할 수 없는 파일 경로입니다.")
                    })?
                    .to_owned(),
                name: path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                content,
                revision: revision(bytes),
                review_base: None,
                proposal: None,
            },
            has_bom,
            crlf,
        })
    }

    fn encode(&self, content: &str) -> Vec<u8> {
        let content = content.strip_prefix('\u{feff}').unwrap_or(content);
        let normalized;
        let text = if self.crlf {
            normalized = content.replace("\r\n", "\n").replace('\n', "\r\n");
            normalized.as_str()
        } else {
            content
        };
        let mut bytes = Vec::with_capacity(text.len() + 3);
        if self.has_bom {
            bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
        }
        bytes.extend_from_slice(text.as_bytes());
        bytes
    }
}

#[derive(Default)]
pub struct DocumentStore {
    snapshots: HashMap<PathBuf, Snapshot>,
}

pub fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|v| v.to_str())
        .is_some_and(|v| v.eq_ignore_ascii_case("md") || v.eq_ignore_ascii_case("markdown"))
}

fn validate_extension(path: &Path) -> Result<(), FileError> {
    if is_markdown(path) {
        Ok(())
    } else {
        Err(FileError::new(
            "UNSUPPORTED_FILE",
            ".md 또는 .markdown 파일을 선택해 주세요.",
        ))
    }
}

pub(crate) fn read_document_bytes(path: &Path) -> Result<Vec<u8>, FileError> {
    let meta = fs::metadata(path).map_err(FileError::io)?;
    if !meta.is_file() {
        return Err(FileError::new(
            "NOT_A_FILE",
            "일반 마크다운 파일을 선택해 주세요.",
        ));
    }
    if meta.len() > MAX_DOCUMENT_BYTES {
        return Err(FileError::new(
            "FILE_TOO_LARGE",
            "32 MB 이하의 마크다운 파일을 열어 주세요.",
        ));
    }
    fs::read(path).map_err(FileError::io)
}

pub fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

impl DocumentStore {
    pub fn open(&mut self, path: &Path) -> Result<NativeDocument, FileError> {
        validate_extension(path)?;
        let path = dunce::canonicalize(path).map_err(FileError::io)?;
        validate_extension(&path)?;
        let bytes = read_document_bytes(&path)?;
        let snapshot = Snapshot::from_bytes(&path, &bytes)?;
        let mut document = snapshot.document.clone();
        document.review_base = crate::draft::pending(&path, &document.revision);
        crate::proposal::overlay(&mut document)?;
        self.snapshots.insert(path, snapshot);
        Ok(document)
    }

    pub fn save(
        &mut self,
        path: &Path,
        expected_revision: &str,
        content: &str,
    ) -> Result<NativeDocument, FileError> {
        crate::proposal::ensure_no_proposal(path)?;
        self.save_original(path, expected_revision, content)
    }

    pub(crate) fn original_text(&self, path: &Path, base: &str) -> Result<&str, FileError> {
        self.snapshots.get(path)
            .filter(|s| s.document.revision == base)
            .map(|s| s.document.content.as_str())
            .ok_or_else(FileError::conflict)
    }

    pub(crate) fn save_original(
        &mut self,
        path: &Path,
        expected_revision: &str,
        content: &str,
    ) -> Result<NativeDocument, FileError> {
        // Saving requires a document opened in this app session. Use the canonical
        // path returned by open, so saving a symlink preserves the symlink itself.
        let snapshot = self
            .snapshots
            .get(path)
            .ok_or_else(|| FileError::new("NOT_OPEN", "이 앱에서 먼저 파일을 열어 주세요."))?
            .clone();
        if snapshot.document.revision != expected_revision {
            return Err(FileError::conflict());
        }
        let current = read_document_bytes(path)?;
        if revision(&current) != expected_revision {
            return Err(FileError::conflict());
        }
        // No-op save: no rename, timestamp update, BOM removal, or newline change.
        if content == snapshot.document.content {
            return Ok(snapshot.document);
        }
        let bytes = snapshot.encode(content);
        if bytes.len() as u64 > MAX_DOCUMENT_BYTES {
            return Err(FileError::new("FILE_TOO_LARGE", "32 MB 이하로 저장해 주세요."));
        }
        atomic_replace(path, &bytes, Some(expected_revision))?;
        self.register_saved(path, &bytes)
    }

    #[cfg(target_os = "macos")]
    pub fn trash(&mut self, path: &Path, expected_revision: &str) -> Result<(), FileError> {
        crate::proposal::ensure_no_proposal(path)?;
        use objc2_foundation::{NSFileManager, NSString, NSURL};

        let snapshot = self.snapshots.get(path).ok_or_else(|| {
            FileError::new("NOT_OPEN", "이 앱에서 먼저 파일을 열어 주세요.")
        })?;
        if snapshot.document.revision != expected_revision
            || dunce::canonicalize(path).map_err(FileError::io)? != path
            || revision(&read_document_bytes(path)?) != expected_revision
        {
            return Err(FileError::new(
                "TRASH_CONFLICT",
                "파일이 바뀌었습니다. 새로고침한 뒤 다시 시도해 주세요.",
            ));
        }
        objc2::rc::autoreleasepool(|_| {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&snapshot.document.path));
            NSFileManager::defaultManager()
                .trashItemAtURL_resultingItemURL_error(&url, None)
                .map_err(|error| {
                    FileError::new(
                        "TRASH_FAILED",
                        format!(
                            "파일을 휴지통으로 이동하지 못했습니다. {}",
                            error.localizedDescription()
                        ),
                    )
                })
        })?;
        self.snapshots.remove(path);
        Ok(())
    }

    /// Gives an open document another file name in the same folder. Its text stays as it is on disk,
    /// and a draft waiting under the old name moves along. No other file is ever replaced.
    pub fn rename(&mut self, path: &Path, name: &str) -> Result<Renamed, FileError> {
        let is_name = matches!(Path::new(name).components().collect::<Vec<_>>()[..], [Component::Normal(part)] if part == name);
        if !is_name || name.starts_with('.') || name.contains(':') || name.chars().any(char::is_control) || !is_markdown(Path::new(name)) {
            return Err(FileError::new("INVALID_NAME", "파일 이름으로 쓸 수 없는 제목입니다. 다른 제목을 입력해 주세요."));
        }
        if !self.snapshots.contains_key(path) {
            return Err(FileError::new("NOT_OPEN", "이 앱에서 먼저 파일을 열어 주세요."));
        }
        if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file()) {
            return Err(FileError::new("NOT_FOUND", "파일을 찾을 수 없습니다. 옮겼거나 지웠을 수 있습니다."));
        }
        let target = path.with_file_name(name);
        let renamed = crate::proposal::keep_draft(path, || {
            rename_new(path, &target).map_err(|error| match error.kind() {
                std::io::ErrorKind::AlreadyExists => FileError::new("NAME_EXISTS", format!("이 폴더에 ‘{name}’ 파일이 이미 있습니다. 다른 제목을 입력해 주세요.")),
                std::io::ErrorKind::InvalidFilename => FileError::new("INVALID_NAME", "제목이 너무 길거나 파일 이름으로 쓸 수 없는 글자가 있습니다."),
                std::io::ErrorKind::PermissionDenied => FileError::new("NO_PERMISSION", "이 폴더의 파일 이름을 바꿀 권한이 없습니다."),
                _ => FileError::io(error),
            })?;
            // The name as the disk keeps it: later opens use the same path.
            dunce::canonicalize(&target).map_err(FileError::io)
        })?;
        let mut snapshot = self.snapshots.remove(path).expect("checked above");
        snapshot.document.name = renamed.file_name().unwrap_or_default().to_string_lossy().into_owned();
        snapshot.document.path = renamed.to_string_lossy().into_owned();
        let result = Renamed { path: snapshot.document.path.clone(), name: snapshot.document.name.clone() };
        self.snapshots.insert(renamed, snapshot);
        Ok(result)
    }

    pub fn save_as(
        &mut self,
        path: &Path,
        content: &str,
        source_path: Option<&Path>,
        expected: Option<&str>,
    ) -> Result<NativeDocument, FileError> {
        validate_extension(path)?;
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .ok_or_else(|| FileError::new("INVALID_PATH", "저장 폴더를 선택해 주세요."))?;
        let parent = dunce::canonicalize(parent).map_err(FileError::io)?;
        let name = path
            .file_name()
            .ok_or_else(|| FileError::new("INVALID_PATH", "파일 이름을 입력해 주세요."))?;
        let mut target = parent.join(name);
        // Resolve existing symlinks before replacement rather than destroying them.
        if target.exists() {
            target = dunce::canonicalize(&target).map_err(FileError::io)?;
        }
        validate_extension(&target)?;
        crate::proposal::ensure_no_proposal(&target)?;
        let bytes = source_path
            .and_then(|p| self.snapshots.get(p))
            .map(|s| s.encode(content))
            .unwrap_or_else(|| content.as_bytes().to_vec());
        atomic_replace(&target, &bytes, expected)?;
        self.register_saved(&target, &bytes)
    }

    fn register_saved(&mut self, path: &Path, bytes: &[u8]) -> Result<NativeDocument, FileError> {
        let snapshot = Snapshot::from_bytes(path, bytes)?;
        let document = snapshot.document.clone();
        self.snapshots.insert(path.to_path_buf(), snapshot);
        Ok(document)
    }

    pub fn resolve_image(
        &self,
        document_path: &Path,
        image_path: &str,
    ) -> Result<Option<String>, FileError> {
        if !self.snapshots.contains_key(document_path) {
            return Ok(None);
        }
        let decoded = match percent_decode_str(image_path).decode_utf8() {
            Ok(path) => path,
            Err(_) => return Ok(None),
        };
        // Only local relative image references inside this document's own folder.
        // Absolute paths, file URLs, network schemes and parent traversal are denied.
        let relative = Path::new(decoded.as_ref());
        if decoded.contains(':')
            || decoded.contains('\0')
            || relative.is_absolute()
            || relative.components().any(|p| {
                matches!(
                    p,
                    Component::ParentDir | Component::RootDir | Component::Prefix(_)
                )
            })
        {
            return Ok(None);
        }
        let Some(parent) = document_path.parent() else {
            return Ok(None);
        };
        // Compare canonical forms on both sides, so a symlink or junction pointing
        // outside the folder is still rejected.
        let Ok(folder) = dunce::canonicalize(parent) else {
            return Ok(None);
        };
        let path = match dunce::canonicalize(folder.join(relative)) {
            Ok(path) => path,
            Err(_) => return Ok(None),
        };
        if !path.starts_with(&folder) {
            return Ok(None);
        }
        let meta = fs::metadata(&path).map_err(FileError::io)?;
        if !meta.is_file() || meta.len() > MAX_IMAGE_BYTES {
            return Ok(None);
        }
        let bytes = fs::read(path).map_err(FileError::io)?;
        let Some(mime) = raster_mime(&bytes) else {
            return Ok(None);
        };
        Ok(Some(format!(
            "data:{mime};base64,{}",
            STANDARD.encode(bytes)
        )))
    }
}

fn raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else if bytes.starts_with(b"BM") {
        Some("image/bmp")
    } else if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        Some("image/tiff")
    } else if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
    {
        Some("image/avif")
    } else {
        None
    }
}

pub fn existing_revision(path: &Path) -> Result<Option<String>, FileError> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(revision(&bytes))),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(FileError::io(error)),
    }
}

fn ensure_revision(path: &Path, expected: Option<&str>) -> Result<(), FileError> {
    if existing_revision(path)?.as_deref() == expected {
        Ok(())
    } else {
        Err(FileError::conflict())
    }
}

/// Renames without ever replacing another file. A name that differs only in case or Unicode form can be the
/// same folder entry, which an exclusive rename would refuse as taken.
pub(crate) fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    let link = fs::symlink_metadata(to).is_ok_and(|m| m.is_symlink());
    let same = !link && matches!((fs::canonicalize(from), fs::canonicalize(to)), (Ok(a), Ok(b)) if a == b);
    if same { fs::rename(from, to) } else { rename_exclusive(from, to) }
}

#[cfg(target_os = "macos")]
fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::{ffi::{c_char, c_int, c_uint, CString}, os::unix::ffi::OsStrExt};
    extern "C" { fn renamex_np(from: *const c_char, to: *const c_char, flags: c_uint) -> c_int; }
    const RENAME_EXCL: c_uint = 4;
    const ENOTSUP: i32 = 45;
    let (a, b) = (CString::new(from.as_os_str().as_bytes())?, CString::new(to.as_os_str().as_bytes())?);
    // SAFETY: both are NUL-terminated paths that outlive the call.
    if unsafe { renamex_np(a.as_ptr(), b.as_ptr(), RENAME_EXCL) } == 0 { return Ok(()); }
    let error = std::io::Error::last_os_error();
    // Some network and external volumes have no exclusive rename.
    if error.raw_os_error() == Some(ENOTSUP) { rename_checked(from, to) } else { Err(error) }
}

#[cfg(windows)]
fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    // The \\?\ form also takes paths longer than 260 characters.
    let from = fs::canonicalize(from)?;
    let to = fs::canonicalize(to.parent().unwrap_or(to))?.join(to.file_name().unwrap_or_default());
    let wide = |path: &Path| path.as_os_str().encode_wide().chain([0]).collect::<Vec<u16>>();
    // SAFETY: both are NUL-terminated paths that outlive the call. Without REPLACE_EXISTING a taken name fails.
    if unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileExW(wide(&from).as_ptr(), wide(&to).as_ptr(), 0) } != 0 { Ok(()) }
    else { Err(std::io::Error::last_os_error()) }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> { rename_checked(from, to) }

#[cfg(not(windows))]
fn rename_checked(from: &Path, to: &Path) -> std::io::Result<()> {
    if fs::symlink_metadata(to).is_ok() { return Err(std::io::ErrorKind::AlreadyExists.into()); }
    fs::rename(from, to)
}

fn atomic_replace(path: &Path, bytes: &[u8], expected: Option<&str>) -> Result<(), FileError> {
    ensure_revision(path, expected)?;
    let parent = path
        .parent()
        .ok_or_else(|| FileError::new("INVALID_PATH", "저장 폴더가 없습니다."))?;
    let permissions = match fs::metadata(path) {
        Ok(meta) => {
            if meta.permissions().readonly() {
                return Err(FileError::new(
                    "READ_ONLY",
                    "읽기 전용 파일입니다. 다른 이름으로 저장해 주세요.",
                ));
            }
            Some(meta.permissions())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(FileError::io(error)),
    };
    let mut temporary = tempfile::Builder::new()
        .prefix(".markdown-save-")
        .tempfile_in(parent)
        .map_err(FileError::io)?;
    temporary.write_all(bytes).map_err(FileError::io)?;
    if let Some(permissions) = permissions {
        temporary
            .as_file()
            .set_permissions(permissions)
            .map_err(FileError::io)?;
    }
    temporary.as_file().sync_all().map_err(FileError::io)?;
    // Recheck after preparing the replacement to catch changes during disk I/O.
    ensure_revision(path, expected)?;
    if expected.is_some() {
        temporary
            .persist(path)
            .map_err(|error| FileError::io(error.error))?;
    } else {
        // An unrelated process creating this new name must never be overwritten.
        temporary
            .persist_noclobber(path)
            .map_err(|error| FileError::io(error.error))?;
    }
    // The rename is atomic on the same filesystem; sync the containing directory
    // where supported, without reporting a failed save after a successful rename.
    if let Ok(directory) = File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[cfg(target_os = "macos")]
    #[test]
    fn trash_rejects_unopened_and_externally_changed_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dunce::canonicalize(dir.path()).unwrap().join("draft.md");
        fs::write(&path, "original").unwrap();
        let mut store = DocumentStore::default();
        assert_eq!(store.trash(&path, &revision(b"original")).unwrap_err().code, "NOT_OPEN");
        let doc = store.open(&path).unwrap();
        fs::write(&path, "changed elsewhere").unwrap();
        assert_eq!(store.trash(&path, &doc.revision).unwrap_err().code, "TRASH_CONFLICT");
        assert_eq!(fs::read_to_string(path).unwrap(), "changed elsewhere");
    }

    #[test]
    fn opening_and_unchanged_save_preserve_exact_bytes_and_modified_time() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("한글 문서.md");
        let bytes = b"\xef\xbb\xbf# title\r\n\r\n- item  \r\n";
        fs::write(&path, bytes).unwrap();
        let before = fs::metadata(&path).unwrap().modified().unwrap();
        let mut store = DocumentStore::default();
        let doc = store.open(&path).unwrap();
        assert!(!doc.content.starts_with('\u{feff}'));
        store
            .save(Path::new(&doc.path), &doc.revision, &doc.content)
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), before);
    }

    #[test]
    fn edited_save_keeps_bom_crlf_and_permissions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        fs::write(&path, b"\xef\xbb\xbf# before\r\n").unwrap();
        #[cfg(unix)]
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        let mut store = DocumentStore::default();
        let doc = store.open(&path).unwrap();
        let saved = store
            .save(Path::new(&doc.path), &doc.revision, "# 수정\n두 번째 줄\n")
            .unwrap();
        assert_eq!(
            fs::read(&path).unwrap(),
            "\u{feff}# 수정\r\n두 번째 줄\r\n".as_bytes()
        );
        #[cfg(unix)]
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        assert_ne!(saved.revision, doc.revision);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn external_change_rejects_even_unchanged_save_without_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        fs::write(&path, "before").unwrap();
        let mut store = DocumentStore::default();
        let doc = store.open(&path).unwrap();
        fs::write(&path, "external").unwrap();
        let error = store
            .save(Path::new(&doc.path), &doc.revision, &doc.content)
            .unwrap_err();
        assert_eq!(error.code, "CONFLICT");
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
    }

    #[test]
    fn stale_frontend_revision_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("draft.md");
        fs::write(&path, "before").unwrap();
        let mut store = DocumentStore::default();
        let doc = store.open(&path).unwrap();
        store
            .save(Path::new(&doc.path), &doc.revision, "after")
            .unwrap();
        assert_eq!(
            store
                .save(Path::new(&doc.path), &doc.revision, "stale")
                .unwrap_err()
                .code,
            "CONFLICT"
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "after");
    }

    #[test]
    fn new_save_cannot_replace_an_existing_unapproved_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("existing.md");
        fs::write(&path, "original").unwrap();
        let mut store = DocumentStore::default();
        assert_eq!(
            store
                .save_as(&path, "overwrite", None, None)
                .unwrap_err()
                .code,
            "CONFLICT"
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
    }

    #[test]
    fn save_as_retains_source_format_and_rechecks_existing_destination() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.md");
        let target = dir.path().join("copy.md");
        fs::write(&path, b"\xef\xbb\xbfbefore\r\n").unwrap();
        let mut store = DocumentStore::default();
        let doc = store.open(&path).unwrap();
        store
            .save_as(&target, "after\n", Some(Path::new(&doc.path)), None)
            .unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"\xef\xbb\xbfafter\r\n");
        let expected = existing_revision(&target).unwrap().unwrap();
        fs::write(&target, "external").unwrap();
        assert_eq!(
            store
                .save_as(&target, "overwrite", None, Some(&expected))
                .unwrap_err()
                .code,
            "CONFLICT"
        );
    }

    #[test]
    fn invalid_utf8_and_unregistered_saves_do_not_modify_data() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("invalid.md");
        fs::write(&path, [0xff, 0xfe]).unwrap();
        let mut store = DocumentStore::default();
        assert_eq!(store.open(&path).unwrap_err().code, "NOT_UTF8");
        assert_eq!(
            store.save(&path, "none", "write").unwrap_err().code,
            "NOT_OPEN"
        );
        assert_eq!(fs::read(path).unwrap(), [0xff, 0xfe]);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_document_saves_target_without_destroying_link() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.md");
        let link = dir.path().join("link.md");
        fs::write(&path, "before").unwrap();
        symlink(&path, &link).unwrap();
        let mut store = DocumentStore::default();
        let doc = store.open(&link).unwrap();
        store
            .save(Path::new(&doc.path), &doc.revision, "after")
            .unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
        assert_eq!(fs::read_to_string(path).unwrap(), "after");
    }

    #[test]
    fn local_images_require_registered_document_and_stay_inside_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("문서");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("document.md");
        let image = folder.join("한글 image.png");
        fs::write(&path, "![image](한글%20image.png)").unwrap();
        fs::write(&image, b"\x89PNG\r\n\x1a\nrest").unwrap();
        fs::write(dir.path().join("outside.png"), b"\x89PNG\r\n\x1a\nrest").unwrap();
        let mut store = DocumentStore::default();
        assert!(store
            .resolve_image(&path, "한글%20image.png")
            .unwrap()
            .is_none());
        let doc = store.open(&path).unwrap();
        let path = Path::new(&doc.path);
        assert!(store
            .resolve_image(path, "한글%20image.png")
            .unwrap()
            .unwrap()
            .starts_with("data:image/png;base64,"));
        assert!(store
            .resolve_image(path, "../outside.png")
            .unwrap()
            .is_none());
        assert!(store
            .resolve_image(path, "%2e%2e/outside.png")
            .unwrap()
            .is_none());
        assert!(store
            .resolve_image(path, "file:///etc/passwd")
            .unwrap()
            .is_none());
        assert!(store
            .resolve_image(path, image.to_str().unwrap())
            .unwrap()
            .is_none());
        #[cfg(unix)]
        {
            symlink(dir.path().join("outside.png"), folder.join("escape.png")).unwrap();
            assert!(store.resolve_image(path, "escape.png").unwrap().is_none());
        }
    }

    fn opened(dir: &Path, name: &str, text: &str) -> (PathBuf, DocumentStore, NativeDocument) {
        let path = dunce::canonicalize(dir).unwrap().join(name);
        fs::write(&path, text).unwrap();
        let mut store = DocumentStore::default();
        let doc = store.open(&path).unwrap();
        (PathBuf::from(&doc.path), store, doc)
    }
    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir).unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn rename_moves_the_file_and_later_saves_follow_the_new_name() {
        let dir = tempfile::tempdir().unwrap();
        let (path, mut store, doc) = opened(dir.path(), "회의.md", "\u{feff}본문\r\n");
        let renamed = store.rename(&path, "기획 회의.md").unwrap();
        assert_eq!(renamed.name, "기획 회의.md");
        assert_eq!(names(dir.path()), ["기획 회의.md"]);
        assert_eq!(fs::read_to_string(&renamed.path).unwrap(), "\u{feff}본문\r\n");
        assert_eq!(store.save(&path, &doc.revision, "x").unwrap_err().code, "NOT_OPEN");
        let saved = store.save(Path::new(&renamed.path), &doc.revision, "수정\n").unwrap();
        assert_eq!((saved.path, saved.name), (renamed.path.clone(), renamed.name));
        assert_eq!(fs::read_to_string(&renamed.path).unwrap(), "\u{feff}수정\r\n");
        assert_eq!(names(dir.path()), ["기획 회의.md"]);
    }

    #[test]
    fn rename_never_replaces_another_file() {
        let dir = tempfile::tempdir().unwrap();
        let (path, mut store, doc) = opened(dir.path(), "a.md", "mine");
        fs::write(dir.path().join("b.md"), "theirs").unwrap();
        assert_eq!(store.rename(&path, "b.md").unwrap_err().code, "NAME_EXISTS");
        #[cfg(unix)]
        for (link, to) in [("dangling.md", "nowhere"), ("self.md", "a.md")] {
            symlink(dir.path().join(to), dir.path().join(link)).unwrap();
            assert_eq!(store.rename(&path, link).unwrap_err().code, "NAME_EXISTS");
        }
        assert_eq!(fs::read_to_string(dir.path().join("b.md")).unwrap(), "theirs");
        assert_eq!(fs::read_to_string(&path).unwrap(), "mine");
        store.save(&path, &doc.revision, "still open").unwrap();
    }

    #[test]
    fn rename_accepts_a_change_of_case_only() {
        let dir = tempfile::tempdir().unwrap();
        let (path, mut store, doc) = opened(dir.path(), "readme.md", "text");
        let renamed = store.rename(&path, "README.md").unwrap();
        assert_eq!(names(dir.path()), ["README.md"]);
        assert_eq!(Path::new(&renamed.path).file_name().unwrap(), "README.md");
        store.save(Path::new(&renamed.path), &doc.revision, "after").unwrap();
    }

    #[test]
    fn rename_rejects_names_that_leave_the_folder_or_the_file_type() {
        let dir = tempfile::tempdir().unwrap();
        let (path, mut store, _) = opened(dir.path(), "a.md", "text");
        fs::create_dir(dir.path().join("sub")).unwrap();
        for name in ["", ".md", "..", "../b.md", "sub/b.md", "a:b.md", "a\nb.md", "b.txt", "b", ".숨김.md"] {
            assert_eq!(store.rename(&path, name).unwrap_err().code, "INVALID_NAME", "{name}");
        }
        assert_eq!(names(dir.path()), ["a.md", "sub"]);
    }

    #[test]
    fn rename_needs_an_open_file_that_is_still_there() {
        let dir = tempfile::tempdir().unwrap();
        let (path, mut store, _) = opened(dir.path(), "a.md", "text");
        assert_eq!(DocumentStore::default().rename(&path, "b.md").unwrap_err().code, "NOT_OPEN");
        fs::remove_file(&path).unwrap();
        assert_eq!(store.rename(&path, "b.md").unwrap_err().code, "NOT_FOUND");
    }
}
