//! `it hook codex`: what Codex runs after every tool its agent uses, and waits for. A
//! hook must never break the agent's turn: where the connector is not running, or anything goes
//! wrong, it prints nothing and ends well.

use crate::connector::{WAIT, ask, send};
use crate::home::{self, Home};
use crate::js::{self, Text, Value, object, text};
use crate::usage::Usage;
use crate::{env, sys};

use crate::carried::{BEHIND_MARK, CODEX_BUILD, MARK, WHEN};

/// Runs the hook of the agent app that is named. Codex is the only one that has any.
pub fn run(app: &str) -> i32 {
    Usage::heed(&Home::find(), false);
    if app == "codex" {
        codex();
    }
    0
}

/// A value as `String(value)` has it.
fn string(v: &Value) -> Text {
    match v {
        Value::Text(t) => t.clone(),
        Value::List(all) => all.iter().map(|v| if *v == Value::Null { Vec::new() } else { string(v) }).collect::<Vec<_>>().join(&b','),
        Value::Object(_) => b"[object Object]".to_vec(),
        other => other.json(),
    }
}
fn said(ev: &Value, key: &str) -> Option<Text> {
    ev.given(key).map(string)
}
/// Says something to the agent, as Codex takes it, and whether it left this program.
fn tell(event: &str, words: Value) -> bool {
    sys::print(1, &object([("hookSpecificOutput", object([("hookEventName", text(event)), ("additionalContext", words)]))]).json())
}

