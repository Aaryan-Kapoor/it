//! A live connection to the backend: what a few of its queries answer now, and again each time
//! that changes. It is the part of Convex's sync protocol that watching takes, over a WebSocket
//! that this program opens itself, straight to the backend or through It's door.
//!
//! ```no_run
//! # use it::{home::Home, js::{object, text}, live::{self, Heard}};
//! # let home = std::sync::Arc::new(Home::find());
//! let (says, hears) = std::sync::mpsc::channel();
//! let live = live::open(home, vec![("delivery:waiting", object([("slug", text("plan"))]))], move |heard| {
//!     let _ = says.send(heard);
//! });
//! while let Ok(heard) = hears.recv() {
//!     match heard {
//!         Heard::Answer(which, value) => {} // all that this query answers now, not what is new in it
//!         Heard::Refused(problem) => break, // the last word: the backend will not answer this
//!     }
//! }
//! drop(live); // it listens for as long as this is kept
//! ```
//!
//! What is watched is said once, in the order the answers are numbered by. For anything else,
//! drop it and open another. Whoever opens it hears nothing of a connection that is lost, of an It
//! that is started again, of a computer that slept or a token that ran out: all of that is mended
//! here, and each new connection asks everything afresh, so that nothing in between is missed.
//!
//! It stays right where the connection cannot be: when several in a row were made and brought no
//! answer, as to a backend that speaks this protocol no more, each query is asked by itself
//! as often as another connection is tried.

use crate::base64::{PLAIN, encode};
use crate::call::{self, Kind};
use crate::carried::CONVEX_CLIENT;
use crate::home::Home;
use crate::http;
use crate::js::{self, Text, Value, object, text};
use crate::place::{Address, Place};
use crate::problem::{Problem, Tried};
use crate::sys::{self, Stream};
use crate::token::{self, Token};
use std::io::{self, ErrorKind};
use std::sync::mpsc::{Receiver, TryRecvError, channel};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant, SystemTime};

/// How long the backend may be silent before the connection is taken for lost. It says something
/// every 15 seconds, if only that it is there.
const SILENT: Duration = Duration::from_secs(40);
/// How long it may take to have a connection, and then to answer everything once.
const FIRST: Duration = Duration::from_secs(20);
/// How often it is looked at whether anybody still listens, a new token has come, or this computer slept.
const LOOK: Duration = Duration::from_secs(1);
/// Longer than this between two looks, and this computer slept or this program was held: a
/// connection from before may look open and be gone.
const SLEPT: Duration = Duration::from_secs(20);
/// The largest message that is read.
const MOST: usize = 64 * 1024 * 1024;
/// This many connections in a row that brought no answer, and the queries are asked by themselves as well.
const IN_VAIN: u32 = 3;

pub enum Heard {
    /// What the query with this number answers now.
    Answer(usize, Value),
    /// The backend will not answer one of them, in its own words, or not this machine. Nothing comes after it.
    Refused(Problem),
}

