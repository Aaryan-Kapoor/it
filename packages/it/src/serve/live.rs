//! The live connection: a WebSocket passed on to the backend as the bytes it is.
//!
//! The backend is asked for the connection in the door's own words, with only what a WebSocket is
//! agreed by taken from the browser's: no cookie and no other header goes on. Until the backend has
//! agreed nothing is read from the caller, so nothing of the caller's can go on. A backend that
//! refuses keeps its connection open for the next request, and no caller is ever to write that
//! request: anything but its agreement, and its connection is closed.

use super::door::{Door, names_in};
use super::small::stops;
use crate::http::{self, Headers};
use crate::sys::Stream;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

/// How long the backend is given to agree to a live connection, and the most its agreement may come to.
const OPEN: Duration = Duration::from_secs(10);
const HEAD_MOST: usize = 8 * 1024;
/// How long one end is given to say its last once the other has.
const LAST: Duration = Duration::from_secs(2);
/// How long an end that takes nothing holds the other up, before both are closed.
const STUCK: Duration = Duration::from_secs(60);
/// It is the two ends' own business how long nothing is said.
const EVER: Duration = Duration::from_secs(365 * 24 * 3600);

/// SHA-1, by which a WebSocket is agreed on and nothing is kept safe.
fn sha1(bytes: &[u8]) -> [u8; 20] {
    let mut h: [u32; 5] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
    let mut all = bytes.to_vec();
    all.push(0x80);
    all.resize((bytes.len() + 9).next_multiple_of(64), 0);
    let end = all.len() - 8;
    all[end..].copy_from_slice(&(bytes.len() as u64 * 8).to_be_bytes());
    for block in all.chunks(64) {
        let mut w = [0u32; 80];
        for i in 0..80 {
            w[i] = if i < 16 {
                u32::from_be_bytes([block[i * 4], block[i * 4 + 1], block[i * 4 + 2], block[i * 4 + 3]])
            } else {
                (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1)
            };
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, w) in w.iter().enumerate() {
            let (f, k) = match i {
                0..20 => (b & c | !b & d, 0x5a827999),
                20..40 => (b ^ c ^ d, 0x6ed9eba1),
                40..60 => (b & c | b & d | c & d, 0x8f1bbcdc),
                _ => (b ^ c ^ d, 0xca62c1d6u32),
            };
            let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*w);
            (a, b, c, d, e) = (t, a, b.rotate_left(30), c, d);
        }
        for (h, v) in h.iter_mut().zip([a, b, c, d, e]) {
            *h = h.wrapping_add(v);
        }
    }
    let mut out = [0; 20];
    out.chunks_mut(4).zip(h).for_each(|(o, h)| o.copy_from_slice(&h.to_be_bytes()));
    out
}
/// What agrees to a WebSocket whose key was this.
fn accepts(key: &str) -> String {
    let said = super::small::base64(&sha1(format!("{key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11").as_bytes()));
    format!("{}=", said.replace('-', "+").replace('_', "/"))
}

/// What the backend answered a WebSocket's first request with, when it is its agreement to the
/// one whose key was this: the answer the caller is given, in the door's own words, with what the
/// backend agreed to about extensions and protocol. Nothing for any other answer.
fn agreement(got: &mut Vec<u8>, key: &str) -> Result<Option<Vec<u8>>, ()> {
    let Some((first, headers)) = http::lines_in(got, HEAD_MOST).map_err(|_| ())? else { return Ok(None) };
    let first = first.strip_prefix(b"HTTP/1.1 101").ok_or(())?;
    // None of these may be there more than once
    let one = |name: &str| if headers.count(name) > 1 { Err(()) } else { Ok(headers.said(name)) };
    let accept = accepts(key);
    let agreed = (first.is_empty() || first[0] == b' ' && http::printable(first))
        && one("upgrade")?.is_some_and(|u| u.eq_ignore_ascii_case("websocket"))
        && names_in(one("connection")?.as_deref()).iter().any(|n| n == "upgrade")
        && one("sec-websocket-accept")?.as_deref() == Some(&accept);
    if stops!("only the backend's own agreement opens a live connection", !agreed) {
        return Err(());
    }
    let mut says = vec![("Upgrade", "websocket".to_string()), ("Connection", "Upgrade".into()), ("Sec-WebSocket-Accept", accept)];
    for (name, written) in [("sec-websocket-extensions", "Sec-WebSocket-Extensions"), ("sec-websocket-protocol", "Sec-WebSocket-Protocol")] {
        says.extend(one(name)?.map(|v| (written, v)));
    }
    Ok(Some(http::head(&["HTTP/1.1 101 Switching Protocols"], says.iter().map(|(n, v)| (*n, v.as_bytes())), 0)))
}

