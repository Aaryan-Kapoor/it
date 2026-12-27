//! `it serve`: the door, and the whole program's part of the service beside it.
//!
//! This program answers everything that is asked of It from outside: it listens, serves the site,
//! the pages and their files, takes what is sent, and passes on what is the backend's. It starts the
//! whole program beside it (`tend` in `FIRST_WORDS`), which keeps the backend program, the connector, the
//! pictures and the notifications, and ends as that one ends, with its code. That one has no door.
//!
//! The two say little to each other, and nothing that either has to wait for as it starts:
//!
//! - **What the door is to be** stands in It's settings (`service.json`), which `it network`, `it https`
//!   and the site change through the whole program. The door looks there every second.
//! - **Whether It's own backend answers** at the backend's ports stands in `backed.json`, which the whole
//!   program writes once it has seen that and takes away before the backend ends. Until it is there
//!   nothing is passed on: somebody else could be listening at those ports.
//! - **How the door stands** it writes into `door.json`, whenever that changes: the whole program tells
//!   the backend, and with it the site and `it network`, by that.
//! - **What only the whole program can do** (sending a notification, removing what else is kept of a
//!   person who erased everything) it is asked over the connector's channel, as the commands ask it.

pub mod address;
pub mod content;
mod disk;
pub mod door;
mod export;
mod files;
mod inflate;
#[cfg(feature = "lab")]
pub mod lab;
mod limits;
mod live;
pub mod log;
mod page;
mod records;
mod signed;
pub mod site;
pub mod small;
mod styles;
pub mod wire;

use address::{as_named, host_of, in_tailnet, is_loopback, is_private, listen_at};
use content::Content;
use door::{Backend, Door, Stands};
use hmac::{Hmac, KeyInit, Mac};
use log::Say;
use small::{Tried, Trouble, base64, said, stops};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use wire::{Open, Place};

use crate::carried::{API_PORT, SITE_PORT, VERSION};
use crate::home::Home;
use crate::js::{Value, object, text};
use crate::maps::Set;

/// What the settings say of the door. A field that is not as It writes it makes them no settings at all.
#[derive(Clone, PartialEq, Debug)]
pub struct Settings {
    pub port: u16,
    pub network: bool,
    /// With the network on: the person's tailnet alone, or every address this machine has, the internet's among them.
    pub tailnet: bool,
    pub internet: bool,
    pub https: Option<String>,
    /// The name this machine has on its tailnet, as the whole program last heard it from Tailscale.
    pub tailnet_name: Option<String>,
    secret: String,
}
impl Settings {
    /// Nothing where they are not there or cannot be read just now, and the door then stays as it is.
    pub fn read(home: &Home) -> Option<Settings> {
        let s = home.json("service.json")?;
        let is = |name: &str| match s.get(name) {
            None => Some(false),
            Some(Value::Bool(b)) => Some(*b),
            Some(_) => (!stops!("settings that are not as It writes them open nothing", true)).then_some(true),
        };
        // Parts of lower-case letters, digits and hyphens joined by dots, as Tailscale gives a name
        let name = |key: &str| match s.get(key) {
            None => Some(None),
            Some(v) => {
                let part = |p: &str| (1..=63).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
                v.str().filter(|n| n.contains('.') && n.split('.').all(part)).map(|n| Some(n.to_string()))
            }
        };
        let (network, tailnet) = (is("network")?, is("tailnet")?);
        let port = match std::env::var("IT_PORT").ok().and_then(|p| p.trim().parse().ok()) {
            Some(port) => port,
            None => s.get("port")?.number().filter(|p| p.fract() == 0.0 && (1.0..65536.0).contains(p))? as u16,
        };
        // Every other port is counted from it
        port.checked_add(SITE_PORT)?;
        Some(Settings {
            port,
            network,
            tailnet: network && tailnet,
            internet: network && !tailnet && is("internet")?,
            https: name("https")?,
            tailnet_name: name("tailnetName")?,
            secret: said(&s, "sessionSecret").filter(|s| !s.is_empty())?.into(),
        })
    }
    /// What the door shows the backend with a request about a session. The backend was given the same words as it was started.
    fn key(&self) -> String {
        let mut mac = <Hmac<sha2::Sha256> as KeyInit>::new_from_slice(self.secret.as_bytes()).expect("any key will do");
        mac.update(b"it-door");
        base64(&mac.finalize().into_bytes())
    }
    /// Whether the door is to answer the same callers, by the same names it is given and not finds out.
    fn as_open(&self, other: &Settings) -> bool {
        (self.network, self.tailnet, self.internet) == (other.network, other.tailnet, other.internet)
    }
    /// Whether an address of this machine is one the door is to be reached at.
    fn at(&self, address: &str) -> bool {
        self.network && if self.tailnet { in_tailnet(address) } else { self.internet || is_private(address) }
    }
}

