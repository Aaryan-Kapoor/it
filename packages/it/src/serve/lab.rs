//! What the repository's own tests of the door and the content service ask of it from another
//! program: to hold the clock, to stand in for a call to the disk, to hand a request in as though it
//! had come from anywhere, and to work one thing out. Nothing of this is in what is shipped.

use super::content::{self, Content, Part, Site};
use super::door::{Backend, Door, Stands};
use super::log::{Level, Log, Say};
use super::small::{Tried, Trouble, base64, hold_clock, integer, random, said};
use super::wire::{Answer, BodyIn, BodyOut, Open, Place, Request};
use super::{Keeper, Settings, address, limits, page, site, styles};
use crate::home::Home;
use crate::http::{self, Body, Headers, Length, Step};
use crate::js::{self, Text, Value, object, text};
use crate::maps::Map;
use crate::sys::Listed;
use std::io::{BufRead, Write};
use std::path::Path;
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

type Asked = Mutex<(u64, Map<u64, Sender<Value>>)>;
static ASKED: OnceLock<Asked> = OnceLock::new();
static KEY: OnceLock<String> = OnceLock::new();

fn tell(said: &[(&str, Value)]) {
    let mut line = Value::Object(said.iter().map(|(k, v)| (k.as_bytes().to_vec(), v.clone())).collect()).json();
    line.push(b'\n');
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(&line).and_then(|_| out.flush());
}
/// Asks something of the test that started this program, and waits for its answer.
pub fn ask(what: &str, more: Vec<(Text, Value)>) -> Tried<Value> {
    // A build with this in it is also run as It itself, where no test is there to answer
    if KEY.get().is_none() {
        return Ok(object([]));
    }
    let (gives, hears) = channel();
    let n = {
        let mut asked = ASKED.get_or_init(Default::default).lock().unwrap();
        asked.0 += 1;
        let n = asked.0;
        asked.1.insert(n, gives);
        n
    };
    let mut all = vec![("ask", text(what)), ("n", Value::Number(n as f64))];
    let more: Vec<(String, Value)> = more.into_iter().map(|(k, v)| (String::from_utf8_lossy(&k).into_owned(), v)).collect();
    all.extend(more.iter().map(|(k, v)| (k.as_str(), v.clone())));
    tell(&all);
    let answer = hears.recv().map_err(|_| Trouble::new("HOST_GONE"))?;
    match said(&answer, "error") {
        Some(code) => Err(Trouble::new(code)),
        None => Ok(answer),
    }
}

fn site_of(v: &Value) -> site::Site {
    let one = |(path, f): &(Text, Value)| {
        let bytes = crate::base64::decode(said(f, "bytes")?, crate::base64::PLAIN)?;
        Some((String::from_utf8_lossy(path).into_owned(), site::File::of(said(f, "type")?, bytes.into(), said(f, "encoding") == Some("gzip"))))
    };
    v.entries().iter().filter_map(one).collect()
}
fn number(v: &Value, name: &str) -> Option<u64> {
    integer(v.get(name)).filter(|n| *n >= 0.0).map(|n| n as u64)
}
fn yes(v: &Value, name: &str) -> bool {
    v.get(name) == Some(&Value::Bool(true))
}

