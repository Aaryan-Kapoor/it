//! The content service: private viewing, uploads, and the few things the backend asks of it.
//!
//! Every page is shown from one port, the one after the site's, and nothing that port sends is
//! given an origin in a browser: every answer from it, of every kind, tells the browser to treat
//! what it carries as a sandboxed document. With no origin to tell showings apart by, each
//! showing's files are served under a path that holds a token nobody can guess. The site frames
//! `/open/<ticket>`, where the ticket is signed by the backend and works once, and is sent on to
//! the page under `/s/<token>/`. From there the token in the path is all that is asked of a
//! request: no cookie is ever set or read, and nothing a request says of where it came from is
//! believed or needed.
//!
//! A token is remembered in memory and nowhere else, so a showing ends when the service stops. It
//! also ends when nothing has asked under it for ten minutes, when it is a day old, when its
//! display is signed out, and when what it shows is deleted.

use super::address::{Host, host_of, is_safe_path, policy_host};
use super::door::Backend;
use super::files::{Declared, Hands, Wrote, arriving, name_of};
use super::limits::{Limit, Limits};
use super::log::{Fields, Level, Log, Say, number, reason};
use super::page::WithTags;
use super::records::{Records, Spent};
use super::signed::{Keys, Refused};
use super::site::{script, scripts};
use super::small::{
    Tried, Trouble, base64, decode_component, digits, holds, integer, length, lower_hex, now_s, plain, quoted, random, said, sha256_hex, stops,
};
use super::styles::apart_from_styles;
use super::wire::{Answer, BodyOut, Broken, Request};
use crate::carried::*;
use crate::http::Headers;
use crate::js::{self, Value, text};
use crate::maps::{Map, Set};
use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};

const LIFE_S: i64 = 24 * 3600;
const STILL_S: i64 = 120;
const TICKET_S: f64 = 65.0;
/// Never less than ten minutes: the script in a page asks every three, and a tab in the background may ask a minute late.
const IDLE_S: i64 = 600;
const SWEEP_S: i64 = 60;
const REMOVED_AT_ONCE: u64 = 10_000;
const RESTYLED_MOST: u64 = 4 * 1024 * 1024;
const STYLES_MOST: usize = 512 * 1024;
const STYLES_DIFFER_MOST: usize = 500;
const CONTROL_MOST: u64 = 512 * 1024;

/// Where a request for a page's bytes comes from, as a browser knows it: the site's port, and https where Tailscale took it over that.
pub struct Site {
    pub port: u16,
    pub host: Option<Host>,
    pub secure: bool,
}
impl Site {
    /// The site's own address as the browser that sent a request knows it, in a page or, `in_policy`, as a policy can name it.
    fn address(&self, in_policy: bool) -> Option<String> {
        let name = &self.host.as_ref()?.name;
        let name = if in_policy { policy_host(name) } else { name.clone() };
        // Over https the site is at the port Tailscale takes https at for the door's, and not at the door's own
        let port = if self.secure { https_port(self.port) } else { self.port };
        let usual = port == if self.secure { 443 } else { 80 };
        Some(format!("{}://{name}{}", self.scheme(), if usual { String::new() } else { format!(":{port}") }))
    }
    fn scheme(&self) -> &'static str {
        if self.secure { "https" } else { "http" }
    }
    /// What every policy of the pages' port ends with: that the site alone may frame what it sends, and nothing may where the site has no name.
    fn framed(&self) -> String {
        if !stops!("only the site may frame a page, by the name it was reached by", true) {
            return "frame-ancestors *".into();
        }
        format!("frame-ancestors {}", self.address(true).as_deref().unwrap_or("'none'"))
    }
    /// The policy every answer from the pages' port carries: the sandbox, and that only the site may frame it.
    pub fn page_policy(&self) -> String {
        format!("sandbox {SANDBOX}; {}", self.framed())
    }
    /// The policy a still copy is served under: a sandbox that lets a script run and no more, the one
    /// script It's own document names with `nonce`, and every request it can make kept on this
    /// service. This service is named by its own address beside `'self'`: a sandboxed document is of no
    /// origin, and Safari takes `'self'` for nothing there.
    pub fn still_policy(&self, nonce: Option<&str>) -> String {
        let script = nonce.map_or("'none'".into(), |n| format!("'nonce-{n}'"));
        let own = self.host.as_ref().filter(|h| policy_host(&h.name) == h.name);
        if !stops!("a still copy runs nothing of the page's and asks nobody else for anything", true) {
            return format!("sandbox {STILL_SANDBOX}; script-src 'unsafe-inline'; {}", self.framed());
        }
        let policy = own.map_or(STILL_POLICY.into(), |h| STILL_POLICY.replace("'self'", &format!("'self' {}://{}:{}", self.scheme(), h.name, h.port)));
        format!("sandbox {STILL_SANDBOX}; script-src {script}; {policy}; {}", self.framed())
    }
}
/// What a browser is told a file is, by how its name ends. Whatever has no kind of its own is only bytes.
fn content_type(path: &str) -> &'static str {
    let ending = path.rsplit('.').next().unwrap_or("").to_lowercase();
    TYPES.iter().find(|(end, _)| *end == ending).map_or("application/octet-stream", |(_, kind)| kind)
}
/// Where Tailscale takes https for one of the door's two ports.
pub fn https_port(port: u16) -> u16 {
    port + 2
}

// Where bytes are kept: u/<person>/<page>/<version>/ for a version of a page, and beside the
// versions f<id>/ for the files sent with one action and c<id>/ for the small page of one call.
// Each part is a plain id, so a prefix can never mean more than it says.
#[derive(PartialEq, Clone, Copy, Debug)]
enum Kind {
    Person,
    Page,
    Version,
    File,
    Call,
}
fn kind_of(prefix: &str) -> Option<Kind> {
    let parts: Vec<&str> = prefix.strip_prefix("u/")?.strip_suffix('/')?.split('/').collect();
    if !holds!("a folder is named in plain ids alone", parts.iter().all(|p| plain(p))) {
        return None;
    }
    match parts[..] {
        [_] => Some(Kind::Person),
        [_, _] => Some(Kind::Page),
        [_, _, v] if digits(v) => Some(Kind::Version),
        [_, _, v] if v.len() > 1 && v.starts_with('f') => Some(Kind::File),
        [_, _, v] if v.len() > 1 && v.starts_with('c') => Some(Kind::Call),
        _ => None,
    }
}
fn uploaded(prefix: &str) -> bool {
    matches!(kind_of(prefix), Some(Kind::Version | Kind::File | Kind::Call))
}
/// The person a prefix is of.
fn person_of(prefix: &str) -> &str {
    prefix.split('/').nth(1).unwrap_or("")
}

// ---------- answers ----------

