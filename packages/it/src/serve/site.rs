//! The site, as the door serves it: every file of it was packed into this program when it was
//! built, and nothing is read from disk for a request or fetched.

use super::address::{Host, host_of, policy_host};
use super::small::{base64, decode_component, digits, stops};
use super::wire::{Answer, BodyOut};
use crate::carried::EMBED_HOSTS;
use crate::http::Headers;
use crate::maps::Map;
use sha2::{Digest, Sha256};
use std::borrow::Cow;
use std::sync::OnceLock;

pub struct File {
    pub kind: String,
    stored: Bytes,
    packed: bool,
    /// The bytes it was packed from, expanded only for a caller that needs them.
    plain: OnceLock<Bytes>,
}
/// Bytes, and the mark a browser asks after them by.
type Bytes = (Cow<'static, [u8]>, String);
pub type Site = Map<String, File>;
fn marked(bytes: Cow<'static, [u8]>) -> Bytes {
    let mark = base64(&Sha256::digest(&bytes));
    (bytes, format!("\"{}\"", &mark[..22]))
}
impl File {
    pub fn of(kind: &str, bytes: Cow<'static, [u8]>, packed: bool) -> File {
        File { kind: kind.into(), stored: marked(bytes), packed, plain: OnceLock::new() }
    }
    /// The file as a caller takes it, with the mark of it as it is sent: packed when both ways are equally wanted. Nothing where neither will do.
    pub fn given(&self, status: impl Fn(&str) -> u16, says: impl Fn(u16, BodyOut) -> Answer, headers: &Headers) -> Option<(Answer, String)> {
        let gzip = packed(self, &headers.said("accept-encoding").unwrap_or_default())?;
        let (bytes, mark) = if gzip || !self.packed {
            &self.stored
        } else {
            self.plain.get_or_init(|| marked(super::inflate::unzipped(&self.stored.0).unwrap_or_default().into()))
        };
        let status = status(mark);
        let a = says(status, if status == 304 { BodyOut::Empty } else { BodyOut::Full(bytes.clone()) })
            .with("content-type", &self.kind)
            .with("vary", "Accept-Encoding");
        Some((if gzip { a.with("content-encoding", "gzip") } else { a }, mark.clone()))
    }
}
/// The site that was built into this program.
pub fn built() -> Site {
    files_in(include_bytes!("../../assets/site"))
}
/// The scripts It puts in pages, each by the path it is served at, which is named after what is in it.
pub fn scripts() -> &'static Site {
    static SCRIPTS: OnceLock<Site> = OnceLock::new();
    SCRIPTS.get_or_init(|| files_in(include_bytes!("../../assets/scripts")))
}
/// Where one of those is served.
pub fn script(name: &str) -> &'static str {
    scripts().keys().find(|p| p.starts_with(&format!("/__it/{name}."))).map_or("", String::as_str)
}
/// The words of one of those.
pub fn script_text(name: &str) -> Vec<u8> {
    scripts().get(script(name)).map(|f| super::inflate::unzipped(&f.stored.0).unwrap_or_else(|| f.stored.0.to_vec())).unwrap_or_default()
}
/// Files that were packed into this program: first a line of JSON that lists them, each with its
/// path, its type, whether it is packed and how long it is, and then their bytes one after another.
fn files_in(all: &'static [u8]) -> Site {
    let (list, mut rest) = all.split_at(all.iter().position(|b| *b == b'\n').unwrap_or(all.len()));
    rest = rest.get(1..).unwrap_or_default();
    let list = crate::js::sent(list).unwrap_or(crate::js::Value::Null);
    let one = |f: &crate::js::Value| {
        let long = f.get("long")?.number()? as usize;
        let (bytes, after) = rest.split_at_checked(long)?;
        rest = after;
        Some((f.get("path")?.str()?.to_string(), File::of(f.get("type")?.str()?, bytes.into(), f.get("gzip").is_some())))
    };
    list.list().unwrap_or_default().iter().filter_map(one).collect()
}

