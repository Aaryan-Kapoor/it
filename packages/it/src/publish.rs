//! `it create` and `it update`: a page is read from the disk, declared, uploaded and finished.
//!
//! A publication has an identity, which is written down before It is asked for anything. Where an
//! answer is lost, the same command run again goes on with it by that record.

use crate::actions::known_as;
use crate::args::{json, need};
use crate::arrives::{self, About};
use crate::call::{Kind, call, door};
use crate::carried::{FILE_MOST, FILES_MOST, PART, PATH_MOST, REQUEST_MOST, VERSION_MOST};
use crate::commands::{Run, ago, app_name, file_text, slug as is_slug};
use crate::connector::hex;
use crate::files::{self, alone, with};
use crate::home::Home;
use crate::http::{self, Fault};
use crate::js::{self, Making, Text, Value, object, text};
use crate::notes::{self, Claimed};
use crate::pages::{self, What, Where, through};
use crate::place::{Address, Place};
use crate::problem::{self, Problem, Tried};
use crate::session::{self, Asking};
use crate::{sys, table, token, usage};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::mpsc::channel;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How much of a page's files is held in memory from when it is read until it is sent: the largest
/// one that is, and all together. Any other is read from the disk again as it is sent.
const HELD: u64 = 8 * 1024 * 1024;
const HELD_ALL: u64 = 100 * 1024 * 1024;
/// How long a publication may take, with every trying again, and how long its record is gone by.
const BUDGET: Duration = Duration::from_secs(30 * 60);
const RECORD_MS: f64 = 30.0 * 86_400_000.0;

fn invalid(message: String, hint: Option<&str>) -> Problem {
    Problem::new(message, "invalid", hint)
}
fn is(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::str).map(str::to_string)
}

// ---------- the files of a page ----------

