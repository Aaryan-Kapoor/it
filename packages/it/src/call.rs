//! One call to the backend as this machine: `call` and `translate` of `lib.ts`, and what
//! `ConvexHttpClient` sends and makes of the answer.

use crate::base64;
use crate::carried::CONVEX_CLIENT;
use crate::home::Home;
use crate::http::{self, Fault};
use crate::js::{self, Text, Value, object, text};
use crate::place::Place;
use crate::problem::{Problem, Tried};
use crate::sys::{self, Stream};
use crate::token::{self, Token};
use crate::{files, service};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Query,
    /// One transaction: where it failed, nothing of it was done.
    Mutation,
    /// Several steps, some of which may have been done where it failed.
    Action,
}
/// Why one attempt came to nothing.
enum Miss {
    Said(Problem),
    /// Nothing was done, and it may be asked again a moment later.
    Again(Problem),
    /// Nothing was done, since the backend had more to do than it could get to.
    Busy(Problem),
    /// The token is not taken any more.
    Nobody(Problem),
}
impl From<Miss> for Problem {
    fn from(miss: Miss) -> Problem {
        match miss {
            Miss::Said(p) | Miss::Again(p) | Miss::Busy(p) | Miss::Nobody(p) => p,
        }
    }
}

/// For how long a call that keeps being turned away is asked again.
const TURNED_AWAY: Duration = Duration::from_secs(15);
/// The longest answer that is read.
const MOST: usize = 32 * 1024 * 1024;

/// Calls a function of the backend and gives what it returned, as `jsonToConvex` has it. The names
/// in `args` are sent in the order of the alphabet, whichever order they are given in.
pub fn call(home: &Home, kind: Kind, name: &str, args: Value) -> Tried<Value> {
    within(home, kind, name, args, Duration::from_secs(if kind == Kind::Action { 90 } else { 20 }))
}
/// The same, given up on after so long.
pub fn within(home: &Home, kind: Kind, name: &str, args: Value, limit: Duration) -> Tried<Value> {
    let place = Place::find(home)?;
    let body = body(name, args);
    let attempt = |new: bool| {
        let token = token::token(home, &place, new).map_err(Miss::Said)?;
        let until = Instant::now() + limit;
        let answer = send(kind, &place, &token, &body, until).and_then(|stream| http::answer(stream, MOST, until));
        read(home, &place, answer)
    };
    let once = |new: bool| {
        let began = Instant::now();
        let (mut clashes, mut turned) = (0.0, 0.0);
        loop {
            // A moment longer each time, and never the same for two that ask at once
            let wait = match attempt(new) {
                // Two calls that touched the same record at the same instant: the backend gives up on one of
                // them, having done nothing for it, so it is asked again, a few times
                Err(Miss::Again(_)) if kind == Kind::Mutation && clashes < 3.0 => {
                    clashes += 1.0;
                    100.0 + sys::chance() * 300.0 * clashes
                }
                // It had more to do than it could get to, and did nothing of this. A computer that is busy may be
                // so for some seconds, so it is asked for that long. An action may have done some of its steps
                Err(Miss::Busy(said)) if kind != Kind::Action => {
                    turned += 1.0;
                    let wait = 100.0 + sys::chance() * f64::min(200.0 * turned, 1000.0);
                    if began.elapsed() + Duration::from_secs_f64(wait / 1000.0) >= TURNED_AWAY {
                        return Err(Miss::Busy(said));
                    }
                    clashes = 0.0;
                    wait
                }
                other => return other,
            };
            files::sleep(wait);
        }
    };
    match once(false) {
        Err(Miss::Nobody(_)) => Ok(once(true)?),
        other => Ok(other?),
    }
}

fn send(kind: Kind, place: &Place, token: &Token, body: &[u8], until: Instant) -> Result<Stream, Fault> {
    let mut stream = place.api.connect(until)?;
    stream.write_all(&request(kind, place, &token.said, body), until)?;
    Ok(stream)
}