/// Headers for every reply on the site's port: nothing to cache, sniff, embed or frame.
const PLAIN: [(&str, &str); 5] = [
    ("cache-control", "no-store"),
    ("referrer-policy", "no-referrer"),
    ("x-content-type-options", "nosniff"),
    ("cross-origin-resource-policy", "same-origin"),
    ("content-security-policy", "default-src 'none'; frame-ancestors 'none'"),
];
fn json(status: u16, body: String) -> Answer {
    Answer::of(status, &PLAIN, BodyOut::Full(body.into_bytes().into())).with("content-type", "application/json")
}
/// A refusal never carries bytes, and never says why in a way that helps a guesser.
fn deny(status: u16) -> Answer {
    Answer::of(status, &PLAIN, BodyOut::Empty)
}
/// What every answer on the pages' port says. What lets a page read its own files gives nothing away: there is no cookie for a browser to send along, and whoever asks under a token already holds everything it is good for.
fn paged(status: u16, policy: &str, body: BodyOut) -> Answer {
    let says = [
        ("content-security-policy", policy),
        ("cache-control", "no-store"),
        ("referrer-policy", "no-referrer"),
        ("x-content-type-options", if stops!("a page's file is only what its type says", true) { "nosniff" } else { "" }),
        ("cross-origin-resource-policy", "cross-origin"),
        ("access-control-allow-origin", "*"),
    ];
    Answer::of(status, &says, body)
}
fn html(answer: Answer) -> Answer {
    answer.with("content-type", "text/html; charset=utf-8")
}

/// One range: "bytes=a-b", "bytes=a-" or "bytes=-n", as where it begins and how long it is. Anything else is ignored, which the standard allows. `Err` is one that no part of the file is in.
fn range_in(header: Option<&str>, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some((a, b)) = header.and_then(|h| h.strip_prefix("bytes=")).and_then(|h| h.split_once('-')) else { return Ok(None) };
    let number = |s: &str| if s.is_empty() { Some(None) } else { digits(s).then(|| Some(s.parse::<u64>().unwrap_or(u64::MAX))) };
    let (start, end) = match (number(a), number(b)) {
        (Some(None), Some(Some(last))) if last > 0 && size > 0 => (size.saturating_sub(last), size - 1),
        (Some(None), Some(Some(_))) => return Err(()),
        (Some(Some(first)), _) if number(b).is_some() && first >= size => return Err(()),
        (Some(Some(first)), Some(last)) => (first, last.unwrap_or(u64::MAX).min(size - 1)),
        _ => return Ok(None),
    };
    if start > end { Err(()) } else { Ok(Some((start, end - start + 1))) }
}

// ---------- the service ----------

/// What is done once everything of a person's, by their id, was deleted here.
type Erased = Box<dyn Fn(&str) -> Tried<()> + Send + Sync>;

pub struct Settings {
    pub dir: PathBuf,
    pub data: PathBuf,
    pub keep_free: u64,
    /// The backend, and the name it signs under.
    pub backend: Backend,
    pub issuer: String,
    /// The number of the program the service is said to be of, and the folders for what is arriving that this program has open besides.
    pub pid: u32,
    pub here: Vec<String>,
    pub say: Say,
    /// Told when everything of one person's has been deleted. The backend is answered that it is done only once this has ended well.
    pub erased: Erased,
}
pub struct Content {
    pub root: PathBuf,
    /// The folder what is arriving at this service is kept in.
    pub arriving: PathBuf,
    keep_free: u64,
    keys: Keys,
    erased: Erased,
    state: Mutex<State>,
    /// Held by whoever is next, so that turns are taken in the order they were asked for.
    next: Mutex<()>,
}
/// All that changes, which one request at a time decides about.
pub struct State {
    pub hands: Hands,
    pub records: Records,
    limits: Limits,
    log: Log,
    /// Every live showing, by the SHA-256 of its token: the tokens themselves are kept nowhere.
    showings: Map<String, Showing>,
    swept: i64,
}
/// One request's turn. Nothing else of the service is decided while it lasts, and it is let go of for as long as something is waited for.
pub struct Turn<'a> {
    of: &'a Content,
    held: Option<MutexGuard<'a, State>>,
}
impl Turn<'_> {
    /// Waits for something, for the disk or for whoever sends, with the turn given to others meanwhile.
    pub fn away<T>(&mut self, work: impl FnOnce() -> T) -> T {
        self.held = None;
        let done = work();
        let _next = self.of.next.lock().unwrap_or_else(PoisonError::into_inner);
        self.held = Some(self.of.state.lock().unwrap_or_else(PoisonError::into_inner));
        done
    }
    pub fn both(&mut self) -> (&mut Records, &mut Hands) {
        let state = &mut **self;
        (&mut state.records, &mut state.hands)
    }
}
impl Deref for Turn<'_> {
    type Target = State;
    fn deref(&self) -> &State {
        self.held.as_ref().expect("a turn is held but while it is away")
    }
}
impl DerefMut for Turn<'_> {
    fn deref_mut(&mut self) -> &mut State {
        self.held.as_mut().expect("a turn is held but while it is away")
    }
}

/// One showing of a page, or of the small page of a call for one: what its ticket said, and when it was opened and last asked under.
#[derive(Clone)]
struct Showing {
    mount: String,
    person: String,
    display: String,
    /// The display's sign-out number when the ticket was made.
    epoch: i64,
    page: String,
    prefix: String,
    version: String,
    /// The versions this showing was of before it was moved on. The document it was opened with names its files under the version it was loaded as.
    was: Set<String>,
    /// A still copy of the page, made only to draw its card's picture.
    still: bool,
    made: i64,
    used: i64,
}
impl Showing {
    fn ended(&self, at: i64) -> bool {
        !holds!("a showing nobody asks under ends", at - self.used < IDLE_S)
            || !holds!("a showing ends with its day", at - self.made < if self.still { STILL_S } else { LIFE_S })
    }
    fn who(&self) -> Fields<'static> {
        who(&self.person, &self.display)
    }
}
fn who(person: &str, display: &str) -> Fields<'static> {
    vec![("u", text(person)), ("d", text(display))]
}

enum Fault {
    /// Something this service depends on did not answer: the caller is told to try again, and it is logged by its reason.
    Unavailable(&'static str, String),
    Unexpected(String),
}
impl From<Trouble> for Fault {
    fn from(t: Trouble) -> Self {
        Fault::Unexpected(t.0)
    }
}
type Done = Result<Answer, Fault>;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Part {
    Showing,
    Upload,
    Download,
    Control,
}

impl Content {
    pub fn open(settings: Settings) -> Tried<Content> {
        let root = std::path::absolute(&settings.dir)?;
        Ok(Content {
            arriving: arriving(&root, settings.pid, &settings.here)?,
            root,
            keep_free: settings.keep_free,
            keys: Keys::new(settings.issuer, settings.backend),
            erased: settings.erased,
            state: Mutex::new(State {
                hands: Hands::default(),
                records: Records::open(&settings.data, LIFE_S + TICKET_S as i64)?,
                limits: Limits::new(),
                log: Log::new(settings.say),
                showings: Map::default(),
                swept: now_s(),
            }),
            next: Mutex::new(()),
        })
    }
    pub fn turn(&self) -> Turn<'_> {
        let mut turn = Turn { of: self, held: None };
        turn.away(|| {});
        turn
    }
    pub fn close(&self) {
        let mut t = self.turn();
        t.showings.clear();
        self.let_go(&mut t);
        t.records.close();
    }
    /// The names of everything counted and everything remembered as said: for the tests of what is let go of.
    #[cfg(feature = "lab")]
    pub fn remembers(&self) -> Vec<Vec<String>> {
        let mut t = self.turn();
        let mut all: Vec<Vec<String>> = t.limits.all().iter().map(|l| l.keys()).collect();
        all.push(t.log.keys());
        all
    }

    // ---------- signatures, limits and what was deleted ----------

