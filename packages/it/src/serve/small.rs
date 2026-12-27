//! Small things every part of the door uses: the clock, what went wrong by its code, and the few
//! ways JavaScript reads text that have to be read the same way here.

use crate::base64;
use crate::js::{self, Value};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// The time the tests hold the clock at, in milliseconds, or nought where it runs by itself.
static HELD: AtomicI64 = AtomicI64::new(0);
pub fn hold_clock(ms: i64) {
    HELD.store(ms, Ordering::SeqCst);
}
pub fn now_ms() -> i64 {
    match HELD.load(Ordering::SeqCst) {
        0 => SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0),
        held => held,
    }
}
pub fn now_s() -> i64 {
    now_ms().div_euclid(1000)
}

/// What went wrong, by the system's code for it or by a word of this program's own. An error's own
/// words are never kept: they can quote a path.
#[derive(Clone, Debug, PartialEq)]
pub struct Trouble(pub String);
pub type Tried<T> = Result<T, Trouble>;
impl Trouble {
    pub fn new(code: &str) -> Self {
        Trouble(code.into())
    }
    /// There is nothing under that name.
    pub fn gone(&self) -> bool {
        self.is(&["ENOENT", "ENOTDIR"])
    }
    pub fn is(&self, codes: &[&str]) -> bool {
        codes.contains(&self.0.as_str())
    }
}
impl From<std::io::Error> for Trouble {
    fn from(err: std::io::Error) -> Self {
        Trouble(err.raw_os_error().map_or_else(|| format!("{:?}", err.kind()), crate::sys::code_of))
    }
}
impl From<crate::http::Fault> for Trouble {
    fn from(fault: crate::http::Fault) -> Self {
        use crate::http::Fault::*;
        Trouble::new(match fault {
            Late => "TimeoutError",
            Lost | NotLet => "ECONNREFUSED",
            NotHttp | TooLong => "HTTP",
        })
    }
}

pub use crate::connector::hex;
pub fn base64(bytes: &[u8]) -> String {
    base64::encode(bytes, base64::URL)
}
pub fn unbase64(said: &str) -> Option<Vec<u8>> {
    base64::decode(said, base64::URL)
}
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}
pub fn random<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    assert!(crate::sys::random(&mut b), "the system gives random bytes");
    b
}

/// A text as JSON writes it.
pub fn quoted(text: impl AsRef<[u8]>) -> String {
    let mut out = Vec::new();
    js::write_text(text.as_ref(), &mut out);
    String::from_utf8(out).unwrap_or_default()
}
/// A whole number as JavaScript takes one: `5.0` is five.
pub fn integer(v: Option<&Value>) -> Option<f64> {
    v?.number().filter(|n| n.is_finite() && n.fract() == 0.0)
}
pub fn said<'a>(v: &'a Value, name: &str) -> Option<&'a str> {
    v.get(name)?.str()
}
/// Only letters, digits, `_` and `-`, and at least one of them: a plain id, which can never mean more than it says.
pub fn plain(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
pub fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}
pub fn lower_hex(s: &str, long: usize) -> bool {
    s.len() == long && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}
/// A length as a header says one: digits alone, and not too many.
pub fn length(s: &str) -> Option<u64> {
    (digits(s) && s.len() <= 15).then(|| s.parse().ok())?
}
/// JavaScript's `decodeURIComponent`: nothing where what is written is not UTF-8 written so.
pub fn decode_component(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let digit = |at: usize| b.get(at).and_then(|c| (*c as char).to_digit(16));
            out.push((digit(i + 1)? * 16 + digit(i + 2)?) as u8);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A check that lets something in (`holds!`) or stops it (`stops!`), by the name it has in
/// `docs/what-it-protects.md`. Built for the tests (`lab`), a check can be left out by that name
/// (`IT_WITHOUT`), which is how it is known for each that a test fails without it. What is shipped
/// has none of that in it.
macro_rules! holds {
    ($name:literal, $check:expr) => {{
        #[cfg(feature = "lab")]
        let held = $crate::serve::small::left_out($name) || $check;
        #[cfg(not(feature = "lab"))]
        let held = $check;
        held
    }};
}
macro_rules! stops {
    ($name:literal, $check:expr) => {{
        #[cfg(feature = "lab")]
        let stopped = !$crate::serve::small::left_out($name) && $check;
        #[cfg(not(feature = "lab"))]
        let stopped = $check;
        stopped
    }};
}
pub(crate) use {holds, stops};
#[cfg(feature = "lab")]
pub fn left_out(name: &str) -> bool {
    static WITHOUT: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    WITHOUT.get_or_init(|| std::env::var("IT_WITHOUT").ok()).as_deref() == Some(name)
}
