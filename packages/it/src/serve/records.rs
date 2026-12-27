//! What the content service remembers between requests: which tickets have been spent, each
//! display's sign-out number, and what was lately deleted.
//!
//! It is one file, `records`, of lines that are only ever added: each a list in JSON that begins
//! with what it notes. Every change is on the disk before it is answered, so a ticket that was
//! spent stays spent across a restart, a sign-out holds across one, and what was deleted stays
//! deleted. What is remembered in memory comes from reading those lines and from nowhere else, so
//! another service with the same folder open learns of them as it looks. Whoever changes anything
//! has the lock of the file beside it meanwhile. Nothing is kept for ever: each is remembered for as
//! long as something it must refuse could still be good, and the rest is left out where the file is
//! written anew.

use super::small::{Tried, Trouble, holds, now_s, stops};
use crate::js::{self, Value, text};
use crate::maps::Map;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

/// For how long a deletion is remembered: longer than any grant or message from before it is good.
const DELETED_S: i64 = 60 * 60;
/// How long after its expiry a spent ticket is still remembered, and how often the ones past that are let go of.
const KEPT_AFTER_S: i64 = 300;
const SWEEP_EVERY_S: i64 = 120;
/// For how long the database is kept in which a release before kept its records: nothing in it is good for longer.
const EARLIER_S: i64 = 24 * 60 * 60;

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Spent {
    Ok,
    Already,
    Expired,
}

pub struct Records {
    at: PathBuf,
    file: File,
    lock: File,
    /// How far the file has been read.
    read: u64,
    /// Lines that are to be added once whatever is being done has ended well.
    adding: Vec<u8>,
    within: bool,
    closed: bool,
    /// What was signed before this moment is refused: these records began after others, which a release before kept in a database.
    pub since: i64,
    spent: Map<String, i64>,
    signed_out: Map<(String, String), (i64, i64)>,
    deleted: Map<String, i64>,
    /// How many seconds a ticket made before a sign-out, or the showing such a ticket opened, could still be good for after it.
    older_good_for: i64,
    swept: i64,
}

