//! The program as it is built, run in a folder of its own with no full program beside it.

use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

/// A folder that is taken away again.
struct Folder(PathBuf);
impl Folder {
    fn new(name: &str) -> Folder {
        let at = std::env::temp_dir().join(format!("it-whole-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&at).unwrap();
        Folder(at)
    }
    /// Runs the hook as Codex does, where no connector is.
    fn hook(&self, more: &[(&str, &str)]) -> Output {
        let mut hook = Command::new(env!("CARGO_BIN_EXE_it"));
        hook.args(["hook", "codex"]).env_clear().envs(std::env::vars_os().filter(|(name, _)| name.eq_ignore_ascii_case("SystemRoot")));
        hook.env("IT_HOME", &self.0).env("HOME", &self.0).env("USERPROFILE", &self.0).envs(more.iter().copied());
        let mut hook = hook.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        // One that hands over does not read it, and may have ended before it is written
        let _ = std::io::Write::write_all(&mut hook.stdin.take().unwrap(), br#"{"session_id":"s","hook_event_name":"PostToolUse"}"#);
        hook.wait_with_output().unwrap()
    }
    /// The hook notes that it was run, where it is run here and not handed over.
    fn noted(&self) -> bool {
        self.0.join("addons").join("codex.hooks-seen").exists()
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn silent(ended: &Output) -> bool {
    ended.status.code() == Some(0) && ended.stdout.is_empty() && ended.stderr.is_empty()
}

#[test]
fn a_hook_is_answered_here_and_says_nothing() {
    let folder = Folder::new("hook");
    assert!(silent(&folder.hook(&[])));
    assert!(folder.noted());
}

#[test]
fn nothing_is_answered_here_for_the_runtime_alone() {
    let folder = Folder::new("runtime");
    // There is no full program to hand it to, which is said
    assert_eq!(folder.hook(&[("BUN_BE_BUN", "1")]).status.code(), Some(1));
    assert!(!folder.noted());
}
