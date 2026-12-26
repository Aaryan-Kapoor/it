//! Handing a command line to the full program, which is run as though this one had not been there.

use crate::problem::Problem;
use crate::sys;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The full program is larger than this and this one is smaller, so that one never starts another of its own kind.
const LEAST: u64 = 32 * 1024 * 1024;

const FULL: &str = if cfg!(windows) { "it-full.exe" } else { "it-full" };

/// Where the full program is.
pub fn full() -> Option<PathBuf> {
    beside(sys::program(), sys::called())
}
/// Beside this program, or beside its real place where that path is a link. Else it is the file this
/// one was called by the name of: right after an update the full program starts this one so. That is
/// gone by only where it is a whole path: another would be looked for from whatever folder the
/// command is run in, where anybody's program may lie. And never where that is this very program,
/// which a build for finding faults is large enough to be taken for: it would start itself for ever.
fn beside(own: Option<PathBuf>, called: Option<PathBuf>) -> Option<PathBuf> {
    let whole = |at: PathBuf| std::fs::metadata(&at).is_ok_and(|m| m.is_file() && m.len() >= LEAST).then_some(at);
    let near = |own: &Path| whole(own.with_file_name(FULL));
    let itself = |at: &Path| own.as_ref().is_some_and(|own| std::fs::canonicalize(own).ok() == std::fs::canonicalize(at).ok());
    let other = called.filter(|called| called.is_absolute() && !itself(called));
    own.as_ref().and_then(|own| near(own).or_else(|| near(&std::fs::canonicalize(own).ok()?))).or_else(|| whole(other?))
}

/// Runs the full program with the words this one was given. This program has then nothing more to do.
pub fn hand_over() -> i32 {
    let until = Instant::now() + Duration::from_secs(1);
    loop {
        if let Some(full) = full() {
            sys::hand_over(&full);
        }
        // An update on Windows takes the one away before it puts the next in its place
        if Instant::now() >= until {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    missing()
}
/// Says that the full program is not there, or does not start.
pub fn missing() -> i32 {
    let missing = sys::program().map_or(PathBuf::from(FULL), |own| own.with_file_name(FULL));
    Problem::new(
        format!("The larger part of It is missing on this machine, or could not be started: the program {}, which belongs beside this one.", missing.display()),
        "backend_program",
        Some("Install It again, as https://itcan.do says. Your pages, your settings and what waits for your agents are kept."),
    )
    .say()
}

#[cfg(test)]
#[test]
fn the_full_program_is_never_looked_for_from_where_a_command_is_run() {
    let folder = std::env::temp_dir().join(format!("it-beside-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let large = |name: &str, long| std::fs::File::create(folder.join(name)).unwrap().set_len(long).unwrap();
    let it = Some(folder.join("it"));
    assert_eq!(beside(it.clone(), it.clone()), None);
    // Another of this kind
    large(FULL, LEAST - 1);
    assert_eq!(beside(it.clone(), it.clone()), None);
    large(FULL, LEAST);
    assert_eq!(beside(it.clone(), None), Some(folder.join(FULL)));
    assert_eq!(beside(None, it), None);
    assert_eq!(beside(None, Some(folder.join(FULL))), Some(folder.join(FULL)));
    std::fs::rename(folder.join(FULL), folder.join("it")).unwrap();
    assert_eq!(beside(Some(folder.join("it")), Some(folder.join("it"))), None);
    std::fs::rename(folder.join("it"), folder.join(FULL)).unwrap();
    // Named from the folder a command is run in, whether or not one lies there
    let here = Path::new(FULL);
    std::fs::File::create(here).unwrap().set_len(LEAST).unwrap();
    let found = [beside(None, Some(here.into())), beside(None, Some(Path::new(".").join(here)))];
    std::fs::remove_file(here).unwrap();
    std::fs::remove_dir_all(&folder).unwrap();
    assert_eq!(found, [None, None]);
}
