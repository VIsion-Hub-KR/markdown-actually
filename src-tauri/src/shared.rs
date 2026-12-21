use crate::document::{FileError, NativeDocument};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct SharedData {
    pub document: Option<NativeDocument>,
    pub name: String,
    pub original: String,
    pub draft: String,
    pub kind: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct SharedSnapshot {
    pub id: String,
    pub version: u64,
    pub epoch: u64,
    pub editor: Option<String>,
    pub pending: Option<String>,
    pub members: Vec<String>,
    pub data: SharedData,
}

#[derive(Default)]
pub struct SharedHub {
    groups: HashMap<String, SharedSnapshot>,
    windows: HashMap<String, String>,
}

fn rejected() -> FileError {
    FileError::new("SHARED_STATE_CHANGED", "다른 창의 편집 상태가 바뀌었습니다. 현재 입력은 유지했습니다.")
}

fn validate(text: &str) -> Result<(), FileError> {
    if text.len() > 32 * 1024 * 1024 {
        return Err(FileError::new("TOO_LARGE", "32MB 이하의 문서를 열어 주세요."));
    }
    Ok(())
}

impl SharedHub {
    pub fn get(&self, window: &str) -> Option<SharedSnapshot> {
        self.windows.get(window).and_then(|id| self.groups.get(id)).cloned()
    }

    fn state(&mut self, window: &str) -> Result<&mut SharedSnapshot, FileError> {
        let id = self.windows.get(window).ok_or_else(rejected)?;
        self.groups.get_mut(id).ok_or_else(rejected)
    }

    fn writable(state: &SharedSnapshot, window: &str) -> Result<(), FileError> {
        if state.editor.as_deref().is_some_and(|owner| owner != window) { return Err(rejected()); }
        Ok(())
    }

    pub fn duplicate(&mut self, window: &str, child: &str, data: SharedData, editing: bool) -> Result<SharedSnapshot, FileError> {
        validate(&data.draft)?;
        if self.windows.contains_key(child) { return Err(rejected()); }
        let id = self.windows.get(window).cloned().unwrap_or_else(|| child.to_owned());
        if !self.groups.contains_key(&id) {
            self.groups.insert(id.clone(), SharedSnapshot { id: id.clone(), version: 0, epoch: u64::from(editing), editor: editing.then(|| window.to_owned()), pending: None, members: vec![window.to_owned()], data });
            self.windows.insert(window.to_owned(), id.clone());
        }
        let state = self.groups.get_mut(&id).ok_or_else(rejected)?;
        state.members.push(child.to_owned());
        state.version += 1;
        self.windows.insert(child.to_owned(), id);
        Ok(state.clone())
    }

    pub fn update(&mut self, window: &str, epoch: u64, draft: String) -> Result<SharedSnapshot, FileError> {
        validate(&draft)?;
        let state = self.state(window)?;
        if state.editor.as_deref() != Some(window) || state.epoch != epoch { return Err(rejected()); }
        if state.data.draft != draft { state.data.draft = draft; state.version += 1; }
        Ok(state.clone())
    }

    pub fn request(&mut self, window: &str) -> Result<SharedSnapshot, FileError> {
        let state = self.state(window)?;
        if state.editor.as_deref() == Some(window) { return Ok(state.clone()); }
        if state.editor.is_none() { state.editor = Some(window.to_owned()); state.epoch += 1; }
        else {
            if state.pending.as_deref().is_some_and(|pending| pending != window) { return Err(rejected()); }
            state.pending = Some(window.to_owned());
        }
        state.version += 1;
        Ok(state.clone())
    }

    pub fn cancel_request(&mut self, window: &str) -> Result<SharedSnapshot, FileError> {
        let state = self.state(window)?;
        if state.pending.as_deref() == Some(window) { state.pending = None; state.version += 1; }
        Ok(state.clone())
    }

    pub fn yield_editor(&mut self, window: &str, epoch: u64, draft: String) -> Result<SharedSnapshot, FileError> {
        self.update(window, epoch, draft)?;
        let state = self.state(window)?;
        if let Some(next) = state.pending.take() {
            state.editor = Some(next);
            state.epoch += 1;
            state.version += 1;
        }
        Ok(state.clone())
    }

    pub fn release(&mut self, window: &str) -> Result<SharedSnapshot, FileError> {
        let state = self.state(window)?;
        if state.editor.as_deref() == Some(window) {
            state.editor = state.pending.take();
            state.epoch += 1;
            state.version += 1;
        }
        Ok(state.clone())
    }

    pub fn commit(&mut self, window: &str, document: NativeDocument, saved_draft: &str) -> Result<SharedSnapshot, FileError> {
        let state = self.state(window)?;
        Self::writable(state, window)?;
        state.data.name = document.name.clone();
        state.data.kind = "file".into();
        state.data.original = document.content.clone();
        if state.data.draft == saved_draft { state.data.draft = document.content.clone(); }
        state.data.document = Some(document);
        state.version += 1;
        Ok(state.clone())
    }

    pub fn replace(&mut self, window: &str, version: u64, data: SharedData) -> Result<SharedSnapshot, FileError> {
        validate(&data.draft)?;
        let state = self.state(window)?;
        Self::writable(state, window)?;
        if state.version != version { return Err(rejected()); }
        state.data = data;
        state.version += 1;
        Ok(state.clone())
    }

    pub fn discard(&mut self, window: &str) -> Result<SharedSnapshot, FileError> {
        let state = self.state(window)?;
        Self::writable(state, window)?;
        state.data.draft = state.data.original.clone();
        state.version += 1;
        Ok(state.clone())
    }

    // A tab moved to another window keeps its place in the group under its new view id.
    pub fn rename(&mut self, from: &str, to: &str) -> Option<SharedSnapshot> {
        if from == to || self.windows.contains_key(to) { return None; }
        let id = self.windows.remove(from)?;
        self.windows.insert(to.to_owned(), id.clone());
        let state = self.groups.get_mut(&id)?;
        for member in state.members.iter_mut().filter(|member| *member == from) { *member = to.to_owned(); }
        if state.editor.as_deref() == Some(from) { state.editor = Some(to.to_owned()); }
        if state.pending.as_deref() == Some(from) { state.pending = Some(to.to_owned()); }
        state.version += 1;
        Some(state.clone())
    }

    // Views are "<window label>/<tab id>".
    pub fn views_of(&self, window: &str) -> Vec<String> {
        let prefix = format!("{window}/");
        let mut views: Vec<_> = self.windows.keys().filter(|view| view.starts_with(&prefix)).cloned().collect();
        views.sort();
        views
    }

    pub fn detach(&mut self, window: &str) -> Option<SharedSnapshot> {
        let id = self.windows.remove(window)?;
        let state = self.groups.get_mut(&id)?;
        state.members.retain(|member| member != window);
        if state.pending.as_deref() == Some(window) { state.pending = None; }
        if state.editor.as_deref() == Some(window) {
            state.editor = state.pending.take();
            state.epoch += 1;
        }
        if state.members.is_empty() { self.groups.remove(&id); return None; }
        state.version += 1;
        Some(state.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> SharedData {
        SharedData { document: None, name: "문서.md".into(), original: "원문".into(), draft: "미저장".into(), kind: "new".into() }
    }

    #[test]
    fn duplicate_keeps_unsaved_content_and_one_editor() {
        let mut hub = SharedHub::default();
        let state = hub.duplicate("main", "linked-1", data(), true).unwrap();
        assert_eq!(state.data.draft, "미저장");
        assert_eq!(state.editor.as_deref(), Some("main"));
        assert_eq!(state.members.len(), 2);
        assert_eq!(hub.get("linked-1").unwrap().id, state.id);
    }

    #[test]
    fn handoff_commits_final_input_before_grant_and_rejects_old_epoch() {
        let mut hub = SharedHub::default();
        let initial = hub.duplicate("main", "linked-1", data(), true).unwrap();
        let pending = hub.request("linked-1").unwrap();
        assert_eq!(pending.editor.as_deref(), Some("main"));
        assert_eq!(pending.pending.as_deref(), Some("linked-1"));
        let granted = hub.yield_editor("main", initial.epoch, "마지막 한글".into()).unwrap();
        assert_eq!(granted.editor.as_deref(), Some("linked-1"));
        assert_eq!(granted.data.draft, "마지막 한글");
        assert!(hub.update("main", initial.epoch, "늦게 도착한 내용".into()).is_err());
        hub.update("linked-1", granted.epoch, "새 창 입력".into()).unwrap();
        assert_eq!(hub.get("main").unwrap().data.draft, "새 창 입력");
    }

    #[test]
    fn closing_an_editor_keeps_the_draft_in_the_other_view() {
        let mut hub = SharedHub::default();
        hub.duplicate("main", "linked-1", data(), true).unwrap();
        let remaining = hub.detach("main").unwrap();
        assert_eq!(remaining.data.draft, "미저장");
        assert_eq!(remaining.editor, None);
        let granted = hub.request("linked-1").unwrap();
        assert_eq!(granted.editor.as_deref(), Some("linked-1"));
        assert!(hub.detach("linked-1").is_none());
        assert!(hub.get("linked-1").is_none());
    }

    #[test]
    fn a_save_updates_the_baseline_without_erasing_later_input() {
        let mut hub = SharedHub::default();
        let initial = hub.duplicate("main", "linked-1", data(), true).unwrap();
        hub.update("main", initial.epoch, "저장 중 입력".into()).unwrap();
        let document = NativeDocument { path: "/문서.md".into(), name: "문서.md".into(), content: "미저장".into(), revision: "saved".into(), review_base: None, proposal: None };
        let state = hub.commit("main", document, "미저장").unwrap();
        assert_eq!(state.data.original, "미저장");
        assert_eq!(state.data.draft, "저장 중 입력");
        assert_eq!(state.data.document.as_ref().unwrap().revision, "saved");
    }

    #[test]
    fn stale_reload_and_nonowner_changes_are_rejected() {
        let mut hub = SharedHub::default();
        let initial = hub.duplicate("main", "linked-1", data(), true).unwrap();
        assert!(hub.replace("linked-1", initial.version, data()).is_err());
        hub.update("main", initial.epoch, "새 입력".into()).unwrap();
        assert!(hub.replace("main", initial.version, data()).is_err());
        assert_eq!(hub.get("main").unwrap().data.draft, "새 입력");
    }

    #[test]
    fn a_moved_tab_keeps_its_role_under_the_new_view() {
        let mut hub = SharedHub::default();
        hub.duplicate("main/1", "linked-1/1", data(), true).unwrap();
        let moved = hub.rename("main/1", "linked-2/m1").unwrap();
        assert_eq!(moved.editor.as_deref(), Some("linked-2/m1"));
        assert!(moved.members.contains(&"linked-2/m1".to_owned()) && !moved.members.contains(&"main/1".to_owned()));
        assert!(hub.get("main/1").is_none());
        assert_eq!(hub.views_of("linked-2"), vec!["linked-2/m1".to_owned()]);
        assert!(hub.views_of("linked").is_empty());
    }

    #[test]
    fn canceling_a_transfer_leaves_the_original_editor_and_draft() {
        let mut hub = SharedHub::default();
        let initial = hub.duplicate("main", "linked-1", data(), true).unwrap();
        hub.request("linked-1").unwrap();
        hub.cancel_request("linked-1").unwrap();
        let state = hub.yield_editor("main", initial.epoch, "유지할 입력".into()).unwrap();
        assert_eq!(state.editor.as_deref(), Some("main"));
        assert_eq!(state.data.draft, "유지할 입력");
    }
}
