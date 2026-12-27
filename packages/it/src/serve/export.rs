//! The download of the records: everything It holds of a person's but their files, as one JSON
//! document that is read from the backend a little at a time and passed on as it is read, by the
//! browser's own download. A link to it is made by the site, for the owner's session alone, is good for
//! one minute and one use, and still needs that session's cookie.

use super::door::{Backend, Door};
use super::small::{Trouble, hex, holds, now_ms, random, stops};
use super::wire::{Answer, BodyOut};
use crate::http::Headers;
use crate::js::{self, Value, object, text};
use crate::sys::Stream;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

/// How many downloads may be made ready, waiting or running at once. Nothing grows with how much there is.
const MOST: usize = 8;
const LINK_MS: i64 = 60_000;
/// A session's token is asked for anew after so long.
const TOKEN_MS: i64 = 240_000;
const WAIT: Duration = Duration::from_secs(30);

/// One of those there may be of, for as long as it is held.
struct Held(Arc<Mutex<Vec<String>>>, String);
impl Drop for Held {
    fn drop(&mut self) {
        let mut running = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(at) = running.iter().position(|s| *s == self.1) {
            running.remove(at);
        }
    }
}
struct Waiting {
    id: String,
    session: String,
    start: Value,
    expires: i64,
    held: Held,
}
#[derive(Default)]
pub struct Exports {
    /// The session of each that is being made ready, waits or runs.
    running: Arc<Mutex<Vec<String>>>,
    waiting: Mutex<Vec<Waiting>>,
}
/// The session of a browser that is paired as the owner's.
struct Session {
    token: String,
    session: String,
    user: String,
}
type Refused = (u16, &'static str);

const SAYS: [(&str, &str); 4] =
    [("content-type", "application/json"), ("cache-control", "no-store"), ("x-content-type-options", "nosniff"), ("referrer-policy", "no-referrer")];
fn reply(status: u16, body: Value) -> Answer {
    Answer::of(status, &SAYS, BodyOut::Full(body.json().into()))
}
fn no((status, why): Refused) -> Answer {
    reply(status, object([("error", text(why))]))
}

/// What asks the backend for a download, on its own from the door that began it.
struct Asks {
    backend: Backend,
    key: String,
    /// The connection the backend is being asked on just now, and whether nobody takes the download any more.
    on: Arc<Mutex<(Option<Stream>, bool)>>,
}
/// Ends whatever is being asked of the backend for a download as soon as nobody takes that any more.
struct Ends(Arc<Mutex<(Option<Stream>, bool)>>);
impl Drop for Ends {
    fn drop(&mut self) {
        let mut on = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        on.1 = true;
        if let Some(stream) = on.0.take() {
            stream.shutdown(std::net::Shutdown::Both);
        }
    }
}
impl Asks {
    fn of(door: &Door) -> Asks {
        Asks { backend: door.backend.clone(), key: door.key.clone(), on: Default::default() }
    }
    fn ask(&self, port: u16, path: &str, headers: Headers, body: Value) -> Result<Value, Refused> {
        match self.exchange(port, path, headers, body) {
            Ok((status, value)) if (200..300).contains(&status) => Ok(value),
            Ok((401, _)) => Err((401, "The records could not be read. Check your pairing and try again.")),
            Ok(_) => Err((502, "The records could not be read. Check your pairing and try again.")),
            Err(_) => Err((502, "The records could not be read. Try again in a moment.")),
        }
    }
    fn exchange(&self, port: u16, path: &str, mut headers: Headers, body: Value) -> Result<(u16, Value), Trouble> {
        headers.set("content-type", "application/json");
        let answered = super::door::ask_on((&self.backend, port), "POST", path, headers, &body.json(), WAIT, |stream| {
            let mut on = self.on.lock().unwrap_or_else(PoisonError::into_inner);
            on.0 = stream.twin().ok();
            if on.1 {
                stream.shutdown(std::net::Shutdown::Both);
            }
        })?;
        Ok((answered.status, js::sent(&answered.body).unwrap_or(Value::Null)))
    }
    fn session(&self, cookie: &str) -> Result<Session, Refused> {
        let mut headers = Headers::default();
        for (name, value) in [("cookie", cookie), ("x-it-site", "1"), ("x-it-door", &self.key), ("x-forwarded-proto", "http")] {
            headers.set(name, value.chars().map(|c| c as u8).collect::<Vec<_>>());
        }
        let who = self.ask(self.backend.site, "/session/token", headers, object([]))?;
        let get = |k: &str| super::small::said(&who, k).filter(|s| !s.is_empty()).map(str::to_string);
        let owner = holds!("only the owner may download the records", get("role").as_deref() == Some("owner"));
        match (get("token"), get("session"), get("user")) {
            (Some(token), Some(session), Some(user)) if owner => Ok(Session { token, session, user }),
            _ => Err((403, "Only a browser paired as yours may download the records.")),
        }
    }
    fn call(&self, who: &Session, kind: &str, name: &str, args: Value) -> Result<Value, Refused> {
        let mut headers = Headers::default();
        headers.set("authorization", format!("Bearer {}", who.token));
        let body = object([("path", text(format!("account:{name}"))), ("args", args), ("format", text("json"))]);
        let said = self.ask(self.backend.api, &format!("/api/{kind}"), headers, body)?;
        let done = super::small::said(&said, "status") == Some("success");
        done.then(|| said.get("value").cloned().unwrap_or(Value::Null))
            .ok_or((409, "The download could not go on. Check that this browser is still paired, and try again in a moment."))
    }
}

impl Exports {
    /// Makes a link to a download, for the session the site says it is of.
    pub fn prepare(&self, door: &Door, cookie: &str, expected: &str) -> Answer {
        let mut waiting = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
        waiting.retain(|w| holds!("a link to the records is good for a minute", w.expires > now_ms()));
        drop(waiting);
        let hold = |session: &str, why| {
            let mut running = self.running.lock().unwrap_or_else(PoisonError::into_inner);
            if stops!("only so many downloads of the records run at once", running.len() >= MOST) {
                return Err((429, "Other downloads of the records are still running. Cancel one in Downloads, or try again in a moment."));
            }
            if stops!("a session has one download of the records at once", !session.is_empty() && running.iter().any(|s| s == session)) {
                return Err(why);
            }
            running.push(session.into());
            Ok(Held(self.running.clone(), session.into()))
        };
        let another = (429, "A download of the records is already waiting or running. Check Downloads, or try again in a minute.");
        let made = || -> Result<Answer, Refused> {
            // One place is held while it is not known yet whose it is
            let first = hold("", another)?;
            let asks = Asks::of(door);
            let who = asks.session(cookie)?;
            if who.session != expected {
                return Err((409, "This browser has been paired again. Start the download again."));
            }
            drop(first);
            let held = hold(&who.session, another)?;
            let start = asks.call(&who, "mutation", "exportStart", object([]))?;
            if super::small::said(&start, "owner") != Some(&who.user) {
                return Err((502, "The records could not be read. Try again in a moment."));
            }
            let id = hex(&random::<24>());
            let link = object([("download", text(format!("/session/export/{id}")))]);
            let waits = Waiting { id, session: who.session, start, expires: now_ms() + LINK_MS, held };
            self.waiting.lock().unwrap_or_else(PoisonError::into_inner).push(waits);
            Ok(reply(200, link))
        };
        made().unwrap_or_else(no)
    }
    /// Gives a download out, once.
    pub fn download(&self, door: &Door, id: &str, cookie: &str) -> Answer {
        let mut waiting = self.waiting.lock().unwrap_or_else(PoisonError::into_inner);
        waiting.retain(|w| holds!("a link to the records is good for a minute", w.expires > now_ms()));
        let kept = waiting.iter().position(|w| w.id == id).map(|at| waiting.remove(at));
        #[cfg(feature = "lab")]
        if super::small::left_out("a link to the records is good once") {
            waiting.extend(kept.iter().map(|k| Waiting {
                id: k.id.clone(),
                session: k.session.clone(),
                start: k.start.clone(),
                expires: k.expires,
                held: Held(Default::default(), String::new()),
            }));
        }
        drop(waiting);
        let Some(kept) = kept else { return no((404, "This download link has expired or was already used. Start the download again.")) };
        let asks = Asks::of(door);
        let who = match asks.session(cookie) {
            Ok(who) => who,
            Err(refused) => return no(refused),
        };
        let owner = super::small::said(&kept.start, "owner").unwrap_or_default().to_string();
        if stops!("a link to the records is good for its own session alone", who.session != kept.session || who.user != owner) {
            return no((403, "Start the download from the browser that requested it."));
        }
        let at = kept.start.get("exportedAt").and_then(Value::number).unwrap_or(0.0);
        let (y, m, d) = super::wire::calendar((at / 86_400_000.0).floor() as i64);
        // Read by a thread of its own, which goes on only when the next piece is asked for, and stops as soon as nobody takes any
        let (gives, takes) = channel::<Vec<u8>>();
        let (wants, wanted) = channel::<()>();
        let (cookie, ends) = (cookie.to_string(), Ends(asks.on.clone()));
        // A page's state may be as deep as is read at all
        let started = std::thread::Builder::new().stack_size(4 << 20).spawn(move || {
            let mut reading = Reading { asks, who, cookie, refreshed: now_ms(), gives, wanted };
            // One that breaks off is never closed as a whole one is, nor given the mark that says it is complete
            let whole = reading.wanted.recv().ok().and_then(|_| reading.records(&kept.start, &owner)).is_some();
            whole.then(|| reading.gives.send(vec![]));
        });
        if started.is_err() {
            return no((502, "The records could not be read. Try again in a moment."));
        }
        let (held, mut waits, mut whole) = (kept.held, false, false);
        let body = BodyOut::Pieces(Box::new(move || {
            let _until_it_is_taken = (&held, &ends);
            if whole {
                return None;
            }
            if !waits {
                waits = wants.send(()).is_ok();
            }
            match takes.recv_timeout(Duration::from_secs(1)) {
                Ok(piece) if piece.is_empty() => {
                    whole = true;
                    None
                }
                Ok(piece) => {
                    waits = false;
                    Some(Ok(piece))
                }
                // A space between two records is how it is found out that whoever asked has gone
                Err(RecvTimeoutError::Timeout) => Some(Ok(b"\n".to_vec())),
                Err(RecvTimeoutError::Disconnected) => Some(Err(Trouble::new("SHORT"))),
            }
        }));
        Answer::of(200, &SAYS, body).with("content-disposition", &format!("attachment; filename=\"it-export-{y}-{m:02}-{d:02}.json\""))
    }
}

/// One download as it is read. Whatever goes wrong is nothing, which ends it where it stands.
struct Reading {
    asks: Asks,
    who: Session,
    cookie: String,
    refreshed: i64,
    gives: Sender<Vec<u8>>,
    wanted: Receiver<()>,
}
impl Reading {
    fn say(&self, piece: impl Into<Vec<u8>>) -> Option<()> {
        self.gives.send(piece.into()).ok()?;
        self.wanted.recv().ok()
    }
    fn query(&mut self, name: &str, args: Value) -> Option<Value> {
        if now_ms() - self.refreshed >= TOKEN_MS {
            let next = self.asks.session(&self.cookie).ok()?;
            if next.session != self.who.session || next.user != self.who.user {
                return None;
            }
            (self.who, self.refreshed) = (next, now_ms());
        }
        self.asks.call(&self.who, "query", name, args).ok()
    }
    /// Every item of a list that is read a batch at a time.
    fn list(&mut self, name: &str, args: &[(&str, &Value)], key: &str, shape: fn(Value) -> Value) -> Option<()> {
        let (mut cursor, mut first) = (Value::Null, true);
        loop {
            let mut asked: Vec<(js::Text, Value)> = args.iter().map(|(k, v)| (k.as_bytes().to_vec(), (*v).clone())).collect();
            asked.push((b"cursor".to_vec(), cursor));
            let batch = self.query(name, Value::Object(asked))?;
            for item in batch.get(key)?.list()? {
                self.say([if first { &b"\n"[..] } else { b",\n" }, &shape(item.clone()).json()].concat())?;
                first = false;
            }
            cursor = batch.get("next")?.clone();
            if cursor == Value::Null {
                return Some(());
            }
        }
    }
    /// An object with a list of its own put last in it.
    fn with_list(&mut self, first: bool, item: &Value, under: &str) -> Option<()> {
        let mut all = item.json();
        all.pop();
        self.say([if first { &b"\n"[..] } else { b",\n" }, &all, format!(",\"{under}\": [").as_bytes()].concat())
    }
    fn records(&mut self, start: &Value, owner: &str) -> Option<()> {
        // What is kept as text that holds JSON is given as the JSON it is
        fn read(item: Value, name: &str, or: Value) -> Value {
            let said = item.get(name).and_then(Value::text).and_then(|t| js::parse(t).ok()).filter(|v| *v != Value::Null).unwrap_or(or);
            let Value::Object(mut all) = item else { return item };
            all.iter_mut().filter(|(k, _)| k == name.as_bytes()).for_each(|(_, v)| *v = said.clone());
            Value::Object(all)
        }
        let owner = text(owner);
        let of = |k: &str| start.get(k).map(Value::json).unwrap_or(b"null".to_vec());
        self.say([&b"{\n\"exportedAt\": "[..], &of("exportedAt"), b",\n\"displays\": ", &of("displays"), b",\n\"machines\": ["].concat())?;
        self.list("exportMachines", &[("owner", &owner)], "machines", |i| i)?;
        self.say("\n],\n\"pages\": [")?;
        for (i, id) in start.get("pages")?.list()?.iter().enumerate() {
            let page = self.query("exportPage", object([("artifactId", id.clone())]))?;
            self.with_list(i == 0, &read(page, "state", object([])), "actions")?;
            self.list("exportActions", &[("artifactId", id)], "actions", |i| read(i, "payload", Value::Null))?;
            self.say("\n]}")?;
        }
        self.say("\n],\n\"workspaces\": [")?;
        for (i, key) in start.get("workspaces").and_then(Value::list).unwrap_or_default().iter().enumerate() {
            let workspace = self.query("exportWorkspace", object([("owner", owner.clone()), ("key", key.clone())]))?;
            self.with_list(i == 0, &workspace, "messages")?;
            self.list("exportWorkspaceMessages", &[("owner", &owner), ("key", key)], "messages", |i| i)?;
            self.say("\n]}")?;
        }
        self.say("\n],\n\"notifications\": [")?;
        self.list("exportNotifications", &[("owner", &owner)], "notifications", |i| i)?;
        self.say("\n],\n\"deletions\": [")?;
        self.list("exportDeletions", &[("owner", &owner)], "deletions", |i| i)?;
        self.say("\n],\n\"complete\": true\n}\n")
    }
}
