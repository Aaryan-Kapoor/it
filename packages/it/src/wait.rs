//! `it wait`: waits for the person, and prints what they do. No click is lost, none is printed
//! twice, and It is told that one was handed over only once its whole line has left this program.
//!
//! A click goes through three steps. It is taken, under a receipt made here, which holds it for this
//! machine for half a minute. It is printed. And It is told so, by the receipt. Whatever is cut off
//! in between leaves the click held, and once the hold has run out it is offered again, with the
//! same id. While this runs, the connector leaves to it the clicks it would deliver, and hands over
//! those it took already, each with the receipt it holds it by.
//!
//! The main thread takes clicks and prints them, one after another, and sleeps while nothing comes.
//! What it must not stand still for is done by others, which bring it what they hear: the live
//! connection (`live.rs`) what waits, the `beat` what the connector says, `tell` whether It has
//! been told of everything, and the system a signal.

use crate::actions::printed;
use crate::args::number;
use crate::base64::{URL, encode};
use crate::call::{Kind, call};
use crate::carried::TAKES_RECEIPTS;
use crate::commands::{Run, Said, aside};
use crate::home::Home;
use crate::js::{Value, object, text};
use crate::live::{self, Heard, Live};
use crate::maps::Set;
use crate::place::Place;
use crate::problem::{Problem, Tried};
use crate::usage::{self, Usage};
use crate::{connector, notes, session, sys, token};
use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, SyncSender, channel, sync_channel};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime};

/// How often the connector is told that this still waits. It takes a wait that has been quiet for five seconds for one that is gone.
const BEAT: Duration = Duration::from_secs(2);
/// How long its answer is waited for: a click that it hands over with one that nobody hears is held for half a minute.
const ANSWERS: Duration = Duration::from_secs(5);
/// How soon what could not be done is tried again.
const AGAIN: Duration = Duration::from_secs(1);
/// How soon It is told again of a click that was just printed, while that is held by its taking. An
/// It that is started again gives back what it was not told of, and somebody else would print it too.
const TELL_AGAIN: Duration = Duration::from_millis(100);
const HELD: Duration = Duration::from_secs(30);
/// For how long a wait that could end stays to tell It, and one that was told to end does.
const TELL_FOR: [Duration; 2] = [Duration::from_secs(10), Duration::from_secs(2)];
/// A hold older than this is asked for again before the click is printed.
const OLD: Duration = Duration::from_secs(20);
const UNWRITTEN: &str = "wait: The action could not be written to the output.\n";

/// A click as It or the connector lists it.
#[derive(Clone)]
struct Click {
    id: String,
    at: f64,
    /// The conversation it is for.
    of: Option<Value>,
    /// What it is held by, once it is.
    receipt: Option<String>,
    all: Value,
}
fn who(v: &Value) -> Option<Value> {
    Some(session::conversation(v.get("harness")?.str()?, v.get("id")?.str()?))
}
fn clicks(listed: &Value) -> Vec<Click> {
    let read = |v: &Value| {
        let receipt = v.get("receipt").and_then(Value::str).map(Into::into);
        Some(Click {
            id: v.get("id")?.str()?.into(),
            at: v.get("at").and_then(Value::number).unwrap_or(0.0),
            of: v.get("session").and_then(who),
            receipt,
            all: v.clone(),
        })
    };
    listed.list().unwrap_or_default().iter().filter_map(read).collect()
}
/// Oldest first, each once.
fn in_order(mut all: Vec<Click>) -> Vec<Click> {
    let mut seen = Set::default();
    all.retain(|c| seen.insert(c.id.clone()));
    all.sort_by(|a, b| a.at.total_cmp(&b.at));
    all
}
/// The arguments that name a click, and the receipt it is held by.
fn named(c: &Click, more: &[(&str, &str)]) -> Value {
    let receipt = c.receipt.as_ref().map(|r| ("receipt", r.as_str()));
    Value::Object([("id", c.id.as_str())].iter().chain(more).chain(&receipt).map(|(k, v)| (k.as_bytes().to_vec(), text(v))).collect())
}
fn is_in(held: &Value, c: &Click) -> bool {
    held.list().unwrap_or_default().iter().any(|id| id.str() == Some(&c.id))
}

