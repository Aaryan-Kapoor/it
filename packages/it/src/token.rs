//! The token this machine shows the backend: `token` of `lib.ts`. It is good for five minutes and is
//! kept, so that a burst of commands shares one.

use crate::base64::{URL, decode, encode};
use crate::home::Home;
use crate::http::{self, Answer, Fault};
use crate::js::{self, Text, Value, object, text};
use crate::place::{Address, Place, not_set_up};
use crate::problem::{Problem, Tried};
use crate::{files, service, sys, usage};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use std::time::{Duration, Instant};

/// This machine's own record: which machine it is, and the key it proves that with.
pub fn machine(home: &Home) -> Tried<Value> {
    home.json("machine.json").ok_or_else(|| not_set_up(home))
}

pub struct Token {
    pub said: String,
    /// When it runs out, in seconds since 1970 by this machine's clock.
    pub ends: f64,
}
fn sendable(token: &str) -> bool {
    !token.is_empty() && token.bytes().all(|c| (0x21..0x7f).contains(&c))
}
/// The tokens that are kept and good for a while yet, the latest first: one for each address It is asked at. A command
/// and a connector that were told of different ones (`IT_URL`) would otherwise replace each other's at
/// every call, until It gives this machine no more of them for a while.
fn all_kept(home: &Home, machine: &Value) -> Vec<Value> {
    let Some(latest) = home.json("token.json") else { return vec![] };
    let others = latest.get("others").and_then(Value::list).unwrap_or_default().to_vec();
    let now = usage::now().map_or(f64::MAX, |n| n.as_millis() as f64 / 1000.0);
    let good = |one: &Value| {
        let token = one.get("token").and_then(Value::str).is_some_and(sendable);
        token && one.get("machine") == machine.get("id") && one.get("exp").and_then(Value::number).is_some_and(|ends| ends - now > 45.0)
    };
    [vec![latest], others].concat().into_iter().filter(good).collect()
}
fn is_for(one: &Value, place: &Place) -> bool {
    one.get("site").and_then(Value::text) == Some(place.site.said.as_bytes())
}
/// The one that is kept for this place.
fn kept(home: &Home, machine: &Value, place: &Place) -> Option<Token> {
    let one = all_kept(home, machine).into_iter().find(|one| is_for(one, place))?;
    Some(Token { said: one.get("token")?.str()?.into(), ends: one.get("exp")?.number()? })
}

