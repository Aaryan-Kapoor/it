//! How the door listens: HTTP/1.1 as a browser or a program speaks it, a thread for each connection.
//!
//! Every answer is made by the door. What is no request at all, or could be read in two ways, is
//! given none: its connection is closed. The one exception is a request whose headers are longer
//! than are taken, which is said, and what is said of it carries what every answer on that port does.

use super::address::{Path, is_loopback};
use super::door::Door;
use super::small::{Tried, holds, stops};
use crate::http::{self, Body, Fault, Headers, Length, Step};
use crate::maps::Map;
use crate::sys::{Listener, Port, Stream};
use std::borrow::Cow;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

/// The most a request's headers may come to: what the site's own requests carry, and room for the cookies of every other program on this machine, which a browser sends the door too.
const HEADERS_MOST: usize = 16 * 1024;
const HEADERS: Duration = Duration::from_secs(15);
/// How long a connection on which nothing is asked is kept, and how long an answer may stand still.
pub const IDLE: Duration = Duration::from_secs(60);
/// How much of a request that was answered before it had all arrived is still taken off the
/// connection, and for how long. A caller that sends its whole body before it reads anything can
/// read its answer only if the rest was taken.
const UNREAD_MOST: u64 = 32 * 1024 * 1024;
const UNREAD: Duration = Duration::from_secs(2);
/// How long nothing more of such a request may arrive before it is taken to have stopped arriving.
const QUIET: Duration = Duration::from_millis(250);
const PIECE: usize = 64 * 1024;
/// How many connections there may be at once, and how many of them from one address that is not this machine's own: each has a thread, and nobody may take them all.
const CONNECTIONS: usize = 2000;
const FROM_ONE: usize = 200;
/// A device has as many addresses as it likes under one beginning of an IPv6 one, and so do all the others of a home: they have so many together.
const FROM_LINK: usize = 1000;
/// How many there may be from everybody else together, so that whoever is at this computer always finds room.
const FROM_OTHERS: usize = 1500;
/// How many bytes of the requests that are read whole may be in memory at once, and how many of those everybody else may take.
const GATHERED: usize = 128 << 20;
const GATHERED_OTHERS: usize = 96 << 20;