/// Several queries at the same time: all are sent before the first answer is read. The answers are in the order they were asked in.
pub fn queries<const N: usize>(home: &Home, asked: [(&str, Value); N]) -> Tried<[Value; N]> {
    let (place, until) = (Place::find(home)?, Instant::now() + Duration::from_secs(20));
    let token = token::token(home, &place, false)?;
    let sent = asked.map(|(name, args)| {
        let stream = send(Kind::Query, &place, &token, &body(name, args.clone()), until);
        (name, args, stream)
    });
    let mut values = Vec::with_capacity(N);
    for (name, args, stream) in sent {
        values.push(match read(home, &place, stream.and_then(|stream| http::answer(stream, MOST, until))) {
            // Asked again by itself, with a new token or once the backend has time for it
            Err(Miss::Nobody(_) | Miss::Busy(_)) => call(home, Kind::Query, name, args)?,
            other => other?,
        });
    }
    values.try_into().map_err(|_| Problem::error("It could not be asked."))
}

fn body(name: &str, args: Value) -> Text {
    let mut args = args;
    if let Value::Object(entries) = &mut args {
        entries.sort_by(|a, b| a.0.cmp(&b.0));
    }
    object([("path", text(name)), ("format", text("convex_encoded_json")), ("args", Value::List(vec![args]))]).json()
}
fn request(kind: Kind, place: &Place, token: &str, body: &[u8]) -> Vec<u8> {
    let headers = [
        ("authorization", &*format!("Bearer {token}")),
        ("connection", "close"),
        ("content-length", &*body.len().to_string()),
        ("content-type", "application/json"),
        ("convex-client", CONVEX_CLIENT),
        ("host", &*place.api.name()),
    ];
    let path = match kind {
        Kind::Query => "/api/query",
        Kind::Mutation => "/api/mutation",
        Kind::Action => "/api/action",
    };
    http::request("POST", &place.api.path(path), &headers, body)
}

/// What an answer says: what the function returned, or why it returned nothing.
fn read(home: &Home, place: &Place, answer: Result<http::Answer, Fault>) -> Result<Value, Miss> {
    let answer = match answer {
        Ok(answer) if answer.status <= 599 => answer,
        other => return Err(Miss::Said(unanswered(home, place, other.err().unwrap_or(Fault::NotHttp)))),
    };
    let ok = (200..300).contains(&answer.status) || answer.status == 560;
    let said = answer.text();
    let at = &place.api.said;
    if !ok {
        return Err(failed(&said, at));
    }
    let odd = |message: String| Miss::Said(Problem::error(message));
    let answer = js::parse(&said).map_err(|_| odd("What It answered is not JSON.".into()))?;
    match answer.get("status").and_then(Value::text) {
        Some(b"success") => answer.get("value").cloned().ok_or_else(|| odd("It answered with nothing in it.".into()))?.convex().map_err(odd),
        Some(b"error") => Err(match answer.get("errorData") {
            Some(data) => refused(data.clone()),
            None => failed(answer.get("errorMessage").and_then(Value::text).unwrap_or_default(), at),
        }),
        _ => Err(odd(format!("Invalid response: {}", String::from_utf8_lossy(&answer.json())))),
    }
}

/// A refusal of the backend's own, which did nothing: said with its code.
fn refused(data: Value) -> Miss {
    let data = data.convex().unwrap_or(Value::Null);
    let data = data.text().and_then(|t| js::parse(t).ok()).unwrap_or(data);
    let is = |key| data.given(key).and_then(Value::str);
    let yes = |key| data.get(key).is_some_and(Value::truthy);
    // A display that was named and takes nothing now is refused with why, which is the code
    let why = is("notSent").filter(|w| (1..=20).contains(&w.len()) && w.bytes().all(|c| c.is_ascii_lowercase() || c == b'_'));
    let own = [("noSuchDisplay", "no_such_display"), ("anothers", "anothers"), ("sharedName", "shared_name")].into_iter().find(|(key, _)| yes(key));
    let code = own.map(|(_, code)| code).or(why).or(is("code")).unwrap_or("error");
    let mut problem = Problem::new(data.given("message").and_then(Value::text).unwrap_or(b"Refused."), code, None);
    problem.settled = data.get("settled") == Some(&Value::Bool(true));
    problem.refused = true;
    if is("code") == Some("unauthenticated") { Miss::Nobody(problem) } else { Miss::Said(problem) }
}

/// What is said where a query that is watched was not answered: by the data of a refusal, or else by its words.
pub fn refusal(data: Option<&Value>, words: &[u8], at: &str) -> Problem {
    data.map_or_else(|| failed(words, at), |data| refused(data.clone())).into()
}