/// A token the backend believes. With `new`, one it has not been shown yet.
///
/// A refusal is told by the reason It gives with it. Only `revoked` and `unknown` are It's word
/// that this machine is not one of its machines any more. Every other is trouble that says nothing
/// of the machine: a clock that is wrong, a proof that was unlucky, an address it signs under no longer.
pub fn token(home: &Home, place: &Place, new: bool) -> Tried<Token> {
    let mut machine = machine(home)?;
    if let Some(token) = Some(()).filter(|()| !new).and_then(|()| kept(home, &machine, place)) {
        return Ok(token);
    }
    let (mut unlucky, mut moved, mut troubles) = (false, false, 0);
    loop {
        let (id, body) = proof(&machine, &place.site.said)
            .ok_or_else(|| Problem::error("The key this machine proves itself with cannot be used: machine.json in It’s folder is damaged."))?;
        let answer = asked(&place.site, "POST", "/bridge/token", &body).map_err(|fault| match fault {
            Fault::Late => service::silent(place),
            fault => service::unreached(home, place, fault),
        })?;
        let status = answer.status;
        let said = answer.text();
        let answered = js::parse(&said).unwrap_or(Value::Null);
        match status {
            200..300 => {
                let (Some(token), Some(lasts)) = (answered.get("token").and_then(Value::str), answered.get("expires_in").and_then(Value::number)) else {
                    return Err(Problem::error("It answered this machine’s proof with something that is no token."));
                };
                // In a sandbox the folder may be read-only, and then the token is used once
                let ends = usage::now().map_or(0, |n| n.as_secs()) as f64 + lasts;
                let mut record = js::Making::new();
                for (name, value) in [("token", text(token)), ("exp", Value::Number(ends)), ("machine", text(&id)), ("site", text(&place.site.said))] {
                    record.put(name, value);
                }
                let of = |one: Value| object(["token", "exp", "machine", "site"].map(|k| (k, one.get(k).cloned().unwrap_or(Value::Null))));
                let others: Vec<Value> = all_kept(home, &machine).into_iter().filter(|one| !is_for(one, place)).take(3).map(of).collect();
                record.maybe("others", Some(&Value::List(others)).filter(|l| l.list().is_some_and(|l| !l.is_empty())));
                let _ = files::write(&home.file("token.json"), &record.done());
                return if sendable(token) {
                    Ok(Token { said: token.into(), ends })
                } else {
                    Err(Problem::error("It answered this machine’s proof with something that is no token."))
                };
            }
            401 => match answered.get("reason").and_then(Value::str) {
                // A proof made at the wrong time looks like being revoked unless the two are told apart
                Some("clock") => {
                    let off = answered
                        .get("now")
                        .and_then(Value::number)
                        .zip(usage::now())
                        .map(|(theirs, now)| (now.as_millis() as f64 / 1000.0 - theirs + 0.5).floor().abs());
                    let by = off.map(|off| format!(" by about {off} seconds")).unwrap_or_default();
                    return Err(Problem::new(
                        format!("This machine's clock is wrong{by}, so It cannot tell that its requests are fresh."),
                        "clock",
                        Some("Set the clock, then try again."),
                    ));
                }
                // It took too long on its way, or its number was taken: another is made, once
                Some("proof") if !unlucky => unlucky = true,
                Some("proof") => return Err(Problem::new("It would not take this machine’s proof just now. Try again in a moment.", "unavailable", None)),
                Some("signature") => {
                    // A machine that joined keeps the address It signs under from when it joined. An It that was given another port since signs under another
                    if let Some(issuer) = machine.get("issuer").filter(|_| !moved) {
                        let now = asked(&place.site, "GET", "/cli/config", b"").ok().filter(|a| (200..300).contains(&a.status));
                        let now = now.and_then(|a| js::parse(&a.text()).ok()?.get("issuer").filter(|i| i.text().is_some()).cloned()).ok_or_else(|| {
                            Problem::new("It did not take this machine’s proof of who it is, and could not be asked which address it signs under now. Try again in a moment.", "unavailable", None)
                        })?;
                        if now != *issuer {
                            let mut record = js::Making::new();
                            machine.entries().iter().for_each(|(k, v)| record.put(&String::from_utf8_lossy(k), v.clone()));
                            record.put("issuer", now);
                            machine = record.done();
                            let file = home.file("machine.json");
                            files::write(&file, &machine).map_err(|e| files::unwritten(&file, e))?;
                            let _ = std::fs::remove_file(home.file("left.json"));
                            moved = true;
                            continue;
                        }
                    }
                    return Err(last(
                        "It did not take this machine’s proof of who it is: the key this machine holds is not the one It has for it.",
                        again(&machine, "Run `it logout --force`, then join again with `it login`."),
                    ));
                }
                Some(why @ ("revoked" | "unknown")) => {
                    // One that was revoked keeps no token, for any address. Where it is unknown, this may be another It than the one it is a machine of
                    if why == "revoked" {
                        let _ = std::fs::remove_file(home.file("token.json"));
                    }
                    return Err(last(
                        "It does not know this machine any more: it was revoked on the site, or everything It held was erased there.",
                        again(&machine, "Run `it logout`, then join again with `it login`."),
                    ));
                }
                _ => {
                    return Err(Problem::new(
                        "It refused this machine’s proof of who it is, and did not say why in words this program knows. Try again in a moment.",
                        "refused",
                        None,
                    ));
                }
            },
            429 => return Err(Problem::new("Too many requests from this machine. Try again in a moment.", "rate_limited", None)),
            // Trouble on the backend's side: a burst of commands all asking at the same instant can trip over each other there
            500.. if troubles < 3 => {
                troubles += 1;
                files::sleep(150.0 + sys::chance() * 400.0 * troubles as f64);
            }
            500.. => return Err(Problem::new("It could not check this machine’s proof of who it is just now. Try again in a moment.", "unavailable", None)),
            _ => {
                return Err(crate::call::door(&said, &place.site.said)
                    .unwrap_or_else(|| Problem::error(format!("It would not check this machine’s proof of who it is ({status})."))));
            }
        }
    }
}
/// It's last word on this machine: asking again changes nothing.
fn last(message: &str, hint: &str) -> Problem {
    Problem { refused: true, ..Problem::new(message, "unauthenticated", Some(hint)) }
}
/// How this machine becomes one of It's again.
fn again<'a>(machine: &Value, joined: &'a str) -> &'a str {
    if machine.get("at").is_some_and(Value::truthy) { joined } else { "Run `it setup` to enrol it again." }
}
/// One question at It's door, which has fifteen seconds.
fn asked(site: &Address, method: &str, path: &str, body: &[u8]) -> Result<Answer, Fault> {
    let (length, host) = (body.len().to_string(), site.name());
    let mut headers = vec![("connection", "close"), ("content-length", &*length), ("content-type", "application/json"), ("host", &*host)];
    if method == "GET" {
        headers.retain(|(name, _)| !name.starts_with("content"));
    }
    let until = Instant::now() + Duration::from_secs(15);
    http::exchange(site.connect(until)?, &http::request(method, &site.path(path), &headers, body), 32 << 20, until)
}
/// Whether the It this machine asks takes a later form of a call, as it says at its door
/// (`backendTakes`): an It of an earlier version names none there. Nothing where it could not be asked.
pub fn takes(place: &Place, form: &str) -> Option<bool> {
    says(place, form).ok()
}
/// The same, with what kept it from being asked.
pub fn says(place: &Place, form: &str) -> Result<bool, Fault> {
    let answer = asked(&place.site, "GET", "/cli/config", b"")?;
    let said = js::parse(&answer.text()).ok().filter(|said| said.get("issuer").and_then(Value::text).is_some()).ok_or(Fault::NotHttp)?;
    Ok(said.get("takes").and_then(Value::list).is_some_and(|t| t.iter().any(|t| t.text() == Some(form.as_bytes()))))
}