// ---------- what is asked and answered ----------

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Broken {
    /// Whoever was sending it went away, or it broke off.
    Gone,
    TooLong,
    TooSlow,
    /// There is too much in memory already of what others are sending.
    NoRoom,
}
/// A small body, read whole, which is counted for as long as it is held.
#[derive(Default)]
pub struct Gathered(Vec<u8>);
static HELD: AtomicUsize = AtomicUsize::new(0);
impl Gathered {
    /// The bytes themselves, to be handed on, and counted no more.
    pub fn bytes(mut self) -> Vec<u8> {
        HELD.fetch_sub(self.0.len(), Ordering::Relaxed);
        std::mem::take(&mut self.0)
    }
}
impl std::ops::Deref for Gathered {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        &self.0
    }
}
impl Drop for Gathered {
    fn drop(&mut self) {
        HELD.fetch_sub(self.0.len(), Ordering::Relaxed);
    }
}
/// What a request carries, read a piece at a time and no faster than it is taken. It may be held to so many bytes and so long.
pub struct BodyIn<'a> {
    from: From<'a>,
    /// Whether there is a body at all: a request for an empty file may arrive with none.
    pub any: bool,
    most: u64,
    until: Instant,
    /// For how long nothing more of it may arrive.
    pub still: Duration,
    /// How much may be in memory of all such bodies for this one to be gathered too.
    room: usize,
}
enum From<'a> {
    Whole(Option<Vec<u8>>),
    Wire(&'a mut Wire),
}
impl BodyIn<'_> {
    pub fn whole(bytes: Option<Vec<u8>>) -> BodyIn<'static> {
        BodyIn {
            any: bytes.is_some(),
            from: From::Whole(bytes.filter(|b| !b.is_empty())),
            most: u64::MAX,
            until: Instant::now() + IDLE,
            still: IDLE,
            room: GATHERED,
        }
    }
    /// The same body, cut off once it is longer than it may be or has taken longer than it may.
    pub fn held(&mut self, most: u64, time: Duration) {
        (self.most, self.until) = (most, Instant::now() + time);
    }
    /// The next of it if it comes so soon, and nothing said where it does not.
    #[cfg(feature = "lab")]
    pub fn within(&mut self, time: Duration) -> Option<Option<Result<Vec<u8>, Broken>>> {
        let (whole, soon) = (self.until, Instant::now() + time);
        if let From::Wire(wire) = &mut self.from
            && soon < whole
            && wire.got.is_empty()
            && matches!(wire.body.next(&mut wire.got), Ok(Step::More))
            && http::more(&mut wire.stream, &mut wire.got, soon).is_err_and(|e| e.kind() == std::io::ErrorKind::TimedOut)
        {
            return None;
        }
        Some(self.next())
    }
    /// All of a small body.
    pub fn gathered(&mut self, most: u64) -> Result<Gathered, Broken> {
        self.most = most;
        let (room, mut all) = (self.room, Gathered::default());
        for piece in self.by_ref() {
            let piece = piece?;
            all.0.extend_from_slice(&piece);
            let held = HELD.fetch_add(piece.len(), Ordering::Relaxed) + piece.len();
            if stops!("what strangers send does not take all the memory", held > room) {
                return Err(Broken::NoRoom);
            }
        }
        Ok(all)
    }
}
impl Iterator for BodyIn<'_> {
    type Item = Result<Vec<u8>, Broken>;
    fn next(&mut self) -> Option<Self::Item> {
        let got = match &mut self.from {
            From::Whole(bytes) => bytes.take().map(Ok),
            From::Wire(wire) => wire.piece(self.until.min(Instant::now() + self.still)),
        };
        let got = match got {
            Some(Ok(b)) if stops!("a body longer than it may be is not read on", b.len() as u64 > self.most) => Some(Err(Broken::TooLong)),
            Some(Ok(b)) => {
                self.most = self.most.saturating_sub(b.len() as u64);
                Some(Ok(b))
            }
            other => other,
        };
        if matches!(got, Some(Err(_))) {
            self.from = From::Whole(None);
        }
        got
    }
}
/// A request as it arrived.
pub struct Request<'a> {
    pub method: String,
    /// What was asked for, as it was sent: a path and query, or an address written out in full.
    pub target: String,
    /// The path and query it means, once the door has read the target.
    pub path: Path,
    pub headers: Headers,
    pub body: BodyIn<'a>,
    pub port: u16,
    /// The caller's own address, from the connection and never from a header.
    pub address: String,
}
impl Request<'_> {
    /// Whether a program on this machine asks, and none that hands on what somebody elsewhere asks, as Tailscale's does.
    pub fn from_here(&self) -> bool {
        is_loopback(&self.address) && !self.headers.has("x-forwarded-for")
    }
    pub fn header(&self, name: &str) -> Option<String> {
        self.headers.said(name)
    }
}

type Pieces = Box<dyn FnMut() -> Option<Tried<Vec<u8>>> + Send>;
/// What an answer carries.
pub enum BodyOut {
    Empty,
    Full(Cow<'static, [u8]>),
    /// Asked for one piece after another as they are taken, with nothing said here of how long all of it is.
    Pieces(Pieces),
}
impl Iterator for BodyOut {
    type Item = Tried<Vec<u8>>;
    fn next(&mut self) -> Option<Self::Item> {
        match self {
            BodyOut::Pieces(next) => next(),
            _ => match std::mem::replace(self, BodyOut::Empty) {
                BodyOut::Full(b) if !b.is_empty() => Some(Ok(b.into_owned())),
                _ => None,
            },
        }
    }
}
pub struct Answer {
    pub status: u16,
    pub headers: Headers,
    pub body: BodyOut,
}
impl Answer {
    pub fn of(status: u16, says: &[(&str, &str)], body: BodyOut) -> Answer {
        says.iter().fold(Answer { status, headers: Headers::default(), body }, |a, (name, value)| a.with(name, value))
    }
    pub fn with(mut self, name: &str, value: &str) -> Answer {
        // What cannot stand in a header is not put in one
        if holds!("what cannot stand in a header is not put in one", http::printable(value.as_bytes())) {
            self.headers.set(name, value);
        }
        self
    }
}
/// The words after a status, as they are written everywhere.
fn status_said(status: u16) -> &'static str {
    match status {
        100 => "Continue",
        200 => "OK",
        204 => "No Content",
        206 => "Partial Content",
        303 => "See Other",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        406 => "Not Acceptable",
        408 => "Request Timeout",
        409 => "Conflict",
        411 => "Length Required",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        416 => "Range Not Satisfiable",
        421 => "Misdirected Request",
        426 => "Upgrade Required",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        507 => "Insufficient Storage",
        _ => "",
    }
}
/// The day of the calendar so many days after the first of 1970, worked out by years that begin in March.
pub fn calendar(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    (yoe + z.div_euclid(146_097) * 400 + (m <= 2) as i64, m, d)
}
/// The date as HTTP writes it.
fn date() -> String {
    let s = super::small::now_s();
    let (days, t) = (s.div_euclid(86_400), s.rem_euclid(86_400));
    let (y, m, d) = calendar(days);
    const DAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    format!("{}, {d:02} {} {y} {:02}:{:02}:{:02} GMT", DAYS[days.rem_euclid(7) as usize], MONTHS[m as usize - 1], t / 3600, t / 60 % 60, t % 60)
}