fn codex() -> Option<()> {
    // A terminal says nothing, and neither does the system's own nothing: both are devices
    let told = if sys::device(0) == Some(true) { Vec::new() } else { sys::input(u64::MAX)? };
    let ev = js::parse(&home::lossy(told)).unwrap_or(object([]));
    let session = said(&ev, "session_id").or_else(|| env::text("CODEX_THREAD_ID").map(String::into_bytes)).filter(|s| !s.is_empty() && ev != Value::Null)?;
    let event = String::from_utf8(said(&ev, "hook_event_name")?).ok()?;
    if !["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"].contains(&&*event) {
        return None;
    }
    let home = Home::find();
    note_seen(&home);

    // The folder the conversation is held in is said with everything: Codex runs the agent's own
    // commands where It's folder cannot be written, so the `it` that publishes a page there cannot note it
    let mut from = vec![
        ("harness", text("codex")),
        ("session", Value::Text(session.clone())),
        ("profile", home::profile("codex")?),
        ("instance", Value::Text([b"codex-", session.as_slice()].concat())),
        ("addon", object([("api", Value::Number(1.0)), ("version", text(CODEX_BUILD)), ("delivery", Value::Bool(true)), ("idle", Value::Bool(true))])),
    ];
    if let Some(cwd) = ev.get("cwd").and_then(Value::text).filter(|c| home::absolute(c)) {
        from.push(("folder", text(cwd)));
    }
    let with = |more: Vec<(&str, Value)>| Value::Object(from.iter().cloned().chain(more).map(|(k, v)| (k.as_bytes().to_vec(), v)).collect());
    let post = |path: &str, more: Vec<(&str, Value)>| ask(&home, "POST", path, Some(&with(more)), WAIT);
    let yes = |key| (key, Value::Bool(true));
    // What is no answer of the connector's ends the hook
    let list = |v: &Value, key: &str| v.given(key).map_or(Some(Vec::new()), |v| v.list().map(<[Value]>::to_vec));

    if event == "SessionStart" {
        // Said as a conversation starts: when a page is the answer. The connector is told beside it, so that one that is slow takes nothing from it
        let sent = send(&home, "POST", "/session", Some(&with(vec![])), WAIT);
        tell(&event, text(WHEN));
        return sent?.answer().map(|_| ());
    }
    // What the marks that were put into this conversation stand for, where the connector holds any.
    // It keeps that until it is told that the agent has it, so that a hook that dies in between loses nothing
    let marked = |more| {
        let got = post("/marked", more).unwrap_or(Value::Null);
        let texts: Vec<Vec<u8>> = list(&got, "texts")?.iter().filter_map(|t| Some(t.text()?.to_vec())).collect();
        let words = if texts.is_empty() { Vec::new() } else { [BEHIND_MARK.as_bytes(), &texts.join(&b'\n')].concat() };
        Some((words, list(&got, "marks")?))
    };
    let taken = |marks: Vec<Value>| if marks.is_empty() { None } else { post("/marked", vec![("taken", Value::List(marks))]) };
    if event == "UserPromptSubmit" {
        // A turn begins here, and only here
        post("/session", vec![yes("busy"), yes("begins")]);
        // A turn that It started with its mark alone is handed what the mark stands for. A message
        // of the person's own takes only what has waited past its time
        let own = ev.get("prompt").and_then(Value::text).is_some_and(|p| !p.windows(MARK.len()).any(|w| w == MARK.as_bytes()));
        let (words, marks) = marked(if own { vec![yes("own")] } else { vec![] })?;
        if !words.is_empty() && tell(&event, Value::Text(words)) {
            taken(marks);
        }
        return None;
    }
    // Asked with receipts: each click comes with the receipt of the taking the connector holds it by, and is said to be handed over by that receipt
    let got = post(&format!("/clicks?harness=codex&session={}&receipts=1", js::encode_component(&session)?), vec![yes("busy")]);
    // A mark that was put into a turn that is running starts no turn of its own: what it stands for is handed over here
    let (behind, marks) = marked(vec![])?;
    let clicks = got.filter(|got| *got != Value::Null).map_or(Some(Vec::new()), |got| got.get("clicks")?.list().map(<[Value]>::to_vec))?;
    if clicks.iter().any(|c| !matches!(c, Value::Object(_))) {
        return None;
    }
    if clicks.is_empty() && behind.is_empty() {
        if event == "Stop" {
            post("/session", vec![("busy", Value::Bool(false))]);
        }
        return None;
    }
    let of = |key: &str| clicks.iter().map(|c| c.get(key).cloned().unwrap_or(Value::Null)).collect::<Vec<_>>();
    let mut words = behind;
    if !clicks.is_empty() {
        // It may well read like the very thing the agent is doing (a second press of the same button). Said to be another, it is answered as another
        let (arrived, each) = if clicks.len() > 1 {
            ("These arrived", "Each is a separate action with an id of its own")
        } else {
            ("This arrived", "It is a separate action with an id of its own")
        };
        let texts: Vec<Vec<u8>> = of("text").iter().map(|t| t.text().unwrap_or_default().to_vec()).collect();
        if !words.is_empty() {
            words.extend_from_slice(b"\n\n");
        }
        words.extend_from_slice(
            format!("[It] {arrived} while you were working. {each}, to be answered as well as what you were already doing, and not instead of it:\n")
                .as_bytes(),
        );
        words.extend(texts.join(&b'\n'));
    }
    let words = Value::Text(words);
    let out = if event == "PostToolUse" { tell(&event, words) } else { sys::print(1, &object([("decision", text("block")), ("reason", words)]).json()) };
    if out {
        taken(marks);
        if !clicks.is_empty() {
            let had = object([("ids", Value::List(of("id"))), ("receipts", Value::List(of("receipt"))), ("woke", Value::Bool(false))]);
            ask(&home, "POST", "/ack", Some(&had), WAIT);
        }
    }
    None
}

/// Codex runs only a hook the person has approved, so being run by Codex is the proof of approval.
/// It's folder may not be writable from here, and then the note is left out.
fn note_seen(home: &Home) {
    let seen = home.file("addons").join("codex.hooks-seen");
    if !seen.exists() {
        let _ = std::fs::create_dir_all(home.file("addons"));
        let _ = std::fs::File::options().write(true).create(true).truncate(true).open(seen);
    }
}