impl Records {
    pub fn open(folder: &Path, older_good_for: i64) -> Tried<Records> {
        crate::sys::private_folder(folder)?;
        let at = folder.join("records");
        let open = |at: &Path| crate::sys::no_link(File::options().read(true).append(true).create(true)).open(at);
        let mut records = Records {
            file: open(&at)?,
            lock: open(&folder.join("records.lock"))?,
            at,
            read: 0,
            adding: Vec::new(),
            within: false,
            closed: false,
            since: 0,
            spent: Map::default(),
            signed_out: Map::default(),
            deleted: Map::default(),
            older_good_for,
            swept: now_s(),
        };
        let earlier = folder.join("content.sqlite");
        records.together(|r| {
            if r.read == 0 && earlier.exists() {
                r.add(&[text("since"), number(now_s())]);
            }
            Ok(())
        })?;
        if records.since < now_s() - EARLIER_S {
            for end in ["", "-wal", "-shm"] {
                let _ = std::fs::remove_file(folder.join(format!("content.sqlite{end}")));
            }
        }
        records.let_go()?;
        Ok(records)
    }
    /// Has what is remembered no longer off the disk too. Where the file cannot be written anew just now, it goes on being added to.
    fn let_go(&mut self) -> Tried<()> {
        self.anew().or_else(|_| self.again())
    }
    /// Writes the file anew with only what is still remembered, where that makes it shorter: by that another service that has it open sees that it is another file, and reads it from its start.
    fn anew(&mut self) -> Tried<()> {
        self.lock.lock()?;
        let done = (|| -> Tried<()> {
            self.look()?;
            self.sweep();
            let mut lines = vec![vec![text("since"), number(self.since)]];
            lines.extend(self.spent.iter().map(|(jti, exp)| vec![text("spent"), text(jti), number(*exp)]));
            lines.extend(
                self.signed_out.iter().map(|((person, display), (epoch, at))| vec![text("out"), text(person), text(display), number(*epoch), number(*at)]),
            );
            lines.extend(self.deleted.iter().map(|(prefix, at)| vec![text("deleted"), text(prefix), number(*at)]));
            let all: Vec<u8> = lines.into_iter().flat_map(|l| [Value::List(l).json(), b"\n".to_vec()].concat()).collect();
            if all.len() as u64 >= self.read {
                return Ok(());
            }
            Ok(crate::files::put(&self.at, &all)?)
        })();
        let _ = self.lock.unlock();
        done?;
        self.again()
    }
    /// Reads the file from its start.
    fn again(&mut self) -> Tried<()> {
        self.file = crate::sys::no_link(File::options().read(true).append(true).create(true)).open(&self.at)?;
        self.read = 0;
        self.spent.clear();
        self.signed_out.clear();
        self.deleted.clear();
        self.look()
    }
    /// Takes in what was added since the last look, by this service or another. Nothing is answered from records that have been closed: not knowing must refuse.
    fn look(&mut self) -> Tried<()> {
        if self.closed {
            return Err(Trouble::new("RECORDS_CLOSED"));
        }
        let long = std::fs::metadata(&self.at)?.len();
        if long < self.read {
            return self.again();
        }
        if long == self.read {
            return Ok(());
        }
        let mut fresh = Vec::new();
        self.file.seek(SeekFrom::Start(self.read))?;
        self.file.read_to_end(&mut fresh)?;
        // What has no end yet is still being written, or never will be
        let whole = fresh.iter().rposition(|b| *b == b'\n').map_or(0, |at| at + 1);
        self.read += whole as u64;
        fresh[..whole].split(|b| *b == b'\n').for_each(|line| self.take_in(line));
        Ok(())
    }
    /// One line. What is none, as one that a loss of power cut short, notes nothing.
    fn take_in(&mut self, line: &[u8]) {
        let Ok(Value::List(l)) = js::sent(line) else { return };
        let t = |i: usize| l.get(i).and_then(Value::str).map(str::to_string);
        let n = |i: usize| l.get(i).and_then(Value::number).map(|n| n as i64);
        match (t(0).as_deref(), t(1), t(2)) {
            (Some("since"), ..) => self.since = n(1).unwrap_or(0),
            (Some("spent"), Some(jti), _) => drop(n(2).map(|exp| self.spent.insert(jti, exp))),
            (Some("out"), Some(person), Some(display)) => drop(n(3).zip(n(4)).map(|kept| self.signed_out.insert((person, display), kept))),
            (Some("deleted"), Some(prefix), _) => drop(n(2).map(|at| self.deleted.insert(prefix, at))),
            _ => {}
        }
    }
    fn add(&mut self, line: &[Value]) {
        self.adding.extend(Value::List(line.to_vec()).json());
        self.adding.push(b'\n');
    }
    /// Does several of these as one: all of them happen, or none does. No other service changes the records meanwhile, and nothing else of this one runs.
    pub fn together<T>(&mut self, work: impl FnOnce(&mut Records) -> Tried<T>) -> Tried<T> {
        // One inside another is part of the one around it
        if self.within {
            return work(self);
        }
        self.lock.lock()?;
        self.within = true;
        self.adding.clear();
        let sweeps = now_s() - self.swept >= SWEEP_EVERY_S;
        if sweeps {
            self.sweep();
        }
        let done = self.look().and_then(|_| work(self)).and_then(|done| self.write_down().map(|_| done));
        self.within = false;
        let _ = self.lock.unlock();
        if sweeps {
            let _ = self.let_go();
        }
        done
    }
    fn write_down(&mut self) -> Tried<()> {
        if self.adding.is_empty() {
            return Ok(());
        }
        // What was cut short before is ended first, so that it spoils nothing of this
        let mut lines = std::mem::take(&mut self.adding);
        if std::fs::metadata(&self.at)?.len() > self.read {
            lines.insert(0, b'\n');
        }
        self.file.write_all(&lines)?;
        if stops!("what is remembered is on the disk before it is answered", true) {
            self.file.sync_data()?;
            #[cfg(test)]
            SYNCED.with(|n| n.set(n.get() + 1));
        }
        self.look()
    }
    fn sweep(&mut self) {
        let now = now_s();
        let (older, gone) = (self.remembered(), now - DELETED_S);
        self.spent.retain(|_, exp| *exp >= now - KEPT_AFTER_S);
        self.signed_out.retain(|_, (_, at)| *at > older);
        self.deleted.retain(|_, at| *at > gone);
        self.swept = now;
    }
    /// A sign-out from before this moment is remembered no more.
    fn remembered(&self) -> i64 {
        now_s() - self.older_good_for - KEPT_AFTER_S
    }