type Make = Box<dyn Fn(&Settings) -> Tried<Door> + Send>;
/// The door as the settings say it should be, and as this machine's addresses let it be.
pub struct Keeper {
    home: PathBuf,
    /// Held for as long as this program has the door of this folder: another service started for it opens none, and writes nothing of its own over this one's.
    lock: Option<std::fs::File>,
    say: Say,
    make: Make,
    door: Option<Arc<Door>>,
    open: Arc<Open>,
    /// What listens on this machine's own loopback, on both ports: always there.
    near: Vec<Place>,
    /// What listens at each other address, on both ports. Each is listened at by itself, so that nothing is reached at an address that is not meant.
    spots: BTreeMap<String, Vec<Place>>,
    /// The addresses that could not be listened at when last tried, which is said once for each until it can.
    failing: Set<String>,
    /// The settings that were last acted on, and why they could not be, where they could not.
    tried: Option<Settings>,
    cannot: Option<(u16, String)>,
    /// The address at which another program had It's port, which kept It off the network.
    taken: Option<String>,
    /// Whom it was last said to answer.
    answers: &'static str,
}
impl Keeper {
    pub fn new(home: &Home, say: Say, make: Make) -> Keeper {
        Keeper {
            home: home.folder().to_path_buf(),
            lock: None,
            say,
            make,
            door: None,
            open: Default::default(),
            near: vec![],
            spots: BTreeMap::new(),
            failing: Set::default(),
            tried: None,
            cannot: None,
            taken: None,
            answers: "",
        }
    }
    /// Whether the door of this folder is this program's to keep, which it is until the program ends, however it does.
    fn mine(&mut self) -> bool {
        if self.lock.is_none() {
            let at = self.home.join("door.lock");
            let file = crate::sys::no_link(std::fs::File::options().read(true).append(true).create(true)).open(at);
            let Ok(file) = file else { return false };
            let locked = file.try_lock();
            if stops!("one door for a folder", matches!(locked, Err(std::fs::TryLockError::WouldBlock))) {
                return false;
            }
            // What a service before this one said, and was ended with no time to take back. Its number may
            // be this one's too, as in a container. A folder on a disk that has no locks is taken as nobody
            // else's, but what is said there could be of one that runs, and is left
            if locked.is_ok() {
                for said in [door::OWN, "door.json"] {
                    let _ = std::fs::remove_file(self.home.join(said));
                }
            }
            self.lock = Some(file);
        }
        true
    }
    /// The door and the content service behind it are made once: a page that is open stays shown however the door is opened and closed.
    fn made(&mut self, s: &Settings) -> Tried<Arc<Door>> {
        if self.door.is_none() {
            self.door = Some(Arc::new((self.make)(s)?));
        }
        self.door.clone().ok_or(Trouble::new("NO_DOOR"))
    }
    /// Listens at an address on both ports, or says which could not be had and why.
    fn listen(&self, door: &Arc<Door>, address: &str) -> Result<Vec<Place>, (u16, Trouble)> {
        [door.port, door.port + 1].iter().map(|port| Place::listen(door, &self.open, address, *port).map_err(|why| (*port, why))).collect()
    }
    /// Closes what listens beyond this machine, and every connection that came by it.
    fn draw_in(&mut self) {
        Place::close(std::mem::take(&mut self.spots).into_values());
        self.failing.clear();
    }
    /// Opens, closes and names whatever is not as the settings and this machine's addresses have it now.
    pub fn look(&mut self, listed: impl Fn() -> Vec<crate::sys::Listed>) {
        let Some(s) = Settings::read(&Home::at(self.home.clone())) else { return };
        // Where this machine joined an It on another computer, or was told of one, there is no door to open here
        let elsewhere = || crate::place::Place::find(&Home::at(self.home.clone())).is_ok_and(|p| !p.own);
        if self.door.is_none() && elsewhere() || !self.mine() {
            return;
        }
        let door = match self.made(&s) {
            Ok(door) => door,
            Err(why) => {
                self.cannot = Some((s.port, why.0));
                return self.write(&s, false);
            }
        };
        // Whom it answers is part of how it was opened: whoever came while it was open wider, or by another name, comes anew
        let mut same = self.tried.as_ref().is_some_and(|t| t.as_open(&s));
        // Kept off the network by another program, It looks each time whether that has let go of the port, and stays off it until then
        if same && let Some(address) = &self.taken {
            same = self.listen(&door, address).is_err_and(|(_, why)| !why.is(&["EADDRNOTAVAIL"]));
        }
        if !same {
            self.draw_in();
            (self.cannot, self.taken) = (None, None);
        }
        if self.tried.as_ref().is_some_and(|t| t.https != s.https) {
            (self.say)(if s.https.is_some() { "door: answers its tailnet over https too, through Tailscale" } else { "door: answers over https no more" });
            self.near.clear();
        }
        let on = s.network && self.cannot.is_none();
        let all = if on { listed() } else { vec![] };
        self.stand(&door, &s, on, &all);
        if self.near.is_empty() {
            let six = Place::listen(&door, &self.open, "::1", 0).is_ok();
            let opened: Result<Vec<Vec<Place>>, _> = ["127.0.0.1", "::1"].iter().take(if six { 2 } else { 1 }).map(|a| self.listen(&door, a)).collect();
            match opened {
                Ok(places) => (self.near, self.cannot) = (places.into_iter().flatten().collect(), None),
                Err((port, why)) => {
                    self.cannot = Some((port, why.0));
                    return self.write(&s, false);
                }
            }
        }
        let wanted: Set<String> = listen_at(&all, |a| on && s.at(a)).into_iter().collect();
        Place::close(self.spots.extract_if(.., |a, _| !wanted.contains(a)).map(|(_, places)| places));
        self.failing.retain(|a| wanted.contains(a));
        for address in wanted {
            if self.spots.contains_key(&address) {
                continue;
            }
            let (port, why) = match self.listen(&door, &address) {
                Ok(places) => {
                    self.failing.remove(&address);
                    self.spots.insert(address, places);
                    continue;
                }
                Err(why) => why,
            };
            // An address this machine cannot have just now, as one that is still being checked on the
            // network, is tried again. Another program that has It's port at one of them keeps It off
            // the network
            if !same && !why.is(&["EADDRNOTAVAIL"]) {
                let said = if why.is(&["EADDRINUSE"]) { "port_taken" } else { "cannot_listen" };
                (self.say)(&format!("door: could not listen on the network ({said}); it answers this machine only"));
                self.draw_in();
                (self.cannot, self.taken) = (Some((port, why.0)), Some(address));
                self.stand(&door, &s, false, &[]);
                break;
            }
            // Said by its code alone: an address on the person's network is never written down
            if self.failing.insert(address) {
                let why = if why.is(&["EADDRNOTAVAIL"]) { "address_unavailable" } else { &why.0 };
                (self.say)(&format!("door: could not listen at one of this machine’s addresses ({why}); trying again"));
            }
        }
        // Said where it answers others than before
        if !same {
            let to = match (&self.cannot, s.network, s.tailnet, s.internet) {
                (Some(_), ..) | (_, false, ..) => "the network is off: this machine only",
                (_, _, true, _) => "the network is on: this machine’s tailnet only",
                (_, _, _, true) => "the network is on: every address this machine has, the internet’s included",
                _ => "the network is on: this machine’s private addresses only",
            };
            if std::mem::replace(&mut self.answers, to) != to {
                (self.say)(&format!("door open on port {} ({to})", door.port));
            }
        }
        self.write(&s, true);
        self.tried = Some(s);
    }
    /// Tells the door whom it answers, and by which names. They change as this machine moves between networks.
    fn stand(&self, door: &Door, s: &Settings, on: bool, all: &[crate::sys::Listed]) {
        let mut names = Set::default();
        if on {
            names.extend(all.iter().filter(|a| is_loopback(&a.address) || s.at(&a.address)).map(|a| as_named(&a.address)));
            let own = crate::sys::host_name().to_ascii_lowercase();
            if !own.is_empty() && !own.contains('.') && !s.tailnet {
                names.insert(format!("{own}.local"));
            }
            // The name it has on its tailnet is one of its names with the network on for everyone too: it is
            // the address a screen was given while the door was kept to the tailnet
            let there = s.tailnet || all.iter().any(|a| in_tailnet(&a.address));
            names.extend(s.tailnet_name.clone().filter(|_| there));
            names.extend(Some(own).filter(|n| host_of(n).is_some()));
        }
        let now = Stands { network: on, tailnet: on && s.tailnet, internet: on && s.internet, https: s.https.clone(), names };
        let mut stands = door.stands.write().unwrap_or_else(PoisonError::into_inner);
        if *stands != now {
            *stands = now;
        }
    }
    /// Writes down how the door stands, where that is not what stands there.
    fn write(&mut self, s: &Settings, open: bool) {
        let asked = object([("network", Value::Bool(s.network)), ("tailnet", Value::Bool(s.tailnet)), ("internet", Value::Bool(s.internet))]);
        let on = open && s.network && self.cannot.is_none();
        let mut said = vec![
            ("pid", Value::Number(std::process::id() as f64)),
            ("version", text(VERSION)),
            ("port", Value::Number(s.port as f64)),
            ("open", Value::Bool(open)),
            ("network", Value::Bool(on)),
            ("tailnet", Value::Bool(on && s.tailnet)),
            ("internet", Value::Bool(on && s.internet)),
            ("asked", asked),
        ];
        said.extend(s.https.as_ref().map(|n| ("https", text(n))));
        said.extend(self.cannot.as_ref().map(|(port, code)| ("cannot", object([("port", Value::Number(*port as f64)), ("code", text(code))]))));
        let now = Value::Object(said.into_iter().map(|(k, v)| (k.as_bytes().to_vec(), v)).collect()).json();
        let file = self.home.join("door.json");
        if std::fs::read(&file).ok().as_ref() != Some(&now) {
            let _ = crate::files::put(&file, &now);
        }
    }
    pub fn close(&mut self) {
        self.draw_in();
        let was_open = !std::mem::take(&mut self.near).is_empty();
        if let Some(door) = self.door.take() {
            door.content.close();
        }
        if was_open {
            (self.say)("door closed");
        }
        if self.lock.is_some() {
            let _ = std::fs::remove_file(self.home.join("door.json"));
        }
    }
}
/// The door of an It that is kept in this folder, with its content service.
fn door_of(folder: &Path, s: &Settings, say: &Say) -> Tried<Door> {
    let keep_free = std::env::var("IT_KEEP_FREE_GB").ok().and_then(|w| w.trim().parse::<f64>().ok()).filter(|gb| (0.0..=1e6).contains(gb)).unwrap_or(2.0);
    let backend = Backend { api: s.port + API_PORT, site: s.port + SITE_PORT, home: Some(folder.to_path_buf()) };
    let home = Home::at(folder.to_path_buf());
    let content = Content::open(content::Settings {
        dir: folder.join("content"),
        data: folder.join("content-data"),
        keep_free: (keep_free * (1u64 << 30) as f64).round() as u64,
        issuer: format!("http://127.0.0.1:{}", backend.site),
        backend: backend.clone(),
        pid: std::process::id(),
        here: vec![],
        say: say.clone(),
        // The backend is told that it is done only once everything else of the person's is gone too, and asks again until it is
        erased: Box::new(move |person| {
            let done = crate::connector::ask(&home, "POST", "/erased", Some(&object([("person", text(person))])), Duration::from_secs(60));
            done.map(|_| ()).ok_or(Trouble::new("not_erased"))
        }),
    })?;
    Ok(Door::new(s.port, backend, s.key(), Home::at(folder.to_path_buf()), content, site::built(), say.clone()))
}
/// Reads a page and writes it with these tags put first in it, and after them It's own script, by the address
/// it is served at: for a page that is shown nowhere but in a browser the whole program draws pictures with.
/// That answers the address with the script, which this writes where it is given no tags. The script is never
/// put into the page itself: the page's own would then run sooner than on the site, before its frame has its size.
pub fn with_it(tags: Option<&String>) -> i32 {
    let Some(tags) = tags else { return i32::from(!crate::sys::print(1, &site::script_text("runtime"))) };
    let mut page = Vec::new();
    let read = std::io::Read::read_to_end(&mut std::io::stdin(), &mut page);
    let tags = format!("{tags}<script src=\"{}\"></script>", site::script("runtime")).into_bytes();
    let mut out = content::with_tags(wire::BodyOut::Full(page.into()), tags);
    while let Some(Ok(piece)) = out.next() {
        if !crate::sys::print(1, &piece) {
            return 1;
        }
    }
    read.is_err() as i32
}