/// One file of a page.
pub struct One {
    /// Where it is in the page, with `/` between the folders.
    path: String,
    pub size: u64,
    pub sha256: String,
    /// Whether it is markup or a script that calls It to send something back.
    sends: bool,
    data: Data,
}
enum Data {
    Held(Vec<u8>),
    /// Where it is read again from, and which file that was.
    Disk(PathBuf, sys::Identity),
}
fn sends(path: &str, data: &[u8]) -> bool {
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let path = path.to_ascii_lowercase();
    let calls = |(i, w): (usize, &[u8])| {
        w == b"It.action" && !(i > 0 && word(data[i - 1])) && {
            let rest = &data[i + 9..];
            String::from_utf8_lossy(&rest[..rest.len().min(4096)]).trim_start_matches(js::space).starts_with('(')
        }
    };
    [".html", ".htm", ".js", ".mjs"].iter().any(|end| path.ends_with(end)) && data.len() <= 2_000_000 && data.windows(9).enumerate().any(calls)
}
/// What is said of a file that is not there, or that the system does not let this command read.
pub fn no_such(file: &str, e: &std::io::Error) -> Problem {
    match e.kind() {
        // A name that Windows lets no file have is one that no file has
        std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidFilename => invalid(format!("No such file: {file}"), None),
        // What it says of being asked how large `NUL` or `CON` is
        _ if cfg!(windows) && matches!(e.raw_os_error(), Some(1 | 87)) => invalid(format!("{file} is not an ordinary file."), None),
        _ => Problem::error(format!("{file} could not be read: {e}")),
    }
}
/// How large a file is that a command was told to publish.
pub fn found(file: &str) -> Tried<u64> {
    std::fs::metadata(file).ok().filter(|m| m.is_file()).map(|m| m.len()).ok_or_else(|| invalid(format!("No such file: {file}"), None))
}
/// A size in words.
pub fn size_said(bytes: f64) -> String {
    let (unit, name) = match bytes {
        b if b >= 1_073_741_824.0 => (1_073_741_824.0, "GB"),
        b if b >= 1_048_576.0 => (1_048_576.0, "MB"),
        _ => (1024.0, "KB"),
    };
    let said = format!("{:.1}", bytes / unit);
    format!("{} {name}", said.strip_suffix(".0").unwrap_or(&said))
}
impl One {
    pub fn held(path: String, data: Vec<u8>) -> One {
        One { size: data.len() as u64, sha256: hex(&Sha256::digest(&data)), sends: sends(&path, &data), data: Data::Held(data), path }
    }
    /// Reads a file through no link and without waiting for a pipe's other end: a link could point
    /// at any file on the machine, and what is published is shown in a browser. `real` is where it
    /// has to be by the system's own word for what was opened, where it was found in a folder.
    pub fn read(file: &Path, path: String, real: Option<&Path>) -> Tried<One> {
        // Measured in bytes: a path in another alphabet is several a character
        if path.len() > PATH_MOST || path.contains('\\') || path.contains('\0') {
            return Err(invalid(format!("Not a usable file path: {path}"), None));
        }
        let mut opened =
            sys::no_link(std::fs::File::options().read(true)).open(file).map_err(|_| invalid(format!("{path} could not be read, or is a link."), None))?;
        let m = opened.metadata().map_err(|e| no_such(&path, &e))?;
        if m.file_type().is_symlink() {
            return Err(invalid(format!("{path} could not be read, or is a link."), None));
        }
        if !m.is_file() {
            return Err(invalid(format!("{path} is not an ordinary file."), None));
        }
        if real.is_some_and(|real| sys::whereabouts(&opened).as_deref() != Some(real)) {
            return Err(invalid(format!("{path} is outside the folder being published."), None));
        }
        // Read no further than a file may be large, however it grows meanwhile, with its checksum made as it is read
        let (mut hash, mut held, mut size, mut piece) = (Sha256::new(), Vec::new(), 0u64, vec![0; 1 << 20]);
        loop {
            let n = opened.read(&mut piece).map_err(|e| no_such(&path, &e))?;
            if n == 0 {
                break;
            }
            size += n as u64;
            if size > FILE_MOST {
                return Err(Problem::new(format!("{path} is larger than {}.", size_said(FILE_MOST as f64)), "limit", None));
            }
            hash.update(&piece[..n]);
            if size <= HELD { held.extend_from_slice(&piece[..n]) } else { held.clear() }
        }
        let sends = size <= HELD && sends(&path, &held);
        let sha256 = hex(&hash.finalize());
        let data = if size <= HELD {
            Data::Held(held)
        } else {
            let whole = std::path::absolute(file).map_err(|e| no_such(&path, &e))?;
            Data::Disk(whole, sys::identity(&opened).map_err(|e| no_such(&path, &e))?)
        };
        Ok(One { path, size, sha256, sends, data })
    }
    /// A part of the file, as it is sent. One read from the disk again has to be the very file it was, as large as it was.
    fn part(&self, from: u64, long: u64) -> Tried<Vec<u8>> {
        let (path, identity) = match &self.data {
            Data::Held(data) => return Ok(data[from as usize..(from + long) as usize].to_vec()),
            Data::Disk(path, identity) => (path, identity),
        };
        let read = || -> std::io::Result<Option<Vec<u8>>> {
            let mut file = sys::no_link(std::fs::File::options().read(true)).open(path)?;
            if sys::identity(&file)? != *identity || file.metadata()?.len() != self.size {
                return Ok(None);
            }
            file.seek(SeekFrom::Start(from))?;
            let mut data = Vec::new();
            file.take(long).read_to_end(&mut data)?;
            Ok((data.len() as u64 == long).then_some(data))
        };
        read()
            .ok()
            .flatten()
            .ok_or_else(|| invalid(format!("{} changed while it was being published.", self.path), Some("Publish again once nothing is writing to it.")))
    }
}
/// The files of a page, from the one source a command was given.
fn gather(r: &Run, piped: impl FnOnce() -> Tried<Option<Text>>) -> Tried<Vec<One>> {
    let a = &r.args;
    let given: Vec<String> = ["file", "dir", "html"].iter().filter(|n| a.text(n).is_some()).map(|n| format!("--{n}")).collect();
    if let [most @ .., last] = given.as_slice()
        && !most.is_empty()
    {
        return Err(invalid(
            format!("A page is published from one source, and this command was given {} and {last}.", most.join(", ")),
            Some("Give one of --file, --dir and --html, or pipe HTML in with none of them."),
        ));
    }
    let set = |name| a.text(name).filter(|v| !v.is_empty());
    let html = match (a.text("html"), set("file"), set("dir")) {
        (Some(html), _, _) => Some(html.as_bytes().to_vec()),
        (_, None, None) => piped()?,
        _ => None,
    };
    let index = || "index.html".to_string();
    if let Some(html) = html {
        return Ok(vec![One::held(index(), html)]);
    }
    if let Some(dir) = set("dir") {
        // The folder named may itself be a link, which is the person's own choice: everything in it has to be in the one it leads to
        let root = std::fs::canonicalize(dir).ok().filter(|r| r.is_dir()).ok_or_else(|| invalid(format!("No such folder: {dir}"), None))?;
        let mut files = Vec::new();
        walk(&root, "", &mut files)?;
        if !files.iter().any(|f| f.path == "index.html") {
            return Err(invalid("The folder needs an index.html.".into(), None));
        }
        return Ok(files);
    }
    let file = set("file").ok_or_else(|| invalid("Nothing to publish.".into(), Some("Pass --file, --dir, --html, or pipe HTML in.")))?;
    found(file)?;
    One::read(Path::new(file), index(), None).map(|one| vec![one])
}
/// Goes down into a folder. `folder` is where it really is, and each file that is opened has to be
/// in it by the system's own word, so that nothing done to the names on the way while this runs,
/// a folder swapped for a link to somewhere else, has anything read that is outside.
fn walk(folder: &Path, under: &str, files: &mut Vec<One>) -> Tried<()> {
    let named = |name: &str| if under.is_empty() { name.to_string() } else { format!("{under}/{name}") };
    let listed =
        std::fs::read_dir(folder).and_then(|all| all.map(|e| Ok(e?.file_name().to_string_lossy().into_owned())).collect::<std::io::Result<Vec<String>>>());
    let mut names = listed.map_err(|e| no_such(if under.is_empty() { "The folder" } else { under }, &e))?;
    // As JavaScript sorts text: by the units of UTF-16
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    for name in names {
        if matches!(name.as_str(), ".git" | "node_modules" | ".DS_Store") {
            continue;
        }
        let (at, path) = (folder.join(&name), named(&name));
        let m = std::fs::symlink_metadata(&at).map_err(|e| no_such(&path, &e))?;
        if m.file_type().is_symlink() {
            return Err(invalid(format!("{path} is a link, and links are not published. Copy the file in, or remove the link."), None));
        } else if m.is_dir() {
            walk(&at, &path, files)?;
        } else if m.is_file() {
            let mut one = One::read(&at, path, Some(&at))?;
            // Once so much is held, what comes after is read from the disk again
            let held: u64 = files.iter().filter(|f| matches!(f.data, Data::Held(_))).map(|f| f.size).sum();
            if held + one.size > HELD_ALL && matches!(one.data, Data::Held(_)) {
                let opened = std::fs::File::open(&at).map_err(|e| no_such(&one.path, &e))?;
                one.data = Data::Disk(at.clone(), sys::identity(&opened).map_err(|e| no_such(&one.path, &e))?);
            }
            files.push(one);
        }
        if files.len() > FILES_MOST {
            return Err(Problem::new(format!("A page has at most {FILES_MOST} files."), "limit", None));
        }
        if files.iter().map(|f| f.size).sum::<u64>() > VERSION_MOST {
            return Err(Problem::new(format!("A page is at most {}.", size_said(VERSION_MOST as f64)), "limit", None));
        }
    }
    Ok(())
}