/// Another program that answers for the content service, where a test stands in for that.
pub struct Away {
    port: u16,
    key: String,
}
impl Away {
    /// Hands a request on as it comes, and its answer back as it comes.
    pub fn hand(&self, part: Part, r: &mut Request, scheme: &str) -> Option<Answer> {
        let mut stream = crate::sys::connect_port(self.port, Instant::now() + Duration::from_secs(5)).ok()?;
        let named = object([
            ("key", text(&self.key)),
            ("part", text(["showing", "upload", "download", "control"][part as usize])),
            ("port", Value::Number(r.port as f64)),
            ("address", text(&r.address)),
            ("scheme", text(scheme)),
            ("length", r.headers.get("content-length").map_or(Value::Null, Value::Text)),
            ("body", Value::Bool(r.body.any)),
        ]);
        let mut headers = r.headers.clone();
        ["transfer-encoding", "content-length", "connection", "expect"].iter().for_each(|n| headers.remove(n));
        headers.set("x-it-handed", named.json());
        if r.body.any {
            headers.set("transfer-encoding", "chunked");
        }
        let far = || Instant::now() + Duration::from_secs(600);
        stream.write_all(&http::head(&[&r.method, " ", &r.path.whole(), " HTTP/1.1"], headers.iter(), 0), far()).ok()?;
        let mut hears = stream.twin().ok()?;
        let (gives, takes) = channel();
        std::thread::spawn(move || {
            let mut got = vec![];
            loop {
                match http::answer_in(&mut got) {
                    Ok(Some(head)) => return drop(gives.send(Some((head, got, hears)))),
                    Ok(None) if http::more(&mut hears, &mut got, far()).is_ok_and(|n| n > 0) => {}
                    _ => return drop(gives.send(None)),
                }
            }
        });
        let mut answered = None;
        while r.body.any && answered.is_none() {
            let piece = match r.body.within(Duration::from_millis(20)) {
                None => {
                    answered = takes.try_recv().ok();
                    continue;
                }
                Some(None) => {
                    let _ = stream.write_all(b"0\r\n\r\n", far());
                    break;
                }
                Some(Some(Err(_))) => {
                    // What it was handed to may have answered by now without reading so far, and is given a moment to be heard
                    answered = Some(takes.recv_timeout(Duration::from_millis(250)).ok().flatten());
                    stream.shutdown(std::net::Shutdown::Both);
                    break;
                }
                Some(Some(Ok(piece))) => piece,
            };
            let _ = stream.write_all(&[format!("{:x}\r\n", piece.len()).as_bytes(), &piece, b"\r\n"].concat(), Instant::now() + Duration::from_secs(2));
        }
        let ((status, mut headers, length), mut got, mut hears) = answered.unwrap_or_else(|| takes.recv().ok().flatten())?;
        let mut body = Body::of(length);
        ["transfer-encoding", "connection", "keep-alive", "date"].iter().for_each(|n| headers.remove(n));
        let pieces = move || loop {
            match body.next(&mut got) {
                Ok(Step::End) => return None,
                Ok(Step::Piece(p)) => return Some(Ok(p)),
                Ok(Step::More) => match http::more(&mut hears, &mut got, far()) {
                    Ok(n) if n > 0 => {}
                    _ if body.ended().is_ok() => {}
                    _ => return Some(Err(Trouble::new("GONE"))),
                },
                Err(_) => return Some(Err(Trouble::new("GONE"))),
            }
        };
        let body = if length == Length::Bytes(0) { BodyOut::Empty } else { BodyOut::Pieces(Box::new(pieces)) };
        Some(Answer { status, headers, body })
    }
}

/// A request that a test hands in as though it had come to a port from an address: to the door, or past it to the content service.
pub fn handed(door: &Door, r: &mut Request) -> Option<Answer> {
    let v = js::parse(&r.headers.get("x-it-handed")?).ok()?;
    if said(&v, "key") != KEY.get().map(String::as_str) {
        return Some(Answer::of(403, &[], BodyOut::Empty));
    }
    if let Some(ms) = integer(v.get("now")) {
        hold_clock(ms as i64);
    }
    let mut headers = Headers::default();
    for pair in v.get("headers").and_then(Value::list).unwrap_or_default() {
        if let Some([name, Value::Text(value)]) = pair.list() {
            // A header's letters are each one byte
            let bytes: Vec<u8> = String::from_utf8_lossy(value).chars().map(|c| c as u8).collect();
            headers.add(&name.str()?.to_ascii_lowercase(), bytes);
        }
    }
    let mut body = std::mem::replace(&mut r.body, BodyIn::whole(None));
    body.any = yes(&v, "body");
    let target = said(&v, "target")?.to_string();
    let mut asked = Request {
        method: said(&v, "method")?.into(),
        path: address::Path::read(if target.starts_with('/') { &target } else { "/" }),
        target,
        headers,
        body,
        port: number(&v, "port")? as u16,
        address: said(&v, "address").unwrap_or("").into(),
    };
    let part = match said(&v, "part")? {
        "showing" => Part::Showing,
        "upload" => Part::Upload,
        "download" => Part::Download,
        "control" => Part::Control,
        _ => return Some(door.answer(&mut asked)),
    };
    let site = content::site(door.port, &asked.headers, said(&v, "scheme") == Some("https"));
    Some(door.content.answer(part, &mut asked, &site))
}