/// Asks the backend for the connection: with it, the answer the caller is given and what the backend said straight after.
fn ask(door: &Door, path: &str, key: &str, headers: &Headers) -> Option<(Stream, Vec<u8>)> {
    let until = Instant::now() + OPEN.min(door.patience);
    let mut up = door.backend.connect(door.backend.api, until).ok()?;
    let host = format!("127.0.0.1:{}", door.backend.api);
    let mut says: Vec<(&str, Vec<u8>)> =
        [("Host", host.as_str()), ("Connection", "Upgrade"), ("Upgrade", "websocket"), ("Sec-WebSocket-Version", "13"), ("Sec-WebSocket-Key", key)]
            .map(|(n, v)| (n, v.as_bytes().to_vec()))
            .into();
    for name in ["sec-websocket-extensions", "sec-websocket-protocol", "user-agent"] {
        says.extend(headers.get(name).map(|v| (name, v)));
    }
    up.write_all(&http::head(&["GET ", path, " HTTP/1.1"], says.iter().map(|(n, v)| (*n, &v[..])), 0), until).ok()?;
    let mut got = vec![];
    loop {
        if http::more(&mut up, &mut got, until).ok()? == 0 {
            return None;
        }
        if let Some(mut answer) = agreement(&mut got, key).ok()? {
            // What the backend said straight after agreeing is the first of what it has to say
            answer.append(&mut got);
            return Some((up, answer));
        }
    }
}

/// Passes on what one end says for as long as it says anything. Each end is read only as fast as the other takes it, so a slow end holds up the other and nothing is kept.
fn pass(mut from: Stream, mut to: Stream, done: Sender<()>) {
    let mut piece = vec![0; 16 * 1024];
    while let Ok(n) = from.read(&mut piece, Instant::now() + EVER) {
        if n == 0 || to.write_all(&piece[..n], Instant::now() + STUCK).is_err() {
            break;
        }
    }
    to.shutdown(std::net::Shutdown::Write);
    let _ = done.send(());
}

/// Carries one live connection until either end closes it. `Err` where the backend would not have it, with nothing said to the caller yet.
pub fn carry(door: &Door, path: &str, key: &str, headers: &Headers, caller: &mut Stream) -> Result<(), ()> {
    let Some((up, answer)) = ask(door, path, key, headers) else {
        door.noted("backend_no_websocket", None);
        return Err(());
    };
    let twins = || Some((up.twin().ok()?, caller.twin().ok()?, up.twin().ok()?, caller.twin().ok()?));
    let Some((up_in, caller_out, up_out, caller_in)) = twins() else { return Err(()) };
    if caller.write_all(&answer, Instant::now() + STUCK).is_err() {
        return Ok(());
    }
    let (done, heard): (_, Receiver<()>) = channel();
    let other = done.clone();
    std::thread::scope(|scope| {
        let there = std::thread::Builder::new().stack_size(128 * 1024).spawn_scoped(scope, move || pass(caller_in, up_out, other));
        if there.is_err() {
            return;
        }
        std::thread::Builder::new().stack_size(128 * 1024).spawn_scoped(scope, move || pass(up_in, caller_out, done)).ok();
        // Once one end has said its last, the other has a moment to say its own, and then both are closed
        let _ = heard.recv();
        let _ = heard.recv_timeout(LAST);
        up.shutdown(std::net::Shutdown::Both);
        caller.shutdown(std::net::Shutdown::Both);
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_websocket_is_agreed_on_as_the_standard_says() {
        // RFC 6455, 1.3, and RFC 3174
        assert_eq!(accepts("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
        assert_eq!(super::super::small::hex(&sha1(b"abc")), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(super::super::small::hex(&sha1(&[b'a'; 64])), "0098ba824b5c16427bd7a1122a5a442a25ec644d");
        assert_eq!(super::super::small::hex(&sha1(&[b'a'; 56])), "c2db330f6083854c99d4b5bfb6e8f29f201be699");
        assert_eq!(super::super::small::hex(&sha1(&[b'a'; 63])), "03f09f5b158a7a8cdad920bddc29b81c18a551f5");
    }
}
