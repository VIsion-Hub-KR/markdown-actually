// Pending proposals never replace the original. Only an explicit approval
// reaches DocumentStore's normal revision-checked writer.
use crate::document::{read_document_bytes, revision, DocumentStore, FileError, NativeDocument};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX: usize = 32 * 1024 * 1024;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Private,
    Requested,
    Returned,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    token: String,
    author: String,
    ai: bool,
    status: Status,
    updated: u64,
    conflict: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    preserved_original: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Record {
    schema: u8,
    base: String,
    author: String,
    ai: bool,
    updated: u64,
    status: Status,
    content: String,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Start,
    Save,
    Request,
    Approve,
    Return,
    Discard,
}

fn conflict() -> FileError {
    FileError::new(
        "CONFLICT",
        "원본이나 드래프트가 바뀌었습니다. 새로고침 후 다시 확인해 주세요.",
    )
}
fn invalid() -> FileError {
    FileError::new(
        "INVALID_DRAFT",
        "드래프트 기록을 확인할 수 없습니다. 폴더 권한과 동기화 상태를 확인해 주세요.",
    )
}

struct Slots {
    local: PathBuf,
    shared: PathBuf,
}

fn directory(dir: &Path, create: bool) -> Result<bool, FileError> {
    if create {
        if let Err(e) = fs::create_dir(dir) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(FileError::io(e));
            }
        }
    }
    match fs::symlink_metadata(dir) {
        Ok(m) if m.is_dir() && !m.is_symlink() => Ok(true),
        Err(e) if !create && e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        _ => Err(invalid()),
    }
}

impl Slots {
    fn new(root: &Path, path: &Path) -> Result<Self, FileError> {
        let mut name = path.file_name().ok_or_else(invalid)?.to_owned();
        name.push(".json");
        Ok(Self {
            local: root
                .join("proposals")
                .join(revision(path.as_os_str().as_encoded_bytes())),
            shared: path
                .parent()
                .ok_or_else(invalid)?
                .join(".markdaum")
                .join("drafts")
                .join(name),
        })
    }
    fn shared_dir(&self, create: bool) -> Result<bool, FileError> {
        let dir = self.shared.parent().unwrap();
        Ok(directory(dir.parent().unwrap(), create)? && directory(dir, create)?)
    }
    fn load(&self) -> Result<Option<(Record, String, bool)>, FileError> {
        let local = read(&self.local, false)?;
        let shared = if self.shared_dir(false)? {
            read(&self.shared, true)?
        } else {
            None
        };
        let both = local.is_some() && shared.is_some();
        Ok(local.or(shared).map(|(r, t)| (r, t, both)))
    }
    fn path(&self, status: &Status) -> &Path {
        if *status == Status::Private {
            &self.local
        } else {
            &self.shared
        }
    }
    fn lock(&self, shared: bool) -> Result<Lock, FileError> {
        let file = if shared {
            self.shared_dir(true)?;
            &self.shared
        } else {
            fs::create_dir_all(self.local.parent().unwrap()).map_err(FileError::io)?;
            &self.local
        };
        let path = file.with_extension("lock");
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    conflict()
                } else {
                    FileError::io(e)
                }
            })?;
        Ok(Lock(path))
    }
}
struct Lock(PathBuf);
impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn read(file: &Path, shared: bool) -> Result<Option<(Record, String)>, FileError> {
    let m = match fs::symlink_metadata(file) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(FileError::io(e)),
        Ok(m) => m,
    };
    if !m.is_file() || m.len() > (MAX * 6 + 4096) as u64 {
        return Err(invalid());
    }
    let bytes = fs::read(file).map_err(FileError::io)?;
    let rec: Record = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
    if rec.schema != 1
        || rec.content.len() > MAX
        || rec.author.chars().count() > 40
        || rec.author.trim().is_empty()
        || rec.author.chars().any(char::is_control)
        || (rec.status == Status::Private) == shared
    {
        return Err(invalid());
    }
    Ok(Some((rec, revision(&bytes))))
}