// ---------- sending them ----------

/// How many files are on their way at once: four, of any size. From a machine that joined an It on
/// another computer each file waits for two round trips, however small it is, so there more of them
/// go together, as long as all that is on its way is no more than `SMALL`. That much passes within the
/// minute each file is given at the least, on the slowest line that time is counted for (see `send`).
const AT_ONCE: usize = 4;
const AT_ONCE_FAR: usize = 16;
const SMALL: u64 = 1 << 20;
/// The files still to be sent, and how many are on their way, with how many bytes.
#[derive(Default)]
struct Line {
    left: VecDeque<Arc<One>>,
    files: usize,
    bytes: u64,
}
impl Line {
    /// The next file, where it may go beside those that are on their way.
    fn next(&mut self) -> Option<Arc<One>> {
        let size = self.left.front()?.size;
        if self.files >= AT_ONCE && self.bytes + size > SMALL {
            return None;
        }
        (self.files, self.bytes) = (self.files + 1, self.bytes + size);
        self.left.pop_front()
    }
    fn done(&mut self, size: u64) {
        (self.files, self.bytes) = (self.files - 1, self.bytes - size);
    }
}
/// Sends the files of an upload It has given a grant for. What is said is what went wrong first, at
/// once: no other is begun then, and those under way are cut off as this program goes on to its end.
pub fn upload(home: &Home, upload: &Value, files: &[Arc<One>]) -> Tried<()> {
    let (url, grant) = (is(upload, "url").unwrap_or_default(), is(upload, "grant").unwrap_or_default());
    if grant.is_empty() {
        return Ok(());
    }
    // They go to the door, at the address this machine reaches it by
    let (place, until) = (Place::find(home)?, Instant::now() + BUDGET);
    let (to, mut left) = (place.through(&url), files.to_vec());
    let most = if place.own { AT_ONCE } else { AT_ONCE_FAR };
    if !place.own {
        // The small ones first, so that as many go together as can, and the large ones after them
        left.sort_by_key(|f| f.size);
    }
    let (line, stopped) = (Arc::new(Mutex::new(Line { left: left.into(), ..Line::default() })), Arc::new(AtomicBool::new(false)));
    let (says, hears) = channel();
    for _ in 0..files.len().min(most) {
        let (to, grant, line, stopped, says) = (to.clone(), grant.clone(), line.clone(), stopped.clone(), says.clone());
        std::thread::spawn(move || {
            let line = || line.lock().unwrap_or_else(|e| e.into_inner());
            let next = || line().next();
            // One that finds nothing that may go beside the others ends, and those that are done take what is left
            while let Some(file) = next().filter(|_| !stopped.load(Relaxed)) {
                let sent = put(&to, &grant, &file, until, &stopped);
                line().done(file.size);
                if says.send(sent).is_err() {
                    return;
                }
            }
        });
    }
    drop(says);
    hears.iter().collect::<Tried<()>>().inspect_err(|_| stopped.store(true, Relaxed))
}
/// Sends one file: whole, where one request carries it, and otherwise in parts, one after another.
/// It says after each where the next is to begin, and that is where it goes on from.
fn put(url: &str, grant: &str, file: &One, until: Instant, stopped: &AtomicBool) -> Tried<()> {
    if file.size <= REQUEST_MOST {
        return send(url, grant, file, None, until, stopped).map(|_| ());
    }
    let (mut from, mut elsewhere) = (0, 0);
    while from < file.size {
        let long = PART.min(file.size - from);
        let next = send(url, grant, file, Some((from, long)), until, stopped)?;
        if next == Some(from + long) || next.is_none() && from + long == file.size {
            elsewhere = 0;
        } else {
            elsewhere += 1;
            if elsewhere > 5 {
                return Err(Problem::error(format!("{} could not be uploaded: its parts were not taken in order.", file.path)));
            }
        }
        from = next.unwrap_or(from + long);
    }
    Ok(())
}
/// Sends a file, or one part of it, waiting and trying again where It is told to slow down or the connection drops.
fn send(url: &str, grant: &str, file: &One, part: Option<(u64, u64)>, until: Instant, stopped: &AtomicBool) -> Tried<Option<u64>> {
    let (from, long) = part.unwrap_or((0, file.size));
    let (at, path) = Address::of(url);
    let segments: Vec<String> = file.path.split('/').filter_map(|p| js::encode_component(p.as_bytes())).collect();
    let (bearer, length, offset, name) = (format!("Bearer {grant}"), long.to_string(), from.to_string(), at.name());
    let mut headers = vec![
        ("authorization", &*bearer),
        ("connection", "close"),
        ("content-length", &*length),
        ("host", &*name),
        ("x-it-offset", &*offset),
        ("x-it-sha256", &*file.sha256),
    ];
    if part.is_none() {
        headers.retain(|(name, _)| *name != "x-it-offset");
    }
    for attempt in 0.. {
        if Instant::now() >= until || stopped.load(Relaxed) {
            return Err(Problem::new("The publication exceeded its thirty-minute budget.", "timeout", None));
        }
        let request = http::request("PUT", &format!("{path}{}", segments.join("/")), &headers, &file.part(from, long)?);
        // A minute, and longer for a large file on a slow line: never for ever
        let limit = until.min(Instant::now() + http::time_for(long));
        let answer = at.connect(limit).map_err(Fault::from).and_then(|stream| http::exchange(stream, &request, 32 << 20, limit));
        let status = answer.as_ref().map_or(0, |a| a.status);
        let fault = answer.as_ref().err().copied();
        let said = answer.map(http::Answer::text).unwrap_or_default();
        let answered = js::parse(&said).unwrap_or(Value::Null);
        let next = answered.get("next").and_then(Value::number).filter(|n| n.fract() == 0.0 && *n >= 0.0 && *n <= file.size as f64).map(|n| n as u64);
        // Not the part that comes next: It says which does
        if (200..300).contains(&status) || status == 409 && part.is_some() && next.is_some() {
            return Ok(next);
        }
        if (status == 0 || status == 429 || status >= 500 && status != 507) && attempt < 5 {
            files::sleep((1000u32 << attempt).min(15_000) as f64);
            continue;
        }
        let path = &file.path;
        return Err(match (status, fault) {
            (_, Some(fault)) => Problem::new(
                format!(
                    "{path} could not be uploaded, because the service that keeps pages, at {name}, {}.",
                    if fault == Fault::Late { "did not answer in time" } else { "could not be reached" }
                ),
                "offline",
                Some("Check that this machine is online and that the service is running, then publish again."),
            ),
            (507, _) => {
                let free =
                    answered.get("keepFree").and_then(Value::number).map(|n| format!(", and It always leaves {} of it free", size_said(n))).unwrap_or_default();
                Problem::new(
                    format!("{path} could not be uploaded: the disk It keeps its files on has too little room left{free}."),
                    "limit",
                    Some("Make room on that disk, or delete some pages, then publish again."),
                )
            }
            _ => door(&said, &at.said).unwrap_or_else(|| {
                Problem::new(format!("Uploading {path} was refused ({status})."), if status == 429 { "rate_limited" } else { "error" }, None)
            }),
        });
    }
    Ok(None)
}