/// What is waited for: the clicks on one page, or those of a conversation, by every id it has had.
#[derive(Clone)]
enum For {
    Page(String),
    Conversation(Vec<Value>),
}
impl For {
    fn queries(&self) -> Vec<(&'static str, Value)> {
        match self {
            For::Page(slug) => vec![("delivery:waiting", object([("slug", text(slug))]))],
            For::Conversation(ids) => ids.iter().map(|id| ("delivery:waitingFor", object([("session", id.clone())]))).collect(),
        }
    }
    fn has(&self, c: &Click) -> bool {
        match self {
            For::Page(_) => true,
            For::Conversation(ids) => c.of.as_ref().is_some_and(|of| ids.contains(of)),
        }
    }
    /// Asks It what waits, as it stands now.
    fn asked(&self, home: &Home) -> Tried<Vec<Click>> {
        let mut all = Vec::new();
        for (name, args) in self.queries() {
            all.extend(clicks(&call(home, Kind::Query, name, args)?));
        }
        Ok(in_order(all))
    }
}

/// What the others bring.
enum Came {
    /// From the live connection with this number.
    Live(u32, Heard),
    /// What the connector said to being told of this wait.
    Connector(Value),
    /// The connector is asked nothing more, and has nothing more on its way.
    Quiet,
    /// Whether It takes a receipt with a taking. One of an earlier version does not.
    Receipts(bool),
    /// It has been told of every click there was to tell it of.
    Told,
    Signal,
}
/// What the beat is told.
enum Beat {
    Printed(String),
    Quiet,
    /// The wait is over. The beat says so to the connector, and ends.
    Over,
}
/// Why the wait ends.
enum End {
    Answered,
    TimeUp,
    Signal,
    Unwritten,
    Failed(Problem),
}

/// Tells the connector, again and again, that this waits, and brings what it hands over. What was
/// printed is said with the next asking, and until then the connector keeps its copy of it.
fn beat(home: &Home, mine: &For, orders: &Receiver<Beat>, brings: &Sender<Came>) {
    let id = text(sys::uuid().unwrap_or_default());
    let mut taken: VecDeque<String> = VecDeque::new();
    let ask = |taken: &VecDeque<String>, over: bool| {
        // With `receipts` it is given each click with the receipt that It is told of it by
        let mut body = vec![("id", id.clone()), if over { ("done", Value::Bool(true)) } else { ("receipts", Value::Bool(true)) }];
        match mine {
            _ if over => {}
            For::Page(slug) => body.push(("slug", text(slug))),
            For::Conversation(ids) => body.extend([("slug", Value::Null), ("session", ids[0].clone())]),
        }
        if !taken.is_empty() {
            body.push(("got", Value::List(taken.iter().map(text).collect())));
        }
        let body = Value::Object(body.into_iter().map(|(k, v)| (k.into(), v)).collect());
        connector::ask(home, "POST", "/waiting", Some(&body), if over { connector::WAIT } else { ANSWERS })
    };
    let mut next = Some(Instant::now());
    loop {
        let order = match next {
            Some(at) => orders.recv_timeout(at.saturating_duration_since(Instant::now())),
            None => orders.recv().map_err(RecvTimeoutError::from),
        };
        match order {
            Ok(Beat::Printed(id)) => {
                if !taken.contains(&id) {
                    taken.push_back(id);
                }
                if taken.len() > 500 {
                    taken.pop_front();
                }
            }
            Ok(Beat::Quiet) => {
                next = None;
                let _ = brings.send(Came::Quiet);
            }
            Ok(Beat::Over) | Err(RecvTimeoutError::Disconnected) => {
                ask(&taken, true);
                return;
            }
            Err(RecvTimeoutError::Timeout) => {
                next = Some(Instant::now() + BEAT);
                if let Some(said) = ask(&taken, false) {
                    let _ = brings.send(Came::Connector(said));
                }
            }
        }
    }
}

