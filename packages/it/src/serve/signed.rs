//! Whether the backend signed something: its signature by the backend's public key, who signed it,
//! who it is for, and that it is unexpired. The backend and the content service share no secret.
//!
//! Every refusal has a code of its own, since the code is what the log says. Not being able to
//! fetch the backend's keys is this side's trouble, not the caller's, and is told apart, so that
//! the caller tries again.

use super::door::Backend;
use super::small::{holds, now_ms, now_s, said, stops, unbase64};
use crate::http;
use crate::js::{self, Value};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

const COOLDOWN_MS: i64 = 10_000;
const KEPT_MS: i64 = 600_000;
const FETCH: Duration = Duration::from_secs(5);
/// How far this machine's clock may have moved between the signing and the looking.
const TOLERANCE_S: f64 = 5.0;

#[derive(Debug, Clone, PartialEq)]
pub enum Refused {
    /// The token is not good, and the code for why.
    Token(&'static str),
    /// The keys could not be had, and what kind of trouble it was.
    Keys(String),
}
struct Key {
    id: Option<String>,
    key: VerifyingKey,
}
#[derive(Default)]
struct Known {
    keys: Vec<Key>,
    /// When they were read, or nothing where they never were.
    at: Option<i64>,
    /// How the last reading of them ended.
    last: Option<Result<(), String>>,
}
pub struct Keys {
    pub issuer: String,
    backend: Backend,
    known: Mutex<Known>,
    /// How often the keys have been read, by which whoever waited for a reading knows that it was one.
    readings: AtomicU64,
}

/// The keys of a set that could have signed one of the backend's tokens: for signing, on the one curve, and marked for nothing else.
fn keys_in(set: &Value) -> Option<Vec<Key>> {
    let fits = |k: &&Value| {
        let is = |name: &str, what: &str, needed: bool| k.get(name).map_or(!needed, |v| v.str() == Some(what));
        is("kty", "EC", true)
            && is("crv", "P-256", true)
            && is("alg", "ES256", false)
            && is("use", "sig", false)
            && k.get("key_ops").is_none_or(|v| v.list().is_some_and(|a| a.iter().any(|o| o.str() == Some("verify"))))
    };
    let point = |k: &Value| {
        let part = |name| said(k, name).and_then(unbase64).filter(|b| b.len() == 32);
        VerifyingKey::from_sec1_bytes(&[&[4u8][..], &part("x")?, &part("y")?].concat()).ok()
    };
    Some(set.get("keys")?.list()?.iter().filter(fits).filter_map(|k| Some(Key { id: said(k, "kid").map(str::to_string), key: point(k)? })).collect())
}

impl Keys {
    pub fn new(issuer: String, backend: Backend) -> Self {
        Keys { issuer, backend, known: Default::default(), readings: AtomicU64::new(0) }
    }
    fn fetch(&self) -> Result<Vec<Key>, String> {
        let until = Instant::now() + FETCH;
        let host = format!("127.0.0.1:{}", self.backend.site);
        let request = http::request("GET", "/.well-known/jwks.json", &[("accept", "application/json"), ("connection", "close"), ("host", &host)], b"");
        let answer = self.backend.connect(self.backend.site, until).and_then(|s| http::exchange(s, &request, 1 << 20, until)).map_err(|f| match f {
            http::Fault::Late => "ERR_JWKS_TIMEOUT".into(),
            f => super::small::Trouble::from(f).0,
        })?;
        let set = js::sent(&answer.body).ok().filter(|_| answer.status == 200).ok_or("ERR_JOSE_GENERIC")?;
        keys_in(&set).ok_or_else(|| "ERR_JWKS_INVALID".into())
    }
    /// The one key a token names, or the only one there is. A key the set has not got is looked for
    /// once more in the backend's set as it is now, but not more often than every ten seconds.
    /// Whoever asks while the keys are being read waits for that same reading.
    fn key_for(&self, id: Option<&str>) -> Result<VerifyingKey, Refused> {
        let before = self.readings.load(Ordering::SeqCst);
        let mut known = self.known.lock().unwrap_or_else(PoisonError::into_inner);
        let fresh = |known: &Known, ms: i64| known.at.is_some_and(|at| now_ms() < at + ms);
        let read = |known: &mut Known| -> Result<(), Refused> {
            if self.readings.load(Ordering::SeqCst) == before {
                let read = self.fetch();
                self.readings.fetch_add(1, Ordering::SeqCst);
                known.last = Some(read.map(|keys| {
                    known.keys = keys;
                    known.at = Some(now_ms());
                }));
            }
            known.last.clone().unwrap_or(Ok(())).map_err(Refused::Keys)
        };
        if !fresh(&known, KEPT_MS) {
            read(&mut known)?;
        }
        let of = |known: &Known| {
            let mut fit = known.keys.iter().filter(|k| id.is_none() || k.id.as_deref() == id);
            match (fit.next(), fit.next()) {
                (Some(k), None) => Some(Ok(k.key)),
                (Some(_), Some(_)) => Some(Err(Refused::Token("ERR_JWKS_MULTIPLE_MATCHING_KEYS"))),
                _ => None,
            }
        };
        if let Some(found) = of(&known) {
            return found;
        }
        if !fresh(&known, COOLDOWN_MS) {
            read(&mut known)?;
        }
        of(&known).unwrap_or(Err(Refused::Token("ERR_JWKS_NO_MATCHING_KEY")))
    }