/// Where what is done is written down: in the file that was named, which the whole program keeps to a sensible size, or on standard error.
fn log_to(file: Option<PathBuf>) -> Say {
    Arc::new(move |line: &str| {
        let ms = small::now_ms();
        let (y, m, d) = wire::calendar(ms.div_euclid(86_400_000));
        let t = ms.rem_euclid(86_400_000);
        let line = format!("{y}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z {line}\n", t / 3_600_000, t / 60_000 % 60, t / 1000 % 60, t % 1000);
        match &file {
            None => drop(crate::sys::print(2, line.as_bytes())),
            Some(file) => {
                if let Some(folder) = file.parent() {
                    let _ = crate::sys::private_folder(folder);
                }
                let mut how = std::fs::File::options();
                how.append(true);
                let open = how.open(file).or_else(|_| {
                    crate::sys::private(file)?;
                    how.open(file)
                });
                let _ = open.and_then(|mut f| f.write_all(line.as_bytes()));
            }
        }
    })
}

/// The whole program, and any words that go before those it is given. One that runs as a script has a
/// runtime's name for it, and says so as it starts this one: only a build that is no release goes by that.
fn whole() -> Option<(PathBuf, Vec<String>)> {
    if option_env!("IT_RELEASE").is_none()
        && let Ok(said) = std::env::var("IT_FULL")
    {
        let mut words = said.split('\n').map(str::to_string);
        return Some((words.next()?.into(), words.collect()));
    }
    Some((crate::handover::full()?, vec![]))
}