/// Tells It of each click that was printed that it was handed over, again until it has heard, and
/// ends once there is nothing left to tell and no more to come. `waited` says of a click that it was
/// there before this wait began.
fn tell(home: &Home, usage: &Usage, prints: &Receiver<(Click, bool)>) {
    let mut untold: Vec<(Click, bool, Instant)> = Vec::new();
    let mut more = true;
    while more || !untold.is_empty() {
        let soon = untold.iter().any(|(.., printed)| printed.elapsed() < HELD);
        let pause = if soon { TELL_AGAIN } else { AGAIN };
        match if untold.is_empty() { prints.recv().map_err(RecvTimeoutError::from) } else { prints.recv_timeout(pause) } {
            Ok(one) => untold.extend([one].into_iter().chain(prints.try_iter()).map(|(c, waited)| (c, waited, Instant::now()))),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                more = false;
                std::thread::sleep(if untold.is_empty() { Duration::ZERO } else { pause });
            }
        }
        let mut silent = false;
        untold.retain(|(c, waited, _)| {
            // What gave no answer to one gives none to the next
            match if silent { return true } else { call(home, Kind::Mutation, "delivery:handedOff", named(c, &[("route", "waiter")])) } {
                Ok(done) if done.truthy() && !done.get("already").is_some_and(Value::truthy) => {
                    let after = usage::now().map_or(0.0, |n| n.as_millis() as f64) - c.at;
                    let harness = c.of.as_ref().and_then(|of| of.get("harness")?.str());
                    let said = [("path", if *waited { "waited" } else { "heard" }), ("after", usage::band(after)), ("agent", usage::agent(harness))];
                    usage.record(home, "answer.delivered", object(said.map(|(k, v)| (k, text(v)))));
                    false
                }
                Ok(_) => false,
                Err(p) => {
                    silent = !p.refused;
                    // That was said of another hand-over than the last, or the click is gone: there is nothing more to tell
                    !p.is(&["conflict", "not_found"])
                }
            }
        });
    }
}

/// Says beside what is printed what went wrong and is tried again. It is not waited for: whoever
/// runs this may read nothing of it, and once that pipe is full a write would stand still for ever.
fn murmur(line: String) {
    static SAYS: OnceLock<SyncSender<String>> = OnceLock::new();
    let says = SAYS.get_or_init(|| {
        let (says, hears) = sync_channel::<String>(8);
        std::thread::spawn(move || while hears.recv().is_ok_and(|line| sys::print(2, line.as_bytes())) {});
        says
    });
    let _ = says.try_send(line + "\n");
}
fn emit(line: &Value) -> bool {
    sys::print(1, &[line.json(), b"\n".to_vec()].concat())
}

/// Some clicks taken at once, for the conversation each was offered for, under one receipt.
struct Taking {
    clicks: Vec<Click>,
    of: Option<Value>,
    receipt: Option<String>,
}

struct Wait {
    home: Arc<Home>,
    mine: For,
    follow: bool,
    receipts: Option<bool>,
    hears: Receiver<Came>,
    brings: Sender<Came>,
    beat: Sender<Beat>,
    /// Where each click that was printed is told It. Gone once there are no more.
    prints: Option<Sender<(Click, bool)>>,
    live: Option<Live>,
    lives: u32,
    /// What each watched query answered last, and whether that is new.
    lists: Vec<Vec<Click>>,
    listed: bool,
    /// What the connector handed over and has not been printed.
    handed: VecDeque<Click>,
    end: Option<End>,
    quiet: bool,
    told: bool,
    /// What was printed, the latest 5000. Never printed twice, whatever happens to the telling of it.
    printed: Set<String>,
    order: VecDeque<String>,
    /// It was asked for these and gave no clear answer. It may well hold them by now, and offers them to nobody then: asked again under the same receipt, it says so.
    unsure: Vec<Taking>,
    /// Whether the first list has been looked at. What was in it was done before this began.
    looked: bool,
}