    /// What a token says, where the backend signed it for this.
    pub fn verify(&self, token: &str, audience: &str) -> Result<Value, Refused> {
        let bad = Refused::Token;
        let parts: Vec<&str> = token.split('.').collect();
        let [head, body, signature] = parts[..] else { return Err(bad("ERR_JWS_INVALID")) };
        let object = |text: &str| js::sent(&unbase64(text)?).ok().filter(|v| matches!(v, Value::Object(_)));
        let header = object(head).ok_or(bad("ERR_JWS_INVALID"))?;
        // The backend names nothing a checker would have to know of, and what one does not know of is refused
        if stops!("a signature that says there is more to know of is not believed", header.get("crit").is_some()) {
            return Err(bad("ERR_JOSE_NOT_SUPPORTED"));
        }
        match said(&header, "alg") {
            Some("ES256") => {}
            Some(a) if stops!("only one way of signing is believed", !a.is_empty()) => return Err(bad("ERR_JOSE_ALG_NOT_ALLOWED")),
            Some(a) if !a.is_empty() => {}
            _ => return Err(bad("ERR_JWS_INVALID")),
        }
        // Named by what is no name, it is no key's
        let key = self.key_for(header.get("kid").map(|k| k.str().unwrap_or("\0")))?;
        let signature = unbase64(signature).ok_or(bad("ERR_JWS_INVALID"))?;
        let signed = &token.as_bytes()[..head.len() + 1 + body.len()];
        let good = Signature::from_slice(&signature).is_ok_and(|s| key.verify(signed, &s).is_ok());
        if !holds!("only what the backend signed is believed", good) {
            return Err(bad("ERR_JWS_SIGNATURE_VERIFICATION_FAILED"));
        }
        let claims = object(body).ok_or(bad("ERR_JWT_INVALID"))?;
        let failed = Err(bad("ERR_JWT_CLAIM_VALIDATION_FAILED"));
        let there = ["exp", "iat", "jti", "sub", "aud", "iss"].iter().all(|c| claims.get(c).is_some());
        if !there || !holds!("what another It's backend signed is refused", said(&claims, "iss") == Some(&self.issuer)) {
            return failed;
        }
        let for_us = match claims.get("aud") {
            Some(Value::List(all)) => all.iter().any(|a| a.str() == Some(audience)),
            one => one.and_then(Value::str) == Some(audience),
        };
        if !holds!("what was signed for one use is good for no other", for_us) || claims.get("iat").and_then(Value::number).is_none() {
            return failed;
        }
        let now = now_s() as f64;
        if claims.get("nbf").is_some_and(|n| n.number().is_none_or(|n| n > now + TOLERANCE_S)) {
            return failed;
        }
        match claims.get("exp").and_then(Value::number) {
            None => failed,
            Some(exp) if !holds!("what has expired is refused", exp > now - TOLERANCE_S) => Err(bad("ERR_JWT_EXPIRED")),
            _ => Ok(claims),
        }
    }
}