/// How often the settings and this machine's addresses are looked at.
const LOOK: Duration = Duration::from_secs(1);

/// Whether these are the words by which It is started, and the file it is to write its log in. Any others ask for help, or are a mistake: the whole program answers those, and no door is opened for it.
fn log_of(words: &[String]) -> Option<Option<PathBuf>> {
    let (mut log, mut words) = (None, words.iter().map(String::as_str));
    loop {
        match words.next() {
            None => return Some(log),
            Some("--supervised") => {}
            Some("--log") => log = Some(words.next()?.into()),
            Some(word) => log = Some(word.strip_prefix("--log=")?.into()),
        }
    }
}

/// `it serve`, with the words after it.
pub fn run(words: &[String]) -> i32 {
    // An update on Windows takes the one away before it puts the next in its place
    let looked = (0..20).find_map(|n| {
        std::thread::sleep(Duration::from_millis(if n > 0 { 50 } else { 0 }));
        whole()
    });
    let Some((full, mut other)) = looked else { return crate::handover::missing() };
    other.extend(words.iter().cloned());
    let Some(log) = log_of(words) else { return crate::sys::end_as(crate::sys::beside(&full, &other).unwrap_or(1)) };
    let home = Home::find();
    let say = log_to(log);
    // A fault in one caller's answer ends that caller's connection. Where it was is written down, and never what was in hand
    let fault = say.clone();
    std::panic::set_hook(Box::new(move |at| {
        let place = at.location().map(|l| format!(" at {}:{}", l.file().rsplit(['/', '\\']).next().unwrap_or(""), l.line())).unwrap_or_default();
        fault(&format!("door: a fault of its own{place}"));
    }));
    let (folder, said) = (home.folder().to_path_buf(), say.clone());
    let keeper = Arc::new(Mutex::new(Keeper::new(&home, say.clone(), Box::new(move |s| door_of(&folder, s, &said)))));
    let kept = keeper.clone();
    let keeping = std::thread::Builder::new().name("keeper".into()).spawn(move || {
        loop {
            kept.lock().unwrap_or_else(PoisonError::into_inner).look(crate::sys::listed);
            std::thread::sleep(LOOK);
        }
    });
    if keeping.is_err() {
        return 1;
    }
    let code = crate::sys::beside(&full, &other).unwrap_or_else(|why| {
        say(&format!("door: the whole program could not be started ({})", Trouble::from(why).0));
        1
    });
    // The door is closed last: whoever asks meanwhile is told that It is not there, and not left without
    // an answer. It stays closed: nobody looks again before this program has ended
    let mut last = keeper.lock().unwrap_or_else(PoisonError::into_inner);
    last.close();
    std::mem::forget(last);
    crate::sys::end_as(code)
}

#[cfg(test)]
#[test]
fn settings_that_are_not_as_it_writes_them_are_none() {
    let folder = std::env::temp_dir().join(format!("it-settings-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let read = |more: &str| {
        std::fs::write(folder.join("service.json"), format!(r#"{{"port":4700,"sessionSecret":"s"{more}}}"#)).unwrap();
        Settings::read(&Home::at(folder.clone()))
    };
    let (none, on) = (read("").unwrap(), read(r#","network":true,"internet":true"#).unwrap());
    assert_eq!((none.port, none.network, none.internet, on.network, on.internet), (4700, false, false, true, true));
    for odd in [
        r#""network":"no""#,
        r#""network":1"#,
        r#""network":true,"tailnet":"yes""#,
        r#""network":true,"internet":null"#,
        r#""https":"evil.example/""#,
        r#""port":0"#,
    ] {
        assert_eq!(read(&format!(",{odd}")), None, "{odd}");
    }
    let _ = std::fs::remove_dir_all(&folder);
}
