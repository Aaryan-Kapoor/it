//! Names, addresses and paths as a browser reads them: who a request was sent to, what of this
//! machine's addresses are private ones, and what a path means once a browser has read it.

use super::small::digits;
use crate::sys::Listed;

/// A name in a Host header in the one spelling it has here: lower case, and an IPv6 address the way a browser writes it.
pub fn spelled(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    let six = lower.strip_prefix('[').and_then(|n| n.strip_suffix(']')).and_then(|n| n.parse::<std::net::Ipv6Addr>().ok());
    six.map_or(lower, |a| format!("[{}]", six_said(&a.segments())))
}
/// The longest run of two noughts or more, the first of them where two are as long, is written as `::`.
fn six_said(groups: &[u16; 8]) -> String {
    let (mut from, mut long) = (8, 1);
    let mut at = 0;
    while at < 8 {
        let run = groups[at..].iter().take_while(|g| **g == 0).count();
        if run > long {
            (from, long) = (at, run);
        }
        at += run + 1;
    }
    let said = |g: &[u16]| g.iter().map(|g| format!("{g:x}")).collect::<Vec<_>>().join(":");
    if from == 8 { said(groups) } else { format!("{}::{}", said(&groups[..from]), said(&groups[from + long..])) }
}

#[derive(Debug, PartialEq, Clone)]
pub struct Host {
    pub name: String,
    pub port: u16,
}
/// A Host header taken apart: the name and the port. With no port said, it is the one plain http
/// has, which a browser leaves out. The door holds a request to this machine's own names by it, and
/// every policy is written from it, so all of them read it the one way. Nothing where it is no host.
pub fn host_of(said: &str) -> Option<Host> {
    if said.len() > 260 {
        return None;
    }
    let (name, rest) = if let Some(bare) = said.strip_prefix('[') {
        let (inside, _) = bare.split_once(']')?;
        if inside.is_empty() || !inside.bytes().all(|b| b.is_ascii_hexdigit() || b == b':' || b == b'.') {
            return None;
        }
        said.split_at(inside.len() + 2)
    } else {
        let (name, rest) = said.split_at(said.find(':').unwrap_or(said.len()));
        let ends = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        if !ends(name.chars().next()) || !ends(name.chars().last()) || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b)) {
            return None;
        }
        (name, rest)
    };
    let port = match rest.strip_prefix(':') {
        None if rest.is_empty() => 80,
        Some(p) if digits(p) && p.len() <= 5 => p.parse().ok()?,
        _ => return None,
    };
    Some(Host { name: spelled(name), port })
}
/// An address written out in full, taken apart: its place, and whatever follows it. Only one of that scheme is one at all here.
pub fn place_of(address: &str, scheme: &str) -> Option<(Host, String)> {
    let (said, rest) = address.split_once("://")?;
    if !said.eq_ignore_ascii_case(scheme) {
        return None;
    }
    let (place, rest) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
    Some((host_of(place)?, rest.to_string()))
}
/// A host's name as a policy can say it. A policy names a host only in letters, digits, dots and
/// hyphens, and a browser passes over any other name written there. For such a name the nearest a
/// policy comes is every host under the longest ending of it that can be said, or every host.
pub fn policy_host(name: &str) -> String {
    let sayable = |p: &&str| !p.is_empty() && p.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    let parts: Vec<&str> = name.split('.').collect();
    let ending = parts.iter().rev().take_while(|p| sayable(p)).count();
    match ending {
        0 => "*".into(),
        n if n == parts.len() => name.into(),
        n => format!("*.{}", parts[parts.len() - n..].join(".")),
    }
}

/// What a request asks for, once it has been read as a browser reads an address.
#[derive(Debug, PartialEq, Clone)]
pub struct Path {
    /// Begins with a slash, with every `.` and `..` gone by, and no way out of what it begins with.
    pub path: String,
    pub query: Option<String>,
}
impl Path {
    /// Reads a target that begins with a slash, each of whose letters is one byte as it was sent.
    pub fn read(target: &str) -> Path {
        let target = target.split('#').next().unwrap_or("");
        let (path, query) = target.split_once('?').map_or((target, None), |(p, q)| (p, Some(q)));
        let dot = |part: &str| part.to_ascii_lowercase().replace("%2e", ".");
        let mut parts: Vec<String> = Vec::new();
        let all: Vec<&str> = path[1..].split(['/', '\\']).collect();
        for (i, part) in all.iter().enumerate() {
            let last = i + 1 == all.len();
            match dot(part).as_str() {
                ".." => drop(parts.pop()),
                "." => {}
                _ => {
                    parts.push(written(part, b" \"#<>?`{}^"));
                    continue;
                }
            }
            // One that ends in a dot or two is the folder it leads to
            if last {
                parts.push(String::new());
            }
        }
        Path { path: format!("/{}", parts.join("/")), query: query.filter(|q| !q.is_empty()).map(|q| written(q, b" \"#<>'")) }
    }
    pub fn whole(&self) -> String {
        match &self.query {
            Some(q) => format!("{}?{q}", self.path),
            None => self.path.clone(),
        }
    }
}
/// Letters that an address does not hold as themselves are written by their numbers.
fn written(part: &str, not: &[u8]) -> String {
    let mut out = String::with_capacity(part.len());
    for c in part.chars() {
        if c > ' ' && c < '\x7f' && !not.contains(&(c as u8)) {
            out.push(c);
        } else {
            c.encode_utf8(&mut [0; 4]).bytes().for_each(|b| out.push_str(&format!("%{b:02X}")));
        }
    }
    out
}

