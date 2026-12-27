//! Writing what an action carried to the disk, for an agent to open with whatever it
//! reads files with. A file is made anew or not at all: one that is there already is the person's.

use crate::base64::{PLAIN, decode};
use crate::call::{Kind, call, door};
use crate::carried::PART;
use crate::connector::hex;
use crate::files::{self, with};
use crate::home::{self, Home};
use crate::http::{self, Fault};
use crate::js::{Making, Value, object, text};
use crate::pages::through;
use crate::place::Address;
use crate::problem::{Problem, Tried};
use crate::sys;
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{self, ErrorKind, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

fn there_already(at: &Path) -> Problem {
    Problem::new(
        format!("{} is there already, and It does not write over a file.", at.display()),
        "invalid",
        Some("Give a name that no file has, and delete the file you made when you have read it."),
    )
}
fn unwritten(at: &Path, e: &io::Error) -> Problem {
    // By the names both systems' errors go by where the full program says them
    let code = match e.kind() {
        ErrorKind::AlreadyExists => return there_already(at),
        ErrorKind::NotFound | ErrorKind::InvalidFilename => "ENOENT",
        ErrorKind::PermissionDenied if cfg!(windows) => "EPERM",
        ErrorKind::PermissionDenied => "EACCES",
        ErrorKind::NotADirectory => "ENOTDIR",
        ErrorKind::StorageFull => "ENOSPC",
        ErrorKind::ReadOnlyFilesystem => "EROFS",
        _ => "an error",
    };
    Problem::new(
        format!("{} could not be written ({code}).", at.display()),
        "invalid",
        Some("Give a file in a folder you may write to, such as the one you are in."),
    )
}
fn place(to: &str) -> PathBuf {
    home::resolved(Path::new(to)).unwrap_or_else(|| to.into())
}

/// Makes a file for this person alone, where there is none of the name. One that could not be written whole, as on a disk that is full, is not left there.
fn made(at: &Path, fill: impl FnOnce(&mut File) -> io::Result<()>) -> io::Result<()> {
    let mut file = sys::no_link(File::options().write(true).create_new(true)).open(at)?;
    fill(&mut file).inspect_err(|_| {
        let _ = std::fs::remove_file(at);
    })
}
/// Writes a picture that a page wrote into what its action carried. Where, and how many bytes.
pub fn written(to: &str, base64: &str) -> Tried<(String, usize)> {
    // What is no letter of it is passed over, as the browsers that write it take it
    let letters: String = base64
        .chars()
        .take_while(|c| *c != '=')
        .map(|c| {
            if c == '-' {
                '+'
            } else if c == '_' {
                '/'
            } else {
                c
            }
        })
        .filter(|c| c.is_ascii_alphanumeric() || "+/".contains(*c))
        .collect();
    let (at, bytes) = (place(to), decode(&letters, PLAIN).unwrap_or_default());
    made(&at, |file| file.write_all(&bytes)).map_err(|e| unwritten(&at, &e))?;
    Ok((at.display().to_string(), bytes.len()))
}

/// Reads file `number` of an action, counted from 1, and writes it to `to`. It is written beside
/// where it is to be, under a name of its own, and given its name only once it is whole and right:
/// as large as It said, and with the checksum It took it with.
pub fn attached(home: &Home, id: &str, number: f64, to: &str) -> Tried<Value> {
    let at = place(to);
    // Said before anything is read, and made sure of again as it is given its name
    if std::fs::symlink_metadata(&at).is_ok() {
        return Err(there_already(&at));
    }
    let part = with(&at, &format!(".{}.part", &sys::uuid().unwrap_or_default()[..8]));
    let mut file = sys::no_link(File::options().write(true).create_new(true)).open(&part).map_err(|e| unwritten(&at, &e))?;
    let ask = || call(home, Kind::Action, "files:read", object([("id", text(id)), ("number", Value::Number(number))]));
    let mut fetch = || {
        for attempt in 0..3 {
            let about = ask()?;
            match read(home, &about, ask, &mut file) {
                Ok(()) => return file.sync_all().map(|()| about).map_err(|e| unwritten(&at, &e)),
                Err(Trouble::Last(problem)) => return Err(problem),
                Err(Trouble::Again(why)) if attempt == 2 => {
                    return Err(Problem::new(
                        format!("That file could not be read, because {why}."),
                        "unavailable",
                        Some("Check that this machine reaches It, and run the same command again."),
                    ));
                }
                Err(Trouble::Again(_)) => files::sleep(1000.0 * (1 << attempt) as f64),
            }
        }
        unreachable!()
    };
    let named = fetch().and_then(|about| {
        // A disk that gives no file a second name, as a memory stick does, is given a copy, made only where no file has the name either
        std::fs::hard_link(&part, &at)
            .or_else(|e| match e.kind() {
                ErrorKind::AlreadyExists => Err(e),
                _ => made(&at, |file| io::copy(&mut File::open(&part)?, file).map(|_| ())),
            })
            .map_err(|e| unwritten(&at, &e))?;
        let mut out = Making::new();
        out.put("file", text(at.display().to_string()));
        for key in ["number", "name", "type", "bytes"] {
            out.maybe(key, about.get(key));
        }
        Ok(out.done())
    });
    drop(file);
    let _ = std::fs::remove_file(&part);
    named
}

enum Trouble {
    /// What kept it from arriving, for it to be asked for again.
    Again(&'static str),
    /// Refused for good, or not to be written.
    Last(Problem),
}
use Trouble::{Again, Last};
const HALF: Trouble = Again("it did not arrive whole");

/// Reads the whole of a file into an open one, from its start: in one answer where one carries it,
/// and otherwise a part at a time, none of which is held but the one that is arriving.
fn read(home: &Home, about: &Value, ask: impl Fn() -> Tried<Value>, file: &mut File) -> Result<(), Trouble> {
    let is = |v: &Value, key: &str| v.get(key).and_then(Value::str).unwrap_or_default().to_string();
    let whole = about.get("bytes").and_then(Value::number).unwrap_or(0.0) as u64;
    let (at, path) = Address::of(&through(home, &is(about, "url")));
    let failed = |e: io::Error| Last(Problem::error(format!("The file could not be written: {e}")));
    let begin = |file: &mut File| file.set_len(0).and_then(|()| file.rewind()).map_err(failed);
    begin(file)?;
    let (mut hash, mut got, mut grant, mut renewed) = (Sha256::new(), 0, is(about, "grant"), 0);
    loop {
        let parts = whole > PART;
        let long = PART.min(whole - got);
        let (bearer, range, host) = (format!("Bearer {grant}"), format!("bytes={got}-{}", (got + long).saturating_sub(1)), at.name());
        let mut headers = vec![("authorization", &*bearer), ("connection", "close"), ("host", &*host)];
        if parts {
            headers.push(("range", &range));
        }
        let until = Instant::now() + http::time_for(long);
        let request = http::request("GET", &path, &headers, b"");
        let answer = at.connect(until).map_err(Fault::from).and_then(|stream| http::exchange(stream, &request, (whole as usize).max(1 << 20), until));
        let answer = answer.map_err(|fault| Again(if fault == Fault::Late { "it did not arrive in time" } else { "It could not be reached" }))?;
        match answer.status {
            200 | 206 => {}
            404 => return Err(Last(Problem::new("That file is not kept any more: it went with its action, or with its page.", "not_found", None))),
            // The grant ran out part of the way through a large file. Another that is refused as soon as it is given is no use
            401 if got > 0 && renewed < 3 => {
                renewed += 1;
                grant = ask().map(|again| is(&again, "grant")).ok().filter(|g| !g.is_empty()).ok_or(Again("its grant ran out"))?;
                continue;
            }
            429 => return Err(Again("It was asked for too much at once")),
            500.. => return Err(Again("It had trouble reading it")),
            status => return Err(Last(door(&answer.text(), &at.said).unwrap_or_else(|| Problem::error(format!("Reading that file was refused ({status})."))))),
        }
        let long = answer.body.len() as u64;
        if answer.status == 200 {
            // The whole file, as an It that gives no file in parts answers
            (hash, got) = (Sha256::new(), 0);
            begin(file)?;
        } else if long == 0 || answer.header("content-range").as_deref() != Some(format!("bytes {got}-{}/{whole}", got + long - 1).as_bytes()) {
            return Err(HALF);
        }
        file.write_all(&answer.body).map_err(failed)?;
        hash.update(&answer.body);
        (got, renewed) = (got + long, 0);
        if got >= whole || answer.status == 200 {
            return if got == whole && hex(&hash.finalize()) == is(about, "sha256") { Ok(()) } else { Err(HALF) };
        }
    }
}

#[cfg(test)]
#[test]
fn a_file_that_could_not_be_written_whole_is_not_left_there() {
    let at = std::env::temp_dir().join(format!("it-made-{}", std::process::id()));
    let half = |file: &mut File| file.write_all(b"half").and(Err(io::Error::from(ErrorKind::StorageFull)));
    assert_eq!(made(&at, half).unwrap_err().kind(), ErrorKind::StorageFull);
    // So that the name is free, and once it is taken nothing touches what is there
    made(&at, |file| file.write_all(b"whole")).unwrap();
    assert_eq!(made(&at, half).unwrap_err().kind(), ErrorKind::AlreadyExists);
    assert_eq!(std::fs::read(&at).unwrap(), b"whole");
    std::fs::remove_file(&at).unwrap();
}