    /// Checks something the backend signed. `Err(code)` is why it was refused, for the log: the checker's own code, and never the token.
    fn signed_by_backend(&self, t: &mut Turn, token: Option<&str>, audience: &str) -> Result<Result<Value, &'static str>, Fault> {
        let Some(token) = token.filter(|t| !t.is_empty()) else { return Ok(Err("none_sent")) };
        let since = t.records.since as f64;
        match t.away(|| self.keys.verify(token, audience)) {
            // Signed for the release before, whose records of what was spent, signed out and deleted are not these
            Ok(claims)
                if !holds!("what was signed before these records began is refused", claims.get("iat").and_then(Value::number).is_some_and(|i| i >= since)) =>
            {
                Ok(Err("from_before_an_update"))
            }
            Ok(claims) => Ok(Ok(claims)),
            Err(Refused::Token(code)) => Ok(Err(code)),
            // Not being able to fetch the backend's keys is this side's trouble, not the caller's
            Err(Refused::Keys(kind)) => Err(Fault::Unavailable("backend_keys", kind)),
        }
    }
    /// Counts one request against a limit. The key is always something this service or the backend signed, never anything a caller chose.
    fn limited(&self, t: &mut Turn, which: impl Fn(&mut Limits) -> &mut Limit, key: &str) -> bool {
        let limit = which(&mut t.limits);
        let (over, name) = (limit.over(key), limit.name);
        if over {
            t.log.seldom("rate_limited", &format!("{name}:{key}"), vec![("limiter", text(name)), ("key", text(key))], Level::Warn);
        }
        over
    }
    /// Whether everything of a person's was deleted. From then on nothing is counted under their id and nothing is remembered of having been said about them.
    fn erased(&self, t: &mut Turn, person: &str) -> Tried<bool> {
        t.records.was_deleted(&format!("u/{person}/"))
    }
    fn forget_person(&self, t: &mut Turn, person: &str) {
        t.limits.all().into_iter().for_each(|l| l.forget(person));
        t.log.forget(person);
    }

    // ---------- showings ----------

    /// The showing a token is for, if it is still going: checked against the clock, against sign-outs, and against what was deleted. `Err` is the status it is refused with.
    fn showing_of(&self, t: &mut Turn, token: &str) -> Tried<Result<Showing, u16>> {
        let key = sha256_hex(token.as_bytes());
        let Some(s) = t.showings.get(&key).cloned() else { return Ok(Err(401)) };
        let at = now_s();
        if s.ended(at) {
            t.showings.remove(&key);
            return Ok(Err(401));
        }
        // Counted before anything is looked up: a page that asks without end is slowed down, for that
        // showing only, and costs the records nothing. And by person: any number of showings together
        // may ask only so much
        let one = self.limited(t, |l| &mut l.reads, &format!("{}:{}:{}", s.person, s.display, s.mount));
        if stops!("a page may ask only so much in a minute", one) {
            return Ok(Err(429));
        }
        let all = self.limited(t, |l| &mut l.reads_person, &s.person);
        if stops!("a person's pages together may ask only so much", all) {
            return Ok(Err(429));
        }
        let about = format!("{}:{}", s.person, s.display);
        // Signed out since it was opened
        let known = t.records.signed_out(&s.person, &s.display)?;
        if !holds!("a showing ends with its display's sign-out", s.epoch >= known) {
            t.log.seldom("showing.refused", &about, [vec![reason("signed_out")], s.who()].concat(), Level::Info);
            t.showings.remove(&key);
            return Ok(Err(401));
        }
        // What it shows was deleted since. The service that was told so ended its own showings then;
        // this is how one that was not told, with the same folder open, learns of it
        let deleted = t.records.was_deleted(&s.prefix)?;
        if stops!("a showing ends with what it shows", deleted) {
            if self.erased(t, &s.person)? {
                self.forget_person(t, &s.person);
                t.log.seldom("showing.refused", "deleted", vec![reason("deleted")], Level::Info);
            } else {
                t.log.seldom("showing.refused", &about, [vec![reason("deleted")], s.who()].concat(), Level::Info);
            }
            t.showings.remove(&key);
            return Ok(Err(401));
        }
        if let Some(kept) = t.showings.get_mut(&key) {
            kept.used = at;
        }
        Ok(Ok(s))
    }

    /// Trades a ticket for a showing, and sends whoever asked on to the page under its token.
    fn trade(&self, t: &mut Turn, ticket: &str, site: &Site) -> Done {
        let policy = site.page_policy();
        // A ticket is under two kilobytes. Nothing larger is looked at.
        let ticket = if ticket.len() > 4000 { Err("shape") } else { self.signed_by_backend(t, Some(ticket), FOR_TICKET)? };
        let read = |c: &Value| -> Option<(Showing, f64, String, Fields<'static>)> {
            let get = |k| said(c, k);
            let mount = get("m").filter(|m| lower_hex(m, 32) && get("sub") == Some(m))?;
            let (exp, iat) = (c.get("exp")?.number()?, c.get("iat")?.number()?);
            let (prefix, version, epoch) = (get("p")?, get("v")?, integer(c.get("e")).filter(|e| *e >= 0.0)?);
            let kind = kind_of(prefix)?;
            // A still copy is only ever of a version of a page
            let still = c.get("k").is_some();
            let fits = matches!(kind, Kind::Version | Kind::Call) && (!still || get("k") == Some("still") && kind == Kind::Version);
            if !fits || !digits(version) || !holds!("a ticket is good for a minute", exp - iat <= TICKET_S) {
                return None;
            }
            let at = now_s();
            let s = Showing {
                mount: mount.into(),
                person: get("u")?.into(),
                display: get("d")?.into(),
                epoch: epoch as i64,
                page: get("s")?.into(),
                prefix: prefix.into(),
                version: version.into(),
                was: Set::default(),
                still,
                made: at,
                used: at,
            };
            let mut fields = [s.who(), vec![("page", text(get("a")?)), ("version", text(version)), ("mount", text(mount))]].concat();
            fields.extend([("call", kind == Kind::Call), ("still", still)].into_iter().filter(|(_, is)| *is).map(|(name, _)| (name, Value::Bool(true))));
            // The ticket's own number, by which it is spent, is a text as the backend makes it
            Some((s, exp, get("jti")?.into(), fields))
        };
        let (s, exp, jti, fields) = match ticket.and_then(|c| read(&c).ok_or("shape")) {
            Ok(read) => read,
            Err(why) => {
                // Forged, altered or expired. Anyone can send one as often as they like, so it is said by its reason alone
                t.log.seldom("ticket.refused", why, vec![reason(why)], Level::Warn);
                return Ok(paged(401, &policy, BodyOut::Empty));
            }
        };
        // Both at once, so that nothing can come between: the ticket is spent, and what it says of sign-outs is taken in
        let (is, known) = t.records.together(|r| {
            let known = r.signed_out(&s.person, &s.display)?;
            if !holds!("a ticket from before a sign-out opens nothing", s.epoch >= known) {
                return Ok(("from_before_a_sign_out", known));
            }
            // If word of a sign-out never arrived here, this is how it arrives: showings from before it end now
            r.raise(&s.person, &s.display, s.epoch)?;
            if stops!("a ticket opens nothing that was deleted", r.was_deleted(&s.prefix)?) {
                return Ok(("deleted", known));
            }
            let spent = match r.spend(&jti, exp)? {
                Spent::Ok => "ok",
                Spent::Already => "spent",
                Spent::Expired => "expired",
            };
            Ok((spent, known))
        })?;
        if is != "from_before_a_sign_out" && s.epoch > known {
            let learned = [s.who(), vec![("from", number(known as u64)), ("to", number(s.epoch as u64)), ("by", text("ticket"))]].concat();
            t.log.log("revocation.learned", &learned, if known > 0 { Level::Warn } else { Level::Info });
        }
        if is != "ok" {
            // From before a sign-out; for something deleted; or presented a second time, which is a retry whose first answer was lost, or a copy
            if self.erased(t, &s.person)? {
                t.log.seldom("ticket.refused", "deleted", vec![reason("deleted")], Level::Warn);
            } else {
                let why = if is == "spent" { "already_used" } else { is };
                let fields = [vec![("mount", text(&s.mount))], s.who(), vec![reason(why)]].concat();
                t.log.seldom("ticket.refused", &format!("{}:{}:{is}", s.person, s.display), fields, Level::Warn);
            }
            return Ok(paged(401, &policy, BodyOut::Empty));
        }
        let at = now_s();
        if at - t.swept >= SWEEP_S {
            t.swept = at;
            t.showings.retain(|_, s| !s.ended(at));
        }
        let token = base64(&random::<32>());
        let to = format!("/s/{token}/v/{}/index.html", s.version);
        t.showings.insert(sha256_hex(token.as_bytes()), s);
        t.log.info("showing.opened", fields);
        Ok(paged(303, &policy, BodyOut::Empty).with("location", &to))
    }

    /// One of a showing's files, or as much of it as was asked for.
    fn serve_bytes(&self, request: &Request, site: &Site, token: &str, s: &Showing, version: &str, raw_path: &str) -> Done {
        // A refusal says what every answer of the port says. Only what is of the page carries a still copy's own policy
        let refused = |status| Ok(paged(status, &site.page_policy(), BodyOut::Empty));
        let policy = || if s.still { site.still_policy(None) } else { site.page_policy() };
        // An address under a version the showing was of before gives what that path holds now
        if !holds!("a showing is of its own version alone", version == s.version || s.was.contains(version)) {
            return refused(404);
        }
        // A file is kept under a name made from its path, so a path that was never declared finds nothing, wherever it would lead
        let Some(file) = decode_component(raw_path) else { return refused(404) };
        // A browser that opens what it asks for as a document says so by taking HTML
        let opens = request.header("accept").is_some_and(|a| a.contains("text/html"));
        let Some(stored) = self.opened(&s.prefix, &file)? else {
            // A link in the page to a file it has not got leaves the page's frame with nothing in it, so what a browser opens there says so
            if s.still || !opens {
                return refused(404);
            }
            return Ok(html(paged(404, &policy(), BodyOut::Full(no_such_file(&format!("/s/{token}/v/{version}/index.html")).into_bytes().into()))));
        };
        let kind = content_type(&file);
        let page = kind.starts_with("text/html");
        let says = |status, body| paged(status, &policy(), body).with("content-type", kind).with("accept-ranges", if page { "none" } else { "bytes" });
        let (size, etag) = (stored.size, stored.etag.clone());
        // A page's HTML is given whole or not at all: what a browser opens as a document is not the
        // file as it is stored, and a part of the one is no part of the other. A part of any other
        // file is given only of the file as it is: a request that has the rest of another is given
        // the whole of this one
        let same = request.header("if-range").is_none_or(|r| r == etag);
        match if page || !same { Ok(None) } else { range_in(request.header("range").as_deref(), size) } {
            Err(()) => return refused(416).map(|a| a.with("content-range", &format!("bytes */{size}"))),
            Ok(Some((from, long))) => {
                let a = says(206, stored.bytes(from, long)).with("etag", &etag).with("content-length", &long.to_string());
                return Ok(a.with("content-range", &format!("bytes {from}-{}/{size}", from + long - 1)));
            }
            Ok(None) => {}
        }
        // A still copy opens no document of the page's: it is given It's own, which reads the page as
        // text, under a policy that lets that document's one script run, by a value made for this answer
        if page && opens && stops!("a still copy is given It's own document and not the page's", s.still) {
            let nonce = base64(&random::<24>());
            let document = still_document(site.address(false).as_deref().unwrap_or(""), &nonce);
            let policy = site.still_policy(Some(&nonce));
            return Ok(html(paged(200, &policy, BodyOut::Full(document.into_bytes().into()))).with("x-dns-prefetch-control", "off"));
        }
        // A browser opening a document says that it will take HTML, and that is when It is put in the
        // page. A page that fetches one of its own HTML files is given the file as it was published
        if page && opens {
            let config = format!(
                "{{\"app\":{},\"id\":{},\"version\":{},\"keep\":{}}}",
                quoted(site.address(false).unwrap_or_default()),
                quoted(&s.page),
                s.version.parse::<u64>().unwrap_or(0),
                quoted(format!("/s/{token}/__it/keep"))
            )
            .replace('<', "\\u003c");
            let tags = format!("<script>window.__IT__={config}</script><script src=\"{}\"></script>", script("runtime"));
            // What is sent is the file with It in it, which the file's own mark does not describe. Nor is it said how long it is
            return Ok(says(200, with_tags(stored.bytes(0, size), tags.into_bytes())));
        }
        Ok(says(200, stored.bytes(0, size)).with("etag", &etag).with("content-length", &size.to_string()))
    }

    fn showing(&self, t: &mut Turn, request: &Request, site: &Site) -> Done {
        let policy = site.page_policy();
        let bare = |status| paged(status, &policy, BodyOut::Empty);
        // What is no host name is written nowhere, so a request without one is answered with nothing
        if site.host.is_none() || !holds!("pages are shown on their own port alone", request.port == site.port + 1) {
            return Ok(bare(404));
        }
        let method = request.method.as_str();
        if !holds!("nothing on the pages' port is changed by a request", ["GET", "HEAD", "OPTIONS"].contains(&method)) {
            return Ok(bare(405).with("allow", "GET, HEAD, OPTIONS"));
        }
        let path = request.path.path.as_str();
        if let Some(script) = scripts().get(path).filter(|_| method != "OPTIONS") {
            // The same for every page, and named after what is in it: the one answer a browser may keep
            let given = script.given(|_| 200, |status, body| paged(status, &policy, body), &request.headers);
            return Ok(given.map_or_else(|| bare(406), |(a, _)| a.with("cache-control", "public, max-age=31536000, immutable")));
        }
        if let Some(ticket) = path.strip_prefix("/open/").filter(|t| method == "GET" && !t.is_empty() && !t.contains('/')) {
            return self.trade(t, ticket, site);
        }
        let Some((token, rest)) = path.strip_prefix("/s/").and_then(|p| p.split_once('/')).filter(|(t, r)| !t.is_empty() && !r.is_empty()) else {
            return Ok(bare(404));
        };
        let s = match self.showing_of(t, token)? {
            Ok(s) => s,
            Err(status) => return Ok(bare(status)),
        };
        // A page's script that sends a header of its own makes the browser ask first whether it may. It may read: nothing here is ever changed by a request
        if method == "OPTIONS" {
            let may = [("access-control-allow-methods", "GET, HEAD"), ("access-control-allow-headers", "*"), ("access-control-max-age", "600")];
            return Ok(may.iter().fold(bare(204), |a, (name, value)| a.with(name, value)));
        }
        // The script in the page asks this every few minutes, so a page that sits still keeps its showing
        if rest == "__it/keep" {
            return Ok(bare(204));
        }
        match rest.strip_prefix("v/").and_then(|r| r.split_once('/')).filter(|(v, f)| digits(v) && !f.is_empty()) {
            Some((version, file)) => t.away(|| self.serve_bytes(request, site, token, &s, version, file)),
            None => Ok(bare(404)),
        }
    }

    // ---------- a showing moved on to a newer version ----------

    /// The `<style>` elements that differ between two versions of one of a page's documents, each as it was and as it is, where nothing else in the document differs. Otherwise why not.
    fn restyled(&self, from: &str, to: &str, file: &str) -> Tried<Result<Vec<(String, String)>, &'static str>> {
        let read = |prefix: &str| -> Tried<Option<(String, Vec<String>)>> {
            let Some(stored) = self.opened(prefix, file)?.filter(|s| s.size <= RESTYLED_MOST) else { return Ok(None) };
            let all = stored.all().unwrap_or_default();
            Ok(std::str::from_utf8(all.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&all)).ok().and_then(apart_from_styles))
        };
        let (Some(was), Some(now)) = (read(from)?, read(to)?) else { return Ok(Err("more_than_styles")) };
        if was.0 != now.0 || was.1.len() != now.1.len() {
            return Ok(Err("more_than_styles"));
        }
        let differ: Vec<(String, String)> = was.1.iter().zip(&now.1).filter(|(a, b)| a != b).map(|(a, b)| (a.clone(), b.clone())).collect();
        if differ.len() > STYLES_DIFFER_MOST || differ.iter().map(|(a, b)| a.len() + b.len()).sum::<usize>() > STYLES_MOST {
            return Ok(Err("styles_too_long"));
        }
        // Where two are alike, the one the page's script would find by its words may be the other, and it would change a style that did not
        if differ.iter().any(|(words, _)| was.1.iter().filter(|w| *w == words).count() != 1) {
            return Ok(Err("styles_alike"));
        }
        Ok(Ok(differ))
    }
    /// Moves an open showing on to the next version of its page, on the backend's word, and answers with the styles that differ. Nothing where the message is malformed.
    fn advance(&self, t: &mut Turn, body: &Value) -> Result<Option<String>, Fault> {
        let get = |k| said(body, k);
        let (Some(mount), Some(user), Some(display), Some(epoch), Some(from), Some(to)) =
            (get("mount").filter(|m| lower_hex(m, 32)), get("userId"), get("displayId"), integer(body.get("epoch")), get("from"), get("prefix"))
        else {
            return Ok(None);
        };
        // The same person's, and the same page's: only the version differs, and it is a later one
        let version = |p: &str| {
            let (page, v) = p.trim_end_matches('/').rsplit_once('/')?;
            let number: u64 = v.parse().ok()?;
            (kind_of(p) == Some(Kind::Version)).then(|| (page.to_string(), number))
        };
        let later = version(from).zip(version(to)).is_some_and(|(a, b)| a.0 == b.0 && a.1 < b.1);
        let h = get("h");
        let fits = body.get("h").is_none() || h.is_some_and(|h| is_safe_path(h) && content_type(h).starts_with("text/html"));
        if !holds!("a showing is moved on to a later version of its own page alone", later) || !fits {
            return Ok(None);
        }
        let not = |t: &mut Turn, why: &'static str| {
            t.log.seldom("advance.refused", &format!("{user}:{display}:{why}"), vec![("mount", text(mount)), reason(why)], Level::Info);
            Ok(Some(format!("{{\"moved\":false,\"why\":\"{why}\"}}")))
        };
        let newest = t.showings.iter().filter(|(_, s)| s.mount == mount).max_by_key(|(_, s)| s.made).map(|(k, s)| (k.clone(), s.clone()));
        let Some((key, s)) = newest.filter(|(_, s)| !s.ended(now_s())) else { return not(t, "no_showing") };
        // The showing the backend means, as it knows it
        let its = s.person == user && s.display == display && s.epoch as f64 == epoch && s.epoch >= t.records.signed_out(&s.person, &s.display)?;
        if !holds!("only the showing the backend means is moved on", its) {
            return not(t, "not_that_showing");
        }
        if s.prefix != from {
            return not(t, "of_another_version");
        }
        let styles = match h.map(|h| t.away(|| self.restyled(from, to, h))).transpose()? {
            Some(Err(why)) => return not(t, why),
            styles => styles.and_then(Result::ok).unwrap_or_default(),
        };
        // The showing may have been moved on, or its page deleted, while the files were read
        if t.records.was_deleted(to)? {
            return not(t, "deleted");
        }
        let State { showings, log, .. } = &mut **t;
        match showings.get_mut(&key) {
            None => return not(t, "no_showing"),
            Some(s) if s.prefix != from => return not(t, "of_another_version"),
            Some(s) => {
                let version = to.split('/').nth(3).unwrap_or("").to_string();
                log.info("showing.advanced", [s.who(), vec![("mount", text(mount)), ("from", text(&s.version)), ("to", text(&version))]].concat());
                s.was.insert(std::mem::replace(&mut s.version, version));
                s.prefix = to.into();
            }
        }
        let styles: Vec<String> = styles.iter().map(|(a, b)| format!("[{},{}]", quoted(a), quoted(b))).collect();
        Ok(Some(format!("{{\"moved\":true,\"styles\":[{}]}}", styles.join(","))))
    }

    // ---------- room on the disk ----------

    /// Whether so many more bytes can be written to the disk the files are kept on and leave it with as much free as It keeps. A disk that cannot say how much is free is taken to have room, and that it could not say is written down.
    fn room(&self, t: &mut Turn, bytes: u64) -> bool {
        if bytes == 0 {
            return true;
        }
        let kind = match t.away(|| super::disk::free(&self.root)) {
            Ok(Some(free)) => {
                return holds!("the disk is left with as much free as It keeps", free.checked_sub(bytes).is_some_and(|left| left >= self.keep_free));
            }
            Ok(None) => "statfs_shape".to_string(),
            Err(err) => err.0,
        };
        t.log.seldom("disk.unknown", &kind, vec![("kind", text(&kind))], Level::Warn);
        true
    }
    fn no_room(&self, t: &mut Turn, prefix: &str, bytes: u64) -> Answer {
        let fields = vec![("prefix", text(prefix)), ("bytes", number(bytes)), ("keepFree", number(self.keep_free))];
        t.log.seldom("disk.full", person_of(prefix), fields, Level::Warn);
        json(507, format!("{{\"error\":\"no_room\",\"keepFree\":{}}}", self.keep_free))
    }

    // ---------- uploads and downloads, for machines ----------

    /// Refuses something a machine sent and says why, with where it was going and never which file: or with neither, once everything of the person's was deleted.
    fn refuse(&self, t: &mut Turn, event: &str, prefix: &str, status: u16, why: &str) -> Done {
        if self.erased(t, person_of(prefix))? {
            t.log.seldom(event, "deleted", vec![reason("deleted")], Level::Warn);
        } else {
            t.log.seldom(event, &format!("{prefix}:{why}"), vec![("prefix", text(prefix)), reason(why)], Level::Warn);
        }
        Ok(deny(status))
    }
    /// What a grant is for and until when, or nothing where it is no good, which is said by its reason alone.
    fn granted(
        &self,
        t: &mut Turn,
        request: &Request,
        audience: &str,
        event: &str,
        fits: impl Fn(&str) -> bool,
    ) -> Result<Option<(String, Option<f64>)>, Fault> {
        let why = match self.signed_by_backend(t, bearer(request).as_deref(), audience)? {
            Ok(grant) => match said(&grant, "p").filter(|p| said(&grant, "sub") == Some(p) && fits(p)) {
                Some(p) => return Ok(Some((p.to_string(), grant.get("exp").and_then(Value::number)))),
                None => "shape",
            },
            Err(code) => code,
        };
        let why = format!("grant:{why}");
        t.log.seldom(event, &why, vec![reason(&why)], Level::Warn);
        Ok(None)
    }

    fn upload(&self, t: &mut Turn, request: &mut Request) -> Done {
        const EVENT: &str = "upload.refused";
        let Some(named) = request.path.path.strip_prefix("/upload/").filter(|n| request.method == "PUT" && !n.is_empty()).map(str::to_string) else {
            return Ok(deny(404));
        };
        let Some((prefix, exp)) = self.granted(t, request, FOR_UPLOAD, EVENT, uploaded)? else { return Ok(deny(401)) };
        let person = person_of(&prefix);
        // A grant may outlast the person it was made for. What marks their files as removed is looked at first, before anything is counted under their id
        if self.erased(t, person)? {
            return self.refuse(t, EVENT, &prefix, 403, "deleted");
        }
        // By person before anything is looked up, and by version: many versions at once must not add up to more than one person may ask of the disk
        let all = self.limited(t, |l| &mut l.uploads_person, &format!("upload:{person}"));
        if stops!("a person may send only so many files in a minute", all) {
            return Ok(deny(429));
        }
        let one = self.limited(t, |l| &mut l.uploads, &format!("upload:{prefix}"));
        if stops!("a version may be sent only so many files in a minute", one) {
            return Ok(deny(429));
        }
        let Some(file) = decode_component(&named) else { return self.refuse(t, EVENT, &prefix, 400, "bad_path") };
        // The grant allows exactly the files the backend declared for this version: each at its
        // declared path, with its declared size and its declared checksum. What was declared is read
        // each time: once a version is deleted its declaration goes too, and from that moment nothing
        // more may be written under it.
        let declared = t.away(|| self.declared(&prefix))?.and_then(|all| all.into_iter().rev().find(|f| f.path == file));
        let Some(f) = declared else { return self.refuse(t, EVENT, &prefix, 403, "not_declared") };
        // A file is sent whole, or in parts that each say where in it they begin, and are no larger than one request carries
        let long = request.header("content-length").filter(|_| request.header("x-it-sha256").as_deref() == Some(&f.sha256)).and_then(|l| length(&l));
        let part = request.header("x-it-offset").map(|o| length(&o));
        let fits = match (long, part) {
            (Some(long), None) => long == f.size,
            (Some(long), Some(Some(from))) => long > 0 && long <= REQUEST_MOST && from + long <= f.size,
            _ => false,
        };
        let Some(long) = long.filter(|_| holds!("a file is sent as it was declared", fits)) else {
            return self.refuse(t, EVENT, &prefix, 400, "not_as_declared");
        };
        // A file may be empty, and a request for one may arrive with no body at all
        if !request.body.any && f.size != 0 {
            return self.refuse(t, EVENT, &prefix, 400, "no_body");
        }
        let part = part.flatten();
        // What is still to come of the file has to fit on the disk beside what It leaves free
        let to_come = f.size - part.unwrap_or(0);
        if !self.room(t, to_come) {
            return Ok(self.no_room(t, &prefix, to_come));
        }
        // The deletion record and the move share the records' lock, including with another service. A
        // deletion either precedes the move and refuses it, or follows it and finds the file. The
        // grant must still be good, since deletion records are eventually forgotten
        let good = || exp.is_some_and(|e| e > (now_s() - 5) as f64);
        let may = |r: &mut Records| {
            Ok(holds!("nothing is put in place once its version was deleted", !r.was_deleted(&prefix)?)
                && holds!("a grant that ran out meanwhile puts nothing in place", good()))
        };
        let wrote = match part {
            None => self.write(t, &prefix, &mut request.body, &f, &may),
            Some(from) => self.write_part(t, &prefix, &mut request.body, &f, from..from + long, &may),
        };
        match wrote.map_err(|t| Fault::Unavailable("storage", t.0))? {
            Wrote::More => return Ok(json(200, format!("{{\"ok\":true,\"next\":{}}}", self.next_part(t, &prefix, &file, None)))),
            Wrote::OutOfOrder => {
                t.log.seldom(EVENT, &format!("{prefix}:out_of_order"), vec![("prefix", text(&prefix)), reason("out_of_order")], Level::Info);
                return Ok(json(409, format!("{{\"error\":\"out_of_order\",\"next\":{}}}", self.next_part(t, &prefix, &file, None))));
            }
            // Only where what was declared is still there does a fresh grant mend it
            Wrote::NoFolder if !good() && t.away(|| self.declared(&prefix))?.is_some() => {
                return self.refuse(t, EVENT, &prefix, 401, "grant_expired_meanwhile");
            }
            Wrote::NoFolder => return self.refuse(t, EVENT, &prefix, 403, "version_deleted_meanwhile"),
            Wrote::Wrong(why) => return self.refuse(t, EVENT, &prefix, 400, why),
            Wrote::Ok => {}
        }
        // If the version was deleted while this was arriving, its declaration is gone, and what was just written would be left behind with nothing pointing at it
        if t.away(|| self.declared(&prefix))?.is_none() {
            t.away(|| self.remove(&prefix, &file))?;
            return self.refuse(t, EVENT, &prefix, 403, "version_deleted_meanwhile");
        }
        Ok(json(200, "{\"ok\":true}".into()))
    }

    /// One file that was sent with an action, for a machine of the person's that the backend gave a grant to read it. It is answered as bytes to be saved and never as something to be shown.
    fn download(&self, t: &mut Turn, request: &Request) -> Done {
        const EVENT: &str = "download.refused";
        let Some(named) = request.path.path.strip_prefix("/download/").filter(|n| request.method == "GET" && !n.is_empty()) else { return Ok(deny(404)) };
        // The names the files sent with one action are declared under, in their order: 1, 2 and so on
        let attached = digits(named) && named.len() <= 2 && !named.starts_with('0');
        let fits = |p: &str| holds!("a grant to read reads what was sent with an action alone", kind_of(p) == Some(Kind::File)) && attached;
        let Some((prefix, _)) = self.granted(t, request, FOR_DOWNLOAD, EVENT, fits)? else { return Ok(deny(401)) };
        let person = person_of(&prefix);
        if self.erased(t, person)? {
            return self.refuse(t, EVENT, &prefix, 404, "deleted");
        }
        let all = self.limited(t, |l| &mut l.downloads_person, &format!("download:{person}"));
        if stops!("a person's machines may read only so many files in a minute", all) {
            return Ok(deny(429));
        }
        // Deleted since the grant was made: its action, its page, or everything of the person's
        let deleted = t.records.was_deleted(&prefix)?;
        if stops!("a grant reads nothing that was deleted", deleted) {
            return self.refuse(t, EVENT, &prefix, 404, "deleted");
        }
        let stored = t.away(|| self.opened(&prefix, named)).map_err(|t| Fault::Unavailable("storage", t.0))?;
        let Some(stored) = stored else { return self.refuse(t, EVENT, &prefix, 404, "not_there") };
        let size = stored.size;
        let says = |status, body, long: u64| {
            let says = [
                ("content-security-policy", "default-src 'none'; sandbox; frame-ancestors 'none'"),
                ("content-type", "application/octet-stream"),
                ("content-disposition", "attachment"),
                ("accept-ranges", "bytes"),
            ];
            let says = if stops!("what was sent with an action is saved, and never shown", true) { &says[..] } else { &says[3..] };
            says.iter().fold(Answer::of(status, &PLAIN, body), |a, (name, value)| a.with(name, value)).with("content-length", &long.to_string())
        };
        Ok(match range_in(request.header("range").as_deref(), size) {
            Err(()) => says(416, BodyOut::Empty, 0).with("content-range", &format!("bytes */{size}")),
            Ok(Some((from, long))) => says(206, stored.bytes(from, long), long).with("content-range", &format!("bytes {from}-{}/{size}", from + long - 1)),
            Ok(None) => says(200, stored.bytes(0, size), size),
        })
    }

    // ---------- what the backend asks ----------

    fn control(&self, t: &mut Turn, request: &mut Request) -> Done {
        let op = request.path.path.strip_prefix("/control/").filter(|o| ["revoke", "stage", "verify", "delete", "advance"].contains(o)).map(str::to_string);
        let Some(op) = op.filter(|_| request.method == "POST") else { return Ok(deny(404)) };
        // Only the backend sends these. One that does not check out is either someone trying the door or a fault between the two halves of the service
        let refuse = |t: &mut Turn, status: u16, why: &str| -> Done {
            t.log.seldom("control.refused", &format!("{op}:{why}"), vec![("op", text(&op)), reason(why)], Level::Error);
            Ok(deny(status))
        };
        // The backend runs on this machine, and asks from it. Nothing from anywhere else is looked at
        if !holds!("only this machine may tell the content service anything", request.from_here()) {
            return refuse(t, 404, "not_this_machine");
        }
        let signed = match self.signed_by_backend(t, bearer(request).as_deref(), FOR_CONTROL)? {
            Ok(s) if holds!("a message is for the operation it names", said(&s, "sub") == Some(&op)) => s,
            Ok(_) => return refuse(t, 401, "for_another_operation"),
            Err(code) => return refuse(t, 401, code),
        };
        // The signature covers the body too: a message cannot be replayed with different contents
        let longer = request.header("content-length").is_some_and(|l| length(&l).is_none_or(|l| l > CONTROL_MOST));
        if longer || !request.body.any {
            return refuse(t, 400, "body_too_long");
        }
        let bytes = match t.away(|| request.body.gathered(CONTROL_MOST)) {
            Ok(b) => b,
            Err(Broken::TooLong) => return refuse(t, 400, "body_too_long"),
            Err(_) => return Err(Fault::Unexpected("AbortError".into())),
        };
        if !holds!("a message is believed only with the body it was signed for", said(&signed, "h") == Some(&sha256_hex(&bytes))) {
            return refuse(t, 401, "body_not_the_one_signed");
        }
        let Some(body) = js::sent(&bytes).ok().filter(|b| matches!(b, Value::Object(_))) else { return refuse(t, 400, "malformed") };
        match op.as_str() {
            "revoke" => {
                let (Some(user), Some(display), Some(epoch)) = (said(&body, "userId"), said(&body, "displayId"), integer(body.get("epoch"))) else {
                    return refuse(t, 400, "malformed");
                };
                let epoch = t.records.raise(user, display, epoch as i64)?;
                t.log.info("control.revoke", [who(user, display), vec![("epoch", Value::Number(epoch as f64))]].concat());
                return Ok(json(200, format!("{{\"epoch\":{epoch}}}")));
            }
            "advance" => {
                return match self.advance(t, &body)? {
                    Some(said) => Ok(json(200, said)),
                    None => refuse(t, 400, "malformed"),
                };
            }
            _ => {}
        }
        let Some((prefix, kind)) = said(&body, "prefix").and_then(|p| kind_of(p).map(|k| (p, k))) else { return refuse(t, 400, "malformed") };
        let files = body.get("files").and_then(Value::list).unwrap_or(&[]);
        match op.as_str() {
            "stage" => match declared_for(kind, files) {
                Some(clean) => match self.stage(t, prefix, kind, clean)? {
                    Some(answer) => Ok(answer),
                    None => refuse(t, 409, "version_deleted"),
                },
                None => refuse(t, 400, "malformed"),
            },
            "verify" if uploaded(prefix) => self.verify(t, prefix, files),
            "verify" => refuse(t, 400, "malformed"),
            _ => self.delete(t, prefix, kind),
        }
    }

    /// Declares a version's files, before anyone is given a grant to upload them. Nothing where the version was deleted.
    fn stage(&self, t: &mut Turn, prefix: &str, kind: Kind, clean: Vec<Declared>) -> Result<Option<Answer>, Fault> {
        // A version that was deleted stays deleted: a message to declare its files that arrives after
        // declares nothing. It is asked again once the files are declared, in case the version was
        // deleted in between: the deletion is noted before anything is removed, so one of the two
        // always finds the other.
        let deleted = |t: &mut Turn| -> Tried<bool> { Ok(stops!("nothing is declared again that was deleted", t.records.was_deleted(prefix)?)) };
        if deleted(t)? {
            return Ok(None);
        }
        // Nothing is declared that the disk has no room for beside what It leaves free. What is there already takes no more room, and neither does what has arrived of a file that is coming in parts
        let there = t.away(|| self.stored(prefix))?;
        let to_come = clean
            .iter()
            .map(|f| if there.get(&name_of(&f.path)) == Some(&f.size) { 0 } else { f.size - self.next_part(t, prefix, &f.path, Some(f)).min(f.size) })
            .sum();
        if !self.room(t, to_come) {
            return Ok(Some(self.no_room(t, prefix, to_come)));
        }
        let may = |r: &mut Records| Ok(!r.was_deleted(prefix)?);
        let declared = self.declare(t, prefix, &clean, &may);
        if deleted(t)? {
            self.clear(t, prefix, REMOVED_AT_ONCE)?;
            return Ok(None);
        }
        declared?;
        // A file that lies under the version now and is not among those declared is no part of it. One
        // can be there where the backend's database was put back from an earlier copy: left there, it
        // would make the version fail its check, though every file of it had arrived whole.
        let names = clean.iter().map(|f| name_of(&f.path)).collect();
        let left = self.only(t, prefix, &names)?;
        // What the page's versions before this one have already need not be sent
        let have = if kind == Kind::Version { self.reuse(t, prefix, &clean, &may)? } else { Set::default() };
        let mut fields: Fields = vec![("prefix", text(prefix)), ("files", number(clean.len() as u64))];
        fields.extend([("left", left), ("have", have.len())].into_iter().filter(|(_, n)| *n > 0).map(|(name, n)| (name, number(n as u64))));
        t.log.info("control.stage", fields);
        let places: Vec<String> = clean.iter().enumerate().filter(|(_, f)| have.contains(&f.path)).map(|(i, _)| i.to_string()).collect();
        Ok(Some(json(200, format!("{{\"ok\":true,\"have\":[{}]}}", places.join(",")))))
    }

    /// What is stored under the version is read back from the disk: every file there, its size, and the checksum of the bytes it holds now.
    fn verify(&self, t: &mut Turn, prefix: &str, files: &[Value]) -> Done {
        let mut stored = t.away(|| self.stored(prefix))?;
        let mut missing: Vec<Value> = vec![];
        for f in files.iter().take(FILES_MOST) {
            let path = said(f, "path");
            let intact = match path.map(name_of) {
                None => false,
                Some(name) => {
                    stored.remove(&name).map(|s| s as f64) == f.get("size").and_then(Value::number)
                        && self.checksum(t, prefix, &name)?.as_deref() == said(f, "sha256")
                }
            };
            if !holds!("a version is whole only as it was declared", intact) {
                missing.push(text(path.unwrap_or("undefined")));
            }
        }
        // Nothing may be there that was not declared. What is there is known by the path it was declared under
        let (short, more) = (missing.len(), stored.len());
        if more > 0 {
            let paths: Map<String, String> = t.away(|| self.declared(prefix))?.into_iter().flatten().map(|f| (name_of(&f.path), f.path)).collect();
            missing.extend(stored.keys().map(|n| text(format!("(not declared) {}", paths.get(n).map_or("a file declared earlier", |p| p)))));
        }
        let ok = missing.is_empty();
        missing.truncate(50);
        let fields = vec![("prefix", text(prefix)), ("ok", Value::Bool(ok)), ("missing", number(short as u64)), ("notDeclared", number(more as u64))];
        t.log.info("control.verify", fields);
        Ok(json(200, format!("{{\"ok\":{ok},\"missing\":{}}}", String::from_utf8_lossy(&Value::List(missing).json()))))
    }

    /// Everything under the prefix, so many at a time, and what was declared for it. That it was
    /// deleted is noted first, so that nothing is declared under it again and no ticket opens it, and
    /// every showing of it ends at once.
    fn delete(&self, t: &mut Turn, prefix: &str, kind: Kind) -> Done {
        t.records.delete(prefix)?;
        let before = t.showings.len();
        t.showings.retain(|_, s| !s.prefix.starts_with(prefix));
        let ended = before - t.showings.len();
        let (removed, more) = self.clear(t, prefix, REMOVED_AT_ONCE)?;
        let fields = vec![("prefix", text(prefix)), ("removed", number(removed)), ("more", Value::Bool(more)), ("showings", number(ended as u64))];
        t.log.info("control.delete", fields);
        // With the last of a whole person's files gone, what this service counted and remembered
        // saying under their id is let go of, and whoever runs the service is told. The backend is
        // answered that it is done only once that has ended well
        if !more && kind == Kind::Person {
            let person = person_of(prefix);
            self.forget_person(t, person);
            t.away(|| (self.erased)(person))?;
        }
        Ok(json(200, format!("{{\"removed\":{removed},\"more\":{more}}}")))
    }

    /// Answers a request, and whatever goes wrong while doing so. `site` is the site as whoever asked reached it, for a page's request.
    pub fn answer(&self, part: Part, request: &mut Request, site: &Site) -> Answer {
        let mut t = self.turn();
        let done = match part {
            Part::Showing => self.showing(&mut t, request, site),
            Part::Upload => self.upload(&mut t, request),
            Part::Download => self.download(&mut t, request),
            Part::Control => self.control(&mut t, request),
        };
        done.unwrap_or_else(|fault| {
            // Which part and which method, and what kind of trouble it was. Never the address asked for, and never the error's own words
            let named = ["a showing", "upload", "download", "control"][part as usize];
            let method =
                if ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"].contains(&request.method.as_str()) { request.method.as_str() } else { "other" };
            let mut fields = vec![("part", text(named)), ("method", text(method))];
            let status = match fault {
                Fault::Unavailable(why, kind) => {
                    fields.extend([reason(why), ("kind", text(kind))]);
                    t.log.seldom("unavailable", &format!("{named}:{method}:{why}"), fields, Level::Error);
                    503
                }
                Fault::Unexpected(kind) => {
                    fields.push(("kind", text(&kind)));
                    t.log.seldom("unexpected", &format!("{named}:{method}:{kind}"), fields, Level::Error);
                    500
                }
            };
            if part == Part::Showing { paged(status, &site.page_policy(), BodyOut::Empty) } else { deny(status) }
        })
    }
}

