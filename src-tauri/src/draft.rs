//! A local, revision-bound review, separate from Markdown and the user's undo stack.
//! Only an explicit agent hand-off starts review. Other editors' writes are not AI.
use crate::document::{is_markdown, read_document_bytes, revision, FileError};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
struct Review {
    base: String,
    revision: String,
}

fn slot(root: &Path, path: &Path) -> PathBuf {
    root.join(revision(path.as_os_str().as_encoded_bytes()))
}

/// Every file this module keeps for a document.
pub(crate) fn files(root: &Path, path: &Path) -> [PathBuf; 2] {
    let file = slot(root, path);
    [file.with_extension("before"), file]
}

#[cfg(test)]
pub(crate) fn root() -> Result<PathBuf, FileError> {
    thread_local! {
        static DATA: tempfile::TempDir = tempfile::tempdir().unwrap();
    }
    Ok(DATA.with(|d| d.path().to_path_buf()))
}

#[cfg(not(test))]
pub(crate) fn root() -> Result<PathBuf, FileError> {
    dirs::data_local_dir()
        .map(|d| d.join("com.visionhub.markdown").join("ai-review"))
        .ok_or_else(|| FileError::new("DRAFT_DIR", "드래프트 저장 위치를 찾지 못했습니다."))
}

fn load(file: &Path) -> Option<Review> {
    let meta = file.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 202 * 1024 * 1024 {
        return None;
    }
    serde_json::from_reader(std::io::BufReader::new(fs::File::open(file).ok()?)).ok()
}

fn store(file: &Path, review: &Review) -> Result<(), FileError> {
    let parent = file.parent().unwrap();
    fs::create_dir_all(parent).map_err(FileError::io)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(FileError::io)?;
    {
        let mut writer = std::io::BufWriter::new(&mut temp);
        serde_json::to_writer(&mut writer, review).map_err(|e| FileError::io(e.into()))?;
        writer.flush().map_err(FileError::io)?;
    }
    temp.persist(file).map_err(|e| FileError::io(e.error))?;
    Ok(())
}

pub fn registered(path: &Path) -> bool {
    root().is_ok_and(|dir| slot(&dir, path).is_file()) || crate::proposal::ensure_no_proposal(path).is_err()
}

pub fn pending(path: &Path, hash: &str) -> Option<String> {
    let review = load(&slot(&root().ok()?, path))?;
    (review.revision == hash).then_some(review.base)
}

fn capture(path: &Path) -> Result<String, FileError> {
    if !is_markdown(path) {
        return Err(FileError::new(
            "DRAFT_TYPE",
            "Markdown 파일을 지정해 주세요.",
        ));
    }
    String::from_utf8(read_document_bytes(path)?)
        .map_err(|_| FileError::new("DRAFT_ENCODING", "UTF-8 파일을 지정해 주세요."))
}

fn register(root: &Path, command: &str, args: &[PathBuf]) -> Result<(), FileError> {
    let usage = || {
        FileError::new(
            "DRAFT_ARGS",
            "--ai-before FILE / --ai-after FILE / --ai-draft BEFORE FILE",
        )
    };
    let (before, target) = match (command, args) {
        ("--ai-draft", [before, target]) => (Some(before), target),
        ("--ai-before" | "--ai-after", [target]) => (None, target),
        _ => return Err(usage()),
    };
    let path = dunce::canonicalize(target).map_err(FileError::io)?;
    crate::proposal::ensure_no_proposal(&path)?;
    let current = capture(&path)?;
    let hash = revision(current.as_bytes());
    let file = slot(root, &path);
    let staged = file.with_extension("before");
    if command == "--ai-before" {
        // Multiple AI edits before Done keep the first unreviewed baseline.
        let base = load(&file)
            .filter(|r| r.revision == hash)
            .map(|r| r.base)
            .unwrap_or(current);
        return store(
            &staged,
            &Review {
                base,
                revision: hash,
            },
        );
    }
    let base = match before {
        Some(p) => capture(p)?,
        None => load(&staged).ok_or_else(usage)?.base,
    };
    if base != current {
        store(
            &file,
            &Review {
                base,
                revision: hash,
            },
        )?;
    } else if file.is_file() {
        fs::remove_file(&file).map_err(FileError::io)?;
    }
    if before.is_none() {
        fs::remove_file(staged).map_err(FileError::io)?;
    }
    Ok(())
}

