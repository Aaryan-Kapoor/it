//! What is written into It's folder, and the locks that programs of It's keep there so that two of
//! them do not write the same thing at once: `writePrivate` in `lib.ts`, `legacy-lock.ts`, and
//! `takeLock` in `serve/backend.ts`. The background service takes some of the same locks.

use crate::connector::hex;
use crate::js::{self, Text, Value, object, text};
use crate::problem::{Problem, Tried};
use crate::sys;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

/// A name with something after it.
pub fn with(file: &Path, more: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(more);
    name.into()
}
/// Writes a file for this person alone, new, with every byte on the disk before anything goes on from it.
fn flushed(file: &Path, bytes: &[u8]) -> io::Result<()> {
    #[cfg(test)]
    tests::NAMES.with_borrow_mut(|n| n.push(("written", file.into())));
    let written = sys::private(file).and_then(|mut f| f.write_all(bytes).and_then(|()| f.sync_all()));
    written.inspect_err(|_| {
        let _ = std::fs::remove_file(file);
    })
}
/// Gives a file another name. Windows refuses that for as long as another program has either
/// open, as one that looks into every new file does for a moment.
fn rename(from: &Path, to: &Path) -> io::Result<()> {
    let until = Instant::now() + Duration::from_secs(3);
    loop {
        match std::fs::rename(from, to) {
            // 5 where the one that is replaced is open, and 32 where the new one is
            Err(e) if cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32)) && Instant::now() < until => std::thread::sleep(Duration::from_millis(100)),
            other => return other,
        }
    }
}
/// The name of a file on its way to its own, another each time. macOS can go on finding a file under
/// a name that was one of its two, after that name was taken away. What is written under that name
/// again then goes into the file that has the other, and there is nothing to be given its name: so
/// nobody but `put` and `make_once` has such a name, for one writing. It says which process it is
/// of, by which one that was left is known for that and taken away (`uninstall-files.ts`).
fn beside(file: &Path) -> PathBuf {
    with(file, &format!(".{}.{}.tmp", std::process::id(), word()))
}
/// Sixteen letters that nothing else has.
fn word() -> String {
    let mut word = [0; 8];
    sys::random(&mut word);
    hex(&word)
}
/// Puts a value into a file of It's.
pub fn write(file: &Path, value: &Value) -> io::Result<()> {
    put(file, &value.indented(1))
}
/// Puts a file in place whole or not at all, for this person alone.
pub fn put(file: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(folder) = file.parent() {
        sys::private_folder(folder)?;
    }
    let whole = beside(file);
    flushed(&whole, bytes)?;
    rename(&whole, file).inspect_err(|_| {
        let _ = std::fs::remove_file(&whole);
    })
}
/// Gives a file its name only where there is none of it, which one program alone can, and only
/// once it is written whole. Whether it was made.
pub fn make_once(file: &Path, bytes: &[u8]) -> io::Result<bool> {
    let whole = beside(file);
    flushed(&whole, bytes)?;
    let made = named(&whole, file);
    let _ = std::fs::remove_file(&whole);
    made
}
/// Gives a file its name beside the one it has, where there is none of it. Whether it could.
fn named(whole: &Path, file: &Path) -> io::Result<bool> {
    match std::fs::hard_link(whole, file) {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        other => {
            #[cfg(test)]
            tests::NAMES.with_borrow_mut(|n| n.push(("one of two", whole.into())));
            other.map(|()| true)
        }
    }
}
/// A small ordinary file's text, read through no link and without waiting for a pipe's other end.
pub fn small(file: &Path, most: u64) -> Option<Vec<u8>> {
    let (opened, size) = ordinary(file, std::fs::File::options().read(true))?;
    let mut all = Vec::new();
    (size <= most && opened.take(size).read_to_end(&mut all).is_ok()).then_some(all)
}
/// Opens what should be an ordinary file, and says how large it is.
pub fn ordinary(file: &Path, how: &mut std::fs::OpenOptions) -> Option<(std::fs::File, u64)> {
    let opened = sys::no_link(how).open(file).ok()?;
    let is = opened.metadata().ok()?;
    (is.is_file() && !is.file_type().is_symlink()).then_some((opened, is.len()))
}
pub fn sleep(ms: f64) {
    std::thread::sleep(Duration::from_secs_f64(ms / 1000.0));
}