/// Works things out, a line of JSON for each.
fn pure() -> i32 {
    let mut turning: Map<u64, page::WithTags> = Map::default();
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(v) = js::parse(line.as_bytes()) else { return 1 };
        let args = v.get("args").and_then(Value::list).unwrap_or_default().to_vec();
        let get = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
        let word = |i: usize| get(i).str().map(str::to_string);
        let site = |i: usize| Site {
            port: get(i).number().unwrap_or(0.0) as u16,
            host: word(i + 1).and_then(|h| address::host_of(&h)),
            secure: get(i + 2) == Value::Bool(true),
        };
        let bytes = |i: usize| word(i).and_then(|b| super::small::unbase64(&b));
        let is = match said(&v, "fn").unwrap_or("") {
            "pagePolicy" => text(site(0).page_policy()),
            "stillPolicy" => text(site(0).still_policy(word(3).as_deref())),
            "stillDocument" => text(content::still_document(&word(0).unwrap_or_default(), &word(1).unwrap_or_default())),
            "apartFromStyles" => styles::apart_from_styles(&word(0).unwrap_or_default())
                .map_or(Value::Null, |(rest, styles)| object([("rest", text(rest)), ("styles", Value::List(styles.iter().map(text).collect()))])),
            "answerSite" => {
                let mut headers = Headers::default();
                for pair in get(3).list().unwrap_or_default() {
                    if let Some([name, value]) = pair.list() {
                        headers.add(name.str().unwrap_or(""), value.text().unwrap_or(b""));
                    }
                }
                let method = word(1).unwrap_or_default();
                let a = site::answer(&site_of(&get(0)), &method, &word(2).unwrap_or_default(), &headers, get(4) == Value::Bool(true));
                let mut says: Vec<Value> = a.headers.iter().map(|(k, v)| Value::List(vec![text(k), text(v)])).collect();
                let long = if let BodyOut::Full(b) = &a.body { b.len() } else { 0 };
                if a.status != 304 && !a.headers.has("content-length") {
                    says.push(Value::List(vec![text("content-length"), text(long.to_string())]));
                }
                let body = match a.body {
                    BodyOut::Full(b) if method != "HEAD" => text(base64(&b)),
                    _ => Value::Null,
                };
                object([("status", Value::Number(a.status as f64)), ("headers", Value::List(says)), ("body", body)])
            }
            "limit" => {
                let mut limit = limits::Limit::new("", get(0).number().unwrap_or(0.0) as u32);
                let mut last = Value::Null;
                for step in get(1).list().unwrap_or_default() {
                    hold_clock(integer(step.get("now")).unwrap_or(0.0) as i64);
                    match said(step, "key") {
                        Some(key) => last = Value::Bool(limit.over(key)),
                        None => limit.forget(said(step, "forget").unwrap_or("")),
                    }
                }
                last
            }
            "log" => {
                let lines: Arc<Mutex<Vec<Value>>> = Default::default();
                let into = lines.clone();
                let mut log = Log::new(Arc::new(move |l: &str| into.lock().unwrap().push(text(l))));
                for step in get(0).list().unwrap_or_default() {
                    hold_clock(integer(step.get("now")).unwrap_or(0.0) as i64);
                    let pairs = step.get("fields").and_then(Value::list).unwrap_or_default().to_vec();
                    let fields = pairs.iter().filter_map(|p| Some((p.list()?[0].str()?, p.list()?[1].clone()))).collect();
                    let level = match said(step, "level") {
                        Some("warn") => Level::Warn,
                        Some("error") => Level::Error,
                        _ => Level::Info,
                    };
                    let get = |k| said(step, k).unwrap_or("");
                    match get("do") {
                        "log" => log.log(get("event"), &fields, level),
                        "seldom" => log.seldom(get("event"), get("about"), fields, level),
                        _ => log.forget(get("id")),
                    }
                }
                let said = lines.lock().unwrap().clone();
                Value::List(said)
            }
            "tags" => {
                let id = get(0).number().unwrap_or(0.0) as u64;
                let mut out = vec![];
                let with = turning.entry(id).or_insert_with(|| page::WithTags::new(bytes(1).unwrap_or_default()));
                match bytes(2) {
                    Some(piece) => with.piece(&piece, &mut out),
                    None => {
                        with.end(&mut out);
                        turning.remove(&id);
                    }
                }
                text(base64(&out))
            }
            _ => return 1,
        };
        tell(&[("is", is), ("n", v.get("n").cloned().unwrap_or(Value::Null))]);
    }
    0
}

