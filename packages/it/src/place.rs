//! Where the It is that is asked: `backend`, `door` and `siteAddress` of `lib.ts`. On
//! the machine It runs on that is two ports of this machine. On one that joined an It on another
//! computer, or is given an address, it is that address, and nothing is ever sent anywhere else.

use crate::args::number;
use crate::carried::{API_PORT, CONTENT_PORT, NOT_SET_UP, REFUSED_PORTS, SITE_PORT};
use crate::home::Home;
use crate::js::Value;
use crate::problem::{Problem, Tried};
use crate::sys::{self, Stream};
use crate::{env, service};
use std::time::Instant;

/// An address of plain http.
#[derive(Clone, Debug, PartialEq)]
pub struct Address {
    /// As it is written, with nothing after it: `http://192.168.1.20:4700`.
    pub said: String,
    /// What is looked up, and nothing where the address is none that can be asked.
    host: String,
    port: u16,
    /// What stands before every path that is asked for there.
    before: String,
}
impl Address {
    fn here(port: u16) -> Address {
        Address::read(&format!("http://127.0.0.1:{port}"))
    }
    pub fn read(said: &str) -> Address {
        let said = said.strip_suffix('/').unwrap_or(said);
        let rest = said.get(..7).filter(|s| s.eq_ignore_ascii_case("http://")).map_or("", |_| &said[7..]);
        let (host, before) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
        let (name, port) = match host.strip_prefix('[').and_then(|h| h.split_once(']')) {
            Some((name, port)) => (name, port.strip_prefix(':')),
            None => host.split_once(':').map_or((host, None), |(name, port)| (name, Some(port))),
        };
        let odd = |c: char| c.is_whitespace() || c.is_control() || "@?#%\\<>^|".contains(c);
        // An address that names no port means the one plain http is asked at
        let port = port.map_or(Some(80), |port| port.parse().ok()).filter(|_| !host.contains(odd) && !before.contains(odd));
        Address { said: said.into(), host: if port.is_some() { name.to_lowercase() } else { String::new() }, port: port.unwrap_or(0), before: before.into() }
    }
    /// The place a whole address names, and the path that is asked for there.
    pub fn of(url: &str) -> (Address, String) {
        let (scheme, rest) = url.split_once("://").unwrap_or(("", url));
        let (host, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
        (Address::read(&format!("{scheme}://{host}")), if path.is_empty() { "/".into() } else { path.into() })
    }
    /// The place as a request names it.
    pub fn name(&self) -> String {
        let host = if self.host.contains(':') { format!("[{}]", self.host) } else { self.host.clone() };
        if self.port == 80 { host } else { format!("{host}:{}", self.port) }
    }
    pub fn path(&self, path: &str) -> String {
        format!("{}{path}", self.before)
    }
    pub fn connect(&self, until: Instant) -> std::io::Result<Stream> {
        if self.host.is_empty() || self.port == 0 { Err(std::io::ErrorKind::InvalidInput.into()) } else { sys::connect(&self.host, self.port, until) }
    }
}

#[derive(Clone)]
pub struct Place {
    /// Where the backend's functions are called, and where everything else of It is asked: one and the same anywhere but on the machine It runs on.
    pub api: Address,
    pub site: Address,
    /// Whether it is this machine's own It.
    pub own: bool,
    /// The port everything is counted from where It is set up on this machine, whichever It is asked.
    base: Option<u16>,
    /// The door of an It elsewhere, by which this machine reaches what the backend names by its own address.
    door: Option<String>,
}
impl Place {
    pub fn find(home: &Home) -> Tried<Place> {
        let at = || home.json("machine.json")?.get("at")?.str().filter(|at| !at.is_empty()).map(str::to_string);
        if let Some(api) = env::text("IT_URL") {
            let site = Address::read(&env::text("IT_SITE_URL").unwrap_or(api.clone()));
            let base = base_port(home)?;
            return Ok(Place { api: Address::read(&api), door: base.is_none().then(|| site.said.clone()), site, own: false, base });
        }
        if let Some(base) = base_port(home)? {
            return Ok(Place { api: Address::here(base + API_PORT), site: Address::here(base + SITE_PORT), own: true, base: Some(base), door: None });
        }
        let at = at().ok_or_else(|| not_set_up(home))?;
        let site = Address { said: at.clone(), ..Address::read(&at) };
        Ok(Place { api: site.clone(), site, own: false, base: None, door: Some(at) })
    }
    /// An address at It's door, as this machine reaches the door: the backend names the door as the
    /// machine it runs on reaches it, which names nothing on any other machine.
    pub fn through(&self, address: &str) -> String {
        let (Some(door), Some((_, rest))) = (&self.door, address.split_once("://")) else { return address.into() };
        let rest = rest.split('#').next().unwrap_or_default();
        let path = rest.find(['/', '?']).map_or("/", |at| &rest[at..]);
        format!("{door}{}{path}", if path.starts_with('?') { "/" } else { "" })
    }
    /// The site's address, where a person opens It in a browser.
    pub fn opened(&self) -> String {
        self.base.map(|port| format!("http://localhost:{port}")).or(self.door.clone()).unwrap_or("the site".into())
    }
}

/// What every command says on a machine where It has not been set up. Records that are there and
/// may not be read are not It not being set up.
pub fn not_set_up(home: &Home) -> Problem {
    if service::kept_from(home) { service::kept_out() } else { Problem::new(NOT_SET_UP, "not_set_up", None) }
}
/// A port everything else can be counted from: a whole number with room above it for the backend's two.
fn usable(port: f64) -> Option<u16> {
    (port.fract() == 0.0 && port > 0.0 && port + SITE_PORT as f64 <= 65535.0).then_some(port as u16)
}
/// The port everything on this machine is counted from: what IT_PORT says, or else what It's settings say. Nothing where It has not been set up.
fn base_port(home: &Home) -> Tried<Option<u16>> {
    let Some(settings) = home.json("service.json").filter(Value::truthy) else { return Ok(None) };
    let Some(asked) = env::text("IT_PORT") else { return Ok(settings.get("port").and_then(Value::number).and_then(usable)) };
    let port = usable(number(&asked))
        .ok_or_else(|| Problem::new(format!("IT_PORT is a port with room above it for {SITE_PORT} more, and \"{asked}\" is not one."), "invalid", None))?;
    match [port, port + CONTENT_PORT].into_iter().find(|p| REFUSED_PORTS.contains(p)) {
        None => Ok(Some(port)),
        Some(shut) => Err(Problem::new(
            format!(
                "IT_PORT={port} would put {} on port {shut}, which browsers refuse to open.",
                if shut == port { "It’s site" } else { "the pages agents make" }
            ),
            "invalid",
            Some("Choose another first port for It."),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_address_is_read_as_a_browser_reads_it() {
        let read = |said: &str| {
            let a = Address::read(said);
            (a.name(), a.path("/x"))
        };
        assert_eq!(read("http://192.168.1.20:4700/"), ("192.168.1.20:4700".into(), "/x".into()));
        assert_eq!(read("HTTP://It-Box.ts.net"), ("it-box.ts.net".into(), "/x".into()));
        assert_eq!(read("http://[fd7a::1]:4700/it"), ("[fd7a::1]:4700".into(), "/it/x".into()));
        for odd in ["https://a:1", "http://u@a:1", "http://a:x", "http://", "http://a?b", "a:1", "", "http://a b"] {
            assert!(Address::read(odd).connect(Instant::now()).is_err_and(|e| e.kind() == std::io::ErrorKind::InvalidInput), "{odd}");
        }
    }
    #[test]
    fn an_address_of_the_door_is_said_as_this_machine_reaches_it() {
        let at = Address::read("http://it-box:4700");
        let joined = Place { api: at.clone(), door: Some(at.said.clone()), site: at, own: false, base: None };
        assert_eq!(joined.through("http://localhost:4700/p/board?x=1#y"), "http://it-box:4700/p/board?x=1");
        assert_eq!(joined.through("http://127.0.0.1:4741"), "http://it-box:4700/");
        assert_eq!(joined.through("?"), "?");
    }
}
