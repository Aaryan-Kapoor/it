//! A page's files, kept as plain files in one folder.
//!
//! Each version has a folder of its own, u/<person>/<page>/<version>/. A file is kept there under
//! the SHA-256 of its path in hex, and never under the path itself: a path is whatever an agent
//! called a file, and two names that one filesystem takes for the same, a name another keeps for a
//! device and one too long to be a name all come out as sixty-four hex digits, which spell no way
//! out of the folder. What was declared is kept in manifest/u/<person>/<page>/<version>/files.json.
//!
//! Everything here is decided in turns (`Turn`): what stands between two waits is done with nothing
//! else of this service in between, and that is what the checks against a deletion in the middle rest
//! on. Only the waiting itself, for the disk or for whoever sends, is done outside the turn.

use super::content::{Content, Turn};
use super::disk::{self, Info, New};
use super::records::Records;
use super::small::{Tried, Trouble, hex, holds, integer, now_ms, quoted, said, sha256_hex};
use super::wire::{BodyIn, BodyOut};
use crate::js::{self, Value};
use crate::maps::{Map, Set};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::fs::{self, File};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Debug, PartialEq)]
pub struct Declared {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}
impl Declared {
    pub fn read(f: &Value) -> Option<Declared> {
        Some(Declared { path: said(f, "path")?.into(), size: integer(f.get("size")).filter(|s| *s >= 0.0)? as u64, sha256: said(f, "sha256")?.into() })
    }
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Wrote {
    Ok,
    More,
    OutOfOrder,
    NoFolder,
    /// What came is not what was declared, and the word for how.
    Wrong(&'static str),
}

/// How much of a file is read at once, and how large one may be to be read whole as it is opened. Twice
/// as much goes out three times slower on Windows, where it is half of what a connection has room for.
const PIECE: usize = 256 * 1024;
const AT_ONCE: u64 = 64 * 1024;
/// From how large on a file's checksum is reckoned by a thread of its own as it arrives.
const BESIDE: u64 = 1024 * 1024;
/// How many earlier versions of a page are looked in for files that a new one has too.
const LOOKED_IN: usize = 3;
/// For how long files are looked for in earlier versions, and how much longer that may take over files it does not find than over those it does.
const LOOKING_MS: i64 = 5_000;
const LOST_MS: i64 = 1_000;
/// How many files are given a second name in one hold of the lock that excludes deletion.
const LINKED_AT_ONCE: usize = 50;
/// How many files may be arriving in parts at once, and how long one may wait for its next part.
const PARTS_AT_ONCE: usize = 64;
const PART_IDLE_MS: i64 = 10 * 60_000;
/// How many stored files this service remembers having checked as they arrived.
const VOUCHED_MOST: usize = 20_000;
const HOLDER_NOTE: &str = "holder";

pub fn name_of(file: &str) -> String {
    sha256_hex(file.as_bytes())
}
fn uuid() -> Tried<String> {
    crate::sys::uuid().ok_or(Trouble::new("RANDOM"))
}

/// A stored file that has been opened. It is closed when nothing holds it any more.
pub struct Opened {
    file: File,
    pub size: u64,
    pub etag: String,
    /// All of it, where it is small enough to have been read as it was opened.
    whole: Option<Vec<u8>>,
}
impl Opened {
    /// Its bytes, or a part of them, read no faster than they are taken.
    pub fn bytes(self, offset: u64, length: u64) -> BodyOut {
        if let Some(mut all) = self.whole {
            all.truncate((offset + length) as usize);
            all.drain(..offset as usize);
            return BodyOut::Full(all.into());
        }
        let (mut at, end) = (offset, offset + length);
        BodyOut::Pieces(Box::new(move || {
            (at < end).then(|| {
                let piece = piece_at(&self.file, at, (end - at).min(PIECE as u64))?;
                at += piece.len() as u64;
                Ok(piece)
            })
        }))
    }
    pub fn all(self) -> Tried<Vec<u8>> {
        match self.whole {
            Some(all) => Ok(all),
            None => piece_at(&self.file, 0, self.size).and_then(|all| if all.len() as u64 == self.size { Ok(all) } else { Err(Trouble::new("SHORT")) }),
        }
    }
    /// The checksum of all of it, or nothing where `slow` says that it takes too long.
    fn checksum(&self, slow: impl Fn(u64) -> bool) -> Tried<Option<String>> {
        let mut hash = Sha256::new();
        let mut at = 0;
        while at < self.size {
            if slow(at) {
                return Ok(None);
            }
            let piece = piece_at(&self.file, at, (self.size - at).min(1 << 20))?;
            hash.update(&piece);
            at += piece.len() as u64;
        }
        Ok(Some(hex(&hash.finalize())))
    }
}
/// The bytes at a place in a file, up to so many. A file that ends before it said it would is not passed off as the whole of itself.
fn piece_at(file: &File, at: u64, most: u64) -> Tried<Vec<u8>> {
    let mut piece = vec![0u8; most as usize];
    let mut have = 0;
    while have < piece.len() {
        match crate::sys::read_at(file, &mut piece[have..], at + have as u64)? {
            0 => break,
            n => have += n,
        }
    }
    piece.truncate(have);
    if have == 0 && most > 0 { Err(Trouble::new("SHORT")) } else { Ok(piece) }
}

/// A file that is arriving in parts.
pub struct Arriving {
    /// By which one file is told from another that was begun under the same name.
    number: u64,
    /// Where what has arrived of it is written, once its file is open.
    at: PathBuf,
    file: Option<Arc<New>>,
    hash: Sha256,
    received: u64,
    declared: Declared,
    /// A part of it is arriving at this moment.
    busy: bool,
    touched: i64,
    /// Let go of: what arrived of it is removed, and nothing more is written to it.
    over: Arc<AtomicBool>,
}
struct Vouched {
    is: Info,
    sha256: String,
    name: PathBuf,
}
/// What the service has in its hands of the files it keeps.
#[derive(Default)]
pub struct Hands {
    parts: Map<String, Arriving>,
    begun: u64,
    // What this service checked as it arrived: each file it put in place, as it is on the disk,
    // and the checksum of the bytes it was written with. A file that is the same on the disk now
    // holds those bytes, and is not read again to be checked. It is remembered by the file and not
    // by its name, since a file that versions of a page share has a name in each.
    vouched: Map<(u64, u64), Vouched>,
    order: VecDeque<(u64, u64)>,
}
impl Hands {
    /// `name` is where the file is found from now on: the newest name it has.
    fn remember(&mut self, name: &Path, info: Info, sha256: &str) {
        // A disk that gives its files no numbers tells none of them from another
        if info.ino == 0 {
            return;
        }
        let which = (info.dev, info.ino);
        self.vouched.insert(which, Vouched { is: info, sha256: sha256.into(), name: name.into() });
        self.order.push_back(which);
        while self.vouched.len() > VOUCHED_MOST || self.order.len() > 2 * VOUCHED_MOST {
            let Some(oldest) = self.order.pop_front() else { break };
            // One that was remembered again since has a later place, and is read once more at worst
            self.vouched.remove(&oldest);
        }
    }
    /// The checksum of a file that was checked and is as it was then. The system notes a name that is given or taken as a change of the file.
    fn remembered(&self, info: &Info) -> Option<&Vouched> {
        self.vouched
            .get(&(info.dev, info.ino))
            .filter(|k| holds!("a file that was changed is checked anew", k.is.same_bytes(info) && k.is.changed_ns == info.changed_ns))
    }
    /// A file that is arriving in parts, or that it was let go of: everything of a person's being deleted, or the service closing, does that.
    fn arriving(&mut self, key: &str, number: u64) -> Tried<&mut Arriving> {
        self.parts.get_mut(key).filter(|p| p.number == number).ok_or(Trouble::new("EBADF"))
    }
    fn vouch(&mut self, file: &Path, sha256: &str) {
        if let Ok(info) = disk::look(file)
            && info.is_file
        {
            self.remember(file, info, sha256);
        }
    }
    /// Gives a file that is remembered a second name, and says whether that name now has its bytes.
    fn shared(&mut self, from: &Path, to: &Path, sha256: &str) -> bool {
        let mut give = || -> Tried<bool> {
            let before = disk::look(from)?;
            if self.remembered(&before).is_none_or(|k| k.sha256 != sha256) {
                return Ok(false);
            }
            disk::link(from, to)?;
            let after = disk::look(to)?;
            let same = before.same_bytes(&after);
            if same {
                self.remember(to, after, sha256);
            }
            Ok(same)
        };
        give().unwrap_or(false)
    }
    /// Takes one name of a file away. Where versions that stay have the file too, it goes on being
    /// remembered: otherwise every file they share would be read again for the next publish.
    fn unlinked(&mut self, file: &Path) -> Tried<()> {
        let before = disk::look(file)?;
        let known = self.remembered(&before).filter(|k| before.is_file && before.names > 1 && k.name != file).map(|k| (k.name.clone(), k.sha256.clone()));
        // A link to a folder is taken away on Windows as a folder is, and only the link goes
        fs::remove_file(file).or_else(|err| if cfg!(windows) && !before.is_file { fs::remove_dir(file) } else { Err(err) })?;
        if let Some((name, sha256)) = known
            && let Ok(after) = disk::look(&name)
            && before.same_bytes(&after)
        {
            self.remember(&name, after, &sha256);
        }
        Ok(())
    }
}

/// The folder what is arriving at this service is kept in. It is named after the program that made
/// it, and what programs that have ended left behind is removed.
pub fn arriving(root: &Path, own: u32, here: &[String]) -> Tried<PathBuf> {
    let tmp = root.join("tmp");
    disk::private_folder(&tmp)?;
    if !disk::look(&tmp)?.is_dir {
        return Err(disk::linked());
    }
    for (name, _) in disk::names_in(&tmp)? {
        let Some(pid) = holder_of(&tmp, &name) else { continue };
        if if pid == own { here.contains(&name) } else { crate::sys::running(pid) } {
            continue;
        }
        fs::remove_dir_all(tmp.join(name))?;
    }
    let name = format!("{own}-{}", uuid()?);
    let arriving = tmp.join(&name);
    disk::private_folder(&arriving)?;
    // The note that says whose the folder is, written whole before it has its name. A folder left
    // without one, by a service that ended in this very moment, is left for good.
    crate::files::put(&arriving.join(HOLDER_NOTE), name.as_bytes())?;
    Ok(arriving)
}
/// The number of the program that made something in the temporary folder, where a service made
/// it: a folder, and no link to one, whose name has exactly the shape a service gives its own,
/// with the file inside it that says it is the folder of that name. Whatever else is there is
/// somebody's own, whatever it is called and whatever is in it: it is never removed.
fn holder_of(tmp: &Path, name: &str) -> Option<u32> {
    let (pid, word) = name.split_once('-')?;
    let pid = pid.parse().ok().filter(|p| *p != 0 && super::small::digits(pid) && disk::is_uuid(word))?;
    let note = tmp.join(name).join(HOLDER_NOTE);
    let folder = disk::look(&tmp.join(name)).ok()?.is_dir;
    let info = disk::look(&note).ok()?;
    (folder && info.is_file && info.size == name.len() as u64 && fs::read(&note).ok()? == name.as_bytes()).then_some(pid)
}

/// Whether something may be done to the disk now, asked of the records while a deletion is kept out.
pub type May<'a> = &'a dyn Fn(&mut Records) -> Tried<bool>;

impl Content {
    fn folder(&self, prefix: &str) -> PathBuf {
        disk::inside(&self.root, prefix)
    }
    fn manifest(&self, prefix: &str) -> PathBuf {
        disk::inside(&self.root.join("manifest"), prefix)
    }
    fn fresh(&self) -> Tried<PathBuf> {
        Ok(self.arriving.join(uuid()?))
    }
    /// The files declared for a version, or nothing if none were.
    pub fn declared(&self, prefix: &str) -> Tried<Option<Vec<Declared>>> {
        let Some((file, info)) = disk::find(&self.root, &self.manifest(prefix), "files.json")? else { return Ok(None) };
        let all = if info.size == 0 { vec![] } else { piece_at(&file, 0, info.size)? };
        let odd = || Trouble::new("SyntaxError");
        let all = js::sent(&all).map_err(|_| odd())?;
        all.list().ok_or_else(odd)?.iter().map(Declared::read).collect::<Option<_>>().ok_or_else(odd).map(Some)
    }
    fn still_declared(&self, prefix: &str) -> Tried<bool> {
        let manifest = self.manifest(prefix);
        Ok(disk::there(&self.root, &manifest)? && disk::is_file(&manifest.join("files.json"))?.is_some())
    }

    // ---------- putting a file in its place ----------

    /// Moves a file that was written whole under another name, and made safe on the disk, into its
    /// place, where `may` lets it. Whatever becomes of it, nothing is left under the other name.
    fn settle(&self, t: &mut Turn, from: &Path, to: &Path, may: May) -> Tried<bool> {
        let moved = t.records.together(|r| {
            if !may(r)? {
                return Ok(false);
            }
            match fs::rename(from, to).map_err(Trouble::from) {
                Err(err) if err.gone() => Ok(false),
                done => done.map(|_| true),
            }
        });
        t.away(|| match &moved {
            Ok(true) => disk::flush_names(to.parent().unwrap_or(to)),
            _ => {
                let _ = fs::remove_file(from);
                Ok(())
            }
        })?;
        moved
    }
    /// Makes the folder a version's file is put in, and answers where the file goes: or nothing where what was declared for the version is not there, and then nothing is left made.
    fn place_for(&self, prefix: &str, file: &str) -> Tried<Option<PathBuf>> {
        let dir = self.folder(prefix);
        // Looked at before the folder is made, so that none is made through a link, and after
        disk::there(&self.root, &dir)?;
        disk::make_version_folders(&dir)?;
        if !disk::there(&self.root, &dir)? {
            return Ok(None);
        }
        // The folder may have been made just now for a version that is deleted already, with
        // everything of its person's. So what was declared is looked for once more, now that the
        // folder is there. Without it nothing is written, and the folders just made go again.
        if !self.still_declared(prefix)? {
            self.emptied(&dir);
            return Ok(None);
        }
        Ok(Some(dir.join(name_of(file))))
    }
    /// Removes a version's folder and the folders it is in, as far up as they are empty.
    fn emptied(&self, from: &Path) {
        let top = self.root.join("u");
        let mut dir = from;
        while dir != top && dir.starts_with(&top) && fs::remove_dir(dir).is_ok() {
            dir = dir.parent().unwrap_or(&top);
        }
    }
    /// Puts a whole file in its place, where it is still declared as it was. A restored database can
    /// reuse a version's prefix, and what was declared may have changed while a file's bytes arrived:
    /// it is checked under the same lock as the replacing of a declaration and the cleaning up after
    /// one, immediately before the move. An old upload cannot put back a removed file or write other
    /// bytes over a replacement.
    fn placed(&self, t: &mut Turn, prefix: &str, from: &Path, f: &Declared, may: May) -> Tried<Wrote> {
        let Some(to) = t.away(|| self.place_for(prefix, &f.path)).inspect_err(|_| drop(fs::remove_file(from)))? else {
            t.away(|| fs::remove_file(from)).ok();
            return Ok(Wrote::NoFolder);
        };
        let as_declared = |r: &mut Records| {
            let now = self.declared(prefix)?;
            Ok(may(r)? && holds!("only what is still declared is put in place", now.iter().flatten().find(|d| d.path == f.path) == Some(f)))
        };
        if !self.settle(t, from, &to, &as_declared)? {
            return Ok(Wrote::NoFolder);
        }
        t.hands.vouch(&to, &f.sha256);
        Ok(Wrote::Ok)
    }

    // ---------- reading and writing ----------

    pub fn opened(&self, prefix: &str, file: &str) -> Tried<Option<Opened>> {
        self.open_name(prefix, &name_of(file))
    }
    /// The same by the name the file is kept under.
    fn open_name(&self, prefix: &str, name: &str) -> Tried<Option<Opened>> {
        let Some((file, info)) = disk::find(&self.root, &self.folder(prefix), name)? else { return Ok(None) };
        let whole = if info.size == 0 {
            Some(vec![])
        } else if info.size <= AT_ONCE {
            Some(piece_at(&file, 0, info.size)?).filter(|b| b.len() as u64 == info.size)
        } else {
            None
        };
        Ok(Some(Opened { file, size: info.size, etag: info.etag(), whole }))
    }

    /// Stores what arrives as one of a version's files, if it is exactly what was declared. The bytes
    /// are checked as they arrive, and only a file that is whole and right is ever put in place.
    pub fn write(&self, t: &mut Turn, prefix: &str, body: &mut dyn Source, f: &Declared, may: May) -> Tried<Wrote> {
        let at = self.fresh()?;
        let wrote = t.away(|| -> Tried<Wrote> {
            if self.place_for(prefix, &f.path)?.is_none() {
                return Ok(Wrote::NoFolder);
            }
            let file = New::make(&at)?;
            let taken = self.taken(body, &file, Sha256::new(), 0, f.size);
            let whole = match &taken {
                Ok(Ok(hash)) if holds!("only the bytes that were declared are kept", hex(&hash.clone().finalize()) == f.sha256) => Ok(Wrote::Ok),
                Ok(Ok(_)) => Ok(Wrote::Wrong("bytes_differ")),
                Ok(Err(why)) => Ok(Wrote::Wrong(why)),
                Err(err) => Err(err.clone()),
            };
            // Until the file is in its place, whatever becomes of it, what was written under the
            // other name is removed: when it was not whole, and when the disk failed
            file.close(whole == Ok(Wrote::Ok)).and(whole)
        });
        if wrote != Ok(Wrote::Ok) {
            t.away(|| fs::remove_file(&at)).ok();
            return wrote;
        }
        self.placed(t, prefix, &at, f, may)
    }
    /// Writes what arrives to a file from a place on, for exactly so many bytes, and answers with the checksum of all of it: or with the word for why it is not all there.
    fn taken(&self, body: &mut dyn Source, file: &New, mut hash: Sha256, from: u64, long: u64) -> Tried<Result<Sha256, &'static str>> {
        // The checksum of a large file is reckoned beside the writing of it: by itself that takes about as long as all the rest
        std::thread::scope(|scope| {
            let (gives, takes) = std::sync::mpsc::sync_channel::<Vec<u8>>(4);
            let (mut here, beside) = if long < BESIDE {
                (Some(hash), None)
            } else {
                let all = move || {
                    takes.iter().for_each(|piece| hash.update(piece));
                    hash
                };
                (None, Some(scope.spawn(all)))
            };
            let mut size = 0u64;
            while let Some(piece) = body.piece() {
                // The sender stopped part of the way through
                let Ok(piece) = piece else { return Ok(Err("cut_short")) };
                size += piece.len() as u64;
                if !holds!("no more is written than was declared", size <= long) {
                    return Ok(Err("size_differs"));
                }
                file.write_at(&piece, from + size - piece.len() as u64)?;
                match &mut here {
                    Some(hash) => hash.update(&piece),
                    None => drop(gives.send(piece)),
                }
            }
            drop(gives);
            let hash = here.or_else(|| beside?.join().ok()).ok_or(Trouble::new("NO_CHECKSUM"))?;
            Ok(if size == long { Ok(hash) } else { Err("size_differs") })
        })
    }

    /// Stores one part of a file that is sent in parts, which arrive one after another, beginning at the start. A part is taken whole or not at all.
    pub fn write_part(&self, t: &mut Turn, prefix: &str, body: &mut BodyIn, f: &Declared, part: Range<u64>, may: May) -> Tried<Wrote> {
        let key = format!("{prefix}\0{}", f.path);
        let now = now_ms();
        // Whether this part is taken, and the place its file has among those arriving, are settled
        // here before anything is waited for. Two parts that come at the same moment are so told
        // apart by which came first, and the second finds the first there already.
        let parts = &mut t.hands.parts;
        let idle: Vec<String> = parts.iter().filter(|(_, p)| !p.busy && now - p.touched >= PART_IDLE_MS).map(|(k, _)| k.clone()).collect();
        let mut going: Vec<Arriving> = idle.iter().filter_map(|k| parts.remove(k)).collect();
        let busy = parts.get(&key).is_some_and(|p| p.busy);
        if part.start == 0 && !busy {
            // A file that is begun again is begun afresh, and what had arrived of it goes
            going.extend(parts.remove(&key));
            // Past so many at once, the one that has waited longest for its next part makes room, and is begun again when it comes
            if parts.len() >= PARTS_AT_ONCE {
                let idlest = parts.iter().filter(|(_, p)| !p.busy).min_by_key(|(_, p)| p.touched).map(|(k, _)| k.clone());
                going.extend(idlest.and_then(|k| parts.remove(&k)));
            }
            if parts.len() < PARTS_AT_ONCE {
                t.hands.begun += 1;
                let new = Arriving {
                    number: t.hands.begun,
                    at: self.fresh()?,
                    file: None,
                    hash: Sha256::new(),
                    received: 0,
                    declared: f.clone(),
                    busy: false,
                    touched: now,
                    over: Default::default(),
                };
                t.hands.parts.insert(key.clone(), new);
            }
        }
        // One part of a file at a time, in order, and only of the very file it is a part of
        let mine = t.hands.parts.get_mut(&key).filter(|p| holds!("parts are taken in their order", !p.busy && p.received == part.start && p.declared == *f));
        let number = mine.map(|p| {
            p.busy = true;
            p.number
        });
        t.away(|| going.into_iter().for_each(discard));
        let Some(number) = number else { return Ok(Wrote::OutOfOrder) };
        let done = self.take_part(t, prefix, (&key, number), body, part.end - part.start, may);
        if let Some(p) = t.hands.parts.get_mut(&key).filter(|p| p.number == number) {
            p.busy = false;
            // The disk's trouble, or its version is gone: what had arrived of the file goes, its name is free, and it is begun again
            if done.is_err() || done == Ok(Wrote::NoFolder) {
                let gone = t.hands.parts.remove(&key);
                t.away(|| gone.into_iter().for_each(discard));
            }
        }
        done
    }
    fn take_part(&self, t: &mut Turn, prefix: &str, (key, number): (&str, u64), body: &mut BodyIn, length: u64, may: May) -> Tried<Wrote> {
        let p = t.hands.arriving(key, number)?;
        let (file, hash, began, at, over) = (p.file.clone(), p.hash.clone(), p.received, p.at.clone(), p.over.clone());
        let file = match file {
            Some(file) => file,
            None => {
                // Whoever sends the part read what was declared before the file had its place here, and
                // the version may have been deleted between the two, with nothing of the file in the list
                // for the deletion to find. It is looked for once more now that the file is in the list
                if !t.away(|| self.still_declared(prefix))? {
                    return Ok(Wrote::NoFolder);
                }
                let made = Arc::new(t.away(|| New::make(&at))?);
                match t.hands.arriving(key, number) {
                    Ok(p) => p.file = Some(made.clone()),
                    Err(_) => {
                        // Let go of while its file was being opened: nothing else knows of the file that was made just now
                        drop(made);
                        t.away(|| fs::remove_file(&at)).ok();
                        return Ok(Wrote::OutOfOrder);
                    }
                }
                made
            }
        };
        // A part is taken whole or not at all. What arrives of it is written past what is counted
        // of the file, and counted only once all of it has: one that is cut off leaves the file as
        // it was before it, may be sent again, and is then written over
        let taken = t.away(|| self.taken(&mut Until(body, &over), &file, hash, began, length))?;
        let hash = match taken {
            Ok(hash) => hash,
            Err(why) => return if over.load(Ordering::SeqCst) { Err(Trouble::new("EBADF")) } else { Ok(Wrote::Wrong(why)) },
        };
        let p = t.hands.arriving(key, number)?;
        (p.hash, p.received, p.touched) = (hash.clone(), began + length, now_ms());
        if p.received < p.declared.size {
            return Ok(Wrote::More);
        }
        // The last part: the file is whole, and is put in place as one sent in one piece is
        let Some(p) = t.hands.parts.remove(key) else { return Err(Trouble::new("EBADF")) };
        drop(file);
        let f = p.declared;
        let kept = t.away(|| {
            let closed = match p.file.and_then(Arc::into_inner) {
                Some(file) => file.close(true),
                None => Err(Trouble::new("EBADF")),
            };
            let whole = closed.map(|_| holds!("only the bytes that were declared are kept", hex(&hash.finalize()) == f.sha256));
            if whole != Ok(true) {
                let _ = fs::remove_file(&at);
            }
            whole
        })?;
        if kept { self.placed(t, prefix, &at, &f, may) } else { Ok(Wrote::Wrong("bytes_differ")) }
    }
    /// Where the next part of a file that is arriving in parts begins: nought where none of it is here, or where what is arriving is not the file that is declared.
    pub fn next_part(&self, t: &Turn, prefix: &str, file: &str, declared: Option<&Declared>) -> u64 {
        t.hands.parts.get(&format!("{prefix}\0{file}")).filter(|p| declared.is_none_or(|d| *d == p.declared)).map_or(0, |p| p.received)
    }

    // ---------- what an earlier version has already ----------

    /// Whether a file is there with these bytes. Trouble in finding out is a no: the file can be sent.
    fn holds(&self, t: &mut Turn, file: &Path, f: &Declared, until: i64) -> bool {
        let Ok(info) = t.away(|| disk::look(file)) else { return false };
        if !info.is_file || info.size != f.size {
            return false;
        }
        if let Some(known) = t.hands.remembered(&info) {
            return known.sha256 == f.sha256;
        }
        match t.away(|| read_back(file, until)) {
            Some((sha256, info)) => {
                t.hands.remember(file, info, &sha256);
                sha256 == f.sha256
            }
            None => false,
        }
    }
    /// Gives a version, once it is declared, the files that an earlier version of the same page has under the same path with the same bytes. Answers with the paths of all that are in place now.
    pub fn reuse(&self, t: &mut Turn, prefix: &str, files: &[Declared], may: May) -> Tried<Set<String>> {
        let until = now_ms() + LOOKING_MS;
        let own = self.folder(prefix);
        let page = own.parent().unwrap_or(&own).to_path_buf();
        let number: u64 = prefix.split('/').nth(3).and_then(|n| n.parse().ok()).unwrap_or(0);
        // Only the page's own versions, by their numbers. What arrived of a publish that is gone on with is in its own folder
        let places = t.away(|| -> Tried<Vec<PathBuf>> {
            let mut numbers: Vec<(u64, String)> = vec![];
            if disk::there(&self.root, &page)? {
                numbers
                    .extend(disk::names_in(&page)?.into_iter().filter_map(|(name, _)| super::small::length(&name).filter(|n| *n < number).map(|n| (n, name))));
            }
            numbers.sort_by_key(|(n, _)| std::cmp::Reverse(*n));
            let earlier = numbers.into_iter().take(LOOKED_IN).map(|(_, n)| page.join(n));
            Ok(std::iter::once(own.clone()).chain(earlier).filter(|d| disk::there(&self.root, d).unwrap_or(false)).collect())
        })?;
        let mut in_place = Set::default();
        let mut found: Vec<(&Declared, PathBuf)> = vec![];
        let mut lost = 0;
        for f in files {
            let from = now_ms();
            if places.is_empty() || from >= until || lost >= LOST_MS {
                break;
            }
            let at = places.iter().map(|dir| dir.join(name_of(&f.path))).find(|at| self.holds(t, at, f, until));
            let took = now_ms() - from;
            lost += if at.is_none() { took } else { -took };
            match at {
                Some(at) if at.starts_with(&own) => drop(in_place.insert(f.path.clone())),
                Some(at) => found.push((f, at)),
                None => {}
            }
        }
        if found.is_empty() || t.away(|| self.place_for(prefix, &found[0].0.path))?.is_none() {
            return Ok(in_place);
        }
        let mut copied = vec![];
        for some in found.chunks(LINKED_AT_ONCE) {
            // Under the lock that deletion takes, and only what is still declared so
            let (records, hands) = t.both();
            records.together(|r| {
                if !may(r)? {
                    return Ok(());
                }
                let now = self.declared(prefix)?.unwrap_or_default();
                for (f, from) in some.iter().filter(|(f, _)| now.contains(f)) {
                    if hands.shared(from, &own.join(name_of(&f.path)), &f.sha256) {
                        in_place.insert(f.path.clone());
                    } else {
                        copied.push((*f, from.clone()));
                    }
                }
                Ok(())
            })?;
            // Whoever else waits for the service is answered in between
            t.away(|| {});
        }
        t.away(|| disk::flush_names(&own))?;
        for (f, from) in copied {
            if now_ms() >= until {
                break;
            }
            let name = name_of(&f.path);
            let Ok(Some((file, _))) = t.away(|| disk::find(&self.root, from.parent().unwrap_or(&from), &name)) else { continue };
            // Checked as it is written, as a file that is sent is
            if matches!(self.write(t, prefix, &mut Copied { file, at: 0, size: f.size, until }, f, may), Ok(Wrote::Ok)) {
                in_place.insert(f.path.clone());
            }
        }
        Ok(in_place)
    }

    // ---------- declaring, checking and removing ----------

    pub fn remove(&self, prefix: &str, file: &str) -> Tried<()> {
        let dir = self.folder(prefix);
        if !disk::there(&self.root, &dir)? {
            return Ok(());
        }
        match fs::remove_file(dir.join(name_of(file))).map_err(Trouble::from) {
            Err(err) if !err.gone() => return Err(err),
            _ => self.emptied(&dir),
        }
        Ok(())
    }
    pub fn declare(&self, t: &mut Turn, prefix: &str, files: &[Declared], may: May) -> Tried<()> {
        let dir = self.manifest(prefix);
        let one = |f: &Declared| format!("{{\"path\":{},\"size\":{},\"sha256\":\"{}\"}}", quoted(&f.path), f.size, f.sha256);
        let text = format!("[{}]", files.iter().map(one).collect::<Vec<_>>().join(","));
        let at = self.fresh()?;
        t.away(|| -> Tried<()> {
            disk::there(&self.root, &dir)?;
            disk::make_version_folders(&dir)?;
            if !disk::there(&self.root, &dir)? {
                return Err(Trouble::new("Error"));
            }
            let file = New::make(&at)?;
            let wrote = file.write_at(text.as_bytes(), 0);
            file.close(true).and(wrote).inspect_err(|_| drop(fs::remove_file(&at)))
        })?;
        if self.settle(t, &at, &dir.join("files.json"), may)? { Ok(()) } else { Err(Trouble::new("Error")) }
    }
    /// What is stored under a version, by the name each file is kept under, with its size.
    pub fn stored(&self, prefix: &str) -> Tried<Map<String, u64>> {
        let dir = self.folder(prefix);
        if !disk::there(&self.root, &dir)? {
            return Ok(Map::default());
        }
        let sized = |(name, _): (String, bool)| disk::is_file(&dir.join(&name)).ok()?.map(|i| (name, i.size));
        Ok(disk::names_in(&dir)?.into_iter().filter_map(sized).collect())
    }
    /// The SHA-256 of a stored file as it is on disk now, by the name it is kept under. A file this service checked as it arrived, and that is as it was then, is not read again.
    pub fn checksum(&self, t: &mut Turn, prefix: &str, name: &str) -> Tried<Option<String>> {
        let dir = self.folder(prefix);
        let info = t.away(|| Ok::<_, Trouble>(if disk::there(&self.root, &dir)? { disk::is_file(&dir.join(name)).ok().flatten() } else { None }))?;
        if let Some(known) = info.and_then(|i| t.hands.remembered(&i)) {
            return Ok(Some(known.sha256.clone()));
        }
        t.away(|| self.open_name(prefix, name)?.map_or(Ok(None), |o| o.checksum(|_| false)))
    }
    /// Removes every file stored under a version but the ones kept under these names, and says how many it removed.
    pub fn only(&self, t: &mut Turn, prefix: &str, names: &Set<String>) -> Tried<usize> {
        let mut removed = 0;
        for name in t.away(|| self.stored(prefix))?.into_keys().filter(|n| !names.contains(n)) {
            // Another declaration can replace ours while the folder is being read. Its newly
            // declared files must survive this cleaning up, including in another service
            t.records.together(|_| {
                let declared = self.declared(prefix)?;
                if declared.is_some_and(|now| !now.iter().any(|f| name_of(&f.path) == name)) {
                    match fs::remove_file(self.folder(prefix).join(&name)).map_err(Trouble::from) {
                        Err(err) if !err.gone() => return Err(err),
                        done => removed += done.is_ok() as usize,
                    }
                }
                Ok(())
            })?;
        }
        Ok(removed)
    }
    fn let_go_under(&self, t: &mut Turn, prefix: &str) {
        let under: Vec<String> = t.hands.parts.keys().filter(|k| k.starts_with(prefix)).cloned().collect();
        let going: Vec<Arriving> = under.iter().filter_map(|k| t.hands.parts.remove(k)).collect();
        t.away(|| going.into_iter().for_each(discard));
    }
    /// Removes every file under a folder, and each folder it empties, until `left` runs out. Answers whether the folder is gone.
    fn empty(&self, t: &mut Turn, dir: &Path, left: &mut u64) -> Tried<bool> {
        let entries = t.away(|| if disk::there(&self.root, dir)? { disk::names_in(dir).map(Some) } else { Ok(None) })?;
        let Some(entries) = entries else { return Ok(true) };
        for (name, folder) in entries {
            let full = dir.join(name);
            if folder {
                if !self.empty(t, &full, left)? {
                    return Ok(false);
                }
                continue;
            }
            // A file, or a link, which is removed as the link it is: what it points to is not touched
            if *left == 0 {
                return Ok(false);
            }
            match t.hands.unlinked(&full) {
                Err(err) if !err.gone() => return Err(err),
                _ => *left -= 1,
            }
            // Whoever else waits for the service is answered in between: a version may have hundreds of files
            t.away(|| {});
        }
        // An upload that is arriving at this moment may have put a file back: then the folder stays,
        // with that file in it, and there is more to remove. A folder that cannot be removed for any
        // other reason is the disk's trouble: said to be more to remove, it would be asked for again
        // at once, and without end, with nothing ever removed.
        match t.away(|| fs::remove_dir(dir).map_err(Trouble::from)) {
            Err(err) if err.is(&["ENOTEMPTY", "EEXIST"]) => Ok(false),
            Err(err) if !err.gone() => Err(err),
            _ => Ok(true),
        }
    }
    /// Removes what was declared under a prefix and then what was stored, at most `most` files of them. Answers how many went, and whether any are left.
    pub fn clear(&self, t: &mut Turn, prefix: &str, most: u64) -> Tried<(u64, bool)> {
        // What was arriving in parts under it goes first, and is not put in place
        self.let_go_under(t, prefix);
        let mut left = most;
        // What was declared goes first: from that moment no upload under the prefix is accepted, and one that is arriving now removes what it wrote
        let declared_gone = self.empty(t, &self.manifest(prefix), &mut left)?;
        // A file begun in parts while what was declared was going took its place in the list after the first look, and goes now
        self.let_go_under(t, prefix);
        let all = declared_gone && self.empty(t, &self.folder(prefix), &mut left)?;
        Ok((most - left, !all))
    }
    /// Lets go of the folder: what was still arriving here is cleared away.
    pub fn let_go(&self, t: &mut Turn) {
        self.let_go_under(t, "");
        let _ = fs::remove_dir_all(&self.arriving);
    }
}

/// Where a file's bytes come from: whoever sends it, or an earlier version's file.
pub trait Source {
    fn piece(&mut self) -> Option<Result<Vec<u8>, ()>>;
}
impl Source for BodyIn<'_> {
    fn piece(&mut self) -> Option<Result<Vec<u8>, ()>> {
        self.next().map(|p| p.map_err(|_| ()))
    }
}
/// What arrives, until what it is for is let go of.
struct Until<'a, 'b>(&'a mut BodyIn<'b>, &'a AtomicBool);
impl Source for Until<'_, '_> {
    fn piece(&mut self) -> Option<Result<Vec<u8>, ()>> {
        let piece = self.0.piece();
        if self.1.load(Ordering::SeqCst) { Some(Err(())) } else { piece }
    }
}
struct Copied {
    file: File,
    at: u64,
    size: u64,
    until: i64,
}
impl Source for Copied {
    fn piece(&mut self) -> Option<Result<Vec<u8>, ()>> {
        (self.at < self.size).then(|| {
            if now_ms() >= self.until {
                return Err(());
            }
            let piece = piece_at(&self.file, self.at, (self.size - self.at).min(PIECE as u64)).map_err(|_| ())?;
            self.at += piece.len() as u64;
            Ok(piece)
        })
    }
}
/// Closes and removes what had arrived of a file that is out of the list of those arriving.
fn discard(p: Arriving) {
    p.over.store(true, Ordering::SeqCst);
    drop(p.file);
    let _ = fs::remove_file(p.at);
}
/// The SHA-256 of what a file holds, read from it now: nothing where it is no file, where it
/// changed meanwhile, or where it cannot be read to its end by `until`, which is told from how
/// fast it goes, long before.
fn read_back(path: &Path, until: i64) -> Option<(String, Info)> {
    let file = disk::open_to_read(path).ok()??;
    let info = disk::look_open(&file).ok().filter(|i| i.is_file)?;
    let began = now_ms();
    let slow = |at: u64| {
        let (now, size) = (now_ms(), info.size as f64);
        let took = (now - began) as f64;
        now >= until || took > 250.0 && (at == 0 || took / at as f64 * (size - at as f64) > (until - now) as f64)
    };
    let opened = Opened { file, size: info.size, etag: String::new(), whole: None };
    let sha256 = opened.checksum(slow).ok()??;
    let after = disk::look_open(&opened.file).ok()?;
    (after == info).then_some((sha256, after))
}
