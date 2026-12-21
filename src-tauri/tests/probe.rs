use serde_json::{json, Value};
use std::{fs, process::Command};

const APP: &str = env!("CARGO_BIN_EXE_markdown-actually");

#[test]
fn capabilities_require_no_file_or_ui() {
    let result = Command::new(APP).arg("--ai-capabilities").output().unwrap();
    assert!(result.status.success());
    let response: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(response["protocol"], 1);
    for flag in ["--ai-read", "--ai-propose", "--draft-status"] {
        assert!(response["commands"]
            .as_array()
            .unwrap()
            .contains(&json!(flag)));
    }
}

#[test]
fn status_neither_changes_nor_discloses_the_document() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("회의 예시.md");
    fs::write(&path, "private body").unwrap();
    let probe = || {
        Command::new(APP)
            .arg("--draft-status")
            .arg(&path)
            .output()
            .unwrap()
    };
    let result = probe();
    assert!(result.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&result.stdout).unwrap(),
        json!({"status":"none"})
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "private body");
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    fs::remove_file(path.as_path()).unwrap();
    assert!(!probe().status.success());
}
