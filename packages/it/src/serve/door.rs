//! The door: the one thing a browser, another screen or the command reaches. It listens on the
//! base port and on the port after it, which pages are shown from, and everything else It runs is
//! behind it and listens on this machine only.
//!
//! On the base port it serves the site, passes the browser's live connection, the pairing routes and
//! the calls of machines that joined on to the backend, gives the records out, takes uploads and the
//! backend's own messages for the content service, and has notifications sent for the backend. On the
//! pages' port every request is the content service's. Before any of that it looks at the name a
//! request was sent to: one that is not this machine's own is refused, which is what keeps a page on
//! some other site from reaching the door by a name that it points at this machine.

use super::address::{Path, host_of, in_tailnet, is_loopback, is_private, place_of};
use super::content::{self, Content, Part, https_port};
use super::export::Exports;
use super::site::{self, Site};
use super::small::{Trouble, holds, length, now_ms, stops};
use super::wire::{Answer, BodyIn, BodyOut, Broken, Gathered, IDLE, Request};
use crate::carried::{REQUEST_MOST, STILL_SANDBOX};
use crate::home::Home;
use crate::http::{self, Fault, Headers};
use crate::js::{self, Value, object, text};
use crate::maps::{Map, Set};
use crate::sys::Stream;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError, RwLock};
use std::time::{Duration, Instant};

/// The backend's three addresses for calling one of its functions, which is how a machine that joined
/// from another computer runs them. They and the live connection are all that is passed on under /api/.
const CALLS: [&str; 3] = ["/api/query", "/api/mutation", "/api/action"];
const TO_BACKEND: [&str; 4] = ["/display/signout", "/.well-known/jwks.json", "/cli/config", "/health"];
const METHODS: [&str; 7] = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
// Headers that are about the one connection a request or an answer came on, and about a proxy on
// it. They are never passed on, in either direction, and neither is any that a Connection header names.
const ONE_CONNECTION: [&str; 10] = [
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authentication-info",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];
// What else of a request goes no further. The door says those itself where they are due, so a
// caller's are dropped; and nothing of It goes by who Tailscale says asked.
const NOT_PASSED: [&str; 11] = [
    "host",
    "content-length",
    "expect",
    "accept-encoding",
    "forwarded",
    "via",
    "x-real-ip",
    "tailscale-user-login",
    "tailscale-user-name",
    "tailscale-user-profile-pic",
    "tailscale-headers-info",
];
/// The most a request may send where only a few words are expected: a code, a key, a ticket.
const SMALL: u64 = 64 * 1024;
/// The most the backend sends the content service in one message.
const CONTROL_MOST: u64 = 1024 * 1024;
/// The most one call of a function may carry.
const CALL_MOST: u64 = 4 * 1024 * 1024;
/// The most the backend's answer may come to: more than a whole page's state, or a list of every page.
const ANSWER_MOST: usize = 256 * 1024 * 1024;
const PATIENCE: Duration = Duration::from_secs(30);
const BACKEND: Duration = Duration::from_secs(30);
/// An action may check every file of a page, and is waited for longer than the command that asked waits.
const ACTION: Duration = Duration::from_secs(120);
/// A refusal is said once every ten minutes for each kind, with how many more there were in between.
const QUIET_MS: i64 = 600_000;
/// Where a code is traded, for a browser's session and for a machine's place, and where a browser asks what one is for.
const CODES: [&str; 3] = ["/session/redeem", "/session/code", "/bridge/enroll"];
/// How many codes one address may have refused in a minute before it is asked to wait out the rest of it, and how many addresses are counted at once.
const WRONG_MOST: u32 = 10;
const WRONG_MS: i64 = 60_000;
const WRONG_KEPT: usize = 10_000;

/// Whom the door answers, and by which names: what the settings say, and where this machine is now.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Stands {
    /// Whether it answers other machines at all; then either the tailnet's alone, or those of any private network this machine is on, or anybody's.
    pub network: bool,
    pub tailnet: bool,
    pub internet: bool,
    /// The machine's name on its tailnet, where Tailscale's own server on this machine takes https at that name and hands each request to the door.
    pub https: Option<String>,
    /// The names this machine answers to beside its own three.
    pub names: Set<String>,
}