// ---------- one connection ----------

/// What arrives on a connection: the bytes that have been read and not yet used, and how much of the request at hand is still to come.
pub struct Wire {
    stream: Stream,
    got: Vec<u8>,
    body: Body,
}
impl Wire {
    /// The next of what a request carries, or nothing once all of it has been read.
    fn piece(&mut self, until: Instant) -> Option<Result<Vec<u8>, Broken>> {
        loop {
            match self.body.next(&mut self.got) {
                Ok(Step::End) => return None,
                Ok(Step::Piece(piece)) => return Some(Ok(piece)),
                Err(_) => return Some(Err(Broken::Gone)),
                Ok(Step::More) => match http::more(&mut self.stream, &mut self.got, until) {
                    Ok(n) if n > 0 => {}
                    Err(e) if e.kind() == std::io::ErrorKind::TimedOut => return Some(Err(Broken::TooSlow)),
                    _ => return Some(Err(Broken::Gone)),
                },
            }
        }
    }
    /// Takes what is still on its way of a request that is being answered already, and throws it away. It is not waited for once `enough` says so and nothing has come for a moment.
    fn drain(&mut self, enough: impl Fn() -> bool) -> Drained {
        let (until, mut left) = (Instant::now() + UNREAD, UNREAD_MOST);
        loop {
            match self.piece(until.min(Instant::now() + QUIET)) {
                None => return Drained::Whole,
                Some(Err(Broken::Gone)) => return Drained::Over,
                Some(Ok(piece)) if piece.len() as u64 <= left => left -= piece.len() as u64,
                Some(Err(Broken::TooSlow)) if Instant::now() < until && !enough() => {}
                _ => return Drained::Still,
            }
        }
    }
    /// Ends a connection so that what was last said on it can be read: what is still on its way is taken off it for a moment, since a connection closed with something unread on it is reset.
    fn leave(&mut self) {
        self.stream.shutdown(std::net::Shutdown::Write);
        let (until, mut left) = (Instant::now() + UNREAD, UNREAD_MOST as usize);
        loop {
            self.got.clear();
            match http::more(&mut self.stream, &mut self.got, until) {
                Ok(n) if n > 0 && n <= left => left -= n,
                _ => return,
            }
        }
    }
}

/// What became of the rest of a request that was answered before it had all arrived.
#[derive(PartialEq)]
enum Drained {
    /// It all came, and another may follow it.
    Whole,
    /// Nothing more of it comes, and nothing after it.
    Over,
    /// It is still arriving, or no more is waited for.
    Still,
}