fn store(
    file: &Path,
    rec: &Record,
    expected: Option<&str>,
    _source: &Path,
) -> Result<(), FileError> {
    let data = serde_json::to_vec(rec).map_err(|_| invalid())?;
    let mut tmp = tempfile::NamedTempFile::new_in(file.parent().unwrap()).map_err(FileError::io)?;
    tmp.write_all(&data).map_err(FileError::io)?;
    // On a mounted shared volume never grant a broader mode than the source.
    // A different owning group must not inherit the source group's access.
    #[cfg(unix)]
    if rec.status != Status::Private {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let meta = fs::metadata(_source).map_err(FileError::io)?;
        if meta.gid() == tmp.as_file().metadata().map_err(FileError::io)?.gid() {
            tmp.as_file()
                .set_permissions(fs::Permissions::from_mode(0o600 | (meta.mode() & 0o060)))
                .map_err(FileError::io)?;
        }
    }
    tmp.as_file().sync_all().map_err(FileError::io)?;
    let shared = rec.status != Status::Private;
    if let Some(token) = expected {
        if read(file, shared)?.as_ref().map(|(_, t)| t.as_str()) != Some(token) {
            return Err(conflict());
        }
        tmp.persist(file).map_err(|e| FileError::io(e.error))?;
    } else {
        tmp.persist_noclobber(file)
            .map_err(|e| FileError::io(e.error))?;
    }
    if read(file, shared)?.map(|(_, t)| t) != Some(revision(&data)) {
        return Err(invalid());
    }
    Ok(())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_micros() as u64
}

pub fn overlay(doc: &mut NativeDocument) -> Result<(), FileError> {
    let slots = Slots::new(&crate::draft::root()?, Path::new(&doc.path))?;
    if let Some((r, token, both)) = slots.load()? {
        // Keep the first unreviewed local baseline from older versions. The
        // preview still shows today's on-disk original, never the old baseline.
        let original = std::mem::replace(&mut doc.content, r.content);
        let preserved_original = if doc.review_base.is_some() {
            Some(original)
        } else {
            doc.review_base = Some(original);
            None
        };
        doc.proposal = Some(Info {
            token,
            author: r.author,
            ai: r.ai,
            status: r.status,
            updated: r.updated,
            conflict: both || r.base != doc.revision,
            preserved_original,
        });
    }
    Ok(())
}

pub fn ensure_no_proposal(path: &Path) -> Result<(), FileError> {
    if Slots::new(&crate::draft::root()?, path)?.load()?.is_some() {
        return Err(conflict());
    }
    Ok(())
}

/// Runs `rename` (document file → its new path) and moves the drafts kept under the old name. The document goes
/// back to its old name when they cannot follow, so a draft is never left behind.
pub(crate) fn keep_draft(path: &Path, rename: impl FnOnce() -> Result<PathBuf, FileError>) -> Result<PathBuf, FileError> {
    let root = crate::draft::root()?;
    let old = Slots::new(&root, path)?;
    let _local = old.lock(false)?;
    let shared = old.shared_dir(false)? && fs::symlink_metadata(&old.shared).is_ok();
    let _shared = if shared { Some(old.lock(true)?) } else { None };
    let renamed = rename()?;
    if let Err(error) = move_drafts(&root, path, &old, &renamed) {
        crate::document::rename_new(&renamed, path).map_err(FileError::io)?;
        return Err(error);
    }
    Ok(renamed)
}

fn move_drafts(root: &Path, path: &Path, old: &Slots, renamed: &Path) -> Result<(), FileError> {
    if renamed == path {
        return Ok(());
    }
    let new = Slots::new(root, renamed)?;
    let _local = new.lock(false)?;
    let mut pairs = vec![(old.local.clone(), new.local.clone())];
    pairs.extend(crate::draft::files(root, path).into_iter().zip(crate::draft::files(root, renamed)));
    if old.shared_dir(false)? {
        pairs.push((old.shared.clone(), new.shared.clone()));
    }
    let is_there = |file: &Path| fs::symlink_metadata(file).is_ok();
    // A change of case only: the shared record can be one entry under both names.
    let taken = |(from, to): &(PathBuf, PathBuf)| is_there(to)
        && !matches!((fs::canonicalize(from), fs::canonicalize(to)), (Ok(a), Ok(b)) if a == b);
    if pairs.iter().any(taken) {
        return Err(FileError::new("NAME_HAS_DRAFT", "이 이름으로 만든 드래프트가 남아 있습니다. 다른 제목을 입력해 주세요."));
    }
    let mut moved = Vec::new();
    for (from, to) in pairs.iter().filter(|(from, _)| is_there(from)) {
        if let Err(error) = crate::document::rename_new(from, to) {
            for (from, to) in moved {
                let _ = crate::document::rename_new(to, from);
            }
            return Err(FileError::io(error));
        }
        moved.push((from, to));
    }
    Ok(())
}