pub fn wait(r: &Run) -> Tried<Said> {
    let seconds = r.args.text("timeout").map_or(0.0, number);
    if !(0.0..f64::INFINITY).contains(&seconds) {
        return Err(Problem::new("--timeout is a number of seconds.", "invalid", None));
    }
    let me = session::asked();
    let mine = match (r.args.text("id").filter(|id| !id.is_empty()), me) {
        (Some(slug), _) => {
            call(&r.home, Kind::Query, "artifacts:get", object([("slug", text(slug))]))?;
            // A page made before OpenCode had loaded the add-on is this conversation's from the first time it waits on it
            notes::claim(&r.home, slug, me);
            For::Page(slug.into())
        }
        (None, Some(me)) => For::Conversation(vec![me.value()]),
        (None, None) => return Err(Problem::new("Say which page to wait on.", "invalid", Some("it wait --id <id>"))),
    };
    if let For::Conversation(_) = mine {
        if let Some(note) = session::note("This waits for actions on the pages of", "name the page with --id.") {
            aside(&note);
        }
        // Where It cannot be reached at all, that is said now, and not taken for a wait in which nothing happened
        mine.asked(&r.home)?;
    }
    let (home, place) = (Arc::new(Home::at(r.home.folder())), Place::find(&r.home)?);
    let (brings, hears) = channel();
    let bring = |came: fn() -> Came| {
        let brings = brings.clone();
        move || drop(brings.send(came()))
    };
    sys::told_to_end(bring(|| Came::Signal));
    let (orders, told) = channel();
    let beating = std::thread::spawn({
        let (home, mine, brings) = (home.clone(), mine.clone(), brings.clone());
        move || beat(&home, &mine, &told, &brings)
    });
    let (prints, told) = channel();
    std::thread::spawn({
        let (home, usage, done) = (home.clone(), r.usage.clone(), bring(|| Came::Told));
        move || {
            tell(&home, &usage, &told);
            done();
        }
    });
    std::thread::spawn({
        let brings = brings.clone();
        move || brings.send(Came::Receipts(token::takes(&place, TAKES_RECEIPTS) == Some(true)))
    });
    let mut w = Wait {
        home,
        mine,
        follow: r.args.on("follow"),
        receipts: None,
        hears,
        brings,
        beat: orders,
        prints: Some(prints),
        live: None,
        lives: 0,
        lists: Vec::new(),
        listed: false,
        handed: VecDeque::new(),
        end: None,
        quiet: false,
        told: false,
        printed: Set::default(),
        order: VecDeque::new(),
        unsure: Vec::new(),
        looked: false,
    };
    let end = w.waits(seconds);
    let ended = w.ends(end);
    let _ = w.beat.send(Beat::Over);
    let _ = beating.join();
    r.ends.set(ended?);
    Ok(Said { value: None, lines: Vec::new() })
}

impl Wait {
    /// Waits until something comes, or this moment, and takes in all that has.
    fn hear(&mut self, until: Option<Instant>) {
        let mut came = match until {
            Some(until) => self.hears.recv_timeout(until.saturating_duration_since(Instant::now())).ok(),
            None => self.hears.recv().ok(),
        };
        while let Some(one) = came {
            match one {
                Came::Live(n, Heard::Answer(query, value)) if n == self.lives => {
                    self.lists[query] = clicks(&value);
                    self.listed = true;
                }
                Came::Live(n, Heard::Refused(problem)) if n == self.lives => self.end = self.end.take().or(Some(End::Failed(problem))),
                Came::Live(..) => {}
                Came::Signal => self.end = self.end.take().or(Some(End::Signal)),
                Came::Receipts(takes) => self.receipts = Some(takes),
                Came::Quiet => self.quiet = true,
                Came::Told => self.told = true,
                Came::Connector(said) => self.handed_over(&said),
            }
            came = self.hears.try_recv().ok();
        }
    }
    /// What the connector said: the clicks it hands over, and every id this conversation goes by. It
    /// leaves the clicks of all of these to this wait, so all of them are watched, also one that came
    /// up since, as where the conversation was cleared.
    fn handed_over(&mut self, said: &Value) {
        self.handed.extend(said.get("clicks").map(clicks).unwrap_or_default());
        let ids: Vec<Value> = said.get("sessions").and_then(Value::list).unwrap_or_default().iter().filter_map(who).collect();
        if let For::Conversation(known) = &mut self.mine
            && !ids.is_empty()
            && !(known.len() == ids.len() && ids.iter().all(|id| known.contains(id)))
        {
            *known = ids;
            self.watch();
        }
    }
    fn watch(&mut self) {
        self.lives += 1;
        let (n, brings, queries) = (self.lives, self.brings.clone(), self.mine.queries());
        self.lists = vec![Vec::new(); queries.len()];
        self.live = Some(live::open(self.home.clone(), queries, move |heard| drop(brings.send(Came::Live(n, heard)))));
    }

    /// Whether this has its answer: a wait that does not follow ends with the first that comes.
    fn answered(&self) -> bool {
        !self.follow && !self.printed.is_empty()
    }
    /// Asked in the middle of something: what was only just taken is then given back, and not printed after the last word.
    fn ending(&mut self) -> bool {
        self.hear(Some(Instant::now()));
        self.end.is_some()
    }