/// Writes an answer out, a piece at a time and no faster than it is taken. Answers whether all of it went and the connection can go on: a part is never passed off as the whole, so whoever is sent one has the connection closed on them.
fn send(out: &mut Stream, answer: Answer, bodiless: bool, keep: bool, old: bool) -> bool {
    let Answer { status, mut headers, mut body } = answer;
    let bodiless = bodiless || matches!(status, 204 | 304);
    let long = match &body {
        BodyOut::Empty => Some(0),
        BodyOut::Full(b) => Some(b.len()),
        BodyOut::Pieces(_) => None,
    };
    let mut pieces = false;
    match long {
        _ if headers.has("content-length") || matches!(status, 204 | 304) => {}
        Some(long) => headers.add("content-length", long.to_string()),
        None if bodiless => {}
        // One written before there were pieces is told the end of an answer by the connection's
        None if old => {}
        None => {
            pieces = true;
            headers.add("transfer-encoding", "chunked");
        }
    }
    let by_closing = long.is_none() && old && !headers.has("content-length");
    headers.add("date", date());
    headers.add("connection", if keep && !by_closing { "keep-alive" } else { "close" });
    let mut held = http::head(&["HTTP/1.1 ", &status.to_string(), " ", status_said(status)], headers.iter(), PIECE);
    // An answer may take as long as it takes, but not stand still
    let mut put = |bytes: &[u8]| bytes.chunks(PIECE).all(|some| out.write_all(some, Instant::now() + IDLE).is_ok());
    if bodiless {
        return put(&held);
    }
    loop {
        let piece = match body.next() {
            Some(Ok(piece)) if piece.is_empty() => continue,
            Some(Ok(piece)) => piece,
            // What was being sent failed part of the way
            Some(Err(_)) => {
                put(&held);
                return !stops!("a part of an answer is never passed off as the whole", true);
            }
            None => {
                if pieces {
                    held.extend_from_slice(b"0\r\n\r\n");
                }
                return put(&held) && !by_closing;
            }
        };
        if pieces {
            held.extend_from_slice(format!("{:x}\r\n", piece.len()).as_bytes());
        }
        // A small piece goes with what is before it, and a large one is not copied to
        if piece.len() <= PIECE {
            held.extend_from_slice(&piece);
        } else {
            if !put(&held) || !put(&piece) {
                return false;
            }
            held.clear();
        }
        if pieces {
            held.extend_from_slice(b"\r\n");
        }
        // What is all here goes out in one with its end
        if matches!(body, BodyOut::Pieces(_)) {
            if !put(&held) {
                return false;
            }
            held.clear();
        }
    }
}

/// Whether a header that lists words has this one among them.
fn names(list: &str, word: &str) -> bool {
    list.split(',').any(|n| n.trim_matches([' ', '\t']).eq_ignore_ascii_case(word))
}
/// Whether nothing more is to come on the connection a request came by.
pub fn is_last(asked: &http::Asked) -> bool {
    let said = asked.headers.said("connection").unwrap_or_default();
    names(&said, "close") || (asked.old && !names(&said, "keep-alive"))
}

