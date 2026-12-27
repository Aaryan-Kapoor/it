//! The few things the content service asks of the disk, each one here and nowhere else.
//!
//! A file or a folder is always looked at as itself and never as what it may point to. Built for the
//! tests (`lab`), the calls that they stand in for are first asked of whoever started this program: a
//! disk that is full, one that is held up, or something done by somebody else at that very moment.

use super::small::{Tried, Trouble, holds, lower_hex, stops};
use crate::sys;
use std::fs::{self, File};
use std::path::{Path, PathBuf};

pub use crate::sys::{Info, look, look_open, private_folder};

/// A link where a folder should be: it says which kind of trouble, and never where.
pub fn linked() -> Trouble {
    Trouble::new("LINKED")
}
impl Info {
    /// The very same file, with nothing written to it, whatever names it was given or lost in between.
    pub fn same_bytes(&self, other: &Info) -> bool {
        self.dev == other.dev && self.ino == other.ino && self.size == other.size && self.written_ns == other.written_ns
    }
    pub fn etag(&self) -> String {
        format!("\"{:x}-{:x}\"", self.size, self.written_ns.div_euclid(1_000_000))
    }
}
/// What is there, or nothing where nothing is.
pub fn look_for(path: &Path) -> Tried<Option<Info>> {
    match look(path).map_err(Trouble::from) {
        Ok(info) => Ok(Some(info)),
        Err(err) if err.gone() => Ok(None),
        Err(err) => Err(err),
    }
}
/// A file that is there and is a file: a link is not one, wherever it points.
pub fn is_file(path: &Path) -> Tried<Option<Info>> {
    Ok(look_for(path)?.filter(|i| holds!("a link in place of a page's file is not followed", i.is_file)))
}
/// Whether a folder under `root` is there, looked at one part of its path at a time. A part that is a link, or anything else that is not a folder, refuses whatever was being done.
pub fn there(root: &Path, dir: &Path) -> Tried<bool> {
    let mut at = root.to_path_buf();
    for part in dir.strip_prefix(root).map_err(|_| linked())?.components() {
        at.push(part);
        match look_for(&at)? {
            None => return Ok(false),
            Some(i) if !holds!("a link in place of a folder is not followed", i.is_dir) => return Err(linked()),
            _ => {}
        }
    }
    Ok(true)
}

/// Asks whoever started this program for the tests to stand in for a call.
#[cfg(feature = "lab")]
fn hook(what: &str, path: &Path, more: &[(&str, &str)]) -> Tried<crate::js::Value> {
    use crate::js::text;
    let mut said = vec![(b"path".to_vec(), text(path.to_string_lossy().as_bytes()))];
    said.extend(more.iter().map(|(k, v)| (k.as_bytes().to_vec(), text(v))));
    super::lab::ask(what, said)
}
#[cfg(feature = "lab")]
fn done(said: Tried<crate::js::Value>) -> Tried<bool> {
    Ok(said?.get("done").is_some())
}

/// Makes the folder a version's files or what was declared for it is kept in, and those it is under.
pub fn make_version_folders(path: &Path) -> Tried<()> {
    #[cfg(feature = "lab")]
    if done(hook("mkdir", path, &[]))? {
        return Ok(());
    }
    Ok(private_folder(path)?)
}
/// Opens a file to read it, and never what a link in its place points to. Nothing where it is not there, or is a link by the time it is opened.
pub fn open_to_read(path: &Path) -> Tried<Option<File>> {
    #[cfg(feature = "lab")]
    match hook("open", path, &[("how", "read")]) {
        Err(err) if err.gone() || err.is(&["ELOOP"]) => return Ok(None),
        said => drop(said?),
    }
    let mut how = File::options();
    how.read(true);
    if stops!("a file is opened as itself", true) {
        sys::no_link(&mut how);
    }
    match how.open(path).map_err(Trouble::from) {
        Ok(f) => Ok(Some(f)),
        Err(err) if err.gone() || err.is(&["ELOOP"]) => Ok(None),
        Err(err) => Err(err),
    }
}
/// One of the folder's own files, opened to be read: nothing if it is not there or is not a file.
pub fn find(root: &Path, dir: &Path, name: &str) -> Tried<Option<(File, Info)>> {
    let path = dir.join(name);
    if !there(root, dir)? || is_file(&path)?.is_none() {
        return Ok(None);
    }
    let Some(file) = open_to_read(&path)? else { return Ok(None) };
    let info = look_open(&file)?;
    Ok(info.is_file.then_some((file, info)))
}