/// The backend program's two ports on this machine: for function calls, and for HTTP.
///
/// Whoever has an account on this machine can listen at them while that program does not run. So
/// nothing is said to them, and no key is taken from them, but for as long as the whole program says,
/// in a file only this account can write (`OWN`), that it is It's own backend that answers there.
#[derive(Clone)]
pub struct Backend {
    pub api: u16,
    pub site: u16,
    /// It's folder, or nothing where a test stands in for the backend.
    pub home: Option<PathBuf>,
}
/// Has the number of the program with the door in it, which is not known beforehand and is another one with every start.
pub const OWN: &str = "backed.json";
impl Backend {
    pub fn connect(&self, port: u16, until: Instant) -> Result<Stream, Fault> {
        let said = |home: &PathBuf| Home::at(home.clone()).json(OWN).and_then(|n| n.get("door")?.number());
        let own = self.home.as_ref().is_none_or(|home| said(home) == Some(std::process::id() as f64));
        if !holds!("nothing is said to the backend's ports unless it is It's own backend that answers there", own) {
            return Err(Fault::Lost);
        }
        Ok(crate::sys::connect_port(port, until)?)
    }
}

pub struct Door {
    pub port: u16,
    pub backend: Backend,
    /// What the backend knows the door's own requests by.
    pub key: String,
    /// How long a request's body is waited for, where only a few words are expected.
    pub patience: Duration,
    /// And how long an upload on which nothing arrives, as where a phone's line ended without a word: until then its file takes no other part.
    pub still: Duration,
    pub home: Home,
    pub content: Content,
    pub site: Site,
    pub stands: RwLock<Stands>,
    pub say: super::log::Say,
    exports: Exports,
    /// When each thing was last said, and how many more like it there were since.
    said: Mutex<Map<String, (i64, u64)>>,
    /// Codes that were refused, counted for each address that sent them by itself, since when, and how many of them have been sent on and not yet answered.
    codes: Mutex<Map<String, (u32, i64, u32)>>,
    #[cfg(feature = "lab")]
    pub away: Option<super::lab::Away>,
}
/// Answers that end a request where it stands.
type Done = Result<Answer, Answer>;

/// The names in a header that is a list of them: each in lower case, and nothing that is not a name.
pub fn names_in(list: Option<&str>) -> Vec<String> {
    let name = |n: &String| !n.is_empty() && n.bytes().all(http::name_char);
    list.unwrap_or("").split(',').map(|n| n.trim().to_ascii_lowercase()).filter(name).collect()
}
/// Headers as they go on: without the ones given, and without any that their own Connection header names.
fn passed_on(from: &Headers, without: &[&str]) -> Headers {
    let mut headers = from.clone();
    let named: Set<String> = names_in(from.said("connection").as_deref()).into_iter().collect();
    if stops!("what is about one connection is not passed on", true) {
        headers.retain(|n| !ONE_CONNECTION.contains(&n) && !named.contains(n));
    }
    headers.retain(|n| !without.contains(&n));
    headers
}
/// The live connection, at the address the client library asks for it.
fn is_live(path: &str) -> bool {
    let version = path.strip_prefix("/api/").and_then(|p| p.strip_suffix("/sync")).unwrap_or("");
    version.len() <= 32
        && version.starts_with(|c: char| c.is_ascii_alphanumeric())
        && version.bytes().all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
}
/// Whether each part of the path is a plain word, so that the path means only what it says.
fn is_words(path: &str) -> bool {
    path.split('/').skip(2).all(|w| !w.is_empty() && w.bytes().all(|b| b.is_ascii_alphanumeric() || b"._~-".contains(&b)))
}
/// An answer of the door's own: a few words of JSON that no browser keeps.
fn said(status: u16, code: &str) -> Answer {
    let says = [("content-type", "application/json"), ("cache-control", "no-store"), ("x-content-type-options", "nosniff")];
    Answer::of(status, &says, BodyOut::Full(object([("error", text(code))]).json().into()))
}

/// Asks the backend on this machine for something, on a connection of the door's own that no proxy
/// is ever part of. An answer that sends whoever asked elsewhere comes back as it is: nothing is
/// asked of wherever it names.
fn ask(at: (&Backend, u16), method: &str, path: &str, headers: Headers, body: &[u8], wait: Duration) -> Result<http::Answer, Trouble> {
    ask_on(at, method, path, headers, body, wait, |_| {})
}
/// The same, with `on` given the connection before anything is asked, by which whoever has it can end the asking.
pub fn ask_on(
    (backend, port): (&Backend, u16),
    method: &str,
    path: &str,
    mut headers: Headers,
    body: &[u8],
    wait: Duration,
    on: impl FnOnce(&Stream),
) -> Result<http::Answer, Trouble> {
    let until = Instant::now() + wait;
    headers.set("host", format!("127.0.0.1:{port}"));
    headers.set("connection", "close");
    // The answer goes back as the bytes the backend sent, so it is asked to send them as they are
    headers.set("accept-encoding", "identity");
    if method != "GET" && method != "HEAD" {
        headers.set("content-length", body.len().to_string());
    }
    let mut request = http::head(&[method, " ", path, " HTTP/1.1"], headers.iter(), body.len());
    request.extend_from_slice(body);
    let answer = backend.connect(port, until).and_then(|stream| {
        on(&stream);
        http::exchange(stream, &request, ANSWER_MOST, until)
    });
    answer.map_err(Trouble::from)
}