    /// Spends a ticket: of several attempts exactly one is the first.
    pub fn spend(&mut self, jti: &str, exp: f64) -> Tried<Spent> {
        self.together(|r| {
            // Expiry is judged here, at the moment of spending. Judged earlier, a request that stalled
            // after the check could spend a ticket whose record had already been let go of.
            if !holds!("a ticket's time is judged as it is spent", exp > now_s() as f64) {
                return Ok(Spent::Expired);
            }
            if stops!("a ticket opens once", r.spent.contains_key(jti)) {
                return Ok(Spent::Already);
            }
            r.add(&[text("spent"), text(jti), number(exp as i64)]);
            Ok(Spent::Ok)
        })
    }
    /// A display's sign-out number: showings and tickets from before it are refused. If it cannot be read, the request fails: not knowing must refuse.
    pub fn signed_out(&mut self, person: &str, display: &str) -> Tried<i64> {
        self.look()?;
        let older = self.remembered();
        Ok(self.signed_out.get(&(person.into(), display.into())).filter(|(_, at)| *at > older).map_or(0, |(epoch, _)| *epoch))
    }
    /// Raises a display's sign-out number, which never goes down while it is remembered, and answers what it is now.
    pub fn raise(&mut self, person: &str, display: &str, epoch: i64) -> Tried<i64> {
        self.together(|r| {
            let known = r.signed_out(person, display)?;
            if !holds!("a sign-out number never goes down", epoch > known) {
                return Ok(known);
            }
            r.add(&[text("out"), text(person), text(display), number(epoch), number(now_s())]);
            Ok(epoch)
        })
    }
    /// Notes that everything under a prefix was deleted: a person's pages, a page's versions, or one version.
    pub fn delete(&mut self, prefix: &str) -> Tried<()> {
        self.together(|r| {
            r.add(&[text("deleted"), text(prefix), number(now_s())]);
            Ok(())
        })
    }
    /// Whether a version, its page or its person was lately deleted.
    pub fn was_deleted(&mut self, version: &str) -> Tried<bool> {
        self.look()?;
        let gone = now_s() - DELETED_S;
        // u/<person>/<page>/<version>/, and the two it is under
        let parts: Vec<&str> = version.split('/').collect();
        Ok((1..=3).any(|n| self.deleted.get(&format!("{}/", parts[..parts.len().min(n + 1)].join("/"))).is_some_and(|at| *at > gone)))
    }
    pub fn close(&mut self) {
        self.closed = true;
    }
    /// How much of each kind is remembered.
    #[cfg(feature = "lab")]
    pub fn noted(&self) -> [(&'static str, usize); 3] {
        [("signed_out", self.signed_out.len()), ("spent", self.spent.len()), ("deleted", self.deleted.len())]
    }
}
fn number(n: i64) -> Value {
    Value::Number(n as f64)
}

#[cfg(test)]
thread_local! {
    /// How often what was noted was put on the disk by this thread.
    static SYNCED: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn what_is_remembered_is_on_the_disk_before_it_is_answered() {
        let at = folder("synced");
        let mut one = Records::open(&at, 100).unwrap();
        let soon = now_s() as f64 + 60.0;
        let mut each = |what: &str, note: &mut dyn FnMut(&mut Records)| {
            let before = SYNCED.with(|n| n.get());
            note(&mut one);
            assert_eq!((what, SYNCED.with(|n| n.get())), (what, before + 1));
        };
        each("a ticket", &mut |r| assert_eq!(r.spend("a", soon), Ok(Spent::Ok)));
        each("a sign-out", &mut |r| assert_eq!(r.raise("p", "d", 3), Ok(3)));
        each("a deletion", &mut |r| r.delete("u/p/x/").unwrap());
        let _ = std::fs::remove_dir_all(&at);
    }
    fn folder(name: &str) -> PathBuf {
        let at = std::env::temp_dir().join(format!("it-records-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&at);
        at
    }
    #[test]
    fn what_was_noted_is_known_to_another_service_and_after_a_restart() {
        let at = folder("two");
        let (mut one, mut two) = (Records::open(&at, 100).unwrap(), Records::open(&at, 100).unwrap());
        let soon = now_s() as f64 + 60.0;
        assert_eq!((one.spend("a", soon), two.spend("a", soon), two.spend("b", soon)), (Ok(Spent::Ok), Ok(Spent::Already), Ok(Spent::Ok)));
        assert_eq!((one.raise("p", "d", 3), two.raise("p", "d", 2), two.signed_out("p", "d")), (Ok(3), Ok(3), Ok(3)));
        two.delete("u/p/x/").unwrap();
        assert_eq!((one.was_deleted("u/p/x/4/"), one.was_deleted("u/p/y/4/")), (Ok(true), Ok(false)));
        let mut later = Records::open(&at, 100).unwrap();
        assert_eq!((later.spend("a", soon), later.signed_out("p", "d"), later.was_deleted("u/p/x/4/")), (Ok(Spent::Already), Ok(3), Ok(true)));
        // As they are once they have run out
        for i in 0..20 {
            one.together(|r| {
                r.add(&[text("spent"), text(format!("old-{i}")), number(1)]);
                Ok(())
            })
            .unwrap();
        }
        one.anew().unwrap();
        assert!(one.read < 300);
        assert_eq!((two.spend("b", soon), two.spend("c", soon), one.spend("c", soon)), (Ok(Spent::Already), Ok(Spent::Ok), Ok(Spent::Already)));
        let _ = std::fs::remove_dir_all(&at);
    }
    #[test]
    fn what_is_remembered_no_longer_is_on_the_disk_no_longer() {
        let at = folder("gone");
        let file = || std::fs::read_to_string(at.join("records")).unwrap();
        std::fs::create_dir_all(&at).unwrap();
        std::fs::write(at.join("content.sqlite"), "of a release before").unwrap();
        let mut one = Records::open(&at, 100).unwrap();
        assert!(one.since > 0 && at.join("content.sqlite").exists());
        // As one that was deleted more than an hour ago
        let deleted = |r: &mut Records| {
            r.together(|r| {
                r.add(&[text("deleted"), text("u/a person/"), number(1)]);
                Ok(())
            })
        };
        deleted(&mut one).unwrap();
        assert!(file().contains("a person"));
        // While it runs, now and then
        one.swept = 0;
        deleted(&mut one).unwrap();
        assert!(!file().contains("a person"));
        // And as it starts
        deleted(&mut one).unwrap();
        assert!(file().contains("a person"));
        std::fs::write(at.join("records"), file().replace(&one.since.to_string(), "5")).unwrap();
        let soon = now_s() as f64 + 60.0;
        assert_eq!(Records::open(&at, 100).unwrap().spend("a", soon), Ok(Spent::Ok));
        assert!(!file().contains("a person") && !at.join("content.sqlite").exists());
        let _ = std::fs::remove_dir_all(&at);
    }
    #[test]
    fn a_line_that_was_cut_short_spoils_nothing_after_it() {
        let at = folder("cut");
        let soon = now_s() as f64 + 60.0;
        Records::open(&at, 100).unwrap().spend("a", soon).unwrap();
        std::fs::OpenOptions::new().append(true).open(at.join("records")).unwrap().write_all(b"[\"spent\",\"b\"").unwrap();
        let mut records = Records::open(&at, 100).unwrap();
        assert_eq!((records.spend("a", soon), records.spend("c", soon)), (Ok(Spent::Already), Ok(Spent::Ok)));
        assert_eq!(Records::open(&at, 100).unwrap().spend("c", soon), Ok(Spent::Already));
        let _ = std::fs::remove_dir_all(&at);
    }
    #[test]
    fn what_fails_part_of_the_way_notes_nothing() {
        let at = folder("none");
        let mut records = Records::open(&at, 100).unwrap();
        let failed: Tried<()> = records.together(|r| {
            r.raise("p", "d", 9)?;
            Err(Trouble::new("no"))
        });
        assert_eq!((failed, records.signed_out("p", "d")), (Err(Trouble::new("no")), Ok(0)));
        let _ = std::fs::remove_dir_all(&at);
    }
}