fn contains(text: &[u8], what: &str) -> bool {
    text.windows(what.len()).any(|w| w == what.as_bytes())
}
/// `text.trim()`.
fn trim(text: &[u8]) -> &[u8] {
    std::str::from_utf8(text).map_or(text, |t| t.trim_matches(js::space).as_bytes())
}
/// The first units of a text as `text.slice(0, most)` counts them.
pub fn first(text: &[u8], most: usize) -> Text {
    let mut units = 0;
    let mut at = 0;
    while at < text.len() {
        let long = match text[at] {
            0..0x80 => 1,
            0x80..0xE0 => 2,
            0xE0..0xF0 => 3,
            _ => 4,
        };
        let takes = if long == 4 { 2 } else { 1 };
        if units + takes > most {
            break;
        }
        units += takes;
        at += long;
    }
    let mut out = text[..at.min(text.len())].to_vec();
    if units < most && at < text.len() {
        // Only the first half of the character fits
        if let Some(c) = std::str::from_utf8(&text[at..]).ok().and_then(|t| t.chars().next()) {
            js::push_unit(&mut out, c.encode_utf16(&mut [0; 2])[0]);
        }
    }
    out
}

/// A call the backend, or whatever answers for it, did not do, told by its words.
fn failed(said: &[u8], at: &str) -> Miss {
    if contains(said, "changed while this mutation was being run") {
        return Miss::Again(Problem::new("It is busy just now. Try again in a moment.", "unavailable", None));
    }
    if ["requests", "commits"].iter().any(|what| contains(said, &format!("Too many concurrent {what} in a short period of time"))) {
        return Miss::Busy(Problem::new("It is busy just now. Try again in a moment.", "unavailable", None));
    }
    // The backend may keep to itself why a call failed. A single transaction that failed did nothing whatever the reason was
    if trim(said).ends_with(b"] Server Error") {
        return Miss::Again(sentence(said));
    }
    Miss::Said(door(said, at).unwrap_or_else(|| sentence(said)))
}
/// What the backend says of a request it could not read is a sentence inside JSON: the sentence is what is said.
fn sentence(said: &[u8]) -> Problem {
    let line = said.split(|c| *c == b'\n').next().unwrap_or_default();
    let within = js::parse(line).ok().and_then(|v| v.get("message").and_then(Value::text).map(<[u8]>::to_vec)).filter(|s| !s.is_empty());
    Problem::new(first(within.as_deref().unwrap_or(line), 300), "error", None)
}

/// What the door of an It answers when it will not take a request: `doorRefusal`.
pub fn door(said: &[u8], at: &str) -> Option<Problem> {
    let said = std::str::from_utf8(trim(said)).ok()?;
    let word = if said.starts_with("It does not answer to this name.") {
        "unknown_host"
    } else {
        said.strip_prefix("{\"error\":\"")?
            .strip_suffix("\"}")
            .filter(|w| (1..=40).contains(&w.len()) && w.bytes().all(|c| c.is_ascii_lowercase() || c == b'_'))?
    };
    Some(match word {
        "unknown_host" => Problem::new(
            format!("The It at {at} does not answer to that address."),
            "offline",
            Some(
                "On the machine It runs on, `it network` lists the addresses it answers to. Join at one of those with `it login`, after `it logout` if this machine had joined at another.",
            ),
        ),
        "backend_unreachable" | "fault" | "content_failed" | "too_slow" => {
            Problem::new(format!("The It at {at} is running, and could not answer just now. Try again in a moment."), "unavailable", None)
        }
        "too_large" => Problem::new("That is more than It takes in one request.", "limit", None),
        "too_many_wrong_codes" => Problem::new(
            "Too many codes from this machine were refused in the last minute.",
            "rate_limited",
            Some("Wait a minute, then try again with a code made just now."),
        ),
        _ => Problem::new(
            format!("The It at {at} does not take that from another machine ({word})."),
            "unsupported",
            Some("The two may be different versions of It. `it version` says which this one is, and the older of the two is the one to update."),
        ),
    })
}

/// What is said where a call was sent and no answer came that can be read, or none could be sent.
fn unanswered(home: &Home, place: &Place, fault: Fault) -> Problem {
    match fault {
        // Given up on after waiting: unlike a refusal, this does not say whether it went through
        Fault::Late => Problem::new(
            "It did not answer in time, so whether that went through is not known.",
            "timeout",
            Some("Check with `it list` before doing it again."),
        ),
        Fault::TooLong => Problem::error("The answer is longer than this program reads."),
        fault => service::unreached(home, place, fault),
    }
}

