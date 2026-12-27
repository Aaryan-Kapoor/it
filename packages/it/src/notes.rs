//! What is written down of a conversation on this machine, and nowhere else: the folder it works
//! in, so that it can be reopened there (`noteConversation`), and the pages an OpenCode made before
//! it had loaded It's add-on, which belong to no conversation until one names them.

use crate::call::{Kind, call};
use crate::commands::aside;
use crate::files::{self, alone};
use crate::home::{self, Home};
use crate::js::{Making, Value, object, text};
use crate::problem::Problem;
use crate::session::{self, Asking};
use crate::{place::Place, token, usage};
use std::time::Duration;

/// How many conversations' folders are remembered, and how many pages: the ones noted last.
const CONVERSATIONS: usize = 300;
const PAGES: usize = 50;
/// How old a note may grow before using the conversation again in the same folder writes it anew.
const FRESH_MS: f64 = 3_600_000.0;

fn now() -> f64 {
    usage::now().map_or(0.0, |n| n.as_millis() as f64)
}
/// For how long a note waits for others that are being written. Each takes the time the disk needs to
/// keep a file, which on a busy one can be tenths of a second, and a program that has ended is not waited for.
const TURN: Duration = Duration::from_secs(10);
/// Changes a file of notes under its lock, where there is something to change. A note that cannot
/// be kept keeps nothing else from being done. Whether it was.
fn change(home: &Home, name: &str, how: impl FnOnce(Vec<(Vec<u8>, Value)>) -> Option<Vec<(Vec<u8>, Value)>>) -> bool {
    let file = home.file(name);
    let Ok(_held) = alone(&files::with(&file, ".lock"), TURN) else { return false };
    let kept = home.json(name).map(|v| v.entries().to_vec()).unwrap_or_default();
    how(kept).is_none_or(|changed| files::write(&file, &Value::Object(changed)).is_ok())
}
/// The latest of some notes, by when each was written.
fn latest(mut notes: Vec<(Vec<u8>, Value)>, most: usize) -> Vec<(Vec<u8>, Value)> {
    let at = |v: &Value| v.get("at").and_then(Value::number).unwrap_or(0.0);
    notes.sort_by(|a, b| at(&b.1).total_cmp(&at(&a.1)));
    notes.truncate(most);
    notes
}

/// Notes the folder a conversation works in. `addon` is whether It's add-on ran in it, where that
/// is known: that it did not is kept with the note, written anew each time it is said, since the
/// connector goes by whether it was said after the add-on was last heard from.
pub fn conversation(home: &Home, mine: &Asking, addon: Option<bool>) {
    let Some(folder) = std::env::current_dir().ok().and_then(|f| f.into_os_string().into_string().ok()) else { return };
    let (key, profile) = (format!("{}:{}", mine.harness, mine.id), home::profile(&mine.harness));
    let unchanged = |notes: &Value| {
        let Some(note) = notes.get(&key) else { return false };
        let without = note.get("addon") == Some(&Value::Bool(false));
        addon != Some(false)
            && note.get("cwd").and_then(Value::str) == Some(&folder)
            && profile.as_ref().is_none_or(|p| note.get("profile").is_some_and(|kept| kept.json() == p.json()))
            && addon.is_none_or(|a| a != without)
            && (now() - note.get("at").and_then(Value::number).unwrap_or(0.0)).abs() < FRESH_MS
    };
    // Most of the time there is nothing to write, which needs no lock
    if home.json("conversations.json").is_some_and(|notes| unchanged(&notes)) {
        return;
    }
    change(home, "conversations.json", |notes| {
        let all = Value::Object(notes);
        if unchanged(&all) {
            return None;
        }
        let was = all.get(&key);
        let without = addon.map_or_else(|| was.and_then(|w| w.get("addon")) == Some(&Value::Bool(false)), |a| !a);
        let mut note = Making::new();
        note.put("cwd", text(&folder));
        note.put("at", Value::Number(now()));
        note.maybe("profile", profile.as_ref().or(was.and_then(|w| w.get("profile"))));
        if without {
            note.put("addon", Value::Bool(false));
        }
        let Value::Object(mut notes) = all else { return None };
        notes.retain(|(k, v)| k != key.as_bytes() && v.get("cwd").and_then(Value::text).is_some() && v.get("at").and_then(Value::number).is_some());
        notes.push((key.clone().into_bytes(), note.done()));
        Some(latest(notes, CONVERSATIONS))
    });
}

// ---------- pages of an OpenCode that had not loaded the add-on ----------

const UNCLAIMED: &str = "opencode-unclaimed.json";
/// Whether this command was run by an OpenCode that has not loaded It's add-on, and so names no conversation.
pub fn unloaded_opencode() -> bool {
    session::asked().is_none() && session::above().first() == Some(&"opencode")
}
/// Notes that this page was made in one, with It's own record of it, so that a page deleted and made again under the same id is not taken for it.
pub fn unclaimed(home: &Home, slug: &str, page: &str) {
    let noted = change(home, UNCLAIMED, |mut notes| {
        notes.retain(|(k, _)| k != slug.as_bytes());
        notes.push((slug.as_bytes().to_vec(), object([("at", Value::Number(now())), ("page", text(page))])));
        let mut kept = latest(notes, PAGES);
        kept.reverse();
        Some(kept)
    });
    if !noted {
        aside(&format!(
            "The page is published, and It could not note on this machine that this conversation made it. Once OpenCode has loaded It’s add-on, publish it again in this conversation with `it update {slug} … --take`, which makes the page this conversation’s."
        ));
    }
}
/// What came of giving a page that was noted so to the conversation that names it now.
#[derive(Clone, Copy, PartialEq)]
pub enum Claimed {
    Took,
    Not,
    Unanswered,
    Older,
}
/// Has It give a page made before OpenCode had loaded the add-on to this conversation, while no conversation has it.
pub fn claim(home: &Home, slug: &str, mine: Option<&Asking>) -> Claimed {
    let Some(mine) = mine.filter(|m| m.harness == "opencode") else { return Claimed::Not };
    let page = home.json(UNCLAIMED).and_then(|n| n.get(slug)?.get("page")?.str().map(str::to_string));
    let Some(page) = page.filter(|p| !p.is_empty()) else { return Claimed::Not };
    let args = object([("artifactId", text(&page)), ("session", mine.value()), ("agent", text(&mine.harness)), ("unowned", Value::Bool(true))]);
    let answer = call(home, Kind::Mutation, "artifacts:take", args);
    if answer.as_ref().is_err_and(|p: &Problem| p.code != "not_found") {
        let older = Place::find(home).is_ok_and(|place| token::takes(&place, crate::carried::TAKES_UNOWNED) == Some(false));
        return if older { Claimed::Older } else { Claimed::Unanswered };
    }
    change(home, UNCLAIMED, |mut notes| {
        notes.retain(|(k, v)| !(k == slug.as_bytes() && v.get("page").and_then(Value::str) == Some(&page)));
        Some(notes)
    });
    if answer.is_ok_and(|a| a.get("took") == Some(&Value::Bool(true))) { Claimed::Took } else { Claimed::Not }
}