impl DocumentStore {
    pub fn proposal(
        &mut self,
        path: &Path,
        base: &str,
        token: Option<&str>,
        action: Action,
        content: &str,
        author: &str,
    ) -> Result<NativeDocument, FileError> {
        if dunce::canonicalize(path).map_err(FileError::io)? != path
            || !crate::document::is_markdown(path)
        {
            return Err(invalid());
        }
        self.original_text(path, base)?;
        let slots = Slots::new(&crate::draft::root()?, path)?;
        let _local = slots.lock(false)?;
        let shared = slots
            .load()?
            .is_some_and(|(r, _, _)| r.status != Status::Private);
        let _shared = if shared || action == Action::Request {
            Some(slots.lock(true)?)
        } else {
            None
        };
        if revision(&read_document_bytes(path)?) != base {
            return Err(conflict());
        }
        let existing = slots.load()?;
        if existing.as_ref().map(|(_, t, _)| t.as_str()) != token {
            return Err(conflict());
        }
        if content.len() > MAX {
            return Err(FileError::new(
                "FILE_TOO_LARGE",
                "32 MB 이하의 문서만 검토할 수 있습니다.",
            ));
        }
        if let Some((mut r, _, both)) = existing {
            let file = slots.path(&r.status);
            if action == Action::Discard {
                fs::remove_file(file).map_err(FileError::io)?;
                return self.open(path);
            }
            if both
                || r.base != base
                || action == Action::Start
                || shared != (r.status != Status::Private)
            {
                return Err(conflict());
            }
            if action == Action::Approve {
                if r.status == Status::Returned {
                    return Err(conflict());
                }
                let saved = self.save_original(path, base, content)?;
                fs::remove_file(file).map_err(|_| {
                    FileError::new("DRAFT_CLEANUP", "원본에는 반영했지만 검토 기록을 지우지 못했습니다. 다시 열어 확인해 주세요.")
                })?;
                if crate::draft::pending(path, base).is_some() {
                    crate::draft::saved(path, base, &saved.revision, true)?;
                }
                return Ok(saved);
            }
            if action == Action::Return {
                if r.status != Status::Requested {
                    return Err(conflict());
                }
                r.status = Status::Returned;
            }
            if action == Action::Request {
                if r.status == Status::Requested || content == self.original_text(path, base)? {
                    return Err(invalid());
                }
                r.status = Status::Requested;
            }
            r.content = content.to_owned();
            r.updated = now();
            let dest = slots.path(&r.status);
            store(dest, &r, if dest == file { token } else { None }, path)?;
            if dest != file {
                fs::remove_file(file).map_err(FileError::io)?;
            }
        } else {
            if action != Action::Start || crate::draft::pending(path, base).is_some() {
                return Err(conflict());
            }
            let author = author.trim();
            if author.is_empty()
                || author.chars().count() > 40
                || author.chars().any(char::is_control)
            {
                return Err(invalid());
            }
            let content = self.original_text(path, base)?.to_owned();
            let r = Record {
                schema: 1,
                base: base.to_owned(),
                author: author.to_owned(),
                ai: false,
                updated: now(),
                status: Status::Private,
                content,
            };
            store(&slots.local, &r, None, path)?;
        }
        self.open(path)
    }
}

// No author, path, proposal token, or document text is returned by this probe.
fn review_status(doc: &NativeDocument) -> &'static str {
    match &doc.proposal {
        Some(p) if p.conflict => "conflict",
        Some(p) => match p.status {
            Status::Private => "private",
            Status::Requested => "requested",
            Status::Returned => "returned",
        },
        None if doc.review_base.is_some() => "legacy",
        None => "none",
    }
}

