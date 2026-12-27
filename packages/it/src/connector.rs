//! How a hook or a command asks the connector on this machine something: `asking.ts`.
//!
//! Over the socket, which only this person can open, the token is shown. Over a port it never is:
//! the request and the answer are each sealed with it, so that a program that took the port learns
//! nothing and can answer nothing that is believed.

use crate::home::Home;
use crate::http;
use crate::js::{self, Text, Value};
use crate::sys;
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};

/// How long one exchange may take, however slowly an answer trickles in.
pub const WAIT: Duration = Duration::from_millis(1500);
/// The longest answer that is read.
const MOST: usize = 1_000_000;

/// HMAC-SHA256 of the parts one after another, in hexadecimal.
fn seal(token: &[u8], parts: &[&[u8]]) -> Option<String> {
    let mut mac = <Hmac<Sha256> as KeyInit>::new_from_slice(token).ok()?;
    parts.iter().for_each(|p| mac.update(p));
    Some(hex(&mac.finalize().into_bytes()))
}
/// SHA-256 of some bytes, in hexadecimal.
pub fn digest(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().flat_map(|b| [b >> 4, b & 15]).map(|d| char::from_digit(d as u32, 16).unwrap_or('0')).collect()
}

/// Sends a request to the connector and gives what it answered, read as JSON. Nothing where it is
/// not running, did not answer in time, or answered in a way that is not believed.
pub fn ask(home: &Home, method: &str, path: &str, body: Option<&Value>, wait: Duration) -> Option<Value> {
    send(home, method, path, body, wait)?.answer()
}

/// A request that was sent, and whose answer is still to be read.
pub struct Sent {
    stream: sys::Stream,
    until: Instant,
    /// The token and the nonce the answer is to be sealed with, where it came over a port.
    sealed: Option<(Text, String)>,
}
/// Sends a request to the connector, for whoever has something else to do before the answer comes.
pub fn send(home: &Home, method: &str, path: &str, body: Option<&Value>, wait: Duration) -> Option<Sent> {
    let info = home.json("connector.json")?;
    let token = info.get("token")?.text()?;
    let until = Instant::now() + wait;
    let body: Text = body.map(Value::json).unwrap_or_default();
    let length = body.len().to_string();
    let (mut stream, host, proof) = if let Some(at) = info.get("socket").and_then(Value::text) {
        let token = std::str::from_utf8(token).ok().filter(|t| t.bytes().all(|c| (0x20..0x7f).contains(&c)))?;
        (socket(at, until)?, "localhost".to_string(), Proof::Shown(token))
    } else {
        let port = info.get("port")?.number().filter(|p| p.fract() == 0.0 && (1.0..65536.0).contains(p))? as u16;
        let mut nonce = [0; 16];
        if !sys::random(&mut nonce) {
            return None;
        }
        let nonce = hex(&nonce);
        let mac = seal(token, &[nonce.as_bytes(), b"\n", method.as_bytes(), b"\n", path.as_bytes(), b"\n", &body])?;
        (sys::connect_port(port, until).ok()?, format!("127.0.0.1:{port}"), Proof::Sealed(nonce, mac))
    };
    let mut headers = vec![("connection", "close"), ("content-length", length.as_str()), ("content-type", "application/json"), ("host", host.as_str())];
    match &proof {
        Proof::Shown(token) => headers.push(("x-it-token", token)),
        Proof::Sealed(nonce, mac) => headers.extend([("x-it-mac", mac.as_str()), ("x-it-nonce", nonce.as_str())]),
    }
    if method == "GET" {
        headers.retain(|(name, _)| *name != "content-length");
    }
    stream.write_all(&http::request(method, path, &headers, &body), until).ok()?;
    let sealed = match proof {
        Proof::Sealed(nonce, _) => Some((token.to_vec(), nonce)),
        Proof::Shown(_) => None,
    };
    Some(Sent { stream, until, sealed })
}
impl Sent {
    pub fn answer(self) -> Option<Value> {
        let answer = http::answer(self.stream, MOST, self.until).ok()?;
        // Read as text once it is all there: its seal is over the text as it was sent
        std::str::from_utf8(&answer.body).ok()?;
        if let Some((token, nonce)) = &self.sealed {
            let status = answer.status.to_string();
            let right = seal(token, &[nonce.as_bytes(), b"\n", status.as_bytes(), b"\n", &answer.body])?;
            // Which characters of a seal are wrong says nothing here: each is asked for once, for a nonce of its own
            if answer.header("x-it-mac")? != right.as_bytes() {
                return None;
            }
        }
        if answer.status != 200 {
            return None;
        }
        js::parse(&answer.body).ok()
    }
}
enum Proof<'a> {
    Shown(&'a str),
    Sealed(String, String),
}
#[cfg(unix)]
fn socket(at: &[u8], until: Instant) -> Option<sys::Stream> {
    sys::connect_socket(&sys::os_string(at), until).ok()
}
/// It has no socket on Windows.
#[cfg(windows)]
fn socket(_: &[u8], _: Instant) -> Option<sys::Stream> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_seal_is_hmac_sha256() {
        // RFC 4231, test case 2
        assert_eq!(seal(b"Jefe", &[b"what do ya want ", b"for nothing?"]).unwrap(), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    }
}