/// Held for as long as somebody listens.
pub struct Live(#[allow(dead_code)] Arc<()>);

/// Watches these queries, each a function's name and its arguments, and tells what is heard, from a thread of its own.
pub fn open(home: Arc<Home>, queries: Vec<(&'static str, Value)>, told: impl Fn(Heard) + Send + 'static) -> Live {
    let held = Arc::new(());
    let wanted = Arc::downgrade(&held);
    let session = sys::uuid().unwrap_or_default();
    let mut line = Line { home, queries, told, wanted, session, began: Instant::now(), made: 0, why: "InitialConnect", in_vain: 0 };
    std::thread::spawn(move || line.run());
    Live(held)
}

struct Line<T> {
    home: Arc<Home>,
    queries: Vec<(&'static str, Value)>,
    told: T,
    wanted: Weak<()>,
    /// One and the same on every connection of this watching.
    session: String,
    began: Instant,
    made: u32,
    /// Why the last connection ended, which the backend is told with the next.
    why: &'static str,
    /// Connections since the last that was answered.
    in_vain: u32,
}

/// Why a connection is over.
enum Over {
    /// Nothing took it.
    Nobody,
    Lost,
    /// The token was turned away.
    Token,
    Refused(Problem),
    /// Nobody listens any more.
    Unwanted,
}
impl From<io::Error> for Over {
    fn from(_: io::Error) -> Over {
        Over::Lost
    }
}

/// Tells from the time between two looks whether this computer slept.
struct Awake(SystemTime);
impl Awake {
    fn slept(&mut self) -> bool {
        // The clock of the day goes on while a computer sleeps, which the other need not do
        std::mem::replace(&mut self.0, SystemTime::now()).elapsed().is_ok_and(|e| e > SLEPT)
    }
}

/// A token other than the one that was turned away. It may take a while.
fn token(home: &Home, place: &Place, not: Option<&str>) -> Tried<Token> {
    match token::token(home, place, false) {
        Ok(kept) if not == Some(&kept.said) => token::token(home, place, true),
        other => other,
    }
}

impl<T: Fn(Heard)> Line<T> {
    fn wanted(&self) -> bool {
        self.wanted.strong_count() > 0
    }

    fn run(&mut self) {
        let mut not: Option<String> = None;
        while self.wanted() {
            let place = Place::find(&self.home);
            let here = place.as_ref().is_ok_and(|place| place.own);
            let over = match place.and_then(|place| Ok((token(&self.home, &place, not.as_deref())?, place))) {
                Ok((token, place)) => {
                    let over = self.listen(&token, &place).unwrap_or_else(|over| over);
                    not = matches!(over, Over::Token).then_some(token.said);
                    over
                }
                // It is not one of It's machines any more, and It says so itself
                Err(problem) if problem.refused => Over::Refused(problem),
                Err(_) => Over::Nobody,
            };
            match over {
                Over::Unwanted => return,
                Over::Refused(problem) => return (self.told)(Heard::Refused(problem)),
                Over::Nobody => {}
                Over::Lost | Over::Token => {
                    self.why = if not.is_some() { "AuthError" } else { "Lost" };
                    if self.in_vain >= IN_VAIN && !self.ask() {
                        return;
                    }
                }
            }
            // Longer each time, and never the same for two that listen: It started again would
            // otherwise be asked by all of them in one moment. Its own computer costs nothing to ask,
            // so there it stays short, and what was done just after It is back is heard soon
            let most = if here { 1.0 } else { 10.0 };
            self.pause(Duration::from_secs_f64((0.1 * f64::from(1 << self.in_vain.min(8))).min(most) * (0.5 + sys::chance())));
            self.in_vain += 1;
        }
    }
    fn pause(&self, long: Duration) {
        let (until, mut awake) = (Instant::now() + long, Awake(SystemTime::now()));
        while self.wanted() && !awake.slept() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return;
            }
            std::thread::sleep(left.min(LOOK));
        }
    }
    /// Asks each query by itself. False where that brought the last word.
    fn ask(&self) -> bool {
        for (i, (name, args)) in self.queries.iter().enumerate() {
            match call::call(&self.home, Kind::Query, name, args.clone()) {
                Ok(value) => (self.told)(Heard::Answer(i, value)),
                Err(problem) if problem.refused => {
                    (self.told)(Heard::Refused(problem));
                    return false;
                }
                Err(_) => {}
            }
        }
        true
    }

    /// One connection, from its opening to its end.
    fn listen(&mut self, token: &Token, place: &Place) -> Result<Over, Over> {
        let at = &place.api;
        let mut socket = Socket::open(at)?;
        let connect = object([
            ("type", text("Connect")),
            ("sessionId", text(&self.session)),
            ("connectionCount", Value::Number(self.made.into())),
            ("lastCloseReason", text(self.why)),
            ("clientTs", Value::Number(self.began.elapsed().as_millis() as f64)),
        ]);
        self.made += 1;
        let watched = self.queries.iter().enumerate().map(|(i, (name, args))| {
            object([("type", text("Add")), ("queryId", Value::Number(i as f64)), ("udfPath", text(name)), ("args", Value::List(vec![args.clone()]))])
        });
        let watch = object([
            ("type", text("ModifyQuerySet")),
            ("baseVersion", Value::Number(0.0)),
            ("newVersion", Value::Number(1.0)),
            ("modifications", Value::List(watched.collect())),
        ]);
        // In one piece, no part of which the network then holds back for the rest
        socket.write(&[connect, shown(&token.said, 0), watch].iter().flat_map(|m| frame(1, &m.json())).collect::<Vec<_>>())?;

        let opened = Instant::now();
        let mut answered = vec![false; self.queries.len()];
        let mut parts = Parts::default();
        let mut stands = Some((0.0, 0.0, "AAAAAAAAAAA=".to_string()));
        // The token is renewed a while before it runs out, each time at a moment of its own: the first
        // that does it keeps the new one for all others. It is asked for beside this thread, which
        // goes on listening however long that takes
        let (mut shows, mut old) = (token.said.clone(), old_at(token));
        let (mut identity, mut trouble) = (1, 1.0);
        let mut coming: Option<Receiver<Tried<Token>>> = None;
        let mut awake = Awake(SystemTime::now());
        loop {
            if !self.wanted() {
                return Ok(Over::Unwanted);
            }
            let unanswered = answered.contains(&false) && opened.elapsed() > FIRST;
            if awake.slept() || socket.heard.elapsed() > SILENT || unanswered {
                return Ok(Over::Lost);
            }
            match coming.as_ref().map(Receiver::try_recv) {
                None if now() > old => {
                    let (says, hears) = channel();
                    let (home, place) = (self.home.clone(), place.clone());
                    std::thread::spawn(move || says.send(self::token(&home, &place, None)));
                    coming = Some(hears);
                }
                None | Some(Err(TryRecvError::Empty)) => {}
                Some(Ok(Ok(fresh))) => {
                    (coming, old) = (None, old_at(&fresh));
                    if fresh.said != shows {
                        socket.write(&frame(1, &shown(&fresh.said, identity).json()))?;
                        (shows, identity, trouble) = (fresh.said, identity + 1, 1.0);
                    }
                }
                Some(Ok(Err(problem))) if problem.refused => return Ok(Over::Refused(problem)),
                Some(_) => {
                    (coming, old) = (None, now() + trouble);
                    trouble = (trouble * 2.0f64).min(30.0);
                }
            }
            let Some(message) = socket.message(Instant::now() + LOOK)? else { continue };
            let Some(message) = parts.whole(js::parse(&message).map_err(|_| Over::Lost)?)? else { continue };
            match message.get("type").and_then(Value::str) {
                Some("Transition") => {
                    // Each begins where the one before it ended. One that does not says that something
                    // in between never came, and everything is asked afresh
                    let version = |key| {
                        let v: &Value = message.get(key)?;
                        Some((v.get("querySet")?.number()?, v.get("identity")?.number()?, v.get("ts")?.str()?.to_owned()))
                    };
                    if stands != version("startVersion") {
                        return Ok(Over::Lost);
                    }
                    stands = version("endVersion");
                    for change in message.get("modifications").and_then(Value::list).unwrap_or_default() {
                        let query = change.get("queryId").and_then(Value::number).map(|n| n as usize).filter(|n| *n < answered.len());
                        match (query, change.get("type").and_then(Value::str)) {
                            (Some(i), Some("QueryUpdated")) => {
                                let value = change.get("value").cloned().unwrap_or(Value::Null).convex().map_err(|_| Over::Lost)?;
                                (self.told)(Heard::Answer(i, value));
                                answered[i] = true;
                            }
                            (Some(i), Some("QueryFailed")) => {
                                let words = change.get("errorMessage").and_then(Value::text).unwrap_or_default();
                                let words = [format!("[CONVEX Q({})] ", self.queries[i].0).as_bytes(), words].concat();
                                return Ok(Over::Refused(call::refusal(change.given("errorData"), &words, &at.said)));
                            }
                            // One that is watched is not taken away. What is new in the protocol is not passed over
                            _ => return Ok(Over::Lost),
                        }
                    }
                    if !answered.contains(&false) {
                        self.in_vain = 0;
                    }
                }
                Some("Ping") => {}
                Some("AuthError") => return Ok(Over::Token),
                // It ends the connection itself after an error it takes for fatal
                _ => return Ok(Over::Lost),
            }
        }
    }
}

/// By this machine's clock, in seconds since 1970, as a token says when it runs out.
fn now() -> f64 {
    crate::usage::now().map_or(0.0, |now| now.as_secs_f64())
}
/// When a token is to be renewed: up to half a minute before it runs out, or halfway there.
fn old_at(token: &Token) -> f64 {
    token.ends - (15.0 + 15.0 * sys::chance()).min((token.ends - now()) / 2.0)
}

/// The message that shows a token, in the place of the one shown before it.
fn shown(token: &str, identity: u32) -> Value {
    object([("type", text("Authenticate")), ("tokenType", text("User")), ("value", text(token)), ("baseVersion", Value::Number(identity.into()))])
}

/// A message too large to be sent at once comes in parts, each the next piece of its text.
#[derive(Default)]
struct Parts {
    of: Option<(Text, f64)>,
    had: f64,
    text: Text,
}
impl Parts {
    /// The message, once all of it is there.
    fn whole(&mut self, message: Value) -> Result<Option<Value>, Over> {
        if message.get("type").and_then(Value::str) != Some("TransitionChunk") {
            return Ok(Some(message));
        }
        let number = |key| message.get(key).and_then(Value::number).ok_or(Over::Lost);
        let words = |key| message.get(key).and_then(Value::text).ok_or(Over::Lost);
        let of = (words("transitionId")?.to_vec(), number("totalParts")?);
        let total = of.1;
        if *self.of.get_or_insert_with(|| of.clone()) != of || self.had != number("partNumber")? || self.text.len() > MOST {
            return Err(Over::Lost);
        }
        self.text.extend_from_slice(words("chunk")?);
        self.had += 1.0;
        if self.had < total {
            return Ok(None);
        }
        let all = std::mem::take(self);
        js::parse(&all.text).map(Some).map_err(|_| Over::Lost)
    }
}

// ---------- the WebSocket ----------

struct Socket {
    stream: Stream,
    /// What has arrived and is no whole frame yet, and the frames so far of a message that comes in several.
    got: Vec<u8>,
    begun: Vec<u8>,
    heard: Instant,
}
impl Socket {
    fn open(at: &Address) -> Result<Socket, Over> {
        let until = Instant::now() + FIRST;
        let mut stream = at.connect(until).map_err(|_| Over::Nobody)?;
        let mut key = [0; 16];
        sys::random(&mut key);
        let path = format!("/api/{}/sync", CONVEX_CLIENT.trim_start_matches("npm-"));
        let key = encode(&key, PLAIN);
        let headers =
            [("connection", "Upgrade"), ("host", &at.name()), ("sec-websocket-key", &*key), ("sec-websocket-version", "13"), ("upgrade", "websocket")];
        stream.write_all(&http::request("GET", &path, &headers, b""), until)?;
        let mut socket = Socket { stream, got: Vec::new(), begun: Vec::new(), heard: Instant::now() };
        // The answer's first lines say whether it is taken. The proof of having read the key says
        // nothing of who answers, and what answers without speaking the protocol is soon found out
        loop {
            if let Some(end) = socket.got.windows(4).position(|w| w == b"\r\n\r\n") {
                let taken = socket.got.starts_with(b"HTTP/1.1 101 ");
                socket.got.drain(..end + 4);
                return if taken { Ok(socket) } else { Err(Over::Lost) };
            }
            if socket.got.len() > 64 * 1024 || !socket.more(until)? {
                return Err(Over::Lost);
            }
        }
    }
    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.stream.write_all(bytes, Instant::now() + FIRST)
    }
    /// Waits for more. False where none came until then.
    fn more(&mut self, until: Instant) -> io::Result<bool> {
        let mut piece = [0; 16 * 1024];
        match self.stream.read(&mut piece, until) {
            Ok(0) => Err(ErrorKind::UnexpectedEof.into()),
            Ok(n) => {
                self.got.extend_from_slice(&piece[..n]);
                self.heard = Instant::now();
                Ok(true)
            }
            Err(e) if e.kind() == ErrorKind::TimedOut => Ok(false),
            Err(e) => Err(e),
        }
    }
    /// The next whole message, or nothing where none came until then.
    fn message(&mut self, until: Instant) -> io::Result<Option<Text>> {
        let odd = || io::Error::from(ErrorKind::InvalidData);
        loop {
            while let Some((last, kind, carried)) = unframe(&mut self.got).ok_or_else(odd)? {
                match kind {
                    0..=2 => {
                        self.begun.extend_from_slice(&carried);
                        if self.begun.len() > MOST {
                            return Err(odd());
                        }
                        if last {
                            return Ok(Some(std::mem::take(&mut self.begun)));
                        }
                    }
                    8 => return Err(ErrorKind::ConnectionAborted.into()),
                    9 => self.write(&frame(10, &carried))?,
                    _ => {}
                }
            }
            if !self.more(until)? {
                return Ok(None);
            }
        }
    }
}