impl Value {
    /// `jsonToConvex(value)`: the few objects by which the backend writes what JSON has not are
    /// what they stand for, as `JSON.stringify` then writes that. The words are the client's own.
    pub fn convex(self) -> Result<Value, String> {
        match self {
            Value::List(list) => list.into_iter().map(Value::convex).collect::<Result<_, _>>().map(Value::List),
            Value::Object(entries) => {
                if let [(key, value)] = entries.as_slice() {
                    let malformed = |k: &str| Err(format!("Malformed {k} field on [object Object]"));
                    match (key.as_slice(), value) {
                        // Bytes are written as an object with nothing in it
                        (b"$bytes", Value::Text(_)) => return Ok(object([])),
                        (b"$bytes", _) => return malformed("$bytes"),
                        (b"$integer", Value::Text(_)) => return Err("JSON.stringify cannot serialize BigInt.".into()),
                        (b"$integer", _) => return malformed("$integer"),
                        (b"$float", Value::Text(t)) => return float(t),
                        (b"$float", _) => return malformed("$float"),
                        (b"$set", _) => return Err("Received a Set which is no longer supported as a Convex type.".into()),
                        (b"$map", _) => return Err("Received a Map which is no longer supported as a Convex type.".into()),
                        _ => {}
                    }
                }
                let mut out = Vec::with_capacity(entries.len());
                for (key, value) in entries {
                    let name = String::from_utf8_lossy(&key);
                    if key.len() > 1024 {
                        return Err(format!("Field name {name} exceeds maximum field name length 1024."));
                    }
                    if key.starts_with(b"$") {
                        return Err(format!("Field name {name} starts with a '$', which is reserved."));
                    }
                    if let Some(c) = name.chars().find(|c| !(' '..'\u{7f}').contains(c)) {
                        return Err(format!("Field name {name} has invalid character '{c}': Field names can only contain non-control ASCII characters"));
                    }
                    // Assigned, and not made the object's own: it is then no name of it
                    if key != b"__proto__" {
                        out.push((key, value.convex()?));
                    }
                }
                Ok(Value::Object(out))
            }
            other => Ok(other),
        }
    }
}
/// The number the backend wrote as its bytes: one of the few JSON cannot say.
fn float(said: &[u8]) -> Result<Value, String> {
    let digits = said.strip_suffix(b"=").filter(|d| d.len() == 11).ok_or("Received other than 8 bytes, expected 8 for $float")?;
    let bytes = std::str::from_utf8(digits).ok().and_then(|d| base64::decode(d, base64::PLAIN)).and_then(|b| b.try_into().ok()).ok_or("Invalid character")?;
    let n = f64::from_le_bytes(bytes);
    if n.is_finite() && (n != 0.0 || n.is_sign_positive()) {
        return Err(format!("Float {} should be encoded as a number", String::from_utf8_lossy(&Value::Number(n).json())));
    }
    Ok(Value::Number(n))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn convex(s: &str) -> Result<String, String> {
        js::parse(s.as_bytes()).unwrap().convex().map(|v| String::from_utf8(v.json()).unwrap())
    }
    #[test]
    fn what_the_backend_writes_is_what_the_client_reads() {
        assert_eq!(convex(r#"{"a":[{"$float":"AAAAAAAA+H8="},{"$float":"AAAAAAAAAIA="},{"$bytes":"AAE="}]}"#).unwrap(), r#"{"a":[null,0,{}]}"#);
        assert_eq!(convex(r#"{"$float":"AAAAAAAA8D8="}"#), Err("Float 1 should be encoded as a number".into()));
        assert_eq!(convex(r#"{"a":1,"$b":2}"#), Err("Field name $b starts with a '$', which is reserved.".into()));
        assert_eq!(convex(r#"{"é":2}"#), Err("Field name é has invalid character 'é': Field names can only contain non-control ASCII characters".into()));
    }
    #[test]
    fn a_text_is_cut_as_javascript_counts_it() {
        assert_eq!(first("aé🙂b".as_bytes(), 4), "aé🙂".as_bytes());
        assert_eq!(first("aé🙂b".as_bytes(), 3), [b'a', 0xC3, 0xA9, 0xED, 0xA0, 0xBD]);
        assert_eq!(first(b"ab", 4), b"ab");
    }
}