    fn waits(&mut self, seconds: f64) -> End {
        let until = (seconds > 0.0).then(|| Instant::now().checked_add(Duration::try_from_secs_f64(seconds).unwrap_or(Duration::MAX))).flatten();
        self.watch();
        // Where It's door is slow to say, clicks are taken with no receipt meanwhile, as It always let them be
        let door = Instant::now() + Duration::from_secs(3);
        while self.receipts.is_none() && Instant::now() < door {
            self.hear(Some(door));
        }
        let mut again: Option<Instant> = None;
        loop {
            if !self.hand_out() {
                return End::Unwritten;
            }
            if self.answered() {
                return End::Answered;
            }
            if let Some(end) = self.end.take() {
                return end;
            }
            if until.is_some_and(|u| u <= Instant::now()) {
                return self.time_up();
            }
            let due = again.is_some_and(|a| a <= Instant::now());
            if (std::mem::take(&mut self.listed) || due) && self.offered(in_order(self.lists.concat())).is_none() {
                return End::Unwritten;
            }
            // Whatever could not be done, or was somebody else's to take, is tried again in a moment
            let left = !self.unsure.is_empty() || self.lists.iter().flatten().any(|c| !self.printed.contains(&c.id) && self.mine.has(c));
            again = left.then(|| Instant::now() + AGAIN);
            if !self.answered() {
                self.hear(until.into_iter().chain(again).min());
            }
        }
    }

    /// The time is up. "Nothing happened" is said only on It's own word, asked now: a wait that could
    /// not reach It all the while has heard nothing, which is not the same.
    fn time_up(&mut self) -> End {
        let failed = |what: &str, p: Problem| End::Failed(Problem { message: [what.as_bytes(), b": ", &p.message].concat(), ..p });
        let there = match self.mine.asked(&self.home) {
            Ok(there) => there,
            Err(p) => return failed("The wait ran out of time, and It could not be asked then whether anything was waiting", p),
        };
        // Something waits after all, and has only not been taken yet: it is taken now
        match self.offered(there) {
            None => End::Unwritten,
            Some(false) => failed(
                "The wait ran out of time with something waiting that could not be taken",
                Problem::new("It could not be reached to take it.", "offline", None),
            ),
            Some(true) => self.end.take().unwrap_or(End::TimeUp),
        }
    }

    /// Ends the wait, however it ends, and gives what the program ends with. Whatever the connector has
    /// handed over, or is handing over this moment, is printed first: it gives a click to a wait once.
    fn ends(&mut self, end: End) -> Tried<i32> {
        let _ = self.beat.send(Beat::Quiet);
        while !self.quiet {
            self.hear(None);
        }
        let written = !matches!(end, End::Unwritten) && self.hand_out();
        self.prints = None;
        let until = Instant::now() + TELL_FOR[matches!(end, End::Signal) as usize];
        while !self.told && Instant::now() < until && self.end.is_none() {
            self.hear(Some(until));
        }
        match end {
            End::Signal => Ok(if written { 130 } else { 1 }),
            // A wait that was given something has its answer, whatever went wrong beside it
            _ if self.answered() => Ok(0),
            _ if !written => {
                sys::print(2, UNWRITTEN.as_bytes());
                Ok(1)
            }
            End::Failed(problem) => Err(problem),
            // The last word, and nothing after it
            _ => Ok(if emit(&object([("timedOut", Value::Bool(true))])) { 0 } else { 1 }),
        }
    }

    /// Prints one that is held, unless it was printed already, and has It told so. False where the output takes no more.
    fn print(&mut self, c: Click, waited: bool) -> bool {
        if !self.printed.contains(&c.id) {
            if !emit(&printed(&c.all)) {
                return false;
            }
            self.printed.insert(c.id.clone());
            self.order.push_back(c.id.clone());
            if self.order.len() > 5000 {
                self.order.pop_front().map(|oldest| self.printed.remove(&oldest));
            }
        }
        if let Some(prints) = &self.prints {
            let _ = prints.send((c, waited));
        }
        true
    }
    /// Prints what the connector handed over. The connector lets go of its copy at the word that one was printed.
    fn hand_out(&mut self) -> bool {
        while let Some(c) = self.handed.pop_front() {
            let id = c.id.clone();
            if !self.print(c, false) {
                return false;
            }
            let _ = self.beat.send(Beat::Printed(id));
        }
        true
    }