fn bearer(request: &Request) -> Option<String> {
    let said = request.header("authorization")?;
    said.strip_prefix("Bearer ").filter(|t| !t.is_empty() && !t.contains(char::is_whitespace)).map(str::to_string)
}
/// The files a message declares, where each is well formed, and all of them together what may be declared under a folder of that kind.
fn declared_for(kind: Kind, files: &[Value]) -> Option<Vec<Declared>> {
    let one = |f: &Value| {
        Declared::read(f)
            .filter(|f| holds!("a file's path leads nowhere but into its page", is_safe_path(&f.path)) && f.size <= FILE_MOST && lower_hex(&f.sha256, 64))
    };
    let clean = files.iter().map(one).collect::<Option<Vec<_>>>()?;
    let (many, each, together) = (ACTION_FILES_MOST, ACTION_FILE_MOST, ACTION_FILES_BYTES);
    let fits = (1..=FILES_MOST).contains(&clean.len())
        && match kind {
            Kind::Version => true,
            // The files sent with one action are declared by their numbers in order, and held to what one action may carry
            Kind::File => {
                clean.len() <= many
                    && clean.iter().map(|f| f.size).sum::<u64>() <= together
                    && clean.iter().enumerate().all(|(i, f)| f.path == (i + 1).to_string() && f.size <= each)
            }
            // The small page of a call is one file under one name, and no larger than a call may carry
            Kind::Call => clean.len() == 1 && clean[0].path == CALL_FILE && clean[0].size <= ATTENTION_BYTES,
            _ => false,
        };
    holds!("a folder takes only what may be declared under it", fits).then_some(clean)
}
/// What stands in a page's frame where the page led to a file it has not got, with the way back to its first document. Nothing of the address asked for is in it.
fn no_such_file(back: &str) -> String {
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>No such file</title>\n<style>:root{{color-scheme:light dark}}body{{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:12px;padding:16px;box-sizing:border-box;font:15px/1.5 system-ui,sans-serif;text-align:center}}p{{margin:0}}</style></head>\n<body><p>This page has no such file.</p><a href=\"{back}\">Back to the page</a></body></html>"
    )
}
/// It's own document for a still copy: it reads the page as text, and its one script draws what of it runs nothing.
pub fn still_document(site: &str, nonce: &str) -> String {
    let said = format!("{{\"app\":{},\"width\":{},\"height\":{},\"across\":{}}}", quoted(site), STILL_WIDTH, STILL_HEIGHT, STILL_ACROSS);
    let said = said.replace('&', "&amp;").replace('\'', "&#39;").replace('<', "&lt;");
    format!(
        "<!doctype html><html data-it='{said}'><head><meta charset=\"utf-8\"><script nonce=\"{nonce}\" src=\"{}\"></script></head><body></body></html>",
        script("still")
    )
}
/// A page's file with It put first in it, passed on as it is read.
pub fn with_tags(page: BodyOut, tags: Vec<u8>) -> BodyOut {
    let mut turn = Some(WithTags::new(tags));
    let mut page = page;
    BodyOut::Pieces(Box::new(move || {
        while let Some(with) = &mut turn {
            let mut out = vec![];
            match page.next() {
                Some(Ok(piece)) => with.piece(&piece, &mut out),
                Some(Err(err)) => return Some(Err(err)),
                None => {
                    with.end(&mut out);
                    turn = None;
                }
            }
            if !out.is_empty() {
                return Some(Ok(out));
            }
        }
        None
    }))
}
/// The site as a policy or a page names it, read from the Host a request was sent to.
pub fn site(port: u16, headers: &Headers, secure: bool) -> Site {
    Site { port, host: headers.said("host").and_then(|h| host_of(&h)), secure }
}