impl Door {
    pub fn new(port: u16, backend: Backend, key: String, home: Home, content: Content, site: Site, say: super::log::Say) -> Door {
        Door {
            port,
            backend,
            key,
            patience: PATIENCE,
            still: IDLE,
            home,
            content,
            site,
            stands: Default::default(),
            say,
            exports: Default::default(),
            said: Default::default(),
            codes: Default::default(),
            #[cfg(feature = "lab")]
            away: None,
        }
    }
    /// For how long all of one request may arrive.
    pub fn request_time(&self) -> Duration {
        self.upload_time(REQUEST_MOST) + Duration::from_secs(60)
    }
    /// How long a file of so many bytes is given to arrive.
    fn upload_time(&self, bytes: u64) -> Duration {
        http::time_for(bytes).mul_f64(self.patience.as_secs_f64() / PATIENCE.as_secs_f64())
    }

    /// Says a thing about the door seldom: once, and then not again for ten minutes, however often it happens. Where a cause is given, the line it is said in carries that cause.
    pub fn noted(&self, code: &str, cause: Option<&str>) {
        let now = now_ms();
        let mut said = self.said.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(before) = said.get_mut(code).filter(|b| now - b.0 < QUIET_MS) {
            before.1 += 1;
            return;
        }
        let held = said.insert(code.into(), (now, 0)).map_or(0, |b| b.1);
        drop(said);
        let ended = cause.map(|c| format!(", the connection having ended with {c}")).unwrap_or_default();
        let more = if held > 0 { format!("; {held} more like it since this was last said") } else { String::new() };
        (self.say)(&format!("door refused a request ({code}){ended}{more}"));
    }
    /// A refusal: a status and one fixed word for why. Nothing of what was asked is repeated, here or in the log.
    pub fn refuse(&self, status: u16, code: &str) -> Answer {
        self.noted(code, None);
        said(status, code)
    }
    fn unread(&self, why: Broken) -> Answer {
        match why {
            Broken::TooLong => self.refuse(413, "too_large"),
            Broken::NoRoom => self.refuse(503, "too_busy"),
            _ => self.refuse(408, "too_slow"),
        }
    }

    // ---------- who asked, and for what ----------