// A client must read the current text and present its token when proposing.
// No direct file write or best-effort rollback is involved.
pub fn agent(command: &str, args: &[PathBuf]) -> Result<(), FileError> {
    let path = args.first().ok_or_else(invalid)?;
    let mut docs = DocumentStore::default();
    let doc = docs.open(path)?;
    if command == "--draft-status" {
        if args.len() != 1 {
            return Err(invalid());
        }
        println!("{}", serde_json::json!({"status": review_status(&doc)}));
        return Ok(());
    }
    let path = Path::new(&doc.path);
    if doc
        .proposal
        .as_ref()
        .is_some_and(|p| p.conflict || !p.ai || p.status != Status::Private)
    {
        return Err(conflict());
    }
    let token = doc
        .proposal
        .as_ref()
        .map(|p| &p.token)
        .unwrap_or(&doc.revision);
    match (command, args) {
        ("--ai-read", [_]) => {
            println!(
                "{}",
                serde_json::json!({"token":token,"content":doc.content})
            );
        }
        ("--ai-propose", [_, expected]) => {
            if expected.to_str() != Some(token.as_str()) {
                return Err(conflict());
            }
            let mut text = String::new();
            std::io::stdin()
                .take(MAX as u64 + 1)
                .read_to_string(&mut text)
                .map_err(FileError::io)?;
            let slots = Slots::new(&crate::draft::root()?, path)?;
            let _lock = slots.lock(false)?;
            let expected = doc.proposal.as_ref().map(|p| p.token.as_str());
            let current = slots.load()?;
            if current.as_ref().map(|(_, t, _)| t.as_str()) != expected
                || current.is_some_and(|(_, _, both)| both)
                || revision(&read_document_bytes(path)?) != doc.revision
            {
                return Err(conflict());
            }
            if text.len() > MAX || text.is_empty() {
                return Err(invalid());
            }
            if text == doc.content {
                println!("unchanged");
                return Ok(());
            }
            if doc.proposal.is_some() && docs.original_text(path, &doc.revision)? == text {
                fs::remove_file(&slots.local).map_err(FileError::io)?;
                println!("unchanged");
                return Ok(());
            }
            let r = Record {
                schema: 1,
                base: doc.revision.clone(),
                author: "AI".into(),
                ai: true,
                status: Status::Private,
                updated: now(),
                content: text,
            };
            store(&slots.local, &r, expected, path)?;
            let check = docs.open(path)?;
            if check.revision != doc.revision
                || check.content != r.content
                || !check.proposal.is_some_and(|p| p.ai && !p.conflict)
            {
                return Err(conflict());
            }
            println!("registered");
        }
        _ => return Err(invalid()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;
    use Action::*;

    fn fixture() -> (TempDir, PathBuf, DocumentStore, NativeDocument) {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("기획 회의.markdown");
        fs::write(&path, "\u{feff}초안\r\n").unwrap();
        let mut docs = DocumentStore::default();
        let doc = docs.open(&path).unwrap();
        (root, PathBuf::from(&doc.path), docs, doc)
    }
    fn apply(
        docs: &mut DocumentStore,
        doc: &NativeDocument,
        action: Action,
        content: &str,
    ) -> Result<NativeDocument, FileError> {
        docs.proposal(
            Path::new(&doc.path),
            &doc.revision,
            doc.proposal.as_ref().map(|p| p.token.as_str()),
            action,
            content,
            "기획팀",
        )
    }
    #[test]
    fn status_distinguishes_local_proposals_and_legacy_reviews() {
        let (_dir, _path, mut docs, mut doc) = fixture();
        assert_eq!(review_status(&doc), "none");
        doc.review_base = Some("previous".into());
        assert_eq!(review_status(&doc), "legacy");
        let private = apply(&mut docs, &doc, Start, "").unwrap();
        assert_eq!(review_status(&private), "private");
    }

    #[test]
    fn request_return_resubmit_and_approve_across_workspaces() {
        let (_dir, path, mut docs, doc) = fixture();
        let before = fs::read(&path).unwrap();
        let first = apply(&mut docs, &doc, Start, "").unwrap();
        let next = apply(&mut docs, &first, Save, "신규 제안\n").unwrap();
        assert_eq!(docs.open(&path).unwrap().content, "신규 제안\n");
        assert!(!path.parent().unwrap().join(".markdaum").exists());
        assert_eq!(fs::read(&path).unwrap(), before);
        let request = apply(&mut docs, &next, Request, &next.content).unwrap();
        let other = tempfile::tempdir().unwrap();
        let copy = other.path().join(path.file_name().unwrap());
        fs::copy(&path, &copy).unwrap();
        let source = Slots::new(&crate::draft::root().unwrap(), &path).unwrap();
        let dest = Slots::new(&crate::draft::root().unwrap(), &copy).unwrap();
        dest.shared_dir(true).unwrap();
        fs::copy(&source.shared, &dest.shared).unwrap();
        let payload = fs::read_to_string(&source.shared).unwrap();
        assert!(!payload.contains(&doc.path));
        assert!(!source.local.exists());
        let mut other_docs = DocumentStore::default();
        let review = other_docs.open(&copy).unwrap();
        assert_eq!(review_status(&review), "requested");
        assert_eq!(review.content, next.content);
        assert_eq!(review.proposal.as_ref().unwrap().author, "기획팀");
        assert_eq!(review.proposal.as_ref().unwrap().status, Status::Requested);
        let returned = apply(&mut other_docs, &review, Return, &review.content).unwrap();
        assert_eq!(returned.proposal.as_ref().unwrap().status, Status::Returned);
        assert!(apply(&mut other_docs, &returned, Approve, "반려된 제안").is_err());
        assert_eq!(review_status(&returned), "returned");
        assert_eq!(fs::read(&copy).unwrap(), before);
        fs::copy(&dest.shared, &source.shared).unwrap();
        assert!(apply(&mut docs, &request, Approve, "구판").is_err());
        let reopened = docs.open(&path).unwrap();
        let again = apply(&mut docs, &reopened, Request, "다시 수정\n").unwrap();
        assert_eq!(fs::read(&path).unwrap(), before);
        let approved = apply(&mut docs, &again, Approve, "최종 검토\n").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "\u{feff}최종 검토\r\n");
        assert!(approved.proposal.is_none() && approved.review_base.is_none());
        assert!(!source.shared.exists());
        assert!(docs.open(&path).unwrap().proposal.is_none());
    }

    #[test]
    fn blocks_bypass_and_stale_writes_and_keeps_both_versions() {
        let (_dir, path, mut docs, doc) = fixture();
        let first = apply(&mut docs, &doc, Start, "").unwrap();
        assert!(docs.save(&path, &doc.revision, "덮어쓰기").is_err());
        assert!(docs
            .save_as(&path, "덮어쓰기", None, Some(&doc.revision))
            .is_err());
        let next = apply(&mut docs, &first, Save, "수정안").unwrap();
        for action in [Save, Request, Approve, Discard] {
            assert!(apply(&mut docs, &first, action, "오래된 내용").is_err());
        }
        fs::write(&path, "외부 변경").unwrap();
        assert!(apply(&mut docs, &next, Approve, "덮어쓰기").is_err());
        let conflict = docs.open(&path).unwrap();
        assert!(conflict.proposal.as_ref().unwrap().conflict);
        assert_eq!(review_status(&conflict), "conflict");
        assert_eq!(conflict.content, "수정안");
        assert!(apply(&mut docs, &conflict, Approve, "덮어쓰기").is_err());
        let original = apply(&mut docs, &conflict, Discard, "").unwrap();
        assert_eq!(original.content, "외부 변경");
        assert!(original.proposal.is_none());
    }

    #[test]
    fn invalid_transitions_and_lock_contention_keep_the_private_draft() {
        let (_dir, path, mut docs, doc) = fixture();
        let first = apply(&mut docs, &doc, Start, "").unwrap();
        assert!(apply(&mut docs, &first, Request, &doc.content).is_err());
        assert!(apply(&mut docs, &first, Return, "제안").is_err());
        let slots = Slots::new(&crate::draft::root().unwrap(), &path).unwrap();
        let lock = slots.lock(true).unwrap();
        assert!(apply(&mut docs, &first, Request, "제안").is_err());
        assert!(slots.local.exists());
        drop(lock);
        let shared = apply(&mut docs, &first, Request, "제안").unwrap();
        let original = apply(&mut docs, &shared, Discard, "").unwrap();
        assert_eq!(original.content, doc.content);
        assert!(!slots.shared.exists());
    }

    #[cfg(unix)]
    #[test]
    fn cannot_follow_shared_directory_symlinks() {
        let (_dir, path, mut docs, doc) = fixture();
        let first = apply(&mut docs, &doc, Start, "").unwrap();
        let external = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(external.path(), path.parent().unwrap().join(".markdaum"))
            .unwrap();
        assert!(apply(&mut docs, &first, Request, "제안").is_err());
        assert_eq!(fs::read_dir(external.path()).unwrap().count(), 0);
        assert_eq!(revision(&fs::read(path).unwrap()), doc.revision);
    }

    #[test]
    fn renaming_the_document_takes_its_draft_along() {
        for shared in [false, true] {
            let (_dir, path, mut docs, doc) = fixture();
            let first = apply(&mut docs, &doc, Start, "").unwrap();
            let mut draft = apply(&mut docs, &first, Save, "수정안\n").unwrap();
            if shared {
                draft = apply(&mut docs, &draft, Request, "수정안\n").unwrap();
            }
            let renamed = docs.rename(&path, "새 회의.markdown").unwrap();
            let slots = Slots::new(&crate::draft::root().unwrap(), &path).unwrap();
            assert!(!slots.local.exists() && !slots.shared.exists());
            let again = docs.open(Path::new(&renamed.path)).unwrap();
            assert_eq!(again.content, "수정안\n");
            assert_eq!(review_status(&again), if shared { "requested" } else { "private" });
            assert_eq!(again.proposal.as_ref().unwrap().token, draft.proposal.unwrap().token);
            let approved = apply(&mut docs, &again, Approve, "수정안\n").unwrap();
            assert_eq!(approved.path, renamed.path);
            assert_eq!(fs::read_to_string(&renamed.path).unwrap(), "\u{feff}수정안\r\n");
        }
    }

    #[test]
    fn renaming_by_case_only_keeps_a_requested_draft() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("plan.md");
        fs::write(&path, "초안").unwrap();
        let mut docs = DocumentStore::default();
        let doc = docs.open(&path).unwrap();
        let first = apply(&mut docs, &doc, Start, "").unwrap();
        apply(&mut docs, &first, Request, "수정안").unwrap();
        let renamed = docs.rename(Path::new(&doc.path), "Plan.md").unwrap();
        assert_eq!(review_status(&docs.open(Path::new(&renamed.path)).unwrap()), "requested");
    }

    #[test]
    fn renaming_onto_a_name_with_a_leftover_draft_changes_nothing() {
        let (dir, path, mut docs, doc) = fixture();
        let old = path.with_file_name("옛 문서.markdown");
        fs::write(&old, "옛 글").unwrap();
        let other = docs.open(&old).unwrap();
        apply(&mut docs, &other, Start, "").unwrap();
        fs::remove_file(&old).unwrap();
        let first = apply(&mut docs, &doc, Start, "").unwrap();
        assert_eq!(docs.rename(&path, "옛 문서.markdown").unwrap_err().code, "NAME_HAS_DRAFT");
        assert!(path.exists() && !old.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        apply(&mut docs, &first, Save, "계속 수정").unwrap();
    }

    #[test]
    fn a_draft_in_use_stops_the_rename() {
        let (_dir, path, mut docs, doc) = fixture();
        apply(&mut docs, &doc, Start, "").unwrap();
        let slots = Slots::new(&crate::draft::root().unwrap(), &path).unwrap();
        let _lock = slots.lock(false).unwrap();
        assert_eq!(docs.rename(&path, "새 이름.markdown").unwrap_err().code, "CONFLICT");
        assert!(path.exists() && slots.local.exists());
    }
}