/// How long what a frame carries is, as it stands after the frame's first byte: in one byte, in two after 126 or in eight after 127.
fn length(got: &[u8]) -> Option<(usize, usize)> {
    Some(match got.get(1)? {
        126 => (4, u16::from_be_bytes(got.get(2..4)?.try_into().ok()?).into()),
        127 => (10, usize::try_from(u64::from_be_bytes(got.get(2..10)?.try_into().ok()?)).unwrap_or(usize::MAX)),
        n => (2, (*n).into()),
    })
}
/// A frame as a client sends one, whole and masked with four random bytes.
fn frame(kind: u8, carried: &[u8]) -> Vec<u8> {
    let mut out = vec![0x80 | kind];
    match carried.len() {
        n @ 0..126 => out.push(0x80 | n as u8),
        n @ 126..0x1_0000 => out.extend([0x80 | 126].into_iter().chain((n as u16).to_be_bytes())),
        n => out.extend([0x80 | 127].into_iter().chain((n as u64).to_be_bytes())),
    }
    let mut mask = [0; 4];
    sys::random(&mut mask);
    out.extend(mask);
    out.extend(carried.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m));
    out
}
/// A frame: whether it is the last of its message, its kind, and what it carries.
type Frame = (bool, u8, Vec<u8>);
/// Takes the next frame off what has arrived, once all of it is there. Nothing at all where it is none a server sends.
fn unframe(got: &mut Vec<u8>) -> Option<Option<Frame>> {
    let [first, second, ..] = got[..] else { return Some(None) };
    let kind = first & 15;
    // Nothing was agreed that would use the three bits between, a server never masks, and what is said beside the messages is short
    if first & 0x70 != 0 || second & 0x80 != 0 || kind >= 8 && (second > 125 || first & 0x80 == 0) {
        return None;
    }
    let Some((from, long)) = length(got) else { return Some(None) };
    if long > MOST {
        return None;
    }
    if got.len() < from + long {
        return Some(None);
    }
    let rest = got.split_off(from + long);
    let mut whole = std::mem::replace(got, rest);
    whole.drain(..from);
    Some(Some((first & 0x80 != 0, kind, whole)))
}