/// One connection, for as long as it lasts.
fn connection(stream: Stream, mut out: Stream, door: &Door, port: u16, address: &str) {
    let mut wire = Wire { stream, got: Vec::new(), body: Body::of(Length::Bytes(0)) };
    loop {
        let headers = if stops!("headers that do not arrive are given up on", true) { HEADERS.min(door.patience) } else { HEADERS * 1000 };
        let mut until = Instant::now() + if wire.got.is_empty() { IDLE } else { headers };
        let asked = loop {
            #[cfg(feature = "lab")]
            let most = if port == door.port || port == door.port + 1 { HEADERS_MOST } else { 1 << 20 };
            #[cfg(not(feature = "lab"))]
            let most = HEADERS_MOST;
            match http::asked_in(&mut wire.got, most) {
                Ok(Some(asked)) => break asked,
                Ok(None) => {
                    let first = wire.got.is_empty();
                    if !http::more(&mut wire.stream, &mut wire.got, until).is_ok_and(|n| n > 0) {
                        return;
                    }
                    if first {
                        until = Instant::now() + headers;
                    }
                }
                Err(Fault::TooLong) => {
                    send(&mut out, door.too_long(port), false, false, false);
                    return wire.leave();
                }
                Err(_) => return,
            }
        };
        wire.body = Body::of(asked.length);
        let early = !wire.got.is_empty();
        let said = |name: &str| asked.headers.said(name).unwrap_or_default();
        let (head, old) = (asked.method == "HEAD", asked.old);
        // One that expects to be told to go on before it sends its body is told so, but on the pages'
        // port: that would be the one thing to leave that port without saying that what the port sends
        // is a sandboxed document. It is answered there as it stands
        let waits = said("expect").eq_ignore_ascii_case("100-continue") && !old;
        let unsent = waits && holds!("nothing leaves the pages' port that does not say it is a sandboxed document", port != door.port);
        if waits && !unsent && !wire.body.whole() && out.write_all(b"HTTP/1.1 100 Continue\r\n\r\n", Instant::now() + IDLE).is_err() {
            return;
        }
        let last = unsent || is_last(&asked);
        // Only a WebSocket is carried on. Any other request that offers to change protocol is answered as the plain request it also is
        let live = names(&said("connection"), "upgrade") && said("upgrade").eq_ignore_ascii_case("websocket");
        let any = !(unsent || wire.body.whole() || head || asked.method == "GET");
        let mut request = Request {
            path: Path::read("/"),
            method: asked.method,
            target: asked.target,
            headers: asked.headers,
            body: BodyIn {
                any,
                from: if any { From::Wire(&mut wire) } else { From::Whole(None) },
                most: u64::MAX,
                until: Instant::now() + door.request_time(),
                still: IDLE,
                room: if is_loopback(address) { GATHERED } else { GATHERED_OTHERS },
            },
            port,
            address: address.to_string(),
        };
        if live {
            let refused = match door.live(&mut request, early) {
                Err(refused) => refused,
                Ok(key) => match super::live::carry(door, &request.path.path, &key, &request.headers, &mut out) {
                    Ok(()) => return,
                    Err(()) => door.carried(port, Answer::of(502, &[], BodyOut::Empty)),
                },
            };
            send(&mut out, refused, false, false, false);
            return wire.leave();
        }
        let answer = door.answer(&mut request);
        // What the caller is still sending is taken off the connection meanwhile and thrown away, for a
        // moment. A request that had not all arrived by the end of it is not waited for any further, and
        // neither is its caller, however much of the answer is still to be taken
        let sent = AtomicBool::new(false);
        let gone_well = if wire.body.whole() {
            send(&mut out, answer, head, !last, old)
        } else {
            std::thread::scope(|scope| {
                let drained = scope.spawn(|| {
                    let came = wire.drain(|| last && sent.load(Ordering::SeqCst));
                    if stops!("a caller that never ends its request does not keep its connection", came == Drained::Still) && !sent.load(Ordering::SeqCst) {
                        wire.stream.shutdown(std::net::Shutdown::Both);
                    }
                    came == Drained::Whole
                });
                let went = send(&mut out, answer, head, !last, old);
                sent.store(true, Ordering::SeqCst);
                drained.join().unwrap_or(false) && went
            })
        };
        if last || !gone_well {
            return wire.leave();
        }
    }
}

// ---------- the ports ----------