// ---------- the machine's own addresses ----------

/// The first two parts of an IPv4 address, one that is written as IPv6 among them.
fn four(plain: &str) -> Option<(u32, u32)> {
    let parts: Vec<&str> = plain.strip_prefix("::ffff:").unwrap_or(plain).split('.').collect();
    let fits = parts.len() == 4 && parts.iter().all(|p| digits(p) && p.len() <= 3);
    fits.then(|| parts[0].parse().ok().zip(parts[1].parse().ok()))?
}
/// The first group of an IPv6 address, where it is written whole: `fc::1` is 00fc::1, which is the internet's.
fn group(plain: &str) -> u32 {
    plain.split_once(':').filter(|(g, _)| g.len() == 4).and_then(|(g, _)| u32::from_str_radix(g, 16).ok()).unwrap_or(0)
}
/// An address without the link that may be written behind it.
fn plain(address: &str) -> String {
    address.split('%').next().unwrap_or("").to_ascii_lowercase()
}
pub fn is_loopback(address: &str) -> bool {
    address == "::1" || four(address).is_some_and(|(a, _)| a == 127)
}
/// Whether an address is one of a tailnet's: 100.64.0.0/10 and fd7a:115c:a1e0::/48, which Tailscale gives out of and nothing else on a network does.
pub fn in_tailnet(address: &str) -> bool {
    let plain = plain(address);
    four(&plain).map_or(plain.starts_with("fd7a:115c:a1e0:"), |(a, b)| a == 100 && (64..=127).contains(&b))
}
/// Whether an address is one that only a private network, one link or this machine itself can send
/// from or arrive at. Anything that cannot be read is taken for one of the internet's.
pub fn is_private(address: &str) -> bool {
    let plain = plain(address);
    match four(&plain) {
        Some((a, b)) => matches!((a, b), (127 | 10, _) | (172, 16..=31) | (192, 168) | (100, 64..=127) | (169, 254)),
        None => plain == "::1" || group(&plain) & 0xfe00 == 0xfc00 || one_link(&plain),
    }
}
/// An address that means something on one link alone, and is written with that link behind it.
fn one_link(plain: &str) -> bool {
    group(plain) & 0xffc0 == 0xfe80
}
/// Interfaces that join this machine to containers and virtual machines of its own: no screen on the person's network is behind one.
fn is_bridge(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let then_digits = |p: &str, k: usize| n.strip_prefix(p).is_some_and(|r| r.len() >= k && r.bytes().take(k).all(|b| b.is_ascii_digit()));
    let begins = ["virbr", "vboxnet", "vmnet", "lxcbr", "lxdbr", "cni", "flannel", "cali", "podman", "virtualbox host-only", "vmware network adapter"];
    let word = |rest: &str, w: &str| rest.strip_prefix(w).is_some_and(|t| !t.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'));
    begins.iter().any(|p| n.starts_with(p))
        || then_digits("docker", 1)
        || then_digits("bridge", 3)
        || n.strip_prefix("br-").is_some_and(|r| r.len() == 12 && r.bytes().all(|b| b.is_ascii_hexdigit()))
        || (n.starts_with("veth") && !n.starts_with("vethernet"))
        || n.strip_prefix("vethernet (").is_some_and(|r| ["default switch", "wsl", "nat", "dockernat"].iter().any(|w| word(r, w)))
}
/// The addresses of this machine that `which` takes, but for its own loopback, as they are listened at: one of a single link with that link.
pub fn listen_at(all: &[Listed], which: impl Fn(&str) -> bool) -> Vec<String> {
    let mut found: Vec<String> = Vec::new();
    for a in all.iter().filter(|a| !a.internal) {
        let address = plain(&a.address);
        if is_loopback(&address) || !which(&address) {
        } else if !one_link(&address) {
            found.push(address);
        } else if a.link != 0 && !is_bridge(&a.interface) {
            found.push(format!("{address}%{}", a.link));
        }
    }
    found.sort();
    found.dedup();
    found
}
/// An address as a request names it.
pub fn as_named(address: &str) -> String {
    let plain = plain(address);
    if plain.contains(':') { spelled(&format!("[{plain}]")) } else { plain }
}

/// A file path inside a page: relative, forward slashes, no way out of the folder. Its length is measured in bytes.
pub fn is_safe_path(p: &str) -> bool {
    !p.is_empty() && p.len() <= 300 && !p.contains(['\\', '\0']) && p.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_host_is_read_as_a_browser_reads_it() {
        let read = |s: &str| host_of(s).map(|h| (h.name, h.port));
        assert_eq!(read("LocalHost:4700"), Some(("localhost".into(), 4700)));
        assert_eq!(read("it-box.local"), Some(("it-box.local".into(), 80)));
        assert_eq!(read("[0:0:0:0:0:0:0:1]:4701"), Some(("[::1]".into(), 4701)));
        assert_eq!(read("[::FFFF:1.2.3.4]"), Some(("[::ffff:102:304]".into(), 80)));
        assert_eq!(read("[2001:db8:0:1:0:0:0:1]"), Some(("[2001:db8:0:1::1]".into(), 80)));
        assert_eq!(read("[1:0:2:3:4:5:6:7]"), Some(("[1:0:2:3:4:5:6:7]".into(), 80)));
        for no in ["", ":80", "a:", "a:b", "a:123456", "a:70000", "[::1", "[]", "[::1]x", "[::1%25eth0]", "a b", "-a", "a.", "a/b", "a@b", "ä"] {
            assert_eq!(read(no), None, "{no}");
        }
    }
    #[test]
    fn a_path_is_read_as_a_browser_reads_it() {
        let read = |s: &str| Path::read(s).whole();
        for (from, to) in [
            ("/", "/"),
            ("/a/./b/../c", "/a/c"),
            ("/a/%2e%2E/b", "/b"),
            ("/../../x", "/x"),
            ("/a/..", "/"),
            ("/a/b/.", "/a/b/"),
            ("/a\\..\\b", "/b"),
            ("//a//b", "//a//b"),
            ("/s/x?a=1&b='#c", "/s/x?a=1&b=%27"),
            ("/a b\u{e9}\"", "/a%20b%C3%A9%22"),
            ("/a%2fb%zz", "/a%2fb%zz"),
            ("/a?", "/a"),
        ] {
            assert_eq!(read(from), to, "{from}");
        }
    }
    #[test]
    fn it_listens_at_each_private_address_this_machine_has_and_at_none_of_the_internets() {
        let on = |interface: &str, address: &str, link: u32| Listed { interface: interface.into(), address: address.into(), link, internal: interface == "lo" };
        let all = [
            on("lo", "127.0.0.1", 0),
            on("lo", "::1", 0),
            on("enp3s0", "10.0.0.20", 0),
            on("enp3s0", "2001:db8:8100:701::20", 0),
            on("enp3s0", "fe80::a1b2:c3d4:e5f6:1", 2),
            on("enp3s0", "fd12:3456:789a:1::20", 0),
            on("eth1", "203.0.113.9", 0),
            on("eth1", "192.168.1.20", 0),
            on("tailscale0", "100.101.102.103", 0),
            on("tailscale0", "fe80::b1b2:c3d4:e5f6:2", 16),
            // A bridge's own address is listened at, and the dozens of links to its containers are not
            on("docker0", "172.17.0.1", 0),
            on("docker0", "fe80::42:acff:fe11:1", 5),
            on("veth9a8b7c6", "fe80::1c2d:3eff:fe4f:5a6b", 7),
        ];
        // An address of one link is written with the link it is on
        let near =
            ["10.0.0.20", "100.101.102.103", "172.17.0.1", "192.168.1.20", "fd12:3456:789a:1::20", "fe80::a1b2:c3d4:e5f6:1%2", "fe80::b1b2:c3d4:e5f6:2%16"];
        assert_eq!(listen_at(&all, is_private), near);
        assert_eq!(listen_at(&all, in_tailnet), ["100.101.102.103"]);
        assert_eq!(listen_at(&all[6..7], is_private), [""; 0]);
    }
    #[test]
    fn which_addresses_are_private() {
        for yes in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "172.31.9.9",
            "192.168.1.2",
            "100.64.0.1",
            "169.254.1.1",
            "::1",
            "fd12:3456::1",
            "fe80::1%eth0",
            "::ffff:10.0.0.1",
        ] {
            assert!(is_private(yes), "{yes}");
        }
        for no in ["8.8.8.8", "172.32.0.1", "172.15.0.1", "192.169.0.1", "100.128.0.1", "2001:db8::1", "fc::1", "", "::", "1.2.3", "::ffff:8.8.8.8", "fec0::1"]
        {
            assert!(!is_private(no), "{no}");
        }
        assert!(in_tailnet("100.100.1.1") && in_tailnet("fd7a:115c:a1e0::5") && !in_tailnet("100.63.0.1") && !in_tailnet("fd7a:115c:a1e1::5"));
        assert_eq!([policy_host("a.b"), policy_host("my_box"), policy_host("my_box.lan"), policy_host("[::1]")], ["a.b", "*", "*.lan", "*"]);
    }
}