/// What the site may load, said to the browser with every answer, so that nothing that got into a
/// page of the site could bring in or reach anything else. Scripts, styles and everything else come
/// from the site itself, and no script or style written into a page is run. The site talks to the
/// door it came from, by request and by its live connection, which is named outright since not every
/// browser takes the site's own address to cover it. What is framed is a page being shown, at its own
/// port of the same machine, and the players and maps the site hosts over a page, each named exactly
/// and over https. Where no page can be shown, nothing is framed at all.
///
/// Where the site was reached by a name that a policy cannot say, the live connection is left to the
/// site's own address to cover. Reached over https, through Tailscale's own server (`secure`), the
/// pages and the live connection are named at their https and wss addresses: a page reached otherwise
/// would be one that a browser does not show inside a site that came over https.
fn policy(host: Option<&Host>, secure: bool) -> String {
    let (live, framed) = match host {
        None => (String::new(), "'none'".into()),
        Some(h) => {
            let said = policy_host(&h.name);
            let live = if said == h.name { format!(" {}://{said}:{}", if secure { "wss" } else { "ws" }, h.port) } else { String::new() };
            let embeds: String = EMBED_HOSTS.iter().map(|n| format!(" https://{n}")).collect();
            (live, format!("{}://{said}:{}{embeds}", if secure { "https" } else { "http" }, h.port as u32 + 1))
        }
    };
    format!(
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'{live}; frame-src {framed}; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    )
}
/// This machine by its own name. That a window the site opens can do nothing to it, a browser takes
/// only from an address it counts as secure, which over plain http is this one: sent from any other,
/// it is written into the browser's console as a fault, on every load.
fn at_home(name: &str) -> bool {
    let four: Vec<&str> = name.split('.').collect();
    name == "localhost"
        || name == "[::1]"
        || name.strip_suffix(".localhost").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'))
        || (four.len() == 4 && four[0] == "127" && four.iter().all(|p| digits(p) && p.len() <= 3))
}
/// The one way a file may be sent that the caller accepts: whether it is packed, or nothing where neither will do.
fn packed(file: &File, asked: &str) -> Option<bool> {
    let mut wants: Map<String, f64> = Map::default();
    for entry in asked.split(',') {
        let entry = entry.trim().to_ascii_lowercase();
        let parts: Vec<&str> = entry.split(';').collect();
        let coding = parts[0].trim();
        if !["gzip", "identity", "*"].contains(&coding) {
            continue;
        }
        let weight = |p: &str| -> f64 {
            let Some(n) = p.trim().strip_prefix('q').and_then(|p| p.trim_start().strip_prefix('=')).map(str::trim_start) else { return 0.0 };
            let (whole, rest) = n.split_once('.').unwrap_or((n, ""));
            let fits = rest.len() <= 3 && (rest.is_empty() || digits(rest)) && (whole == "0" || (whole == "1" && rest.bytes().all(|b| b == b'0')));
            if fits { n.trim_end_matches('.').parse().unwrap_or(0.0) } else { 0.0 }
        };
        let quality = match parts.len() {
            1 => 1.0,
            2 => weight(parts[1]),
            _ => 0.0,
        };
        let kept = wants.entry(coding.into()).or_insert(0.0);
        *kept = kept.max(quality);
    }
    let get = |n: &str| wants.get(n).copied();
    let gzip = if file.packed { get("gzip").or(get("*")).unwrap_or(0.0) } else { 0.0 };
    // As it is, it is acceptable unless expressly excluded, and wanted more than packed only by who says so
    let identity = get("identity").unwrap_or(if get("*") == Some(0.0) { 0.0 } else { gzip.max(f64::MIN_POSITIVE) });
    if gzip > 0.0 && gzip >= identity { Some(true) } else { (identity > 0.0).then_some(false) }
}

/// Answers a request for the site. A path that names a file gets the file. Any other path that a
/// browser asks for as a page gets index.html, which works out what to show from the address: the
/// site's pages are addresses and not files. A script, a picture or anything under /assets/ that is
/// not there is not found, and is never answered with a page.
///
/// index.html is never kept by a browser, so that a newer program's site is seen at once. The files
/// under /assets/ are named after what is in them, and are kept for a year. Everything else is asked
/// about again each time, and sent again only when it has changed.
pub fn answer(site: &Site, method: &str, path: &str, headers: &Headers, secure: bool) -> Answer {
    let host = headers.said("host").and_then(|h| host_of(&h));
    // What every answer for the site carries. Nobody may frame the site, which is said in both of the
    // ways a browser looks for it. A file is only ever what its type says. The camera and the microphone
    // are the site's own to ask for, and no frame's. Nothing here tells a browser to insist on https:
    // the site is reached plainly on a home network
    let says = |status: u16, body: BodyOut| {
        let policy = if stops!("the site loads only what it names, and nothing frames it", true) { policy(host.as_ref(), secure) } else { String::new() };
        let all = [
            ("x-frame-options", "DENY"),
            ("x-content-type-options", "nosniff"),
            ("referrer-policy", "no-referrer"),
            ("permissions-policy", "camera=(self), microphone=(self), geolocation=(), payment=()"),
            ("content-security-policy", &policy),
            ("cache-control", "no-store"),
        ];
        let a = Answer::of(status, &all, body);
        if secure || host.as_ref().is_some_and(|h| at_home(&h.name)) { a.with("cross-origin-opener-policy", "same-origin") } else { a }
    };
    let nothing = |status| says(status, BodyOut::Empty);
    if method != "GET" && method != "HEAD" {
        return nothing(405).with("allow", "GET, HEAD");
    }
    let Some(mut name) = decode_component(path.get(1..).unwrap_or("")) else { return nothing(404) };
    let mut file = site.get(&name);
    if file.is_none() {
        let page = !name.starts_with("assets/") && (name.is_empty() || headers.said("accept").is_some_and(|a| a.contains("text/html")));
        if !page {
            return nothing(404);
        }
        name = "index.html".into();
        file = site.get(&name);
    }
    // A program built before the site was has none to show
    let Some(file) = file else {
        return says(503, BodyOut::Full(b"This copy of It was built without its site.\n".as_slice().into())).with("content-type", "text/plain; charset=utf-8");
    };
    let kept = if name == "index.html" {
        "no-store"
    } else if name.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let same = |mark: &str| if kept != "no-store" && headers.said("if-none-match").as_deref() == Some(mark) { 304 } else { 200 };
    let Some((a, mark)) = file.given(same, says, headers) else { return nothing(406).with("vary", "Accept-Encoding") };
    let a = a.with("cache-control", kept);
    if kept == "no-store" { a } else { a.with("etag", &mark) }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// The very bytes the site was packed from come out again, in every way that gzip packs them.
    #[test]
    fn what_is_packed_in_comes_out_whole() {
        let site = built();
        for (path, file) in site.iter().chain(scripts()).filter(|(_, f)| f.packed) {
            let out = super::super::inflate::unzipped(&file.stored.0).unwrap_or_default();
            let sum = u32::from_le_bytes(file.stored.0[file.stored.0.len() - 8..][..4].try_into().unwrap());
            let mut crc = !0u32;
            for b in &out {
                crc ^= *b as u32;
                for _ in 0..8 {
                    crc = crc >> 1 ^ if crc & 1 == 1 { 0xedb88320 } else { 0 };
                }
            }
            assert_eq!(!crc, sum, "{path}");
        }
        assert!(site.contains_key("index.html") && scripts().len() == 2);
    }
}