/// Every connection there is, by the place it came by, so that all of a place's can be ended with it.
#[derive(Default)]
pub struct Open(Mutex<Connections>);
/// How many there have been, and those there are by their numbers: the place each came by, from which address, and itself.
type Connections = (u64, Map<u64, (u64, String, Stream)>);
impl Open {
    fn with<T>(&self, work: impl FnOnce(&mut Connections) -> T) -> T {
        work(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }
    /// Takes one more in, or not where there are too many.
    fn add(&self, place: u64, address: &str, stream: Stream) -> Option<u64> {
        self.with(|(next, all)| {
            if full(all.values().map(|(_, a, _)| a), address) {
                return None;
            }
            *next += 1;
            all.insert(*next, (place, address.to_string(), stream));
            Some(*next)
        })
    }
}
/// Whether there is no room for one more from an address, by the addresses of those there are. This machine's own is held to what there is for everybody alone.
fn full<'a>(have: impl Iterator<Item = &'a String>, address: &str) -> bool {
    let link = |address: &str| address.parse().ok().map(|a: std::net::Ipv6Addr| a.to_bits() >> 64);
    let (mut all, mut others, mut from_link, mut from_one) = (0, 0, 0, 0);
    for one in have {
        all += 1;
        others += !is_loopback(one) as usize;
        from_link += (link(address).is_some() && link(one) == link(address)) as usize;
        from_one += (one == address) as usize;
    }
    let full = all >= CONNECTIONS || !is_loopback(address) && (others >= FROM_OTHERS || from_link >= FROM_LINK || from_one >= FROM_ONE);
    stops!("nobody can take every connection the door has", full)
}
/// One port at one address, and every connection that came by it: all of it ends when it is closed.
pub struct Place {
    number: u64,
    open: Arc<Open>,
    listener: Arc<Listener>,
    closed: Arc<AtomicBool>,
    accepting: Option<std::thread::JoinHandle<()>>,
}
impl Place {
    pub fn listen(door: &Arc<Door>, open: &Arc<Open>, address: &str, port: u16) -> Tried<Place> {
        let (door, all) = (door.clone(), open.clone());
        Place::taking(open, address, port, move |number, taken| match taken {
            Ok((one, from)) => take(&door, &all, number, one, from.ip().to_canonical().to_string(), port),
            // One caller's loss, which is written down: the port is listened on as before
            Err(_) => {
                door.noted("accept_failed", None);
                std::thread::sleep(Duration::from_millis(50));
            }
        })
    }
    fn taking(open: &Arc<Open>, address: &str, port: u16, take: impl Fn(u64, std::io::Result<(Port, std::net::SocketAddr)>) + Send + 'static) -> Tried<Place> {
        use std::sync::atomic::AtomicU64;
        static NEXT: AtomicU64 = AtomicU64::new(1);
        // An address of one link has the link it is on written behind it, by its number
        let at = if address.contains(':') { format!("[{address}]:{port}") } else { format!("{address}:{port}") }.parse();
        let listener = Arc::new(Listener::bind(at.map_err(|_| super::small::Trouble::new("EINVAL"))?)?);
        let (number, closed) = (NEXT.fetch_add(1, Ordering::Relaxed), Arc::new(AtomicBool::new(false)));
        let place = |accepting| Place { number, open: open.clone(), listener: listener.clone(), closed: closed.clone(), accepting };
        let (listener, closed) = (listener.clone(), closed.clone());
        let accepting = std::thread::Builder::new().name("door".into()).stack_size(STACK).spawn(move || {
            loop {
                let taken = listener.next(LOOKS_UP);
                if closed.load(Ordering::SeqCst) {
                    return;
                }
                if let Some(one) = taken.transpose() {
                    take(number, one);
                }
            }
        })?;
        Ok(place(Some(accepting)))
    }
    /// Answers nobody more who comes by it, or came.
    fn closing(&self) {
        self.closed.store(true, Ordering::SeqCst);
        if stops!("whoever may no longer be answered is cut off at once", true) {
            self.open.with(|(_, all)| all.values().filter(|(place, ..)| *place == self.number).for_each(|(_, _, s)| s.shutdown(std::net::Shutdown::Both)));
        }
    }
    /// Closes several, which takes no longer than one.
    pub fn close(places: impl Iterator<Item = Vec<Place>>) {
        let places: Vec<Place> = places.flatten().collect();
        places.iter().for_each(Place::closing);
    }
    #[cfg(feature = "lab")]
    pub fn port(&self) -> u16 {
        self.listener.at().map_or(0, |at| at.port())
    }
}
/// Closes the port and ends every connection that came by it. The port is free again once this is done.
impl Drop for Place {
    fn drop(&mut self) {
        self.closing();
        self.listener.wake();
        // The port is held for as long as somebody waits at it, and could not be listened on again
        let _ = self.accepting.take().map(std::thread::JoinHandle::join);
        // And whoever was taken in just before that
        self.closing();
    }
}
const STACK: usize = 512 * 1024;
/// How often whoever waits for the next caller looks up, where none comes.
const LOOKS_UP: Duration = Duration::from_secs(1);
/// Answers one caller on a thread of its own.
fn take(door: &Arc<Door>, open: &Arc<Open>, place: u64, port_of: Port, address: String, port: u16) {
    let twins = Stream::of(port_of).and_then(|s| Ok((s.twin()?, s.twin()?, s)));
    let Ok((out, kept, stream)) = twins else { return door.noted("accept_failed", None) };
    let Some(number) = open.add(place, &address, kept) else { return door.noted("too_many_connections", None) };
    let (door, all) = (door.clone(), open.clone());
    let started = std::thread::Builder::new().stack_size(STACK).spawn(move || {
        /// A fault in one caller's answer ends that caller's connection and nothing else.
        struct Out(Arc<Open>, u64);
        impl Drop for Out {
            fn drop(&mut self) {
                self.0.with(|(_, all)| all.remove(&self.1));
            }
        }
        let _out = Out(all, number);
        connection(stream, out, &door, port, &address);
    });
    if started.is_err() {
        open.with(|(_, all)| all.remove(&number));
    }
}