    /// Takes for this machine those that wait and were not printed, and prints them. Whether It could
    /// be asked for all of them, and nothing where the output takes no more.
    fn offered(&mut self, waiting: Vec<Click>) -> Option<bool> {
        let mut takings = std::mem::take(&mut self.unsure);
        let known = takings.len();
        for c in waiting {
            if self.printed.contains(&c.id) || !self.mine.has(&c) || takings[..known].iter().any(|t| t.clicks.iter().any(|x| x.id == c.id)) {
                continue;
            }
            // Each is taken for the conversation it was offered for: a page that has changed hands meanwhile keeps its click for its new owner. As many at once as It takes
            let of = c.of.clone().filter(|_| matches!(self.mine, For::Conversation(_)));
            match takings[known..].iter_mut().find(|t| t.of == of && t.clicks.len() < 50) {
                Some(taking) => taking.clicks.push(c),
                None => {
                    let mut receipt = [0; 18];
                    sys::random(&mut receipt);
                    takings.push(Taking { clicks: vec![c], of, receipt: (self.receipts == Some(true)).then(|| encode(&receipt, URL)) });
                }
            }
        }
        let mut since = SystemTime::now();
        let mut got = Vec::new();
        let mut trouble: Option<Problem> = None;
        for taking in takings {
            // What gave no answer to one would give none to the next
            if trouble.as_ref().is_none_or(|p| p.refused) {
                match self.claim(&taking) {
                    Ok(held) => {
                        got.extend(held);
                        continue;
                    }
                    Err(p) if p.refused => {
                        trouble = Some(p);
                        continue;
                    }
                    Err(p) => trouble = Some(p),
                }
            }
            if taking.receipt.is_some() {
                self.unsure.push(taking);
            }
        }
        let mut got = VecDeque::from(in_order(got));
        let mut written = true;
        while let Some(c) = got.pop_front() {
            // The wait came to its end while this was being asked for, or its reader is gone: given back
            // now, it is offered again at once, and not only when the hold runs out
            if !written || self.ending() {
                self.release(&c);
                continue;
            }
            // Whoever reads may have been slow, or this computer have slept, and the hold have run out: it may be another's by now
            if since.elapsed().is_ok_and(|e| e > OLD) {
                got.push_front(c);
                since = SystemTime::now();
                self.still_held(&mut got);
                continue;
            }
            // Out of this process first, and only then is It told of it
            if !self.print(c.clone(), !self.looked) {
                written = false;
                self.release(&c);
            }
        }
        if let Some(p) = &trouble {
            murmur(format!("wait: {}", String::from_utf8_lossy(&p.message)));
        }
        self.looked |= trouble.is_none();
        written.then_some(trouble.is_none())
    }
    /// Takes these, and gives those that this machine now holds.
    fn claim(&self, t: &Taking) -> Tried<Vec<Click>> {
        let ids = Value::List(t.clicks.iter().map(|c| text(&c.id)).collect());
        let (of, receipt) = (t.of.clone().map(|of| ("for", of)), t.receipt.as_ref().map(|r| ("receipt", text(r))));
        let args = [("ids", ids)].into_iter().chain(of).chain(receipt).map(|(k, v)| (k.into(), v)).collect();
        let held = call(&self.home, Kind::Mutation, "delivery:claim", Value::Object(args))?;
        Ok(t.clicks.iter().filter(|c| is_in(&held, c)).map(|c| Click { receipt: t.receipt.clone(), ..c.clone() }).collect())
    }
    fn release(&self, c: &Click) {
        let _ = call(&self.home, Kind::Mutation, "delivery:release", named(c, &[]));
    }
    /// Has It hold these for longer, and leaves out those it holds for this no more. Where it does not say, they are taken to be held: better printed twice than never.
    fn still_held(&self, all: &mut VecDeque<Click>) {
        for some in all.make_contiguous().to_vec().chunks(50) {
            let receipts = some.iter().filter(|c| c.receipt.is_some()).map(|c| named(c, &[])).collect();
            let args = object([("ids", Value::List(some.iter().map(|c| text(&c.id)).collect())), ("receipts", Value::List(receipts))]);
            if let Ok(held) = call(&self.home, Kind::Mutation, "delivery:renew", args) {
                all.retain(|c| is_in(&held, c) || !some.iter().any(|s| s.id == c.id));
            }
        }
    }
}