/// Reads things one after another and says something of each, for a comparison with another reader: each is given as its length, a number that goes with it, and the bytes, and what is said of it as its length and the bytes.
fn compared(say: impl Fn(usize, &[u8]) -> Vec<u8>) -> std::io::Result<()> {
    use std::io::Read;
    let (mut from, mut to) =
        (std::io::BufReader::with_capacity(1 << 20, std::io::stdin().lock()), std::io::BufWriter::with_capacity(1 << 20, std::io::stdout().lock()));
    let mut four = [0; 4];
    while from.read_exact(&mut four).is_ok() {
        let mut sent = vec![0; u32::from_le_bytes(four) as usize];
        from.read_exact(&mut four)?;
        from.read_exact(&mut sent)?;
        let said = say(u32::from_le_bytes(four) as usize, &sent);
        to.write_all(&(said.len() as u32).to_le_bytes())?;
        to.write_all(&said)?;
        if from.buffer().is_empty() {
            to.flush()?;
        }
    }
    to.flush()
}
/// `it lab names`: a path as a browser reads it, or with the number 2 the host a header names.
fn read_name(which: usize, sent: &[u8]) -> Vec<u8> {
    let sent = String::from_utf8_lossy(sent);
    match which {
        2 => super::address::host_of(&sent).map_or("none".into(), |h| format!("{} {}", h.name, h.port)),
        _ => super::address::Path::read(&sent).whole(),
    }
    .into_bytes()
}
/// `it lab http`: reads what is sent as one connection, so many bytes at a time (all where that is nought), and says what requests it made of it.
fn read_http(at_once: usize, sent: &[u8]) -> Vec<u8> {
    use crate::http::{self, Body, Fault, Step};
    let (mut said, mut got, mut pieces): (Vec<u8>, Vec<u8>, _) = (vec![], vec![], sent.chunks(if at_once == 0 { sent.len().max(1) } else { at_once }));
    let how = 'all: loop {
        let asked = loop {
            match http::asked_in(&mut got, 16 * 1024) {
                Ok(Some(asked)) => break asked,
                Ok(None) => match pieces.next() {
                    Some(piece) => got.extend_from_slice(piece),
                    None if got.is_empty() => break 'all b'E',
                    None => break 'all b'M',
                },
                Err(Fault::TooLong) => break 'all b'L',
                Err(_) => break 'all b'R',
            }
        };
        let last = super::wire::is_last(&asked);
        said.extend([asked.method.as_bytes(), &[1]].concat());
        said.extend(asked.target.chars().map(|c| c as u8).chain([1]));
        for (name, value) in asked.headers.iter() {
            said.extend([name.as_bytes(), &[2], value, &[1]].concat());
        }
        said.extend([1, asked.old as u8 + b'0', last as u8 + b'0', 1]);
        // What comes after one that asks for a tunnel is no request
        let mut body = Body::of(if asked.method == "CONNECT" { http::Length::Bytes(0) } else { asked.length });
        loop {
            match body.next(&mut got) {
                Ok(Step::Piece(piece)) => said.extend(piece),
                Ok(Step::More) => match pieces.next() {
                    Some(piece) => got.extend_from_slice(piece),
                    None => break 'all b'M',
                },
                Ok(Step::End) => break,
                Err(_) => break 'all b'R',
            }
        }
        said.push(3);
        if last || asked.method == "CONNECT" {
            break b'E';
        }
    };
    said.push(how);
    said
}