// ---------- the record of a publication ----------

/// The identity a publication goes by, and since when.
struct Record {
    file: PathBuf,
    operation: String,
    at: f64,
    /// Whether it was there before this command.
    resuming: bool,
}
impl Record {
    fn find(file: PathBuf) -> Tried<Record> {
        let now = usage::now().map_or(0.0, |n| n.as_millis() as f64);
        let mut resuming = file.exists();
        if !resuming {
            let operation = sys::uuid().unwrap_or_default();
            let said = Record::said(&operation, now);
            resuming = !files::make_once(&file, &said.indented(1)).map_err(|e| files::unwritten(&file, e))?;
        }
        let kept = files::small(&file, 4096).and_then(|b| js::parse(&b).ok()).unwrap_or(Value::Null);
        let shaped = |o: &str| o.len() == 36 && o.bytes().all(|c| c == b'-' || matches!(c, b'0'..=b'9' | b'a'..=b'f'));
        let (Some(operation), Some(at)) = (is(&kept, "operation").filter(|o| shaped(o)), kept.get("at").and_then(Value::number)) else {
            return Err(Problem::new(
                format!("The publication record at {} cannot be read.", file.display()),
                "record_unread",
                Some("Keep the record and check the page before removing it and publishing again."),
            ));
        };
        if now - at >= RECORD_MS {
            let hint = format!("Check the page, then remove {} before publishing again.", file.display());
            return Err(Problem::new("The saved publication is too old to reconcile.", "conflict", Some(&hint)));
        }
        Ok(Record { file, operation, at, resuming })
    }
    fn said(operation: &str, at: f64) -> Value {
        object([("operation", text(operation)), ("at", Value::Number(at))])
    }
    /// Takes the record away, now that there is nothing left to go on with.
    fn clear(&self) {
        let kept = files::small(&self.file, 4096).and_then(|b| js::parse(&b).ok());
        if kept.is_some_and(|k| is(&k, "operation").as_deref() == Some(&self.operation)) {
            let _ = std::fs::remove_file(&self.file);
        }
    }
    fn unresolved(&self) -> Problem {
        Problem::new(
            "The publication could not be confirmed.",
            "unavailable",
            Some(&format!(
                "Run the same command again once It answers, and if it fails this way again, check with `it list` whether the page is there before removing {} and publishing again.",
                self.file.display()
            )),
        )
    }
    /// Begins the publication, or goes on with one that was begun before under this identity.
    fn begin(&mut self, home: &Home, request: &Value) -> Tried<Value> {
        let mut recovering = self.resuming;
        for attempt in 0.. {
            let begun = if recovering {
                call(home, Kind::Action, "publish:resume", object([("operation", text(&self.operation))]))
            } else {
                let mut args = Making::new();
                args.all(request);
                args.put("operation", text(&self.operation));
                call(home, Kind::Action, "publish:begin", args.done())
            };
            let problem = match begun {
                Ok(begun) => return Ok(begun),
                Err(problem) => problem,
            };
            let missing = problem.code == "not_found";
            if recovering && missing {
                // Another command can have saved the shared record before its beginning reached It
                if attempt < 2 {
                    files::sleep(250.0);
                    continue;
                }
                // It has no record of this publication: its beginning never reached It. It is begun
                // again under the same identity, with the record written anew first, so that its
                // time is that of the beginning it records
                recovering = false;
                self.at = usage::now().map_or(self.at, |n| n.as_millis() as f64);
                files::write(&self.file, &Record::said(&self.operation, self.at)).map_err(|e| files::unwritten(&self.file, e))?;
                continue;
            }
            if missing || self.resuming && !recovering && problem.code == "conflict" && !problem.settled {
                return Err(self.unresolved());
            }
            if !uncertain(&problem) {
                self.clear();
            }
            return Err(problem);
        }
        Err(self.unresolved())
    }
}
/// Whether a problem leaves open what became of what was asked.
fn uncertain(p: &Problem) -> bool {
    p.is(&["offline", "timeout", "unavailable", "error", "rate_limited"])
}