/// The machine's id, and what is sent to have a token for it: a statement signed with its key,
/// which says which machine, for which address, when, and a number used once.
fn proof(machine: &Value, site: &str) -> Option<(String, Text)> {
    let id = machine.get("id")?.str()?;
    let issuer = machine.given("issuer").map_or(Some(site), Value::str)?;
    let key = signing(machine.get("key")?)?;
    let claims = object([
        ("iss", text(id)),
        ("aud", text(format!("{issuer}/bridge/token"))),
        ("iat", Value::Number(usage::now()?.as_secs() as f64)),
        ("jti", text(sys::uuid()?)),
    ]);
    let signed = format!("{}.{}", encode(br#"{"alg":"ES256"}"#, URL), encode(&claims.json(), URL));
    let signature: Signature = key.sign(signed.as_bytes());
    let proof = format!("{signed}.{}", encode(&signature.to_bytes(), URL));
    Some((id.into(), object([("machine", text(id)), ("proof", text(proof))]).json()))
}
/// This machine's key as It made it, with its public half the one that goes with the private one.
fn signing(key: &Value) -> Option<SigningKey> {
    let part = |name| key.get(name)?.str();
    if part("kty")? != "EC" || part("crv")? != "P-256" {
        return None;
    }
    let signing = SigningKey::from_slice(&decode(part("d")?, URL)?).ok()?;
    let point = signing.verifying_key().to_sec1_point(false);
    let same = |half: Option<&_>, name| Some(decode(part(name)?, URL)? == *AsRef::<[u8]>::as_ref(half?));
    (same(point.x(), "x")? && same(point.y(), "y")?).then_some(signing)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_proof_is_signed_as_es256() {
        use p256::ecdsa::{VerifyingKey, signature::Verifier};
        // RFC 7515, appendix A.3: what somebody else signed, by the public half of the key there
        let half = |said| decode(said, URL).unwrap();
        let point = [vec![4], half("f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU"), half("x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0")].concat();
        let said = "eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ";
        let theirs = Signature::from_slice(&half("DtEhU3ljbEg8L38VWAfUAqOyKAM6-Xx-F4GawxaepmXFCgfTjDxw5djxLa8ISlSApmWQxfKTUJqPP3-Kg6NU1Q")).unwrap();
        VerifyingKey::from_sec1_bytes(&point).unwrap().verify(said.as_bytes(), &theirs).unwrap();
        let mut own = [0; 32];
        assert!(crate::sys::random(&mut own));
        let key = SigningKey::from_slice(&own).unwrap();
        let ours: Signature = key.sign(said.as_bytes());
        VerifyingKey::from(&key).verify(said.as_bytes(), &ours).unwrap();
    }
}