/// `it lab pure`, or `it lab <a file of settings>`: the door that a test asks for, which it then tells what to do by lines of JSON.
pub fn run(words: &[String]) -> i32 {
    match words.first().map(String::as_str) {
        Some("http") => return compared(read_http).is_err() as i32,
        Some("names") => return compared(read_name).is_err() as i32,
        _ => {}
    }
    if words.first().is_some_and(|w| w == "pure") {
        return pure();
    }
    std::panic::set_hook(Box::new(|at| eprintln!("{at}")));
    // Made by the test for this door alone, and gone with it, however the test ended
    let made_for_it = words.first().and_then(|f| Path::new(f).parent()).map(Path::to_path_buf);
    let settings = words.first().and_then(|f| std::fs::read(f).ok()).and_then(|b| js::parse(&b).ok());
    let (Some(settings), Some(home)) = (settings, std::env::var_os("IT_HOME").map(Home::at)) else { return 1 };
    let _ = KEY.set(base64(&random::<24>()));
    // A line is heard by the test before what was asked is answered, which comes another way
    let say: Say = Arc::new(|line: &str| drop(ask("log", vec![(b"line".to_vec(), text(line))])));
    let (gives, hears) = channel::<Value>();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            let Ok(v) = js::parse(line.as_bytes()) else { continue };
            if let Some(ms) = integer(v.get("now")) {
                hold_clock(ms as i64);
            }
            let who = number(&v, "n").and_then(|n| ASKED.get_or_init(Default::default).lock().unwrap().1.remove(&n));
            match who {
                Some(who) => drop(who.send(v)),
                None => drop(gives.send(v)),
            }
        }
        // The test has ended, and so does this
        let _ = made_for_it.map(std::fs::remove_dir_all);
        std::process::exit(0);
    });
    let (asked, told, folder) = (settings.clone(), say.clone(), home.folder().to_path_buf());
    let make = move |s: &Settings| -> Tried<Door> {
        let c = asked.get("content").cloned().unwrap_or(object([]));
        let place = |k: &str, or: &str| said(&c, k).map_or(folder.join(or), Into::into);
        let port = |of: &Value, name: &str| number(of, name).map(|p| p as u16);
        let site = port(&asked, "backend").unwrap_or(0);
        let backend = Backend { api: port(&asked, "api").unwrap_or(0), site, home: None };
        let content = Content::open(content::Settings {
            dir: place("dir", "content"),
            data: place("data", "content-data"),
            keep_free: c.get("keepFree").and_then(Value::number).map_or(2 << 30, |n| n as u64),
            backend: Backend { site: port(&c, "keys").unwrap_or(site), ..backend.clone() },
            issuer: said(&c, "issuer").map_or(format!("http://127.0.0.1:{site}"), str::to_string),
            pid: number(&c, "pid").map_or(std::process::id(), |p| p as u32),
            here: c.get("here").and_then(Value::list).unwrap_or_default().iter().filter_map(|v| v.str().map(str::to_string)).collect(),
            say: told.clone(),
            erased: Box::new(|person| ask("erased", vec![(b"person".to_vec(), text(person))]).map(|_| ())),
        })?;
        let shown = asked.get("site").map_or_else(site::built, site_of);
        let mut door = Door::new(s.port, backend, s.key(), Home::at(folder.clone()), content, shown, told.clone());
        door.patience = Duration::from_millis(number(&asked, "patience").unwrap_or(30_000));
        door.still = Duration::from_millis(number(&asked, "still").unwrap_or(60_000));
        door.away = asked.get("away").map(|a| Away { port: number(a, "port").unwrap_or(0) as u16, key: said(a, "key").unwrap_or("").into() });
        Ok(door)
    };
    let mut keeper = Keeper::new(&home, say, Box::new(make));
    let made = Settings::read(&home).ok_or(Trouble::new("settings")).and_then(|s| keeper.made(&s));
    let door = match made {
        Ok(door) => door,
        Err(why) => {
            tell(&[("failed", text(why.0))]);
            return 1;
        }
    };
    let open: Arc<Open> = Default::default();
    let Ok(place) = Place::listen(&door, &open, "127.0.0.1", 0) else { return 1 };
    let ready = [
        ("ready", Value::Bool(true)),
        ("port", Value::Number(place.port() as f64)),
        ("key", text(KEY.get().unwrap())),
        ("own", text(door.content.arriving.file_name().unwrap().to_string_lossy().as_bytes())),
    ];
    // For whoever cannot wait for a line: written whole under another name, and then moved
    if let Some(to) = said(&settings, "ready") {
        let all = Value::Object(ready.iter().map(|(k, v)| (k.as_bytes().to_vec(), v.clone())).collect());
        let _ = std::fs::write(format!("{to}.part"), all.json()).and_then(|_| std::fs::rename(format!("{to}.part"), to));
    }
    tell(&ready);
    for line in hears {
        let mut more = vec![];
        let listed: Option<Vec<Listed>> = line.get("interfaces").and_then(Value::list).map(|all| {
            let one = |i: &Value| Listed {
                interface: said(i, "name").unwrap_or("").into(),
                address: said(i, "address").unwrap_or("").into(),
                link: number(i, "link").unwrap_or(0) as u32,
                internal: yes(i, "internal"),
            };
            all.iter().map(one).collect()
        });
        match said(&line, "do").unwrap_or("") {
            "look" => {
                keeper.look(|| listed.clone().unwrap_or_else(crate::sys::listed));
                more.push(("stands", home.json("door.json").unwrap_or(Value::Null)));
            }
            // Whom it answers and by which names, for a door that is asked past its ports
            "stand" => {
                if let Some(s) = Settings::read(&home) {
                    keeper.stand(&door, &s, s.network, &listed.unwrap_or_default());
                }
            }
            "stands" => *door.stands.write().unwrap() = Stands::default(),
            "sync" => {
                let all = door.content.remembers();
                more.push(("remembers", Value::List(all.iter().map(|l| Value::List(l.iter().map(text).collect())).collect())));
                let noted = door.content.turn().records.noted();
                more.push(("records", object(noted.map(|(k, n)| (k, Value::Number(n as f64))))));
            }
            "codes" => more.push(("codes", Value::Number(door.waited_for(said(&line, "address").unwrap_or("")) as f64))),
            "close" => keeper.close(),
            _ => {}
        }
        let mut done = vec![("done", line.get("id").cloned().unwrap_or(Value::Null))];
        done.extend(more);
        tell(&done);
    }
    0
}