/// What is published.
struct Input {
    slug: Option<String>,
    title: Text,
    state: Option<Text>,
    files: Vec<Arc<One>>,
    /// This conversation makes a page of its own: where the id is another conversation's page, nothing is published.
    own: bool,
    take: bool,
    /// The conversation a page is taken from, where it is this one under an id it had before.
    from: Option<Value>,
    /// Which page of It's own tour it is. It begins afresh each time, and `it tour clear` takes it away.
    tour: Option<String>,
}
/// What was published, as the backend said it, and what came of giving it to an OpenCode conversation that made it before.
struct Done {
    slug: String,
    version: Value,
    said: Value,
    claimed: Claimed,
}

fn publish(r: &Run, input: &Input) -> Tried<Done> {
    let (home, mine) = (&r.home, session::asked());
    let agent = r.args.text("agent");
    let session = mine.map(Asking::value);
    let entry = |f: &Arc<One>| object([("path", text(&f.path)), ("size", Value::Number(f.size as f64)), ("sha256", text(&f.sha256))]);
    let entries = Value::List(input.files.iter().map(entry).collect());
    let (slug, state) = (input.slug.as_ref().map(text), input.state.as_ref().map(text));

    let mut request = Making::new();
    request.maybe("slug", slug.as_ref());
    request.put("title", Value::Text(input.title.clone()));
    let sorted = |f: &Arc<One>| object([("path", text(&f.path)), ("sha256", text(&f.sha256)), ("size", Value::Number(f.size as f64))]);
    request.put("files", Value::List(input.files.iter().map(sorted).collect()));
    request.maybe("session", session.as_ref());
    request.maybe("agent", agent.or(mine.map(|m| m.harness.as_str())).map(text).as_ref());
    request.maybe("state", state.as_ref());
    request.maybe("expectedOwner", input.from.as_ref());
    request.maybe("tour", input.tour.as_ref().map(text).as_ref());
    // Only a conversation makes a page its own: from a plain terminal there is none to keep one for
    for (name, so) in [("agentExplicit", agent.is_some()), ("take", input.take), ("own", input.own && !input.take && mine.is_some())] {
        if so {
            request.put(name, Value::Bool(true));
        }
    }

    // Only a digest of what is asked and the identity of the publication are kept
    let mut known = Making::new();
    known.maybe("machine", token::machine(home)?.get("id"));
    known.put("command", Value::List(sys::command_line().iter().map(text).collect()));
    known.maybe("slug", slug.as_ref());
    known.put("files", entries);
    known.maybe("session", session.as_ref());
    known.maybe("agent", agent.map(text).as_ref());
    known.maybe("state", state.as_ref());
    let folder = home.file("publication-pending");
    sys::private_folder(&folder).map_err(|e| files::unwritten(&folder, e))?;
    let file = folder.join(format!("{}.json", crate::connector::digest(&known.done().json())));
    // A record belongs to one command at a time: another must not end what it has under way
    let _held = alone(&with(&file, ".lock"), Duration::ZERO)?;
    let mut record = Record::find(file)?;
    let begun = problem::whole(record.begin(home, &request.done())?)?;
    let of = || {
        let mut of = Making::new();
        of.maybe("artifactId", begun.get("artifactId"));
        of.maybe("version", begun.get("version"));
        of.done()
    };
    let abandon = || {
        let _ = call(home, Kind::Mutation, "publish:abandon", of());
        record.clear();
    };
    // What It has already, from an earlier version or from before this was broken off, is not sent again
    let have = begun.get("have").and_then(Value::list).unwrap_or_default();
    let left: Vec<Arc<One>> = input.files.iter().enumerate().filter(|(i, _)| !have.contains(&Value::Number(*i as f64))).map(|(_, f)| f.clone()).collect();
    upload(home, begun.get("upload").unwrap_or(&Value::Null), &left).inspect_err(|_| abandon())?;
    let mut attempt = 0;
    let said = loop {
        match call(home, Kind::Action, "publish:finish", of()) {
            Ok(said) => break problem::whole(said)?,
            // Finishing again gives the outcome it had: nothing is sent or made again after an answer was lost
            Err(p) if uncertain(&p) && p.code != "rate_limited" && attempt < 2 => attempt += 1,
            Err(p) if uncertain(&p) => return Err(record.unresolved()),
            Err(p) => {
                abandon();
                return Err(p);
            }
        }
    };
    record.clear();
    let slug = is(&said, "slug").unwrap_or_default();
    // The conversation's folder is noted only now that It has the page
    match mine {
        Some(mine) => notes::conversation(home, mine, arrives::addon_here(&mine.harness)),
        None if notes::unloaded_opencode() => notes::unclaimed(home, &slug, &is(&begun, "artifactId").unwrap_or_default()),
        None => {}
    }
    let claimed = notes::claim(home, &slug, mine);
    let version = said.get("version").cloned().unwrap_or(Value::Null);
    count(r, input, version == Value::Number(1.0));
    Ok(Done { slug, version, said, claimed })
}
/// Counts what was published, in bands, and never its title or what is in it.
fn count(r: &Run, input: &Input, new: bool) {
    let size = match input.files.iter().map(|f| f.size).sum::<u64>() {
        0..10_000 => "under 10 KB",
        10_000..100_000 => "10 to 100 KB",
        100_000..1_000_000 => "100 KB to 1 MB",
        1_000_000..10_000_000 => "1 to 10 MB",
        _ => "over 10 MB",
    };
    let many = match input.files.len() {
        0..=1 => "1",
        2..=5 => "2 to 5",
        6..=20 => "6 to 20",
        _ => "over 20",
    };
    let picture = |f: &Arc<One>| [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"].iter().any(|end| f.path.to_ascii_lowercase().ends_with(end));
    r.usage.record(
        &r.home,
        "page.published",
        object([
            ("agent", text(usage::agent(session::asked().map(|m| m.harness.as_str())))),
            ("change", text(if new { "new" } else { "update" })),
            ("kind", text("custom")),
            ("size", text(size)),
            ("files", text(many)),
            ("state", Value::Bool(input.state.is_some())),
            ("actions", Value::Bool(input.files.iter().any(|f| f.sends))),
            ("pictures", Value::Bool(input.files.iter().any(picture))),
            ("shown", Value::Bool(r.args.on("open"))),
        ]),
    );
}

/// Whether this publishes a page of It's own tour, as `it tour show` has it done.
fn a_tour(r: &Run) -> bool {
    r.args.text("tour").is_some()
}
/// Says what was published, having brought it up on a display if that was asked for. The page
/// exists by now whatever becomes of showing it, so it is always said, with what went wrong beside it.
fn published(r: &Run, done: &Done, at: &Where, update: bool) -> (Value, Option<String>) {
    let (home, slug) = (&r.home, &done.slug);
    let new = done.version == Value::Number(1.0);
    let mut out = Making::new();
    out.put("id", text(slug));
    out.put("version", done.version.clone());
    // The page's address is where the owner chose for links, where It can be reached there, and otherwise the site's as this machine reaches it
    let link = is(&done.said, "link").filter(|l| pages::is_link(l));
    out.put("url", text(link.unwrap_or_else(|| through(home, &is(&done.said, "url").unwrap_or_default()))));
    out.maybe("urlNote", done.said.given("unlinked").map(|u| text(pages::unlinked(u))).as_ref());
    let yes = |key| done.said.get(key).is_some_and(Value::truthy);
    let stays = if yes("elsewhere") {
        Some(
            "What is done on this page goes to another conversation, the one that has it now, and not to this one. If the person is to be answered here, publish it again with --take.",
        )
    } else if yes("took") {
        Some("This page was another conversation’s, and is this one’s now: what is done on it comes here.")
    } else if done.claimed == Claimed::Took {
        Some("This page was made before OpenCode had loaded It’s add-on, and is this conversation’s now: what is done on it comes here.")
    } else {
        None
    };
    let did = if new || r.args.on("take") { "This page was given to" } else { "This page was published from" };
    let unsure = session::note(did, "publish it again with --take, and with IT_HARNESS and IT_SESSION set to your own app and conversation.");
    let note: Vec<String> = stays.map(str::to_string).into_iter().chain(unsure).collect();
    if !note.is_empty() {
        out.put("note", text(note.join(" ")));
    }
    let tour = a_tour(r);
    if new && !update && !tour {
        out.put("tell", text("Give the user this url in the chat, in one short line that says what is on the page."));
    }
    out.maybe("arrives", arrives::arrival(home, About { page: Some(slug), tour, claimed: Some(done.claimed) }).as_ref());
    let hint = if !r.args.on("open") {
        Some(if update {
            format!(
                "No display was asked to bring this page up, because --open was not given. Displays already showing it update by themselves. Run `it open {slug}` to bring it up on a display."
            )
        } else {
            format!(
                "The page is published and not shown on any display, because --open was not given. Run `it open {slug}` to show it, or add --open when you publish."
            )
        })
    } else {
        // A page of the tour is shown as nobody's: it is not the one a workspace that the agent works in is to show from then on
        match pages::show(home, slug, at, session::asked().filter(|_| !update && !tour), false) {
            Ok(shown) => {
                let why = pages::shown_as(home, &shown, &mut out);
                let none = shown.get("displays").and_then(Value::list).is_none_or(<[Value]>::is_empty);
                if none {
                    Some(format!(
                        "The page is published and not shown on any display.{} `it open {slug}` to show it.",
                        why.map_or(" Run".into(), |why| format!(" {why} Then run"))
                    ))
                } else {
                    why
                }
            }
            Err(p) => {
                out.put("shownOn", Value::List(vec![]));
                out.put("notShown", p.value());
                r.ends.set(1);
                Some(format!(
                    "The page is published, and only showing it failed: `notShown` says why. Do not publish it again. Run `it open {slug}` to show it."
                ))
            }
        }
    };
    out.maybe("hint", hint.as_ref().map(text).as_ref());
    (out.done(), hint)
}

/// What a conversation is told where the id it chose for a page is another conversation's page:
/// whose it is, and the three things it can do.
fn anothers(slug: &str, theirs: &Value) -> Problem {
    let has = |key| theirs.given(key).filter(|v| v.truthy());
    let quoted = |v: &Value| String::from_utf8_lossy(&v.json()).into_owned();
    let app = app_name(has("agent").or(has("session").and_then(|s| s.get("harness"))));
    let mut whose: Vec<String> = if app.is_empty() { Vec::new() } else { vec![format!("{app}’s")] };
    whose.extend(has("machine").map(|m| format!("on {}", quoted(m))));
    let changed = Some(ago(theirs.get("updatedAt"))).filter(|a| !a.is_empty()).map(|a| format!(", last changed {a}")).unwrap_or_default();
    let whose = if whose.is_empty() { String::new() } else { format!(" ({}{changed})", whose.join(", ")) };
    let title = has("title").map(|t| format!(", {}", quoted(t))).unwrap_or_default();
    Problem::new(
        format!("There is already a page with the id {slug}{title}, and it belongs to another conversation{whose}. Nothing was published."),
        "conflict",
        Some(&format!(
            "If you are making something new, publish it under another id. If the person asked for that very page, `it open {slug}` brings it up as it is and makes it this conversation’s, and this command with --take replaces it with yours. Taken either way, what is done on it comes here, and the other conversation hears no more of it."
        )),
    )
}
/// The conversation a page belongs to, where it is this one under an id it had before it was
/// cleared or carried on. One on another machine is another's, whatever became of its id here.
fn carried_on(home: &Home, theirs: &Value) -> Option<Value> {
    let (owner, machine) = (theirs.given("session")?, theirs.given("machineId")?);
    let (harness, id, mine) = (owner.get("harness")?.str()?, owner.get("id")?.str()?, session::asked()?);
    let here = home.json("machine.json")?.get("id") == Some(machine);
    let now = known_as(home.json("aliases.json").as_ref(), harness, id);
    (here && harness == mine.harness && id != mine.id && now.first().is_some_and(|(_, now)| *now == mine.id))
        .then(|| object([("machineId", machine.clone()), ("session", owner.clone())]))
}

/// `it create` and `it update`: what is printed, and the sentence a person at a terminal is told beside it.
pub fn run(r: &Run, update: bool, piped: impl FnOnce() -> Tried<Option<Text>>) -> Tried<(Value, Option<String>)> {
    let a = &r.args;
    let usage = table::command(if update { "update" } else { "create" }).map_or("", |c| c.usage);
    let first = a.words.first().copied();
    let mut state = None;
    if !update {
        need(first, "the page's title", usage)?;
        if a.text("id").is_some_and(|id| !is_slug(id)) {
            return Err(invalid("An id is lowercase letters, digits, dots, dashes and underscores, at most 64.".into(), None));
        }
        let (given, file) = (a.text("state"), a.text("state-file"));
        if given.is_some() && file.is_some() {
            return Err(invalid("The starting state is given once, with --state or with --state-file, and this command was given both.".into(), None));
        }
        let (what, from) = file.map_or(("--state".to_string(), Some("it create … --state-file <path>")), |file| (format!("The state in {file}"), None));
        state = file.map(|file| file_text(file, "the state")).transpose()?.or(given.map(|g| g.as_bytes().to_vec()));
        if let Some(state) = &state
            && !matches!(json(state, &what, from)?, Value::Object(_))
        {
            return Err(invalid(format!("{what} is a JSON object."), None));
        }
    }
    // Asked before anything is published, so that a page meant for a display It cannot reach is not published to no display
    let at = Where::of(a)?;
    if a.on("open") {
        at.taken(&r.home, What::Show)?;
    }
    let (slug, title) = if update {
        // Written as `it create` is, with the id in `--id` and a title in front of it, it is taken as that
        let named = a.text("id");
        let slug = named.map_or_else(|| need(first, "which page", usage), Ok)?;
        let existing = call(&r.home, Kind::Query, "artifacts:get", object([("slug", text(slug))]))?;
        let title = a.text("title").or(first.filter(|w| named.is_some_and(|n| n != *w)));
        (Some(slug.to_string()), title.map(|t| t.as_bytes().to_vec()).or(existing.get("title").and_then(Value::text).map(<[u8]>::to_vec)).unwrap_or_default())
    } else {
        (a.text("id").map(str::to_string), first.unwrap_or_default().as_bytes().to_vec())
    };
    let files = gather(r, piped)?.into_iter().map(Arc::new).collect();
    let mut input = Input { slug, title, state, files, own: !update && !a_tour(r), take: a.on("take"), from: None, tour: a.text("tour").map(str::to_string) };
    let done = match publish(r, &input) {
        Err(p) if p.code == "anothers" && !update && input.slug.is_some() => {
            let slug = input.slug.clone().unwrap_or_default();
            let theirs = call(&r.home, Kind::Query, "artifacts:get", object([("slug", text(&slug))])).unwrap_or(Value::Null);
            // The same conversation, under the id its app gave it before: the page is its own
            input.from = carried_on(&r.home, &theirs);
            if input.from.is_none() {
                return Err(anothers(&slug, &theirs));
            }
            (input.take, input.own) = (true, false);
            publish(r, &input)?
        }
        other => other?,
    };
    Ok(published(r, &done, &at, update))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_page_that_sends_something_back_is_told() {
        for (html, so) in
            [("<script>It.action('x')", true), ("x.It.action\n ('x')", true), ("MyIt.action('x')", false), ("It.actions('x')", false), ("It.action", false)]
        {
            assert_eq!(sends("a/Index.HTML", html.as_bytes()), so, "{html}");
        }
    }
    #[test]
    fn a_folder_is_read_whole_and_nothing_outside_it() {
        let folder = std::env::temp_dir().join(format!("it-gather-{}", std::process::id()));
        for sub in ["a/b", ".git", "node_modules"] {
            std::fs::create_dir_all(folder.join(sub)).unwrap();
            std::fs::write(folder.join(sub).join("x.js"), sub).unwrap();
        }
        std::fs::write(folder.join("index.html"), "abc").unwrap();
        // More than is held of one file in memory
        std::fs::File::create(folder.join("large.bin")).unwrap().set_len(HELD + 1).unwrap();
        let root = std::fs::canonicalize(&folder).unwrap();
        let mut files = Vec::new();
        walk(&root, "", &mut files).unwrap();
        assert_eq!(files.iter().map(|f| (f.path.as_str(), f.size)).collect::<Vec<_>>(), [("a/b/x.js", 3), ("index.html", 3), ("large.bin", HELD + 1)]);
        assert_eq!(files[1].sha256, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        // It is read again as it is sent, and has to be what it was
        assert_eq!(files[2].part(HELD - 1, 2).unwrap(), [0, 0]);
        std::fs::File::options().write(true).open(folder.join("large.bin")).unwrap().set_len(HELD + 2).unwrap();
        assert!(files[2].part(0, 2).is_err());
        // Found by the system to be somewhere else than it was looked for
        assert!(One::read(&folder.join("index.html"), "index.html".into(), Some(&root.join("a/index.html"))).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", folder.join("a/link")).unwrap();
            let refused = walk(&root, "", &mut Vec::new()).unwrap_err();
            assert_eq!(refused.message, "a/link is a link, and links are not published. Copy the file in, or remove the link.".as_bytes());
        }
        std::fs::remove_dir_all(&folder).unwrap();
    }
    #[test]
    fn room_is_said_in_words() {
        assert_eq!(size_said(2_147_483_648.0), "2 GB");
        assert_eq!(size_said(1_677_722.0), "1.6 MB");
    }
}