/// A lock this program holds: a file only one program can make. Let go of when it is dropped.
pub struct Lock {
    file: PathBuf,
    holder: String,
}
impl Drop for Lock {
    fn drop(&mut self) {
        if see(&self.file).is_some_and(|seen| seen.word == self.holder) {
            let _ = std::fs::remove_file(&self.file);
        }
    }
}
/// A lock as it is found: the word that names it, and whether whoever made it is gone.
struct Seen {
    word: String,
    left: bool,
}
fn older(file: &Path, seconds: u64) -> bool {
    let touched = std::fs::symlink_metadata(file).and_then(|m| m.modified()).ok();
    touched.and_then(|m| SystemTime::now().duration_since(m).ok()).is_some_and(|age| age > Duration::from_secs(seconds))
}
fn see(file: &Path) -> Option<Seen> {
    let bytes = small(file, 1024);
    let record = bytes.as_ref().and_then(|b| js::parse(b).ok());
    let is = |key| record.as_ref()?.get(key)?.str().map(str::to_string);
    let pid = record.as_ref().and_then(|r| r.get("pid")).and_then(Value::number).filter(|p| p.fract() == 0.0 && *p > 0.0 && *p < 4_294_967_296.0);
    if let (Some(pid), Some(holder)) = (pid, is("holder")) {
        // The very process, by when it was started. Where that or the lock does not say when, the number
        // may be another's by now, and the lock is held no longer than anything that takes one may last
        let left = match (sys::started(pid as u32), is("started").unwrap_or_default()) {
            (None, _) => true,
            (Some(now), then) if !now.is_empty() && !then.is_empty() => now != then,
            _ => older(file, 40 * 60),
        };
        return Some(Seen { word: holder, left });
    }
    // One that says nothing of its holder is somebody's, and the service deals with those an earlier It left
    std::fs::symlink_metadata(file).ok().map(|_| Seen { word: String::new(), left: false })
}
/// A lock this program is about to take, once or in as many tries as it waits for.
struct Taking<'a> {
    file: &'a Path,
    holder: String,
    record: Text,
    /// The record as it lies written beside the lock, until it is given the lock's name. It is
    /// written once and while it is waited: a disk can take a tenth of a second to keep a file, and
    /// as many wait their turn there as wait for the lock.
    ready: Option<PathBuf>,
}
impl Drop for Taking<'_> {
    fn drop(&mut self) {
        let _ = self.ready.take().map(std::fs::remove_file);
    }
}
impl<'a> Taking<'a> {
    fn of(file: &'a Path) -> Taking<'a> {
        let (holder, me) = (word(), std::process::id());
        let record = object([("pid", Value::Number(me as f64)), ("started", text(sys::started(me).unwrap_or_default())), ("holder", text(&holder))]).json();
        Taking { file, holder, record, ready: None }
    }
    fn readied(&mut self) -> io::Result<PathBuf> {
        if let Some(whole) = &self.ready {
            return Ok(whole.clone());
        }
        let whole = beside(self.file);
        flushed(&whole, &self.record)?;
        self.ready = Some(whole.clone());
        Ok(whole)
    }
    fn mine(&self) -> Option<Lock> {
        Some(Lock { file: self.file.into(), holder: self.holder.clone() })
    }
    /// Tries once. A lock whose holder is gone is replaced, by the one program that makes a second
    /// file named after that holder.
    fn once(&mut self) -> io::Result<Option<Lock>> {
        let Some(seen) = see(self.file) else {
            return match named(&self.readied()?, self.file)? {
                // One of its two names is taken away, and nothing is written under it again
                true => Ok(self.ready.take().map(std::fs::remove_file).and_then(|_| self.mine())),
                false => Ok(None),
            };
        };
        if !seen.left {
            return Ok(None);
        }
        let (mut after, mut earlier) = (with(self.file, &format!(".after.{}", seen.word)), Vec::new());
        for _ in 0..20 {
            if make_once(&after, &self.record)? {
                // Looked at again, now that no other program can replace it
                let still = see(self.file).is_some_and(|now| now.word == seen.word);
                let taken = still && put(self.file, &self.record).is_ok();
                // The claim goes whatever came of it, and those that were left before it once this lock is had
                let done = if taken { earlier.as_slice() } else { &[] };
                done.iter().chain([&after]).for_each(|claim| {
                    let _ = std::fs::remove_file(claim);
                });
                return Ok(self.mine().filter(|_| taken));
            }
            match see(&after) {
                Some(theirs) if theirs.left => {
                    earlier.push(after);
                    after = with(self.file, &format!(".after.{}", theirs.word));
                }
                _ => return Ok(None),
            }
        }
        Ok(None)
    }
}
/// Takes a lock, waiting for whoever has it for as long as is said.
pub fn alone(file: &Path, wait: Duration) -> Tried<Lock> {
    let (until, mut taking) = (Instant::now() + wait, Taking::of(file));
    loop {
        match taking.once() {
            Ok(Some(lock)) => return Ok(lock),
            Ok(None) if Instant::now() < until => {
                taking.readied().map_err(|e| unwritten(file, e))?;
                sleep(5.0 + sys::chance() * 20.0);
            }
            Ok(None) => {
                return Err(Problem::new("Another `it` command is doing the same thing, and has not finished.", "busy", Some("Try again in a moment.")));
            }
            Err(e) => return Err(unwritten(file, e)),
        }
    }
}
/// What is said where It's folder did not take a file.
pub fn unwritten(file: &Path, e: io::Error) -> Problem {
    if e.kind() == io::ErrorKind::PermissionDenied || e.kind() == io::ErrorKind::ReadOnlyFilesystem {
        return crate::service::read_only();
    }
    Problem::error(format!("{} could not be written: {e}", file.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lock(file: &Path) -> io::Result<Option<Lock>> {
        Taking::of(file).once()
    }
    #[test]
    fn a_lock_is_one_programs_at_a_time_and_is_taken_from_one_that_is_gone() {
        let folder = std::env::temp_dir().join(format!("it-lock-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("a.lock");
        let first = lock(&file).unwrap().unwrap();
        assert!(lock(&file).unwrap().is_none());
        drop(first);
        assert!(!file.exists());
        // Left by a process that is no more, and a taking of it that was left as well
        let gone = |holder: &str| object([("pid", Value::Number(4_294_967_290.0)), ("holder", text(holder))]).json();
        std::fs::write(&file, gone("0123456789abcdef")).unwrap();
        std::fs::write(folder.join("a.lock.after.0123456789abcdef"), gone("fedcba9876543210")).unwrap();
        let taken = lock(&file).unwrap().unwrap();
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        drop(taken);
        // One that says nothing of whose it is, as an earlier It left them, is not this program's to take
        std::fs::write(&file, "").unwrap();
        std::fs::File::options().write(true).open(&file).unwrap().set_modified(SystemTime::UNIX_EPOCH).unwrap();
        assert!(lock(&file).unwrap().is_none());
        std::fs::remove_dir_all(&folder).unwrap();
    }
    #[test]
    fn a_file_on_its_way_says_which_process_it_is_of_and_no_two_are_the_same() {
        let (one, two) = (beside(Path::new("token.json")), beside(Path::new("token.json")));
        assert_ne!(one, two);
        let name = one.to_str().unwrap().strip_prefix("token.json.").unwrap().to_string();
        let mark = name.strip_prefix(&format!("{}.", std::process::id())).and_then(|n| n.strip_suffix(".tmp")).unwrap();
        assert!(mark.len() == 16 && mark.bytes().all(|c| c.is_ascii_hexdigit()), "{name}");
    }
    thread_local! {
        /// Each name a file was written under on its way to its own, and each that was one of a file's two, in order.
        pub static NAMES: std::cell::RefCell<Vec<(&'static str, PathBuf)>> = const { std::cell::RefCell::new(Vec::new()) };
    }
    #[test]
    fn whoever_waits_for_a_lock_writes_what_it_puts_there_once_and_leaves_nothing_behind() {
        let folder = std::env::temp_dir().join(format!("it-waits-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("a.lock");
        let held = lock(&file).unwrap().unwrap();
        let waits = |long: u64| {
            let file = file.clone();
            std::thread::spawn(move || {
                let had = alone(&file, Duration::from_millis(long)).is_ok();
                (had, NAMES.take().iter().filter(|(what, _)| *what == "written").count())
            })
        };
        // Some twenty tries, none of which finds it free, and as many until one does
        assert_eq!(waits(300).join().unwrap(), (false, 1));
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        let second = waits(10_000);
        std::thread::sleep(Duration::from_millis(300));
        drop(held);
        assert_eq!(second.join().unwrap(), (true, 1));
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
        std::fs::remove_dir_all(&folder).unwrap();
    }
    /// The fault this keeps away is macOS's and comes once in many thousand times, so it is the names that are held here.
    #[test]
    fn a_name_that_was_one_of_two_is_never_written_under_again() {
        let folder = std::env::temp_dir().join(format!("it-two-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("a.lock");
        std::fs::write(&file, object([("pid", Value::Number(4_294_967_290.0)), ("holder", text("0123456789abcdef"))]).json()).unwrap();
        NAMES.take();
        drop(lock(&file).unwrap().unwrap());
        let names = NAMES.take();
        // Made as the claim to replace the one that was left, and put in its place
        assert_eq!(names.iter().map(|(what, _)| *what).collect::<Vec<_>>(), ["written", "one of two", "written"]);
        let mut written: Vec<_> = names.iter().filter(|(what, _)| *what == "written").map(|(_, name)| name).collect();
        written.sort();
        written.dedup();
        assert_eq!(written.len(), 2);
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
        std::fs::remove_dir_all(&folder).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn a_file_is_put_in_place_though_another_program_has_either_open() {
        use std::os::windows::fs::OpenOptionsExt;
        let folder = std::env::temp_dir().join(format!("it-open-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let (new, old) = (folder.join("new"), folder.join("old"));
        for held in [&new, &old] {
            std::fs::write(&new, "new").unwrap();
            std::fs::write(&old, "old").unwrap();
            // Open for reading and writing by others, and not to be renamed or removed by them
            let open = std::fs::File::options().read(true).share_mode(1 | 2).open(held).unwrap();
            let lets_go = std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(250));
                drop(open);
            });
            rename(&new, &old).unwrap();
            assert_eq!(std::fs::read(&old).unwrap(), b"new");
            lets_go.join().unwrap();
        }
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