// Only Linux has an address of its own machine that can be listened at and by which nobody comes
#[cfg(all(test, target_os = "linux"))]
#[test]
fn a_port_is_let_go_of_also_where_nobody_can_come_by_it() {
    let (open, nobody) = (Default::default(), "127.255.255.255");
    let place = Place::taking(&open, nobody, 0, |_, _| {}).unwrap();
    let at = place.listener.at().unwrap();
    assert!(crate::sys::connect_to(at, Instant::now() + Duration::from_secs(1)).is_err());
    Place::close([vec![place]].into_iter());
    assert!(Place::taking(&open, nobody, at.port(), |_, _| {}).is_ok());
}
#[cfg(test)]
#[test]
fn nobody_can_have_every_connection() {
    let mut have: Vec<String> = vec![];
    let mut come = |address: &str, many: usize| {
        let before = have.len();
        for _ in 0..many {
            if !full(have.iter(), address) {
                have.push(address.into());
            }
        }
        (have.len() - before, have.len())
    };
    assert_eq!(come("192.168.1.5", FROM_ONE + 5), (FROM_ONE, FROM_ONE));
    assert_eq!(come("192.168.1.6", 1).0, 1);
    assert_eq!(come("127.0.0.1", FROM_ONE * 3).0, FROM_ONE * 3);
    for n in 0..20 {
        come(&format!("10.0.0.{n}"), FROM_ONE);
    }
    assert_eq!(come("127.0.0.1", 1), (0, CONNECTIONS));
}
#[cfg(test)]
#[test]
fn whoever_is_at_this_computer_finds_room_however_many_addresses_a_stranger_has() {
    let mut have: Vec<String> = vec![];
    let mut come = |address: String| {
        let room = !full(have.iter(), &address);
        have.extend(room.then_some(address));
        room
    };
    // One address, and then the others of its link
    assert_eq!((0..FROM_ONE * 2).filter(|_| come("fd00::a:1".into())).count(), FROM_ONE);
    assert_eq!((0..FROM_LINK * 2).filter(|n| come(format!("fd00::b:{n:x}"))).count(), FROM_LINK - FROM_ONE);
    let others = (0..=255).flat_map(|n| (0..20).map(move |_| format!("10.0.0.{n}"))).filter(|a| come(a.clone())).count();
    assert_eq!(others, FROM_OTHERS - FROM_LINK);
    assert!(!come("192.168.1.5".into()) && come("127.0.0.1".into()) && come("::1".into()));
}
#[cfg(test)]
#[test]
fn what_cannot_stand_in_a_header_is_not_put_in_one() {
    let answer = Answer::of(200, &[("a", "b\r\nset-cookie: c"), ("d", "e")], BodyOut::Empty);
    assert_eq!((answer.headers.has("a"), answer.headers.said("d")), (false, Some("e".into())));
}
#[cfg(test)]
#[test]
fn what_is_read_whole_is_counted_while_it_is_held() {
    let body = |room: usize| BodyIn { room, ..BodyIn::whole(Some(vec![b'x'; 1000])) }.gathered(2000);
    let one = body(1000).unwrap();
    assert_eq!(body(1999).err(), Some(Broken::NoRoom));
    let two = body(2000).unwrap();
    drop(one);
    assert_eq!((two.len(), body(2000).unwrap().bytes().len()), (1000, 1000));
    drop(two);
    assert!(body(1000).is_ok());
}