    fn stands<T>(&self, of: impl FnOnce(&Stands) -> T) -> T {
        of(&self.stands.read().unwrap_or_else(PoisonError::into_inner))
    }
    /// Whether a name is one this machine answers to. Its own three always. When the network is on, the
    /// addresses it is answered at, its host name, and its name on the tailnet.
    fn knows(&self, name: &str) -> bool {
        ["localhost", "127.0.0.1", "[::1]"].contains(&name) || self.stands(|s| s.network && s.names.contains(name))
    }
    /// Whether a caller at this address is answered at all: kept to the tailnet only one of the tailnet's
    /// or this machine itself, and on for the network the machine is on only a private one, so that one
    /// on the internet gets nothing even where something forwards it to one of the machine's private
    /// addresses. Only where It answers the internet too is every caller answered.
    fn answered(&self, address: &str) -> bool {
        self.stands(|s| match (s.network, s.tailnet, s.internet) {
            _ if is_loopback(address) => true,
            (false, ..) => holds!("with the network off only this machine is answered", false),
            (_, true, _) => holds!("kept to the tailnet, nobody else is answered", in_tailnet(address)),
            (_, _, false) => holds!("on for this machine's networks, nobody on the internet is answered", is_private(address)),
            _ => true,
        })
    }
    /// Whether a request came over https through Tailscale's own server on this machine, where the
    /// settings say It answers the tailnet so. Tailscale writes itself that a request came over https,
    /// whatever the caller sent, and the name it came by is the one the settings hold. A program on this
    /// machine could say all of that too, and gains nothing by it: it could already ask the door anything.
    fn secured(&self, r: &Request) -> bool {
        self.stands(|s| s.https.clone()).is_some_and(|name| {
            holds!("only this machine's own Tailscale can say that a request came over https", is_loopback(&r.address))
                && r.header("x-forwarded-proto").as_deref() == Some("https")
                && r.header("host").and_then(|h| host_of(&h)).is_some_and(|h| h.name == name && h.port == https_port(r.port))
        })
    }
    fn scheme(&self, r: &Request) -> &'static str {
        if self.secured(r) { "https" } else { "http" }
    }
    /// Who asked, by their address: for a request that came through Tailscale the one that Tailscale says, and for any other the connection's.
    fn caller(&self, r: &Request) -> String {
        let said = if self.secured(r) { r.header("x-forwarded-for").unwrap_or_default().trim().to_string() } else { String::new() };
        if said.parse::<std::net::IpAddr>().is_ok() { said } else { r.address.clone() }
    }
    /// Whether a request was sent to a name this machine answers to, on the port it arrived at, from somewhere it answers: or came over https, through Tailscale.
    fn named(&self, r: &Request) -> bool {
        self.secured(r)
            || (self.answered(&r.address)
                && r.header("host").and_then(|h| host_of(&h)).is_some_and(|h| {
                    holds!("a request sent to a name that is not this machine's is refused", self.knows(&h.name))
                        && holds!("a request sent to another port than it came to is refused", h.port == r.port)
                }))
    }
    /// Where a request asks for. One that was sent written out in full is taken when it names the very place the request was sent to, and refused when it names another.
    fn addressed(&self, r: &Request) -> Option<Path> {
        let host = host_of(&r.header("host")?)?;
        if r.target.starts_with('/') {
            return Some(Path::read(&r.target));
        }
        let (place, rest) = place_of(&r.target, self.scheme(r))?;
        let same = holds!("an address written out in full names the place it was sent to", place == host);
        (same && rest.starts_with('/')).then(|| Path::read(&rest))
    }
    /// Whether a request comes from the door's own pages: its Origin is the place the request itself names, and nothing more than a place.
    fn is_ours(&self, r: &Request) -> bool {
        let host = r.header("host").and_then(|h| host_of(&h));
        let origin = place_of(&r.header("origin").unwrap_or_default(), self.scheme(r));
        host.zip(origin).is_some_and(|(h, (o, rest))| rest.is_empty() && o == h)
    }
    /// Whether a request comes from a page of some other site. A browser names the page's origin on
    /// every WebSocket it opens and on every request that is not a plain read, and a page cannot leave
    /// it out. One that names no origin was made by a program, which could have named any it liked.
    fn is_foreign(&self, r: &Request) -> bool {
        r.headers.has("origin") && !self.is_ours(r)
    }
    /// A small body, read whole. One that is longer than it may be, or that does not arrive in time, is given up on.
    fn whole(&self, r: &mut Request, most: u64) -> Result<Gathered, Answer> {
        if r.header("content-length").and_then(|l| length(&l)).is_some_and(|l| l > most) {
            return Err(self.unread(Broken::TooLong));
        }
        r.body.held(most, if stops!("a small body that does not arrive is given up on", true) { self.patience } else { self.patience * 1000 });
        r.body.gathered(most).map_err(|why| self.unread(why))
    }

    // ---------- the backend ----------

    fn unreachable(&self, cause: Trouble) -> Answer {
        self.noted("backend_unreachable", Some(&cause.0));
        said(502, "backend_unreachable")
    }
    /// A request for the backend's HTTP port, sent on as it came and answered as the backend answers.
    fn to_backend(&self, r: &mut Request) -> Done {
        let body = if r.method == "GET" || r.method == "HEAD" { Gathered::default() } else { self.whole(r, SMALL)? };
        let mut headers = passed_on(&r.headers, &NOT_PASSED);
        if stops!("what a caller says of who asked and how is not passed on", true) {
            headers.retain(|n| !n.starts_with("x-forwarded-"));
        }
        headers.set("x-forwarded-proto", self.scheme(r));
        // The backend answers about a session only what the door passed on. A caller's own word for it is not the door's
        if stops!("the door's own word for itself is put in the place of a caller's", true) {
            headers.set("x-it-door", &self.key);
        }
        let answered = ask((&self.backend, self.backend.site), &r.method, &r.path.whole(), headers, &body, BACKEND).map_err(|t| self.unreachable(t))?;
        let mut answer = Answer { status: answered.status, headers: passed_on(&answered.headers, &["content-length", "date"]), body: BodyOut::Empty };
        let mut bytes = answered.body;
        // Only a token that the backend granted to a paired browser carries this word, with the version of It that runs
        if r.path.path == "/session/token"
            && answer.status == 200
            && !answer.headers.has("content-encoding")
            && let Some(more) = self.with_service(&bytes)
        {
            bytes = more;
            answer.headers.set("cache-control", "no-store");
        }
        if r.method != "HEAD" && ![204, 205, 304].contains(&answer.status) {
            answer.body = BodyOut::Full(bytes.into());
        }
        Ok(answer)
    }
    /// A tab opened before an update compares the version said here with the site it is running, and asks
    /// to be reloaded by it where it is older. `retained` says that the backend serves the functions of
    /// an earlier version, whose site knows nothing newer of it.
    fn with_service(&self, token: &[u8]) -> Option<Vec<u8>> {
        let mut said = js::sent(token).ok()?;
        let role = said.get("role").and_then(Value::str);
        if said.get("token").and_then(Value::text).is_none() || !matches!(role, Some("owner" | "screen")) {
            return None;
        }
        let behind = self.home.json("backend/data.json").is_some_and(|n| n.get("behind").is_some());
        let service = object([("functions", text(if behind { "retained" } else { "current" })), ("version", text(crate::carried::VERSION))]);
        if let Value::Object(all) = &mut said {
            all.retain(|(k, _)| k != b"service");
            all.push((b"service".to_vec(), service));
        }
        Some(said.json())
    }
    /// A call of one of the backend's functions. The backend does for a caller only what the caller's
    /// token allows. A page of another site is refused by its origin, and by having to say that it is
    /// JSON: a page cannot send that to another origin without the browser first asking whether it may,
    /// and nothing here ever says that it may. Of what goes on and what comes back only what a call is
    /// made of passes: no cookie reaches the backend. The backend also takes its administrator's key in
    /// the token's place, which runs any function: nothing that names itself so is passed on from here.
    fn to_call(&self, r: &mut Request) -> Done {
        if r.method != "POST" {
            return Err(self.refuse(405, "call_method").with("allow", "POST"));
        }
        if stops!("a page of another site cannot call a function", self.is_foreign(r)) {
            return Err(self.refuse(403, "foreign_origin"));
        }
        let kind = r.header("content-type").unwrap_or_default().to_ascii_lowercase();
        let json = kind.strip_prefix("application/json").is_some_and(|r| r.trim_start().is_empty() || r.trim_start().starts_with(';'));
        if stops!("a call has to say that it is JSON, which a page cannot without asking leave", !json) {
            return Err(self.refuse(415, "call_type"));
        }
        let bearer =
            |w: String| w.strip_prefix("Bearer ").is_some_and(|t| !t.is_empty() && t.bytes().all(|b| b.is_ascii_alphanumeric() || b"._~+/=-".contains(&b)));
        if stops!("nobody calls as the backend's administrator", r.header("authorization").is_some_and(|w| !bearer(w))) {
            return Err(self.refuse(403, "call_as"));
        }
        let body = self.whole(r, CALL_MOST)?;
        let mut headers = Headers::default();
        headers.set("content-type", "application/json");
        for name in ["authorization", "convex-client"] {
            if let Some(v) = r.headers.get(name) {
                headers.set(name, v);
            }
        }
        let wait = if r.path.path == "/api/action" { ACTION } else { BACKEND };
        let answered = ask((&self.backend, self.backend.api), "POST", &r.path.path, headers, &body, wait).map_err(|t| self.unreachable(t))?;
        let kind = answered.headers.said("content-type").unwrap_or("application/json".into());
        let says = [("content-type", kind.as_str()), ("cache-control", "no-store"), ("x-content-type-options", "nosniff")];
        let answer =
            Answer::of(answered.status, &says, if [204, 205, 304].contains(&answered.status) { BodyOut::Empty } else { BodyOut::Full(answered.body.into()) });
        // Said only by a backend that packed its answer though it was asked not to
        Ok(match answered.headers.said("content-encoding") {
            Some(packed) => answer.with("content-encoding", &packed),
            None => answer,
        })
    }

    /// The same, where each part of its path is a plain word: anything else could mean another path to whoever reads it next.
    fn in_words(&self, r: &mut Request) -> Done {
        if stops!("what is passed on has a path of plain words", !is_words(&r.path.path)) {
            return Err(self.refuse(404, "no_such_thing"));
        }
        self.coded(r)
    }
    /// A request for the backend that may carry a code. Where it does, the caller's address is held to
    /// so many refusals a minute, and is answered here for the rest of that minute: whoever tries codes
    /// is slowed down, and nobody else is, wherever they ask from. One sent on and not yet answered is
    /// counted as if it had been refused until its answer is known, so that however many an address
    /// sends together, no more of them reach the backend than it has left of its ten.
    fn coded(&self, r: &mut Request) -> Done {
        if r.method != "POST" || !CODES.contains(&r.path.path.as_str()) {
            return self.to_backend(r);
        }
        let address = self.caller(r);
        let codes = || self.codes.lock().unwrap_or_else(PoisonError::into_inner);
        let after = {
            let mut codes = codes();
            let now = now_ms();
            if !codes.contains_key(&address) && codes.len() >= WRONG_KEPT {
                // The ones counted longest go first
                let oldest = codes.iter().filter(|(_, c)| c.2 == 0).min_by_key(|(_, c)| c.1).map(|(k, _)| k.clone());
                oldest.and_then(|k| codes.remove(&k));
            }
            let c = codes.entry(address.clone()).or_insert((0, now, 0));
            // Set back since, the clock would have the address wait for as long as that was
            c.1 = c.1.min(now);
            if now - c.1 >= WRONG_MS {
                (c.0, c.1) = (0, now);
            }
            if c.0 + c.2 < WRONG_MOST {
                c.2 += 1;
                None
            } else if c.0 >= WRONG_MOST {
                // With ten refused it waits out the rest of the minute. With fewer, a moment for those not yet answered
                Some(((c.1 + WRONG_MS - now) as f64 / 1000.0).ceil().max(1.0) as i64)
            } else {
                Some(1)
            }
        };
        if let Some(after) = after.filter(|_| stops!("nobody can try more than ten codes a minute", true)) {
            return Err(self.refuse(429, "too_many_wrong_codes").with("retry-after", &after.to_string()));
        }
        let answered = self.to_backend(r);
        // However it ended, it is not waited for any more
        let mut codes = codes();
        if let Some(c) = codes.get_mut(&address) {
            c.2 = c.2.saturating_sub(1);
            if answered.as_ref().is_ok_and(|a| a.status == 401) {
                if c.0 == 0 {
                    c.1 = now_ms();
                }
                c.0 += 1;
            } else if c.0 == 0 && c.2 == 0 {
                codes.remove(&address);
            }
        }
        answered
    }

    /// How many codes of an address are sent on, or still arriving, and not yet answered.
    #[cfg(feature = "lab")]
    pub fn waited_for(&self, address: &str) -> u32 {
        self.codes.lock().unwrap_or_else(PoisonError::into_inner).get(address).map_or(0, |c| c.2)
    }
    /// Has the whole program do what only it can: over the one channel there is on this machine for that, the connector's.
    pub fn told(&self, what: &str, said: Value, wait: Duration) -> Option<Value> {
        crate::connector::ask(&self.home, "POST", what, Some(&said), wait)
    }
    /// Sending a notification, and the key a browser subscribes with: the whole program looks at the backend's signature and does it.
    fn to_push(&self, r: &mut Request) -> Done {
        let body = if r.method == "GET" { vec![] } else { self.whole(r, SMALL)?.bytes() };
        let Ok(body) = String::from_utf8(body) else { return Err(self.refuse(400, "push_malformed")) };
        let asked = object([
            ("method", text(&r.method)),
            ("path", text(&r.path.path)),
            ("authorization", text(r.header("authorization").unwrap_or_default())),
            ("body", text(body)),
        ]);
        let said = self.told("/push", asked, Duration::from_secs(20));
        let answer = said.as_ref().and_then(|s| s.get("status")?.number().zip(s.get("body")));
        let Some((status, body)) = answer else { return Err(self.refuse(503, "push_unavailable")) };
        let says = [("content-type", "application/json"), ("cache-control", "no-store"), ("x-content-type-options", "nosniff")];
        Ok(Answer::of(status as u16, &says, BodyOut::Full(body.json().into())))
    }

    // ---------- the routes ----------

    fn to_content(&self, part: Part, r: &mut Request) -> Answer {
        #[cfg(feature = "lab")]
        if let Some(away) = &self.away {
            return away.hand(part, r, self.scheme(r)).unwrap_or_else(|| self.refuse(500, "content_failed"));
        }
        self.content.answer(part, r, &content::site(self.port, &r.headers, self.secured(r)))
    }
    fn route(&self, r: &mut Request) -> Done {
        if !self.named(r) {
            self.noted("unknown_host", None);
            let words = format!(
                "It does not answer to this name. Open It as http://localhost:{} on the machine It runs on, or by one of that machine’s own addresses once the network is on.\n",
                self.port
            );
            let says = [("content-type", "text/plain; charset=utf-8"), ("cache-control", "no-store"), ("x-content-type-options", "nosniff")];
            return Err(Answer::of(421, &says, BodyOut::Full(words.into_bytes().into())));
        }
        if stops!("only the ways of asking that are known are answered", !METHODS.contains(&r.method.as_str())) {
            return Err(self.refuse(405, "method"));
        }
        r.path = self.addressed(r).ok_or_else(|| self.refuse(400, "bad_request"))?;
        let bodiless = r.method == "GET" || r.method == "HEAD";
        let only = |method: &str, r: &Request, code: &str| if r.method == method { Ok(()) } else { Err(self.refuse(405, code).with("allow", method)) };
        // The pages' port: everything on it is the content service's
        if r.port != self.port {
            let body = if bodiless { None } else { Some(self.whole(r, SMALL)?.bytes()) };
            r.body = BodyIn::whole(body);
            return Ok(self.to_content(Part::Showing, r));
        }
        let path = r.path.path.clone();
        let under = |prefix: &str| path == prefix.trim_end_matches('/') || path.starts_with(prefix);
        // Under /api/ the backend also has the routes that load functions, change its settings and read
        // what it stores as its administrator. None of them can be reached from here: the addresses
        // that are passed on are named, and everything else is refused whatever it is.
        if under("/api/") {
            if r.method == "GET" && is_live(&path) {
                return Err(said(426, "websocket_only").with("upgrade", "websocket"));
            }
            return if CALLS.contains(&path.as_str()) {
                self.to_call(r)
            } else if holds!("no other address of the backend's is reached from outside", false) {
                self.to_backend(r)
            } else {
                Err(self.refuse(404, "api_path"))
            };
        }
        if let Some(id) = path.strip_prefix("/session/export/") {
            if id == "start" {
                only("POST", r, "session_method")?;
                if stops!("only the site can start a download of the records", !self.is_ours(r) || r.header("x-it-site").as_deref() != Some("1")) {
                    return Err(self.refuse(403, "foreign_origin"));
                }
                let body = self.whole(r, SMALL)?;
                let session =
                    js::sent(&body).ok().and_then(|b| b.get("session")?.str().map(str::to_string)).filter(|s| !s.is_empty() && s.encode_utf16().count() <= 64);
                let Some(session) = session else { return Err(self.refuse(400, "bad_request")) };
                return Ok(self.exports.prepare(self, &r.header("cookie").unwrap_or_default(), &session));
            }
            only("GET", r, "session_method")?;
            // The browser's own download cannot set a header. This one-use link was made by a request from the site, and still needs the session's cookie
            let elsewhere = self.is_foreign(r) || r.header("sec-fetch-site").is_some_and(|s| s != "same-origin");
            if stops!("a download of the records opens from the site alone", elsewhere) {
                return Err(self.refuse(403, "foreign_origin"));
            }
            if !super::small::lower_hex(id, 48) || r.path.query.is_some() {
                return Err(self.refuse(404, "no_such_thing"));
            }
            return Ok(self.exports.download(self, id, &r.header("cookie").unwrap_or_default()));
        }
        if path.starts_with("/session/") {
            // A session is a cookie, and a browser sends a cookie whichever page asks. Only the site's own
            // pages may: a page an agent wrote is shown from another port, and so has another origin
            only("POST", r, "session_method")?;
            if stops!("only the site's own pages may ask about a session", !self.is_ours(r)) {
                return Err(self.refuse(403, "foreign_origin"));
            }
            return self.in_words(r);
        }
        if path.starts_with("/bridge/") {
            // The command asks these, and names no origin
            if stops!("a page of another site cannot ask what machines ask", self.is_foreign(r)) {
                return Err(self.refuse(403, "foreign_origin"));
            }
            return self.in_words(r);
        }
        if TO_BACKEND.contains(&path.as_str()) {
            return self.to_backend(r);
        }
        if path.starts_with("/upload/") {
            only("PUT", r, "upload_method")?;
            let Some(long) = r.header("content-length").and_then(|l| length(&l)) else { return Err(self.refuse(411, "length_required")) };
            // A larger file is sent in parts, each a request of its own
            if stops!("a request carries only so much", long > REQUEST_MOST) {
                return Err(self.unread(Broken::TooLong));
            }
            // A file is passed on as it arrives, for as many bytes as it said and no more
            r.body.held(long, if stops!("an upload that stands still is given up on", true) { self.upload_time(long) } else { self.upload_time(long) * 1000 });
            r.body.still = if stops!("an upload on which nothing arrives for a minute is given up on", true) { self.still } else { self.still * 1000 };
            return Ok(self.to_content(Part::Upload, r));
        }
        if path.starts_with("/download/") {
            only("GET", r, "download_method")?;
            if stops!("a page of another site cannot read what was sent with an action", self.is_foreign(r)) {
                return Err(self.refuse(403, "foreign_origin"));
            }
            return Ok(self.to_content(Part::Download, r));
        }
        for (prefix, control) in [("/control/", true), ("/internal/", false)] {
            if !under(prefix) || control && path == "/control" {
                continue;
            }
            if control {
                only("POST", r, "control_method")?;
            }
            // Only the backend sends these, and it is on this machine
            if !holds!("what the backend tells the door is taken from this machine alone", r.from_here()) {
                return Err(self.refuse(403, "not_local"));
            }
            if !control {
                return self.to_push(r);
            }
            let body = self.whole(r, CONTROL_MOST)?;
            r.body = BodyIn::whole(Some(body.bytes()));
            return Ok(self.to_content(Part::Control, r));
        }
        Ok(site::answer(&self.site, &r.method, &path, &r.headers, self.secured(r)))
    }

    /// The policy an answer leaves the pages' port with: only the site may frame it, at the name the request was sent to when that is one of this machine's, and nothing may when it is not.
    fn policy_for(&self, r: &Request) -> String {
        let mut site = content::site(self.port, &r.headers, self.secured(r));
        site.host = site.host.filter(|_| holds!("a page's policy names the site only by a name of this machine's", self.named(r)));
        site.page_policy()
    }
    /// An answer as it leaves a port, whatever made it. From the pages' port it tells the browser that
    /// what it carries is a sandboxed document, which is the whole of what keeps one page from another,
    /// and it sets no cookie.
    pub fn carried(&self, port: u16, answer: Answer) -> Answer {
        self.confined(port, answer, || content::site(self.port, &Headers::default(), false).page_policy())
    }
    fn confined(&self, port: u16, mut answer: Answer, policy: impl FnOnce() -> String) -> Answer {
        if port == self.port {
            return answer;
        }
        // Whatever made it, but for a still copy's: that has a narrower one, which lets its one script run by a value of its own
        let narrower = answer.headers.said("content-security-policy").is_some_and(|p| p.starts_with(&format!("sandbox {STILL_SANDBOX}; script-src '")));
        if stops!("every answer from the pages' port is a sandboxed document", !narrower) {
            answer = answer.with("content-security-policy", &policy());
        }
        if stops!("the pages' port sets no cookie", true) {
            answer.headers.remove("set-cookie");
        }
        answer
    }
    /// Answers any request that is not a WebSocket.
    pub fn answer(&self, r: &mut Request) -> Answer {
        #[cfg(feature = "lab")]
        if let Some(answer) = super::lab::handed(self, r) {
            return answer;
        }
        let answer = self.route(r).unwrap_or_else(|refused| refused);
        let policy = || self.policy_for(r);
        self.confined(r.port, answer, policy)
    }
    /// What a request is told whose headers are longer than are taken.
    pub fn too_long(&self, port: u16) -> Answer {
        self.carried(port, self.refuse(431, "headers_too_large"))
    }
    /// Whether a WebSocket may be passed on to the backend: with which key, or how it is refused. `early` says that something had already arrived after the request's headers.
    pub fn live(&self, r: &mut Request, early: bool) -> Result<String, Answer> {
        let no = |status: u16, code: &str, says: &[(&str, &str)]| {
            self.noted(code, None);
            Err(self.confined(r.port, Answer::of(status, says, BodyOut::Empty), || self.policy_for(r)))
        };
        if !self.named(r) {
            return no(421, "unknown_host", &[]);
        }
        let Some(path) = self.addressed(r) else { return no(400, "bad_request", &[]) };
        if stops!("the live connection is one address, on the site's port", r.port != self.port || r.method != "GET" || !is_live(&path.path)) {
            return no(404, "websocket_path", &[]);
        }
        // Nothing of another site is let near the connection at all. One that names no origin is a
        // program's: the command on a machine that joined from elsewhere, and its connector
        if stops!("a page of another site cannot open the live connection", self.is_foreign(r)) {
            return no(403, "foreign_origin", &[]);
        }
        // The backend is asked only for what is a WebSocket's first request in every part, so that it has
        // nothing to refuse, and nothing to read after it. A request that has a body is not one, and
        // neither is one with anything on its heels
        if stops!("nothing rides into the backend in a WebSocket's first request", r.headers.has("content-length") || r.headers.has("transfer-encoding")) {
            return no(400, "handshake_body", &[]);
        }
        if r.header("sec-websocket-version").as_deref() != Some("13") {
            return no(426, "websocket_version", &[("upgrade", "websocket"), ("sec-websocket-version", "13")]);
        }
        // Sixteen bytes in base64
        let key = r.header("sec-websocket-key").unwrap_or_default();
        if key.len() != 24 || !key.ends_with("==") || !key.bytes().take(22).all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/') {
            return no(400, "websocket_key", &[]);
        }
        if stops!("nothing rides into the backend behind a WebSocket's first request", early) {
            return no(400, "handshake_early", &[]);
        }
        r.path = path;
        Ok(key)
    }
}