/// A file being written under another name, before it has its own.
pub struct New {
    file: File,
    #[cfg(feature = "lab")]
    fails: (f64, Vec<String>),
}
impl New {
    pub fn make(path: &Path) -> Tried<New> {
        #[cfg(feature = "lab")]
        let said = hook("open", path, &[("how", "wx")])?;
        // The stand-in has made it, as the call it stands in for would have
        #[cfg(feature = "lab")]
        let _ = fs::remove_file(path);
        Ok(New {
            file: sys::private(path)?,
            #[cfg(feature = "lab")]
            fails: (
                said.get("handle").and_then(crate::js::Value::number).unwrap_or(0.0),
                said.get("fails").and_then(|f| f.list()).unwrap_or_default().iter().filter_map(|v| v.str().map(str::to_string)).collect(),
            ),
        })
    }
    fn asked(&self, _what: &str) -> Tried<()> {
        #[cfg(feature = "lab")]
        if self.fails.1.iter().any(|w| w == _what) {
            super::lab::ask("handle", vec![(b"handle".to_vec(), crate::js::Value::Number(self.fails.0)), (b"what".to_vec(), crate::js::text(_what))])?;
        }
        Ok(())
    }
    pub fn write_at(&self, bytes: &[u8], at: u64) -> Tried<()> {
        self.asked("write")?;
        Ok(sys::write_at(&self.file, bytes, at)?)
    }
    /// Closes it, and says so where the disk fails at that: a file that did not close well has not arrived.
    pub fn close(self, lasts: bool) -> Tried<()> {
        let synced = if lasts { self.asked("sync").and_then(|_| Ok(self.file.sync_all()?)) } else { Ok(()) };
        let said = self.asked("close");
        sys::close(self.file)?;
        said.and(synced)
    }
}

/// A file's name is made to last as its bytes were: until the folder it is in has been flushed,
/// a loss of power can leave a file that was said to have arrived with no name on the disk. A
/// system that does not let a folder be opened or flushed (Windows, and some disks that are
/// shared over a network) says so in one of a few ways that mean exactly that. Anything else is
/// the disk failing, and is not passed over.
pub fn flush_names(dir: &Path) -> Tried<()> {
    let flush = || -> Tried<()> {
        #[cfg(feature = "lab")]
        hook("open", dir, &[("how", "r")])?;
        Ok(File::open(dir)?.sync_all()?)
    };
    match flush() {
        Err(err) if !err.is(&["EISDIR", "EPERM", "EACCES", "EINVAL", "ENOTSUP", "EOPNOTSUPP", "EBADF"]) => Err(err),
        _ => Ok(()),
    }
}
/// Gives a file a second name.
pub fn link(from: &Path, to: &Path) -> Tried<()> {
    #[cfg(feature = "lab")]
    if done(hook("link", from, &[("to", &to.to_string_lossy())]))? {
        return Ok(());
    }
    Ok(fs::hard_link(from, to)?)
}
/// How many bytes are free on the disk a folder is on, or nothing where its answer cannot be right.
pub fn free(dir: &Path) -> Tried<Option<u64>> {
    #[cfg(feature = "lab")]
    {
        let said = hook("statfs", dir, &[])?;
        if said.get("free").is_some() {
            return Ok(said.get("free").and_then(crate::js::Value::number).map(|n| n as u64));
        }
    }
    Ok(sys::disk_free(dir)?)
}
/// The names in a folder, and whether each is a folder, or none where it is not there.
pub fn names_in(dir: &Path) -> Tried<Vec<(String, bool)>> {
    match fs::read_dir(dir).map_err(Trouble::from) {
        Err(err) if err.gone() => Ok(vec![]),
        read => read?
            .map(|entry| {
                let entry = entry?;
                Ok((entry.file_name().to_string_lossy().into_owned(), entry.file_type()?.is_dir()))
            })
            .collect(),
    }
}
/// The place of a prefix under a folder and nowhere else: each part of it is a plain word, which spells no way out.
pub fn inside(root: &Path, prefix: &str) -> PathBuf {
    let plain = |p: &&str| !p.is_empty() && *p != "." && *p != ".." && !p.contains(['\\', '\0', ':']);
    prefix.split('/').filter(plain).fold(root.to_path_buf(), |at, part| at.join(part))
}
/// Whether a name has the shape of a random id (`uuid`).
pub fn is_uuid(word: &str) -> bool {
    let parts: Vec<&str> = word.split('-').collect();
    parts.len() == 5 && parts.iter().zip([8, 4, 4, 4, 12]).all(|(p, n)| lower_hex(p, n))
}