pub fn agent_command() -> bool {
    let mut args = std::env::args_os().skip(1);
    let Some(command) = args.next().and_then(|v| v.into_string().ok()) else {
        return false;
    };
    if command == "--ai-capabilities" {
        if args.next().is_some() {
            eprintln!("Usage: --ai-capabilities");
            std::process::exit(1);
        }
        // Consumers can query the built executable instead of scanning binary strings.
        println!("{}", r#"{"protocol":1,"commands":["--ai-read","--ai-propose","--draft-status"]}"#);
        return true;
    }
    if matches!(command.as_str(), "--ai-read" | "--ai-propose" | "--draft-status") {
        let paths = args.map(PathBuf::from).collect::<Vec<_>>();
        if let Err(e) = crate::proposal::agent(&command, &paths) {
            eprintln!("{} {}", e.code, e.message);
            std::process::exit(1);
        }
        return true;
    }
    if !matches!(
        command.as_str(),
        "--ai-before" | "--ai-after" | "--ai-draft"
    ) {
        return false;
    }
    let paths = args.map(PathBuf::from).collect::<Vec<_>>();
    if let Err(e) = root().and_then(|dir| register(&dir, &command, &paths)) {
        eprintln!("{}", e.message);
        std::process::exit(1);
    }
    true
}

// Called only after the document store has checked the old revision and saved successfully.
pub fn saved(
    path: &Path,
    expected: &str,
    new: &str,
    done: bool,
) -> Result<Option<String>, FileError> {
    transition(&slot(&root()?, path), expected, new, done)
}

fn transition(
    file: &Path,
    expected: &str,
    new: &str,
    done: bool,
) -> Result<Option<String>, FileError> {
    let Some(mut review) = load(file).filter(|r| r.revision == expected) else {
        return Ok(None);
    };
    if done {
        fs::remove_file(file).map_err(FileError::io)?;
        return Ok(None);
    }
    if expected != new {
        review.revision = new.to_owned();
        store(file, &review)?;
    }
    Ok(Some(review.base))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reviews_are_opt_in_revision_bound_and_cumulative() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let doc = root.join("review.md");
        fs::write(&doc, "처음").unwrap();
        let file = slot(root, &dunce::canonicalize(&doc).unwrap());
        assert!(!file.exists());
        for text in ["수정", "수정 2"] {
            register(root, "--ai-before", std::slice::from_ref(&doc)).unwrap();
            fs::write(&doc, text).unwrap();
            register(root, "--ai-after", std::slice::from_ref(&doc)).unwrap();
            assert_eq!(load(&file).unwrap().base, "처음");
        }
        assert!(transition(&file, "stale", "new", true).unwrap().is_none());
        let last = revision("수정 2".as_bytes());
        assert_eq!(
            transition(&file, &last, "saved", false).unwrap().as_deref(),
            Some("처음")
        );
        assert_eq!(load(&file).unwrap().revision, "saved");
        transition(&file, "saved", "saved", true).unwrap();
        assert!(!file.exists());
        assert_eq!(fs::read_to_string(doc).unwrap(), "수정 2");
    }

    #[test]
    fn a_registered_review_follows_a_renamed_document() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("review.md");
        fs::write(&path, "처음").unwrap();
        register(&root().unwrap(), "--ai-before", std::slice::from_ref(&path)).unwrap();
        fs::write(&path, "수정").unwrap();
        register(&root().unwrap(), "--ai-after", std::slice::from_ref(&path)).unwrap();
        register(&root().unwrap(), "--ai-before", std::slice::from_ref(&path)).unwrap();
        let mut docs = crate::document::DocumentStore::default();
        let doc = docs.open(&path).unwrap();
        let renamed = docs.rename(Path::new(&doc.path), "새 검토.md").unwrap();
        let new = Path::new(&renamed.path);
        assert!(!registered(Path::new(&doc.path)) && registered(new));
        assert_eq!(docs.open(new).unwrap().review_base.as_deref(), Some("처음"));
        assert!(slot(&root().unwrap(), new).with_extension("before").is_file());
    }
}
